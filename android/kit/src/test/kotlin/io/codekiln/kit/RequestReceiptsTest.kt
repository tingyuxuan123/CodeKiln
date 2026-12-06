package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

@OptIn(ExperimentalCoroutinesApi::class)
class RequestReceiptsTest {
    @Test fun timeoutRetainsExactEnvelopeAndLateReceipt() = runTest {
        val requests = RequestReceipts(backgroundScope, 20, 200)
        var sent: JsonObject? = null
        val call = async { assertFailsWith<OutcomeUnknownException> { requests.request("sessions.prompt", buildJsonObject { put("text", "hi") }) { sent = it } } }
        advanceTimeBy(21); runCurrent()
        val unknown = call.await()
        assertEquals(listOf(sent), requests.replay())
        val response = buildJsonObject { put("accepted", true) }
        requests.complete(sent!!.string("id"), response, null)
        assertEquals(response, unknown.continuation!!.invoke())
        assertTrue(requests.replay().isEmpty())
    }
    @Test fun expiredSessionNeverReplaysAndCannotResolveByGuessing() = runTest {
        val requests = RequestReceipts(backgroundScope, 20, 200)
        val call = async { assertFailsWith<OutcomeUnknownException> { requests.request("sessions.create", JsonObject(emptyMap())) {} } }
        advanceTimeBy(21); runCurrent()
        val unknown = call.await(); requests.sessionLost()
        assertTrue(requests.replay().isEmpty())
        assertFailsWith<OutcomeUnknownException> { unknown.continuation!!.invoke() }
    }
    @Test fun retentionIsBoundedAndParentCancellationPropagates() = runTest {
        val requests = RequestReceipts(backgroundScope, 20, 200)
        val call = async { requests.request("sessions.prompt", JsonObject(emptyMap())) {} }
        runCurrent(); call.cancel(); assertFailsWith<CancellationException> { call.await() }
        assertEquals(1, requests.replay().size)
        advanceTimeBy(201); runCurrent(); assertTrue(requests.replay().isEmpty())
    }
    @Test fun suspendedAppCannotReplayAfterHostCacheWindowAndNotSentDoesNotLinger() = runTest {
        var wall = 0L
        val requests = RequestReceipts(backgroundScope, 20, 200, { wall })
        val call = async { assertFailsWith<OutcomeUnknownException> { requests.request("sessions.create", JsonObject(emptyMap())) {} } }
        advanceTimeBy(21); runCurrent(); call.await()
        wall = 201 // Simulate resume before the expiration coroutine has had a chance to run.
        assertTrue(requests.replay().isEmpty())
        assertFailsWith<RequestNotSentException> { requests.request("sessions.create", JsonObject(emptyMap())) { throw RequestNotSentException() } }
        assertTrue(requests.replay().isEmpty())
    }
}
