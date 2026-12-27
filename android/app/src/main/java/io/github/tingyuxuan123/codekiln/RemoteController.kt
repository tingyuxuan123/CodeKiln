package io.github.tingyuxuan123.codekiln

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import io.codekiln.kit.*
import io.github.tingyuxuan123.codekiln.storage.RemoteFileStore
import io.github.tingyuxuan123.codekiln.ui.conversation.composePromptWithFiles
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.io.File

data class ComputerUi(val id: String, val name: String, val connection: ConnectionState = ConnectionState(), val catalog: Catalog = Catalog())
data class Selection(val hostId: String, val sessionId: String)
data class SessionFileEntry(val id: String, val rel: String, val name: String, val size: Long)
data class RemoteImageData(val bytes: ByteArray, val mimeType: String)
data class RemoteUiState(
    val computers: List<ComputerUi> = emptyList(), val selection: Selection? = null, val session: SessionView? = null,
    val pairing: Boolean = false, val verification: String? = null, val busy: Boolean = false,
    val error: String? = null, val notice: String? = null, val loaded: Boolean = false,
    val newConversations: Map<String, NewConversationState> = emptyMap(),
    val newConversationArchives: Map<String, List<NewConversationState>> = emptyMap(),
    val sessionOpenFailed: Boolean = false,
)

internal fun RemoteUiState.withEarlierMessages(owner: Selection, pageStart: SessionView, data: JsonElement): RemoteUiState {
    val current = session ?: return this
    if (selection != owner || current.sessionId != owner.sessionId || current.generation != pageStart.generation ||
        current.baseIndex != pageStart.baseIndex) return this
    // Keep any live updates received while the older page was in flight.
    return copy(session = current.prependHistory(data))
}

class CodeKilnApplication : Application() {
    lateinit var remote: RemoteController; private set
    override fun onCreate() { super.onCreate(); remote = RemoteController(this) }
}

