package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean

interface RawTransport {
    val incoming: ReceiveChannel<ByteArray>
    val closed: Deferred<Unit>
    suspend fun send(data: ByteArray)
    fun close()
}

class MemoryTransport private constructor() : RawTransport {
    private val queue = Channel<ByteArray>(128)
    override val incoming: ReceiveChannel<ByteArray> get() = queue
    override val closed = CompletableDeferred<Unit>()
    private lateinit var peer: MemoryTransport
    override suspend fun send(data: ByteArray) { check(!closed.isCompleted); require(data.size in 1..65535); peer.queue.send(data.copyOf()) }
    override fun close() { if (closed.complete(Unit)) { queue.close(); peer.close() } }
    companion object { fun pair(): Pair<MemoryTransport, MemoryTransport> { val a = MemoryTransport(); val b = MemoryTransport(); a.peer = b; b.peer = a; return a to b } }
}

/** Network I/O is always off the Android main thread. TCP frames use unsigned u16BE. */
class TcpDirectTransport(private val socket: Socket) : RawTransport {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Channel<ByteArray>(128)
    private val output = DataOutputStream(socket.getOutputStream())
    override val incoming: ReceiveChannel<ByteArray> get() = queue
    override val closed = CompletableDeferred<Unit>()
    init {
        socket.tcpNoDelay = true
        scope.launch {
            try {
                val input = DataInputStream(socket.getInputStream())
                while (isActive) {
                    val size = input.readUnsignedShort(); require(size > 0)
                    queue.send(ByteArray(size).also(input::readFully))
                }
            } catch (_: Exception) { close() }
        }
    }
    override suspend fun send(data: ByteArray) = withContext(Dispatchers.IO) {
        require(data.size in 1..65535)
        synchronized(output) { output.writeShort(data.size); output.write(data); output.flush() }
    }
    override fun close() { if (closed.complete(Unit)) { socket.close(); queue.close(); scope.cancel() } }
    companion object {
        fun parseAddress(address: String): Pair<String, Int> {
            val match = Regex("^(?:\\[([^]\\s]+)]|([^:\\s]+)):(\\d{1,5})$").matchEntire(address) ?: error("Invalid TCP address")
            val port = match.groupValues[3].toInt(); require(port in 1..65535)
            val host = match.groupValues[1].ifEmpty { match.groupValues[2] }
            if (match.groupValues[1].isNotEmpty()) require(host.contains(':') && java.net.InetAddress.getByName(host) is java.net.Inet6Address)
            else require(host.matches(Regex("[a-zA-Z0-9.-]+")))
            return host to port
        }
        suspend fun connect(address: String, timeoutMs: Int = 2500): TcpDirectTransport = withContext(Dispatchers.IO) {
            val (host, port) = parseAddress(address)
            val socket = Socket()
            try { socket.connect(InetSocketAddress(host, port), timeoutMs); TcpDirectTransport(socket) }
            catch (e: Exception) { socket.close(); throw e }
        }
    }
}
