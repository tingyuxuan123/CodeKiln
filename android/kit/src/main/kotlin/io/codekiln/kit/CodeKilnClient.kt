package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicInteger

enum class ApprovalDecision(val wire: String) { ALLOW("allow"), ALLOW_SESSION("allowSession"), DENY("deny") }
enum class ThinkingLevel(val wire: String) { MINIMAL("minimal"), LOW("low"), MEDIUM("medium"), HIGH("high"), XHIGH("xhigh"), MAX("max") }
data class ImageUpload(val data: ByteArray, val mimeType: String)
data class ImageReference(val streamId: Int, val mimeType: String) {
    internal var sessionToken: String? = null // Local-only provenance; never included in JSON or toString.
}
data class FileUpload(val data: ByteArray, val name: String)
data class UploadedFile(val rel: String, val name: String, val size: Long)
data class Accepted(val accepted: Boolean)
data class CreatedSession(val sessionId: String, val projectId: String, val providerId: String, val modelId: String)
data class BinaryResult(val data: ByteArray, val metadata: JsonObject)

/** Public methods mirror Main's whitelist; no arbitrary paths, model secrets or generic IPC. */
class CodeKilnClient(val connection: SessionConnection) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val streamIds = AtomicInteger(1)
    private data class Stream(val output: ByteArrayOutputStream = ByteArrayOutputStream(), val done: CompletableDeferred<ByteArray> = CompletableDeferred(), val createdAt: Long = System.currentTimeMillis())
    private val streams = mutableMapOf<Int, Stream>()
    private var streamBytes = 0
    val events get() = connection.events
    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) { connection.bytes.collect { event ->
            synchronized(streams) {
                if (streams.size >= 128 && !streams.containsKey(event.streamId)) return@synchronized
                val stream = streams.getOrPut(event.streamId) { Stream() }
                if (stream.done.isCompleted) return@synchronized
                if (streamBytes + event.data.size > Channel.MAX_MESSAGE) {
                    streamBytes -= stream.output.size()
                    streams.remove(event.streamId)
                    stream.done.completeExceptionally(IllegalStateException("Stream buffer budget exceeded"))
                    return@synchronized
                }
                stream.output.write(event.data); streamBytes += event.data.size
                if (event.final) stream.done.complete(stream.output.toByteArray())
            }
        } }
        scope.launch { while (isActive) { delay(10_000); synchronized(streams) {
            streams.entries.removeAll { (_, stream) -> if (System.currentTimeMillis() - stream.createdAt > 60_000) { stream.done.completeExceptionally(IllegalStateException("Stream expired")); streamBytes -= stream.output.size(); true } else false }
        } } }
    }
    private suspend fun call(method: String, build: JsonObjectBuilder.() -> Unit = {}) = connection.request(method, buildJsonObject(build))
    private suspend fun <T : Any> receipt(method: String, build: JsonObjectBuilder.() -> Unit, expectedSession: String? = null, decode: (JsonElement) -> T): T {
        val value = try { connection.request(method, buildJsonObject(build), expectedSession) }
        catch (e: OutcomeUnknownException) {
            val continuation = e.continuation
            throw OutcomeUnknownException(e.message ?: "Outcome unknown", continuation?.let { original -> { decode(original() as JsonElement) } })
        }
        return decode(value)
    }
    private suspend fun accepted(method: String, expectedSession: String? = null, build: JsonObjectBuilder.() -> Unit): Accepted {
        return receipt(method, build, expectedSession) { value ->
            if (!value.jsonObject.boolean("accepted")) throw RpcException("COMMAND_REJECTED", "Desktop did not accept command")
            Accepted(true)
        }
    }
    suspend fun hostInfo(): JsonObject = call("host.info").jsonObject
    suspend fun catalog(): Catalog = Catalog.fromJson(call("catalog.get"))
    suspend fun openSession(id: String): SessionView = SessionView.fromOpen(call("sessions.open") { put("sessionId", id) }, id)
    suspend fun closeSession(id: String) = accepted("sessions.close") { put("sessionId", id) }
    suspend fun history(id: String, beforeIndex: Int?): JsonElement = call("sessions.history") { put("sessionId", id); beforeIndex?.let { put("beforeIndex", it) } }
    suspend fun createSession(projectId: String, providerId: String, modelId: String, reasoning: Boolean = false, thinking: ThinkingLevel = ThinkingLevel.MEDIUM): CreatedSession {
        return receipt("sessions.create", { put("projectId", projectId); put("providerId", providerId); put("modelId", modelId); put("reasoningEnabled", reasoning); put("thinkingLevel", thinking.wire) }) { value ->
            val o = value.jsonObject
            if (!o.boolean("accepted")) throw RpcException("COMMAND_REJECTED", "Desktop did not accept command")
            CreatedSession(o.string("sessionId"), o.string("projectId"), o.string("providerId"), o.string("modelId"))
        }
    }
    suspend fun uploadImages(images: List<ImageUpload>): List<ImageReference> {
        require(images.size <= 10 && images.sumOf { it.data.size.toLong() } <= 20 * 1024 * 1024)
        if (images.isEmpty()) return emptyList()
        val session = connection.streamSession()
        return images.map { image ->
            require(image.data.isNotEmpty() && image.mimeType in setOf("image/png", "image/jpeg", "image/webp", "image/gif"))
            val stream = streamIds.getAndIncrement(); check(stream > 0)
            connection.sendBytes(stream, image.data, expectedSession = session)
            ImageReference(stream, image.mimeType).also { it.sessionToken = session }
        }
    }
    private fun JsonObjectBuilder.promptParams(id: String, text: String, images: List<ImageReference>) {
        require(text.isNotBlank() || images.isNotEmpty())
        put("sessionId", id); put("text", text)
        if (images.isNotEmpty()) put("images", buildJsonArray { images.forEach { image -> add(buildJsonObject { put("streamId", image.streamId); put("mimeType", image.mimeType) }) } })
    }
    private fun imageSession(images: List<ImageReference>): String? {
        if (images.isEmpty()) return null
        val sessions = images.map { it.sessionToken ?: connection.streamSession() }.distinct()
        if (sessions.size != 1) throw RequestNotSentException("Attachment session changed; upload again before sending")
        return sessions.single()
    }
    suspend fun prompt(id: String, text: String, images: List<ImageReference> = emptyList()) = accepted("sessions.prompt", imageSession(images)) { promptParams(id, text, images) }
    suspend fun steer(id: String, text: String, images: List<ImageReference> = emptyList()) = accepted("sessions.steer", imageSession(images)) { promptParams(id, text, images) }
    suspend fun abort(id: String) = accepted("sessions.abort") { put("sessionId", id) }
    suspend fun setConfig(id: String, providerId: String? = null, modelId: String? = null, reasoning: Boolean? = null, thinking: ThinkingLevel? = null) = accepted("sessions.setConfig") {
        require((providerId == null) == (modelId == null)); require(providerId != null || reasoning != null || thinking != null)
        put("sessionId", id); providerId?.let { put("providerId", it); put("modelId", modelId) }; reasoning?.let { put("reasoningEnabled", it) }; thinking?.let { put("thinkingLevel", it.wire) }
    }
    suspend fun respondApproval(id: String, requestId: String, decision: ApprovalDecision) = accepted("approvals.respond") { put("sessionId", id); put("requestId", requestId); put("decision", decision.wire) }
    suspend fun respondAsk(id: String, requestId: String, answer: String) = accepted("asks.respond") { put("sessionId", id); put("requestId", requestId); put("answer", answer) }
    suspend fun enqueue(id: String, text: String, images: List<ImageReference> = emptyList()) = accepted("queue.enqueue", imageSession(images)) { promptParams(id, text, images) }
    suspend fun updateQueue(id: String, messageId: String, text: String) = accepted("queue.update") { put("sessionId", id); put("messageId", messageId); put("text", text) }
    suspend fun removeQueue(id: String, messageId: String) = queueAction("queue.remove", id, messageId)
    suspend fun sendQueueNow(id: String, messageId: String) = queueAction("queue.sendNow", id, messageId)
    suspend fun interruptSend(id: String, messageId: String) = queueAction("queue.interruptSend", id, messageId)
    private suspend fun queueAction(method: String, id: String, messageId: String) = accepted(method) { put("sessionId", id); put("messageId", messageId) }
    suspend fun setGoal(id: String, text: String) = accepted("goal.set") { put("sessionId", id); put("text", text) }
    suspend fun pauseGoal(id: String) = sessionAction("goal.pause", id)
    suspend fun resumeGoal(id: String) = sessionAction("goal.resume", id)
    suspend fun clearGoal(id: String) = sessionAction("goal.clear", id)
    suspend fun retry(id: String) = sessionAction("sessions.retry", id)
    suspend fun compact(id: String, instructions: String? = null) = accepted("sessions.compact") { put("sessionId", id); instructions?.let { put("instructions", it) } }
    suspend fun rewind(id: String, userIndexFromEnd: Int, restoreFiles: Boolean = false) = accepted("sessions.rewind") { require(userIndexFromEnd >= 0); put("sessionId", id); put("userIndexFromEnd", userIndexFromEnd); put("restoreFiles", restoreFiles) }
    suspend fun stopTask(id: String, taskId: String) = accepted("tasks.stop") { put("sessionId", id); put("taskId", taskId) }
    suspend fun stopSubagent(id: String, agentId: String) = accepted("subagents.stop") { put("sessionId", id); put("agentId", agentId) }
    private suspend fun sessionAction(method: String, id: String) = accepted(method) { put("sessionId", id) }
    suspend fun files(id: String): JsonArray = call("files.list") { put("sessionId", id) }.jsonObject.getValue("files").jsonArray
    suspend fun readFile(id: String, fileId: String, offset: Long = 0): BinaryResult = binary(call("files.read") { put("sessionId", id); put("fileId", fileId); put("offset", offset) }.jsonObject)
    suspend fun uploadFile(id: String, file: FileUpload): UploadedFile {
        require(file.data.isNotEmpty() && file.data.size <= 20 * 1024 * 1024) { "文件大小需在 1B 到 20 MiB 之间" }
        val cleanName = file.name.trim()
        require(cleanName.isNotEmpty() && cleanName.length <= 200 && !cleanName.contains('/') && !cleanName.contains('\\') && cleanName != "." && cleanName != "..") { "非法文件名" }
        val stream = streamIds.getAndIncrement(); check(stream > 0)
        val session = connection.streamSession()
        connection.sendBytes(stream, file.data, expectedSession = session)
        return receipt("files.upload", { put("sessionId", id); put("name", cleanName); put("streamId", stream) }, session) { value ->
            val o = value.jsonObject
            UploadedFile(o.string("rel"), o.string("name"), o.long("size"))
        }
    }
    suspend fun image(id: String, rel: String? = null, toolCallId: String? = null): BinaryResult {
        require((rel == null) != (toolCallId == null))
        return binary(call("images.get") { put("sessionId", id); rel?.let { put("rel", it) }; toolCallId?.let { put("toolCallId", it) } }.jsonObject)
    }
    private suspend fun binary(metadata: JsonObject): BinaryResult {
        val id = metadata.long("streamId").toInt(); val size = metadata.long("size"); require(id > 0 && size <= Channel.MAX_MESSAGE)
        val stream = synchronized(streams) { streams.getOrPut(id) { Stream() } }
        return try { val bytes = withTimeout(60_000) { stream.done.await() }; require(bytes.size.toLong() == size); BinaryResult(bytes, metadata) }
        finally { synchronized(streams) { streams.remove(id)?.let { streamBytes -= it.output.size() } } }
    }
    fun close() { scope.cancel(); connection.close() }
}
