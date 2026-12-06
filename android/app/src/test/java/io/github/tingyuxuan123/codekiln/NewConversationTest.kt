package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.*
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NewConversationTest {
    private val target = NewConversationTarget("a", "project", "provider", "model", true, ThinkingLevel.MEDIUM)
    private class Host : NewConversationHost {
        var creates = 0; var uploads = 0; var imageUploads = 0; var prompts = 0
        var promptError: Exception? = null
        var createError: Exception? = null
        var uploadError: Exception? = null
        var imageError: Exception? = null
        var createGate: CompletableDeferred<Unit>? = null
        val sessionIds = mutableListOf<String>()
        override suspend fun create(target: NewConversationTarget): CreatedSession { creates++; createError?.let { throw it }; createGate?.await(); return CreatedSession("created", target.projectId, target.providerId, target.modelId) }
        override suspend fun upload(sessionId: String, file: FileUpload): UploadedFile {
            uploads++; uploadError?.let { throw it }; return UploadedFile("uploads/${file.name}", file.name, file.data.size.toLong())
        }
        override suspend fun images(images: List<ImageUpload>): List<ImageReference> { imageUploads++; imageError?.let { throw it }; return listOf(ImageReference(imageUploads, "image/png")) }
        override suspend fun prompt(sessionId: String, text: String, images: List<ImageReference>): Accepted {
            prompts++; sessionIds.add(sessionId); promptError?.let { throw it }; return Accepted(true)
        }
    }
    @Test fun rejectionRetainsSessionDraftAndKnownFilesAndReuploadsImages() = runTest {
        val host = Host().apply { promptError = RpcException("COMMAND_REJECTED", "not ready") }
        val flow = NewConversations(backgroundScope) { host }
        val draft = NewConversationDraft(target, "hello", listOf(ImageUpload(byteArrayOf(1), "image/png")), listOf(FileUpload(byteArrayOf(2), "a.txt")))
        flow.edit("a", draft); flow.submit("a"); runCurrent()
        assertEquals(NewConversationPhase.REJECTED, flow.state.value.getValue("a").phase)
        assertEquals("created", flow.state.value.getValue("a").sessionId)
        assertEquals("hello", flow.state.value.getValue("a").draft.text)
        host.promptError = null; flow.submit("a"); runCurrent()
        assertEquals(1, host.creates); assertEquals(1, host.uploads); assertEquals(2, host.imageUploads)
        assertEquals(listOf("created", "created"), host.sessionIds)
        assertEquals(NewConversationPhase.ACCEPTED, flow.state.value.getValue("a").phase)
        assertEquals("", flow.state.value.getValue("a").draft.text)
    }
    @Test fun duplicateTapsBlockedPerHostButOtherHostCanSend() = runTest {
        val a = Host().apply { createGate = CompletableDeferred() }; val b = Host()
        val flow = NewConversations(backgroundScope) { if (it == "a") a else b }
        flow.edit("a", NewConversationDraft(target, "a")); flow.submit("a"); flow.submit("a")
        flow.edit("b", NewConversationDraft(target.copy(hostId = "b"), "b")); flow.submit("b"); runCurrent()
        assertEquals(1, a.creates); assertEquals(1, b.prompts)
        assertEquals(NewConversationPhase.CREATING, flow.state.value.getValue("a").phase)
    }
    @Test fun uncertainUploadNeverResendsAndLateReceiptContinuesWithoutDuplicate() = runTest {
        val receipt = CompletableDeferred<Any>()
        val host = Host().apply { uploadError = OutcomeUnknownException("timeout", { withContext(NonCancellable) { receipt.await() } }) }
        val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "hi", files = listOf(FileUpload(byteArrayOf(1), "a.txt"))))
        flow.submit("a"); runCurrent(); flow.submit("a"); runCurrent()
        assertEquals(NewConversationPhase.UNKNOWN, flow.state.value.getValue("a").phase)
        assertEquals(1, host.uploads); assertEquals(0, host.prompts)
        receipt.complete(UploadedFile("uploads/a.txt", "a.txt", 1)); runCurrent()
        assertEquals(1, host.uploads); assertEquals(1, host.prompts)
        assertEquals(NewConversationPhase.ACCEPTED, flow.state.value.getValue("a").phase)
    }
    @Test fun internalAndUnknownAreStickyButNotSentIsRetryable() = runTest {
        for (error in listOf(RpcException("OUTCOME_UNKNOWN", "unknown"), RpcException("INTERNAL", "unknown"), OutcomeUnknownException("lost"))) {
            val host = Host().apply { promptError = error }; val flow = NewConversations(backgroundScope) { host }
            flow.edit("a", NewConversationDraft(target, "keep")); flow.submit("a"); runCurrent(); flow.submit("a"); runCurrent()
            assertEquals(NewConversationPhase.UNKNOWN, flow.state.value.getValue("a").phase)
            assertEquals(1, host.prompts); assertEquals("keep", flow.state.value.getValue("a").draft.text)
        }
        val host = Host().apply { promptError = RequestNotSentException() }; val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "keep")); flow.submit("a"); runCurrent()
        assertEquals(NewConversationPhase.REJECTED, flow.state.value.getValue("a").phase)
    }
    @Test fun cancellationIsNotAnOrdinaryRejection() = runTest {
        val job = SupervisorJob(); val owner = CoroutineScope(job + StandardTestDispatcher(testScheduler))
        val host = Host().apply { createGate = CompletableDeferred() }; val flow = NewConversations(owner) { host }
        flow.edit("a", NewConversationDraft(target, "keep")); flow.submit("a"); runCurrent(); job.cancel(); runCurrent()
        assertNotEquals(NewConversationPhase.REJECTED, flow.state.value.getValue("a").phase)
        assertEquals("keep", flow.state.value.getValue("a").draft.text)
    }
    @Test fun onlyDefinitePrecreateFailureCanUnlockSettings() = runTest {
        val host = Host().apply { createError = RpcException("COMMAND_REJECTED", "Model not enabled") }
        val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "keep")); flow.submit("a"); runCurrent()
        flow.editRejected("a")
        flow.edit("a", NewConversationDraft(target.copy(modelId = "other"), "keep"))
        assertEquals("other", flow.state.value.getValue("a").draft.target.modelId)
        host.createError = null; host.promptError = RpcException("COMMAND_REJECTED", "wait")
        flow.submit("a"); runCurrent(); flow.editRejected("a")
        flow.edit("a", NewConversationDraft(target, "changed"))
        assertEquals(NewConversationPhase.REJECTED, flow.state.value.getValue("a").phase)
        assertEquals("keep", flow.state.value.getValue("a").draft.text)
        assertEquals("created", flow.state.value.getValue("a").sessionId)
    }
    @Test fun oldPageOrHostAckCannotStealFocusEvenAfterReturning() {
        val focus = NewConversationFocus()
        focus.enter(); focus.host("a"); val a = focus.token
        assertTrue(focus.accepts(a, "a"))
        focus.host("b"); focus.host("a")
        assertFalse(focus.accepts(a, "a"))
        val again = focus.token; focus.leave(); focus.enter(); focus.host("a")
        assertFalse(focus.accepts(again, "a"))
        val latest = focus.token; focus.leave()
        assertFalse(focus.accepts(latest, "a"))
    }
    @Test fun acceptedOutcomeDoesNotDependOnOpenOrRefreshAndTargetCannotMutate() = runTest {
        val host = Host().apply { createGate = CompletableDeferred() }; val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "original")); flow.submit("a") { error("snapshot unavailable") }; runCurrent()
        flow.edit("a", NewConversationDraft(target.copy(projectId = "other"), "changed"))
        assertEquals(target, flow.state.value.getValue("a").draft.target)
        assertEquals("original", flow.state.value.getValue("a").draft.text)
        host.createGate!!.complete(Unit); runCurrent()
        assertEquals(NewConversationPhase.ACCEPTED, flow.state.value.getValue("a").phase)
        assertEquals("", flow.state.value.getValue("a").draft.text)
    }
    @Test fun confirmedDifferentAttemptCancelsContinuationAndKeepsOldDraftWithoutResending() = runTest {
        val receipt = CompletableDeferred<Any>()
        val host = Host().apply { uploadError = OutcomeUnknownException("timeout", { withContext(NonCancellable) { receipt.await() } }) }
        val flow = NewConversations(backgroundScope) { host }
        val draft = NewConversationDraft(target, "original", files = listOf(FileUpload(byteArrayOf(1), "kept.txt")))
        flow.edit("a", draft); flow.submit("a"); runCurrent()
        flow.startDifferent("a"); runCurrent()
        val old = flow.archives.value.getValue("a").single()
        assertEquals("original", old.draft.text); assertEquals("kept.txt", old.draft.files.single().name)
        assertEquals("created", old.sessionId); assertEquals(NewConversationPhase.UNKNOWN, old.phase)
        assertEquals("", flow.state.value.getValue("a").draft.text)
        receipt.complete(UploadedFile("uploads/kept.txt", "kept.txt", 1)); runCurrent()
        assertEquals(0, host.prompts); assertEquals(1, host.creates)
        assertEquals(NewConversationPhase.STOPPED, flow.archives.value.getValue("a").single().phase)
        flow.forget("a")
        assertFalse(flow.state.value.containsKey("a")); assertFalse(flow.archives.value.containsKey("a"))
    }
    @Test fun byteOnlyFailureCanRetryWithFreshImageStreams() = runTest {
        val host = Host().apply { imageError = RequestNotSentException() }; val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "hi", images = listOf(ImageUpload(byteArrayOf(1), "image/png"))))
        flow.submit("a"); runCurrent()
        assertEquals(NewConversationPhase.REJECTED, flow.state.value.getValue("a").phase)
        host.imageError = null; flow.submit("a"); runCurrent()
        assertEquals(1, host.creates); assertEquals(2, host.imageUploads); assertEquals(1, host.prompts)
    }
    @Test fun archivedPromptReceiptCanConfirmAcceptanceWithoutSendingAnythingElse() = runTest {
        val receipt = CompletableDeferred<Any>()
        val host = Host().apply { promptError = OutcomeUnknownException("timeout", { receipt.await() }) }
        val flow = NewConversations(backgroundScope) { host }
        flow.edit("a", NewConversationDraft(target, "original")); flow.submit("a"); runCurrent()
        flow.startDifferent("a"); runCurrent(); receipt.complete(Accepted(true)); runCurrent()
        assertEquals(NewConversationPhase.ACCEPTED, flow.archives.value.getValue("a").single().phase)
        assertEquals("original", flow.archives.value.getValue("a").single().draft.text)
        assertEquals(NewConversationPhase.DRAFT, flow.state.value.getValue("a").phase)
        assertEquals(1, host.prompts); assertEquals(1, host.creates)
    }
    @Test fun archiveLimitDoesNotSilentlyDiscardAndUserCanExplicitlyRemoveRecord() = runTest {
        val host = Host().apply { promptError = RpcException("COMMAND_REJECTED", "wait") }
        val flow = NewConversations(backgroundScope, archiveByteLimit = 2, archiveCountLimit = 1) { host }
        val draft = NewConversationDraft(target, "keep", files = listOf(FileUpload(byteArrayOf(1, 2), "a.txt")))
        flow.edit("a", draft); flow.submit("a"); runCurrent(); assertTrue(flow.startDifferent("a"))
        val old = flow.archives.value.getValue("a").single()
        flow.edit("a", draft); flow.submit("a"); runCurrent()
        assertFalse(flow.startDifferent("a"))
        assertEquals("keep", flow.state.value.getValue("a").draft.text)
        assertEquals(old.token, flow.archives.value.getValue("a").single().token)
        flow.removeArchive("a", old.token)
        assertTrue(flow.startDifferent("a"))
    }
}
