package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.takeWhile
import kotlinx.serialization.json.*
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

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
    @Test fun lostWelcomeAfterPairingRedialsUsingSavedAddress() = runBlocking {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { listener ->
            val (first, host) = link()
            val address = "127.0.0.1:${listener.localPort}"
            val connection = SessionConnection(credential().copy(addresses = listOf(address)), "phone", "model", first)
            try {
                connection.start()
                assertEquals("hello", withTimeout(3000) { host.json.receive() }.jsonObject.string("type"))
                host.close()
                listener.soTimeout = 3500
                withContext(Dispatchers.IO) { listener.accept().use { assertTrue(it.isConnected) } }
            } finally { connection.close(); host.close() }
        }
    }
    @Test fun silentEstablishedLinkGoesOfflineEvenIfTcpNeverCloses() = runBlocking {
        val (first, host) = link()
        val connection = SessionConnection(credential(), "phone", "model")
        try {
            launch { welcome(host, "first") }
            connection.install(first, idleTimeoutMs = 300)
            assertEquals("online", connection.state.value.status)
            withTimeout(3000) {
                connection.state.first { it.status == "offline" }
                host.closed.await()
            }
        } finally { connection.close(); host.close() }
    }
    @Test fun reconnectNowWakesOfflineBackoff() = runBlocking {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { listener ->
            val address = "127.0.0.1:${listener.localPort}"
            val connection = SessionConnection(credential().copy(addresses = listOf(address)), "phone", "model")
            try {
                connection.start()
                listener.soTimeout = 3500
                // Refuse three attempts so the next scheduled retry is two seconds away.
                repeat(3) { withContext(Dispatchers.IO) { listener.accept().close() } }
                withTimeout(2000) { connection.state.first { it.status == "offline" && it.error != null } }
                connection.reconnectNow()
                listener.soTimeout = 1000
                withContext(Dispatchers.IO) { listener.accept().use { assertTrue(it.isConnected) } }
            } finally { connection.close() }
        }
    }
    @Test fun welcomeAndItsImmediateResyncNotifyOnceButLaterResyncStillWorks() = runBlocking {
        val connection = SessionConnection(credential(), "phone", "model")
        val (first, oldHost) = link(); val (second, newHost) = link()
        try {
            launch { welcome(oldHost, "first") }
            connection.install(first)
            val events = mutableListOf<String>()
            val observer = launch(start = CoroutineStart.UNDISPATCHED) {
                connection.events.takeWhile { it["event"] != JsonPrimitive("end") }.collect { events += it.string("type") }
            }
            launch {
                welcome(newHost, "second")
                newHost.sendJson(envelope("resync"))
                newHost.sendJson(envelope("evt") { put("event", "middle"); put("data", JsonNull) })
                newHost.sendJson(envelope("resync"))
                newHost.sendJson(envelope("evt") { put("event", "end"); put("data", JsonNull) })
            }
            connection.install(second)
            withTimeout(3000) { observer.join() }
            assertEquals(listOf("resync", "evt", "resync"), events)
        } finally { connection.close(); oldHost.close(); newHost.close() }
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
