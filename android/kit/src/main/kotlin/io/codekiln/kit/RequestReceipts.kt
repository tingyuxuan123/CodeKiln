package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** No consuming RPC was sent. Orphaned/partial byte streams cannot write workspace files. */
class RequestNotSentException(message: String = "Desktop is offline; request was not sent") : Exception(message)

/** A timeout is not a rejection. The continuation only observes the ORIGINAL request receipt. */
class OutcomeUnknownException(
    message: String,
    val continuation: (suspend () -> Any)? = null,
) : Exception(message)

/** Kept below the host's ten-minute dedupe window. Never replay into a fresh DeviceSession. */
internal class RequestReceipts(
    private val scope: CoroutineScope,
    private val waitMillis: Long = 60_000,
    private val retentionMillis: Long = 240_000,
    private val nowMillis: () -> Long = System::currentTimeMillis,
) {
    private data class Entry(val request: JsonObject, val result: CompletableDeferred<JsonElement>, val expiresAt: Long, var expiry: Job? = null)
    private val pending = ConcurrentHashMap<String, Entry>()

    suspend fun request(method: String, params: JsonElement, send: suspend (JsonObject) -> Unit): JsonElement {
        check(pending.size < 128) { "Too many pending requests" }
        val id = UUID.randomUUID().toString()
        val request = Protocol.parse(envelope("req") { put("id", id); put("method", method); put("params", params) })
        val entry = Entry(request, CompletableDeferred(), nowMillis() + retentionMillis)
        pending[id] = entry
        entry.expiry = scope.launch {
            delay(retentionMillis)
            if (pending.remove(id, entry)) entry.result.completeExceptionally(OutcomeUnknownException("Original request receipt expired"))
        }
        try {
            // Enqueueing can itself block. This timeout belongs to this request, not its parent.
            return withTimeoutOrNull(waitMillis) { send(request); entry.result.await() }
                ?: throw OutcomeUnknownException("Timed out awaiting desktop receipt", { entry.result.await() })
        } catch (e: CancellationException) {
            // A caller leaving does not erase the wire identity. Retention still bounds replay.
            throw e
        } catch (e: RequestNotSentException) {
            complete(id, null, e)
            throw e
        } catch (e: RpcException) {
            throw e
        } catch (e: OutcomeUnknownException) {
            throw e
        } catch (e: Exception) {
            throw OutcomeUnknownException(e.message ?: "Connection lost awaiting receipt", { entry.result.await() })
        }
    }

    fun replay(): List<JsonObject> {
        // Android may resume the network coroutine before a delayed expiry job after a long sleep.
        pending.forEach { (id, entry) ->
            if (nowMillis() >= entry.expiresAt) complete(id, null, OutcomeUnknownException("Original request receipt expired"))
        }
        return pending.values.map { it.request }
    }
    fun complete(id: String, result: JsonElement?, error: Exception?) {
        pending.remove(id)?.let { entry ->
            entry.expiry?.cancel()
            if (error != null) entry.result.completeExceptionally(error) else entry.result.complete(requireNotNull(result))
        }
    }
    fun sessionLost() {
        pending.keys.toList().forEach { complete(it, null, OutcomeUnknownException("Session expired; command outcome unknown")) }
    }
}
