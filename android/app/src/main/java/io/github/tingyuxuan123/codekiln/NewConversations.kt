package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.*
import io.github.tingyuxuan123.codekiln.ui.conversation.composePromptWithFiles
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import java.util.UUID

data class NewConversationTarget(val hostId: String, val projectId: String, val providerId: String, val modelId: String, val reasoning: Boolean, val thinking: ThinkingLevel)
data class NewConversationDraft(
    val target: NewConversationTarget,
    val text: String = "",
    val images: List<ImageUpload> = emptyList(),
    val files: List<FileUpload> = emptyList(),
)
enum class NewConversationPhase { DRAFT, CREATING, UPLOADING, SENDING, REJECTED, UNKNOWN, ACCEPTED, STOPPED }
data class NewConversationState(
    val draft: NewConversationDraft,
    val phase: NewConversationPhase = NewConversationPhase.DRAFT,
    val token: String = UUID.randomUUID().toString(),
    val sessionId: String? = null,
    val error: String? = null,
) {
    val running get() = phase in setOf(NewConversationPhase.CREATING, NewConversationPhase.UPLOADING, NewConversationPhase.SENDING)
    val locked get() = phase != NewConversationPhase.DRAFT
}

interface NewConversationHost {
    suspend fun create(target: NewConversationTarget): CreatedSession
    suspend fun upload(sessionId: String, file: FileUpload): UploadedFile
    suspend fun images(images: List<ImageUpload>): List<ImageReference>
    suspend fun prompt(sessionId: String, text: String, images: List<ImageReference>): Accepted
}

