package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel as Queue
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.zip.Deflater
import java.util.zip.Inflater

data class BytesEvent(val streamId: Int, val data: ByteArray, val final: Boolean)

class Channel(val transport: RawTransport, private val send: CipherState, private val receive: CipherState) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val jsonQueue = Queue<JsonElement>(128)
    private val bytesQueue = Queue<BytesEvent>(128)
    val json: ReceiveChannel<JsonElement> get() = jsonQueue
    val bytes: ReceiveChannel<BytesEvent> get() = bytesQueue
    val closed = CompletableDeferred<Unit>()
    private class SendingMessage(var id: Long = 0)
    private data class Packet(val message: SendingMessage, val plain: ByteArray)
    private val high = Queue<Packet>(128)
    private val normal = Queue<Packet>(128)
    private var messageId = 0L
    private var lastStarted = 0L
    private var aggregate = 0
    private data class Assembly(val kind: Int, val flags: Int, val count: Int, val stream: Int, val start: Long = System.currentTimeMillis(), var next: Int = 0, val body: ByteArrayOutputStream = ByteArrayOutputStream())
    private val assembling = mutableMapOf<Long, Assembly>()
    init {
        scope.launch {
            var sentBytes = 0L; var lastRekey = System.currentTimeMillis()
            try {
                while (isActive) {
                    val packet = high.tryReceive().getOrNull() ?: select { high.onReceive { it }; normal.onReceive { it } }
                    if (packet.message.id == 0L) { check(messageId < 0xffffffffL); packet.message.id = ++messageId }
                    val frame = packet.plain
                    ByteBuffer.wrap(frame).putInt(2, packet.message.id.toInt())
                    if (sentBytes >= 1L.shl(30) || System.currentTimeMillis() - lastRekey >= 3_600_000) {
                        transport.send(send.encrypt(frame(2, 0, 0, 0, 1, 0, byteArrayOf())))
                        send.rekey(); sentBytes = 0; lastRekey = System.currentTimeMillis()
                    }
                    transport.send(send.encrypt(frame)); sentBytes += frame.size; yield()
                }
            } catch (_: Exception) { close() }
        }
        scope.launch { try { for (record in transport.incoming) accept(receive.decrypt(record)) } catch (_: Exception) {} finally { close() } }
        scope.launch {
            while (isActive) { delay(1000); if (synchronized(assembling) { assembling.values.any { System.currentTimeMillis() - it.start > 30_000 } }) close() }
        }
    }
    private fun frame(kind: Int, flags: Int, id: Long, index: Int, count: Int, stream: Int, body: ByteArray): ByteArray {
        var size = 32; while (size < 18 + body.size) size *= 2
        require(size <= 32768)
        return ByteBuffer.allocate(size).put(kind.toByte()).put(flags.toByte()).putInt(id.toInt()).putShort(index.toShort()).putShort(count.toShort()).putInt(stream).putInt(body.size).put(body).array()
    }
    private suspend fun enqueue(kind: Int, flags: Int, stream: Int, body: ByteArray, priority: Boolean) {
        require(body.size <= MAX_MESSAGE)
        val message = SendingMessage()
        val count = maxOf(1, (body.size + 16383) / 16384)
        for (index in 0 until count) (if (priority) high else normal).send(Packet(message, frame(kind, flags, 0, index, count, stream, body.copyOfRange(index * 16384, minOf(body.size, (index + 1) * 16384)))))
    }
    suspend fun sendJson(value: JsonElement, highPriority: Boolean = false) {
        var data = value.toString().toByteArray(); require(data.size <= MAX_MESSAGE)
        var flags = 0
        if (data.size > 1024) { val compressed = deflate(data); if (compressed.size < data.size) { data = compressed; flags = 1 } }
        enqueue(0, flags, 0, data, highPriority)
    }
    suspend fun sendBytes(streamId: Int, data: ByteArray, final: Boolean = false) { require(streamId > 0); enqueue(1, if (final) 2 else 0, streamId, data, false) }
    private suspend fun accept(plain: ByteArray) {
        require(plain.size in 32..32768 && plain.size and (plain.size - 1) == 0)
        val b = ByteBuffer.wrap(plain)
        val kind = b.get().toInt() and 255; val flags = b.get().toInt() and 255
        val id = b.int.toLong() and 0xffffffffL; val index = b.short.toInt() and 65535; val count = b.short.toInt() and 65535
        val stream = b.int; val length = b.int
        require(length in 0..16384 && length <= b.remaining())
        var minimal = 32; while (minimal < 18 + length) minimal *= 2
        require(plain.size == minimal)
        val body = ByteArray(length).also(b::get)
        while (b.hasRemaining()) require(b.get() == 0.toByte())
        if (kind == 2) { require(flags == 0 && id == 0L && index == 0 && count == 1 && stream == 0 && length == 0); receive.rekey(); return }
        require(kind in 0..1 && count in 1..2048 && index < count && id > 0)
        if (index < count - 1) require(length == 16384)
        require(if (kind == 0) flags in 0..1 && stream == 0 else flags in listOf(0, 2) && stream > 0)
        val complete = synchronized(assembling) {
            val a = assembling[id] ?: run {
                require(index == 0 && id > lastStarted && assembling.size < 128)
                lastStarted = id; Assembly(kind, flags, count, stream).also { assembling[id] = it }
            }
            require(a.kind == kind && a.flags == flags && a.count == count && a.stream == stream && a.next == index)
            require(System.currentTimeMillis() - a.start <= 30_000 && aggregate + body.size <= MAX_MESSAGE && a.body.size() + body.size <= MAX_MESSAGE)
            a.body.write(body); a.next++; aggregate += body.size
            if (a.next == count) { assembling.remove(id); aggregate -= a.body.size(); a.body.toByteArray() } else null
        } ?: return
        if (kind == 0) {
            val data = if (flags == 1) inflate(complete) else complete
            val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString()
            jsonQueue.send(Json.parseToJsonElement(text))
        } else bytesQueue.send(BytesEvent(stream, complete, flags == 2))
    }
    fun close() { if (closed.complete(Unit)) { transport.close(); jsonQueue.close(); bytesQueue.close(); high.close(); normal.close(); scope.cancel() } }
    companion object {
        const val MAX_MESSAGE = 32 * 1024 * 1024
        private fun deflate(data: ByteArray): ByteArray {
            val d = Deflater(Deflater.DEFAULT_COMPRESSION, true)
            try { d.setInput(data); d.finish(); val out = ByteArrayOutputStream(); val buffer = ByteArray(8192); while (!d.finished()) out.write(buffer, 0, d.deflate(buffer)); return out.toByteArray() } finally { d.end() }
        }
        private fun inflate(data: ByteArray): ByteArray {
            val i = Inflater(true)
            try {
                i.setInput(data); val out = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                while (!i.finished()) { val count = i.inflate(buffer); require(count > 0 || i.finished()); require(out.size() + count <= MAX_MESSAGE); out.write(buffer, 0, count) }
                require(i.remaining == 0); return out.toByteArray()
            } finally { i.end() }
        }
    }
}
