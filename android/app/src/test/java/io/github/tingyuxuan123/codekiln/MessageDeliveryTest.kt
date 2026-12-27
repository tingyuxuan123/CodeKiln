package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class MessageDeliveryTest {
    private val owner = Selection("host", "s1")
    private val other = Selection("other", "s1")
    private val state = MutableStateFlow(RemoteUiState(selection = owner))
    private val receipt = CompletableDeferred<Any>()
    private var sends = 0
    private var cleared = 0

    private suspend fun deliver(target: Selection = owner, action: suspend () -> Accepted) {
        state.deliverMessage(target, "已接收", emptyList(), { error("Unexpected upload") }, {
            sends++
            action()
        }, { cleared++ })
    }

    @Test fun waitsForOnlyTheOriginalAckAndDoesNotBlockOtherHostsOrClearTheirDraft() = runTest {
        val pending = launch { deliver { throw OutcomeUnknownException("timeout") { receipt.await() } } }
        runCurrent()
        assertEquals(DeliveryPhase.WAITING, state.value.deliveries[owner])
        assertFalse(state.value.busy)
        deliver { error("Duplicate submission") }
        assertEquals(1, sends); assertEquals(0, cleared)
        state.value = state.value.copy(selection = other)
        deliver(other) { Accepted(true) }
        assertEquals(2, sends); assertEquals(1, cleared)
        state.value = state.value.copy(notice = "other session")
        receipt.complete(Accepted(true)); pending.join()
        assertEquals(2, sends); assertEquals(2, cleared)
        assertEquals("other session", state.value.notice)
        assertTrue(state.value.deliveries.isEmpty())
    }

    @Test fun lostSessionOrUnconfirmedRpcRequiresAcknowledgementBeforeRetry() = runTest {
        for (failure in listOf(OutcomeUnknownException("expired"), RpcException("OUTCOME_UNKNOWN", "unknown"), RpcException("INTERNAL", "unknown"))) {
            val before = sends
            deliver { throw failure }
            deliver { Accepted(true) }
            assertEquals(before + 1, sends); assertEquals(0, cleared)
            assertEquals(DeliveryPhase.UNKNOWN, state.value.deliveries[owner])
            state.acknowledgeUnknown(other)
            assertEquals(DeliveryPhase.UNKNOWN, state.value.deliveries[owner])
            state.acknowledgeUnknown(owner)
            assertTrue(state.value.deliveries.isEmpty())
        }
    }

    @Test fun lateRejectionPreservesDraftAndPermitsExplicitRetry() = runTest {
        val pending = launch { deliver { throw OutcomeUnknownException("timeout") { receipt.await() } } }
        runCurrent(); state.acknowledgeUnknown(owner)
        assertEquals(DeliveryPhase.WAITING, state.value.deliveries[owner])
        receipt.completeExceptionally(RpcException("COMMAND_REJECTED", "Desktop did not accept command"))
        pending.join()
        assertTrue(state.value.deliveries.isEmpty()); assertNotNull(state.value.error); assertEquals(0, cleared)
        deliver { Accepted(true) }
        assertEquals(2, sends); assertEquals(1, cleared)
    }

    @Test fun lateUploadReceiptCannotBeMistakenForAcceptanceOfTheMessage() = runTest {
        var uploads = 0
        val uploaded = UploadedFile("uploads/file.txt", "file.txt", 1)
        val job = launch {
            state.deliverMessage(owner, "已接收", listOf(FileUpload(byteArrayOf(1), "file.txt")), {
                uploads++; throw OutcomeUnknownException("timeout") { receipt.await() }
            }, { files ->
                assertEquals(listOf(uploaded), files); sends++; throw RequestNotSentException()
            }, { cleared++ })
        }
        runCurrent(); assertEquals(0, sends); assertEquals(0, cleared)
        receipt.complete(uploaded); job.join()
        assertEquals(1, uploads); assertEquals(1, sends); assertEquals(0, cleared)
        assertTrue(state.value.deliveries.isEmpty()); assertTrue(state.value.error.orEmpty().contains("未发送"))
    }
}
