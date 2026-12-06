package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collect
import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class SessionResyncTest {
    private fun link(): Pair<AuthenticatedChannel, Channel> {
        val (a, b) = MemoryTransport.pair(); val key = ByteArray(32) { 3 }
        return AuthenticatedChannel(Channel(a, CipherState(key), CipherState(key)), "direct", "host") to Channel(b, CipherState(key), CipherState(key))
    }
    private fun credential() = HostCredential("host", "host", ByteArray(32), ByteArray(32), emptyList(), null)
    private suspend fun welcome(channel: Channel, token: String) {
        channel.json.receive()
        channel.sendJson(envelope("welcome") { put("version", 1); put("features", JsonArray(emptyList())); put("token", token); put("resumed", false) })
    }
    @Test fun resyncCatalogRegistersOnlyAfterNewLogicalSessionIsInstalled() = runBlocking {
        val connection = SessionConnection(credential(), "phone", "model")
        val (first, oldHost) = link(); val (second, newHost) = link()
        val firstWelcome = launch { welcome(oldHost, "first"); oldHost.json.receive() }
        var collector: Job? = null
        try {
            connection.install(first); firstWelcome.join()
            val refreshed = CompletableDeferred<JsonElement>()
            collector = launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
                connection.events.collect { if (it.string("type") == "resync") refreshed.complete(connection.request("catalog.get")) }
            }
            val nextHost = launch {
                welcome(newHost, "second")
                while (true) {
                    val request = newHost.json.receive().jsonObject
                    if (request.string("type") == "req") {
                        newHost.sendJson(envelope("res") { put("id", request.string("id")); put("ok", true); put("result", buildJsonObject { put("fresh", true) }) })
                        break
                    }
                }
            }
            connection.install(second)
            assertEquals(true, withTimeout(3000) { refreshed.await() }.jsonObject.boolean("fresh"))
            nextHost.join()
        } finally { collector?.cancel(); coroutineContext.cancelChildren(); connection.close(); oldHost.close(); newHost.close() }
    }
    @Test fun offlineRequestIsDefinitelyNotSentInsteadOfWaitingForTimeout() = runBlocking<Unit> {
        val connection = SessionConnection(credential(), "phone", "model")
        try {
            assertFailsWith<RequestNotSentException> { withTimeout(100) { connection.request("sessions.create") } }
            assertFailsWith<RequestNotSentException> { withTimeout(100) { connection.sendBytes(1, byteArrayOf(1)) } }
        } finally { connection.close() }
    }
}