/** App-lifetime, per-host transaction. No disk drafts and no guessed acceptance from catalog/history. */
class NewConversations(
    private val scope: CoroutineScope,
    private val archiveByteLimit: Long = 128L * 1024 * 1024,
    private val archiveCountLimit: Int = 8,
    private val host: (String) -> NewConversationHost,
) {
    private val _state = MutableStateFlow<Map<String, NewConversationState>>(emptyMap())
    val state = _state.asStateFlow()
    private val _archives = MutableStateFlow<Map<String, List<NewConversationState>>>(emptyMap())
    val archives = _archives.asStateFlow()
    private val uploads = mutableMapOf<String, MutableList<UploadedFile>>() // keyed by immutable operation token
    private val jobs = mutableMapOf<String, Job>()
    private data class PendingReceipt(val phase: NewConversationPhase, val observe: suspend () -> Any)
    private val receipts = mutableMapOf<String, PendingReceipt>()
    private val archiveJobs = mutableMapOf<String, Job>()

    fun edit(hostId: String, draft: NewConversationDraft) {
        require(draft.target.hostId == hostId)
        val previous = _state.value[hostId]
        if (previous?.locked == true) return
        _state.update { it + (hostId to (previous?.copy(draft = draft) ?: NewConversationState(draft))) }
    }

    /** Settings can change only after proof that create failed before publication. */
    fun editRejected(hostId: String) {
        val previous = _state.value[hostId] ?: return
        if (previous.phase != NewConversationPhase.REJECTED || previous.sessionId != null) return
        _state.update { it + (hostId to previous.copy(phase = NewConversationPhase.DRAFT, error = null)) }
    }

    fun finishAccepted(hostId: String, token: String) {
        val current = _state.value[hostId] ?: return
        if (current.token != token || current.phase != NewConversationPhase.ACCEPTED) return
        uploads.remove(token)
        _state.update { it - hostId }
    }

    /** Explicitly confirmed in UI. No old text/attachments are silently submitted as a new command. */
    fun startDifferent(hostId: String): Boolean {
        val previous = _state.value[hostId] ?: return false
        if (previous.phase !in setOf(NewConversationPhase.UNKNOWN, NewConversationPhase.REJECTED, NewConversationPhase.ACCEPTED)) return false
        val kept = _archives.value.values.flatten()
        fun NewConversationState.bytes() = draft.images.sumOf { it.data.size.toLong() } + draft.files.sumOf { it.data.size.toLong() }
        if (kept.size >= archiveCountLimit || kept.sumOf { it.bytes() } + previous.bytes() > archiveByteLimit) return false
        val receipt = receipts.remove(previous.token)
        // Cancellation stops the application continuation, not an already-published host operation.
        jobs.remove(hostId)?.cancel()
        _archives.update { it + (hostId to (it[hostId].orEmpty() + previous)) }
        uploads.remove(previous.token)
        _state.update { it + (hostId to NewConversationState(NewConversationDraft(previous.draft.target))) }
        if (receipt != null) archiveJobs[previous.token] = scope.launch {
            try {
                val result = receipt.observe() // Read-only: never run subsequent upload/prompt stages.
                updateArchive(hostId, previous.token) { old ->
                    when (result) {
                        is CreatedSession -> old.copy(sessionId = result.sessionId, phase = NewConversationPhase.STOPPED, error = null)
                        is UploadedFile -> old.copy(phase = NewConversationPhase.STOPPED, error = null)
                        is Accepted -> old.copy(phase = NewConversationPhase.ACCEPTED, error = null)
                        else -> old
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { updateArchive(hostId, previous.token) { it.copy(phase = if (definite(e)) NewConversationPhase.REJECTED else NewConversationPhase.UNKNOWN, error = e.message) } }
            finally { archiveJobs.remove(previous.token) }
        }
        return true
    }

    fun removeArchive(hostId: String, token: String) {
        if (_archives.value[hostId].orEmpty().none { it.token == token }) return
        archiveJobs.remove(token)?.cancel()
        _archives.update { states ->
            val remaining = states[hostId].orEmpty().filterNot { it.token == token }
            if (remaining.isEmpty()) states - hostId else states + (hostId to remaining)
        }
    }

    /** Confirmed Forget is intentionally destructive; ordinary navigation never calls this. */
    fun forget(hostId: String) {
        jobs.remove(hostId)?.cancel()
        _state.value[hostId]?.let { uploads.remove(it.token); receipts.remove(it.token) }
        _archives.value[hostId].orEmpty().forEach { uploads.remove(it.token); archiveJobs.remove(it.token)?.cancel() }
        _state.update { it - hostId }; _archives.update { it - hostId }
    }

    /** Guard synchronously before launch: two taps cannot create two jobs, and A never blocks B. */
    fun submit(hostId: String, onAccepted: (NewConversationState) -> Unit = {}) {
        val current = _state.value[hostId] ?: return
        if (current.phase !in setOf(NewConversationPhase.DRAFT, NewConversationPhase.REJECTED)) return
        if (jobs[hostId]?.isActive == true) return
        val draft = current.draft
        if (draft.text.isBlank() && draft.images.isEmpty() && draft.files.isEmpty()) return
        val frozen = if (current.phase == NewConversationPhase.DRAFT) draft.copy(images = draft.images.map { it.copy(data = it.data.copyOf()) }, files = draft.files.map { it.copy(data = it.data.copyOf()) }) else draft
        update(hostId) { it.copy(draft = frozen, phase = if (it.sessionId == null) NewConversationPhase.CREATING else NewConversationPhase.UPLOADING, error = null) }
        jobs[hostId] = scope.launch {
            try {
                val remote = host(hostId)
                var sessionId = _state.value.getValue(hostId).sessionId
                if (sessionId == null) {
                    val created = step<CreatedSession>(hostId, current.token, NewConversationPhase.CREATING) { remote.create(frozen.target) }
                    sessionId = created.sessionId
                    update(hostId) { it.copy(sessionId = sessionId) }
                }
                val known = uploads.getOrPut(current.token) { mutableListOf() }
                for (file in frozen.files.drop(known.size)) {
                    known.add(step(hostId, current.token, NewConversationPhase.UPLOADING) { remote.upload(sessionId, file) })
                }
                // Image stream IDs are one-use. A definite prompt rejection gets new streams, never old IDs.
                val images = if (frozen.images.isEmpty()) emptyList() else step(hostId, current.token, NewConversationPhase.UPLOADING) { remote.images(frozen.images) }
                step<Accepted>(hostId, current.token, NewConversationPhase.SENDING) { remote.prompt(sessionId, composePromptWithFiles(frozen.text, known), images) }
                update(hostId) { it.copy(phase = NewConversationPhase.ACCEPTED, draft = frozen.copy(text = "", images = emptyList(), files = emptyList()), error = null) }
                uploads.remove(current.token)
                onAccepted(_state.value.getValue(hostId))
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                // Snapshot/navigation failures after ACK cannot undo admission or restore a sent draft.
                if (_state.value[hostId]?.phase == NewConversationPhase.ACCEPTED) return@launch
                if (_state.value[hostId]?.token == current.token) update(hostId) { it.copy(phase = if (definite(e)) NewConversationPhase.REJECTED else NewConversationPhase.UNKNOWN, error = e.message) }
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun <T : Any> step(hostId: String, token: String, phase: NewConversationPhase, action: suspend () -> T): T {
        suspend fun checkCurrent() {
            currentCoroutineContext().ensureActive()
            if (_state.value[hostId]?.token != token) throw CancellationException("Attempt is no longer active")
        }
        checkCurrent()
        update(hostId) { it.copy(phase = phase, error = null) }
        val result = try { action() }
        catch (e: OutcomeUnknownException) {
            update(hostId) { it.copy(phase = NewConversationPhase.UNKNOWN, error = e.message) }
            // Observe only an exact original receipt. This does NOT send/reissue anything.
            val continuation = e.continuation ?: throw e
            receipts[token] = PendingReceipt(phase, continuation)
            try { continuation() as T } finally { receipts.remove(token) }
        }
        checkCurrent()
        return result
    }
    private fun definite(e: Exception) = e is RequestNotSentException || (e is RpcException && e.code !in setOf("OUTCOME_UNKNOWN", "INTERNAL"))
    private fun updateArchive(hostId: String, token: String, change: (NewConversationState) -> NewConversationState) {
        _archives.update { states -> states[hostId]?.let { rows -> states + (hostId to rows.map { if (it.token == token) change(it) else it }) } ?: states }
    }
    private fun update(hostId: String, change: (NewConversationState) -> NewConversationState) {
        _state.update { states -> states[hostId]?.let { states + (hostId to change(it)) } ?: states }
    }
}