/** Owns credentials/connections; the UI never invents a command receipt or timeline echo. */
class RemoteController(private val application: Application) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = CredentialStore(File(application.filesDir, "remote-hosts.enc"))
    private var credentials = emptyList<HostCredential>()
    private val clients = mutableMapOf<String, CodeKilnClient>()
    private val hostJobs = mutableMapOf<String, Job>()
    private val imageCache = LinkedHashMap<String, RemoteImageData>(32, 0.75f, true)
    private var pairingJob: Job? = null
    private var openJob: Job? = null
    private var historyJob: Job? = null
    private var loadingSelection: Selection? = null
    private val eventBuffer = mutableListOf<JsonObject>()
    private var background = false
    private val name = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(128)
    private val model = Build.MODEL.trim().take(128)
    private val _state = MutableStateFlow(RemoteUiState())
    val state = _state.asStateFlow()
    private val newConversations = NewConversations(scope) { hostId ->
        val client = clients[hostId] ?: throw RequestNotSentException()
        object : NewConversationHost {
            override suspend fun create(target: NewConversationTarget) = client.createSession(target.projectId, target.providerId, target.modelId, target.reasoning, target.thinking)
            override suspend fun upload(sessionId: String, file: FileUpload) = client.uploadFile(sessionId, file)
            override suspend fun images(images: List<ImageUpload>) = client.uploadImages(images)
            override suspend fun prompt(sessionId: String, text: String, images: List<ImageReference>) = client.prompt(sessionId, text, images)
        }
    }
    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            newConversations.state.collect { drafts -> _state.update { it.copy(newConversations = drafts) } }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            newConversations.archives.collect { archives -> _state.update { it.copy(newConversationArchives = archives) } }
        }
        scope.launch {
            try { credentials = withContext(Dispatchers.IO) { store.load() }; credentials.forEach { connect(it) } }
            catch (e: Exception) { fail("无法解密电脑凭据：${e.message}。原文件未被覆盖。") }
            finally { _state.update { it.copy(loaded = true) } }
        }
        val connectivity = application.getSystemService(ConnectivityManager::class.java)
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { scope.launch { clients.values.forEach { it.connection.networkChanged() } } }
            override fun onLost(network: Network) { scope.launch { clients.values.forEach { it.connection.networkChanged() } } }
        })
    }
    fun clearMessage() { _state.update { it.copy(error = null, notice = null) } }
    fun fail(message: String) { _state.update { it.copy(error = friendlyRemoteError(message)) } }
    fun notify(message: String) { _state.update { it.copy(notice = message) } }
    fun pair(code: String) {
        if (_state.value.pairing) return
        pairingJob = scope.launch {
            _state.update { it.copy(pairing = true, verification = null, error = null) }
            var result: PairingResult? = null
            try {
                result = withContext(Dispatchers.IO) { PairingClient().pair(code.trim(), name, model) { verification -> _state.update { it.copy(verification = verification) } } }
                val next = credentials.filterNot { it.id == result.credential.id } + result.credential
                withContext(Dispatchers.IO) { store.save(next) }; credentials = next
                connect(result.credential, result.connection)
                _state.update { it.copy(notice = "已配对 ${result.credential.name}") }
            } catch (e: TimeoutCancellationException) {
                result?.connection?.channel?.close()
                ensureActive()
                fail("配对超时，请在电脑端重新生成配对链接或二维码。")
            } catch (e: CancellationException) { result?.connection?.channel?.close(); throw e }
            catch (e: Exception) { result?.connection?.channel?.close(); fail(e.message ?: "配对失败") }
            finally { _state.update { it.copy(pairing = false, verification = null) } }
        }
    }
    fun cancelPairing() { pairingJob?.cancel() }
    private fun connect(host: HostCredential, initial: AuthenticatedChannel? = null) {
        hostJobs.remove(host.id)?.cancel(); clients.remove(host.id)?.close()
        val connection = SessionConnection(host, name, model, initial)
        val client = CodeKilnClient(connection); clients[host.id] = client
        _state.update { s -> s.copy(computers = s.computers.filterNot { it.id == host.id } + ComputerUi(host.id, host.name)) }
        hostJobs[host.id] = scope.launch {
            launch(start = CoroutineStart.UNDISPATCHED) {
                client.events.collect { event ->
                    try { handleEvent(host.id, event) } catch (e: Exception) { fail(e.message ?: "无效桌面事件") }
                }
            }
            launch {
                var previous = "offline"
                connection.state.collect { status ->
                    updateComputer(host.id) { it.copy(connection = status) }
                    if (status.status == "online" && previous != "online") {
                        launch { try { refresh(host.id) } catch (e: Exception) { fail(e.message ?: "读取会话失败") } }
                        _state.value.selection?.takeIf { it.hostId == host.id }?.let { open(it.hostId, it.sessionId) }
                    }
                    previous = status.status
                }
            }
        }
        connection.setBackground(background); connection.start()
    }
    private fun updateComputer(id: String, transform: (ComputerUi) -> ComputerUi) { _state.update { s -> s.copy(computers = s.computers.map { if (it.id == id) transform(it) else it }) } }
    private suspend fun refresh(id: String) { clients[id]?.catalog()?.let { catalog -> updateComputer(id) { it.copy(catalog = catalog) } } }
    fun refreshAll() { scope.launch { clients.keys.toList().forEach { try { refresh(it) } catch (e: Exception) { fail(e.message ?: "刷新失败") } } } }
    /** 手动重连一台电脑：凭据仍在本地，直接重建连接，不要求重新配对。 */
    fun reconnectHost(hostId: String) {
        clients[hostId]?.let { it.connection.reconnectNow(); return }
        val credential = credentials.find { it.id == hostId } ?: run { fail("找不到这台电脑的凭据"); return }
        connect(credential)
    }
    private suspend fun handleEvent(hostId: String, event: JsonObject) {
        if (event.string("type") == "resync") {
            refresh(hostId); _state.value.selection?.takeIf { it.hostId == hostId }?.let { open(it.hostId, it.sessionId) }; return
        }
        when (event.string("event")) {
            "catalog.updated" -> updateComputer(hostId) { it.copy(catalog = Catalog.fromJson(event.getValue("data"))) }
            "host.renamed" -> {
                val renamed = event.getValue("data").jsonObject.string("name")
                credentials = credentials.map { if (it.id == hostId) it.copy(name = renamed) else it }
                withContext(Dispatchers.IO) { store.save(credentials) }; updateComputer(hostId) { it.copy(name = renamed) }
            }
            "host.addresses" -> {
                val addresses = event.getValue("data").jsonObject.getValue("addresses").jsonArray.map { it.jsonPrimitive.content.also(TcpDirectTransport::parseAddress) }
                credentials = credentials.map { if (it.id == hostId) it.copy(addresses = addresses) else it }
                withContext(Dispatchers.IO) { store.save(credentials) }
            }
            "session.event" -> {
                val selection = _state.value.selection ?: return
                if (selection.hostId != hostId) return
                val data = event.getValue("data").jsonObject
                if (loadingSelection == selection) {
                    check(eventBuffer.size < 5000) { "会话事件过多，请重新打开" }; eventBuffer.add(data)
                } else _state.update { it.copy(session = it.session?.reduce(data)) }
            }
        }
    }
    fun open(hostId: String, sessionId: String) {
        openJob?.cancel()
        historyJob?.cancel()
        val previous = _state.value.selection
        val next = Selection(hostId, sessionId)
        _state.update { it.copy(selection = next, session = if (previous == next) it.session else null, sessionOpenFailed = false, error = null) }
        loadingSelection = next; eventBuffer.clear()
        openJob = scope.launch {
            try {
                if (previous != null && previous != next) clients[previous.hostId]?.closeSession(previous.sessionId)
                val client = clients[hostId] ?: error("电脑未连接")
                var view = client.openSession(sessionId)
                if (_state.value.selection != next) return@launch
                eventBuffer.forEach { view = view.reduce(it) }; eventBuffer.clear(); loadingSelection = null
                _state.update { it.copy(session = view) }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                ensureActive()
                loadingSelection = null
                eventBuffer.clear()
                _state.update { it.copy(sessionOpenFailed = true, error = friendlyRemoteError(e.message, "打开会话失败")) }
            }
        }
    }
    fun back() {
        openJob?.cancel(); historyJob?.cancel(); loadingSelection = null; eventBuffer.clear()
        val selected = _state.value.selection
        _state.update { it.copy(selection = null, session = null, sessionOpenFailed = false) }
        selected?.let { scope.launch { try { clients[it.hostId]?.closeSession(it.sessionId) } catch (_: Exception) {} } }
    }
    private fun command(success: String? = null, action: suspend () -> Unit) {
        if (_state.value.busy) return
        scope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try { action(); success?.let { text -> _state.update { it.copy(notice = text) } } }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { fail(e.message ?: "桌面拒绝了操作") }
            finally { _state.update { it.copy(busy = false) } }
        }
    }
    private fun selected(): Pair<CodeKilnClient, Selection> { val selection = requireNotNull(_state.value.selection); return requireNotNull(clients[selection.hostId]) to selection }
    fun send(
        text: String,
        images: List<ImageUpload>,
        steer: Boolean,
        files: List<FileUpload> = emptyList(),
        onAccepted: () -> Unit,
    ) = command("桌面已接收") {
        val (client, selection) = selected()
        val uploaded = files.map { client.uploadFile(selection.sessionId, it) }
        val references = client.uploadImages(images)
        val composed = composePromptWithFiles(text, uploaded)
        if (steer) client.steer(selection.sessionId, composed, references) else client.prompt(selection.sessionId, composed, references)
        onAccepted()
    }
    /** 入队：桌面接受后才由调用方清空草稿，时间线仍只认桌面推来的事件。 */
    fun enqueue(
        text: String,
        images: List<ImageUpload>,
        files: List<FileUpload> = emptyList(),
        onAccepted: () -> Unit = {},
    ) = command("已加入待发队列") {
        val (client, selection) = selected()
        val uploaded = files.map { client.uploadFile(selection.sessionId, it) }
        val composed = composePromptWithFiles(text, uploaded)
        client.enqueue(selection.sessionId, composed, client.uploadImages(images))
        onAccepted()
    }
    fun removeQueue(messageId: String) = command("已移出待发队列") {
        val (client, selection) = selected(); client.removeQueue(selection.sessionId, messageId); refresh(selection.hostId)
    }
    fun interruptSendQueue(messageId: String) = command("已改为插话发送") {
        val (client, selection) = selected(); client.interruptSend(selection.sessionId, messageId); refresh(selection.hostId)
    }
    fun sendQueueNow(messageId: String) = command("已立即发送") {
        val (client, selection) = selected(); client.sendQueueNow(selection.sessionId, messageId); refresh(selection.hostId)
    }
    fun abort() = command("已请求停止") { val (client, selection) = selected(); client.abort(selection.sessionId) }
    fun retry() = command("已请求重试本轮") { val (client, selection) = selected(); client.retry(selection.sessionId) }
    fun compact(instructions: String? = null) = command("已请求压缩上下文") { val (client, selection) = selected(); client.compact(selection.sessionId, instructions) }
    fun rewind(userIndexFromEnd: Int = 0, restoreFiles: Boolean = false) = command("已请求回退") { val (client, selection) = selected(); client.rewind(selection.sessionId, userIndexFromEnd, restoreFiles) }
    fun stopTask(taskId: String) = command("已请求停止任务") { val (client, selection) = selected(); client.stopTask(selection.sessionId, taskId) }
    fun stopSubagent(agentId: String) = command("已请求停止子代理") { val (client, selection) = selected(); client.stopSubagent(selection.sessionId, agentId) }
    fun approve(requestId: String, decision: ApprovalDecision) = command("审批已提交") { val (client, selection) = selected(); client.respondApproval(selection.sessionId, requestId, decision) }
    fun answer(requestId: String, answer: String) = command("回答已提交") { val (client, selection) = selected(); client.respondAsk(selection.sessionId, requestId, answer) }
    fun config(provider: String?, model: String?, reasoning: Boolean?, thinking: ThinkingLevel?) = command("设置已更新") {
        val (client, selection) = selected(); client.setConfig(selection.sessionId, provider, model, reasoning, thinking); refresh(selection.hostId)
    }
    fun history() {
        if (historyJob?.isActive == true || loadingSelection != null) return
        val state = _state.value
        val owner = state.selection ?: return
        val current = state.session?.takeIf { it.hasMoreHistory && it.sessionId == owner.sessionId } ?: return
        val client = clients[owner.hostId] ?: return
        // Paging is a read, not a global command. Leaving or reopening a session ends its ownership.
        historyJob = scope.launch {
            try {
                val data = client.history(owner.sessionId, current.baseIndex)
                ensureActive()
                _state.update { it.withEarlierMessages(owner, current, data) }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { ensureActive(); fail(e.message ?: "读取历史失败") }
        }
    }
    fun editNewConversation(hostId: String, draft: NewConversationDraft) = newConversations.edit(hostId, draft)
    fun editRejectedNewConversation(hostId: String) = newConversations.editRejected(hostId)
    fun startDifferentNewConversation(hostId: String) = newConversations.startDifferent(hostId)
    fun removeNewConversationArchive(hostId: String, token: String) = newConversations.removeArchive(hostId, token)
    fun submitNewConversation(hostId: String, onAccepted: (NewConversationState) -> Unit) = newConversations.submit(hostId, onAccepted)
    fun finishNewConversation(hostId: String, token: String) = newConversations.finishAccepted(hostId, token)
    /** 通过 images.get 二进制流拉取会话工作区图片（带内存 LRU 缓存）。 */
    suspend fun fetchSessionImage(hostId: String, sessionId: String, rel: String): RemoteImageData {
        val cacheKey = "$hostId|$sessionId|$rel"
        synchronized(imageCache) { imageCache[cacheKey] }?.let { return it }
        val client = clients[hostId] ?: error("电脑未连接")
        val result = withContext(Dispatchers.IO) { client.image(sessionId, rel = rel) }
        val mime = (result.metadata["mimeType"] as? JsonPrimitive)?.contentOrNull ?: "image/png"
        val loaded = RemoteImageData(result.data, mime)
        synchronized(imageCache) {
            imageCache[cacheKey] = loaded
            while (imageCache.size > 24) {
                val eldest = imageCache.entries.firstOrNull()?.key ?: break
                imageCache.remove(eldest)
            }
        }
        return loaded
    }
    /** 通过 files.list 获取当前会话涉及的工作区文件与产出清单。 */
    suspend fun listSessionFiles(hostId: String, sessionId: String): List<SessionFileEntry> {
        val client = clients[hostId] ?: error("电脑未连接")
        val arr = withContext(Dispatchers.IO) { client.files(sessionId) }
        return arr.mapNotNull { item ->
            val o = item as? JsonObject ?: return@mapNotNull null
            val id = (o["id"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
            val rel = (o["rel"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
            val name = (o["name"] as? JsonPrimitive)?.contentOrNull ?: rel.substringAfterLast('/')
            val size = (o["size"] as? JsonPrimitive)?.longOrNull ?: 0L
            SessionFileEntry(id, rel, name, size)
        }
    }
    /** 通过 files.read 按块拉取工作区文件（上限 32 MiB）并落盘到受限缓存目录。 */
    suspend fun downloadSessionFile(hostId: String, sessionId: String, entry: SessionFileEntry): File {
        val client = clients[hostId] ?: error("电脑未连接")
        return withContext(Dispatchers.IO) {
            val out = ByteArrayOutputStream(entry.size.coerceAtMost(4 * 1024 * 1024).toInt().coerceAtLeast(1024))
            var offset = 0L
            var totalSize = entry.size
            while (true) {
                val chunk = client.readFile(sessionId, entry.id, offset)
                val reportedTotal = (chunk.metadata["totalSize"] as? JsonPrimitive)?.longOrNull ?: totalSize
                totalSize = reportedTotal
                require(totalSize <= MAX_DOWNLOAD_BYTES) { "文件超过 32 MiB 上限" }
                if (chunk.data.isEmpty()) break
                out.write(chunk.data)
                offset += chunk.data.size
                require(offset <= MAX_DOWNLOAD_BYTES) { "文件超过 32 MiB 上限" }
                if (offset >= totalSize) break
            }
            RemoteFileStore.writeArtifact(application, entry.id, entry.name, out.toByteArray())
        }
    }
    fun forget(hostId: String) = command {
        newConversations.forget(hostId)
        val next = credentials.filterNot { it.id == hostId }
        withContext(Dispatchers.IO) { store.save(next) }; credentials = next
        if (_state.value.selection?.hostId == hostId) back()
        hostJobs.remove(hostId)?.cancel(); clients.remove(hostId)?.close()
        _state.update { it.copy(computers = it.computers.filterNot { host -> host.id == hostId }) }
    }
    fun setBackground(value: Boolean) { background = value; clients.values.forEach { it.connection.setBackground(value) } }

    companion object {
        private const val MAX_DOWNLOAD_BYTES = 32L * 1024 * 1024
    }
}
