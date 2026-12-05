package io.github.tingyuxuan123.codekiln

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import io.codekiln.kit.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.io.File

data class ComputerUi(val id: String, val name: String, val connection: ConnectionState = ConnectionState(), val catalog: Catalog = Catalog())
data class Selection(val hostId: String, val sessionId: String)
data class RemoteUiState(
    val computers: List<ComputerUi> = emptyList(), val selection: Selection? = null, val session: SessionView? = null,
    val pairing: Boolean = false, val verification: String? = null, val busy: Boolean = false,
    val error: String? = null, val notice: String? = null, val loaded: Boolean = false,
)

class CodeKilnApplication : Application() {
    lateinit var remote: RemoteController; private set
    override fun onCreate() { super.onCreate(); remote = RemoteController(this) }
}

/** Owns credentials/connections; the UI never invents a command receipt or timeline echo. */
class RemoteController(application: Application) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = CredentialStore(File(application.filesDir, "remote-hosts.enc"))
    private var credentials = emptyList<HostCredential>()
    private val clients = mutableMapOf<String, CodeKilnClient>()
    private val hostJobs = mutableMapOf<String, Job>()
    private var pairingJob: Job? = null
    private var openJob: Job? = null
    private var loadingSelection: Selection? = null
    private val eventBuffer = mutableListOf<JsonObject>()
    private var background = false
    private val name = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(128)
    private val model = Build.MODEL.trim().take(128)
    private val _state = MutableStateFlow(RemoteUiState())
    val state = _state.asStateFlow()
    init {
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
    fun fail(message: String) { _state.update { it.copy(error = message) } }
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
        val previous = _state.value.selection
        val next = Selection(hostId, sessionId)
        _state.update { it.copy(selection = next, session = if (previous == next) it.session else null, error = null) }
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
            catch (e: Exception) { loadingSelection = null; fail(e.message ?: "打开会话失败") }
        }
    }
    fun back() {
        openJob?.cancel(); loadingSelection = null; eventBuffer.clear()
        val selected = _state.value.selection
        _state.update { it.copy(selection = null, session = null) }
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
    fun send(text: String, images: List<ImageUpload>, steer: Boolean, onAccepted: () -> Unit) = command("桌面已接收") {
        val (client, selection) = selected(); val references = client.uploadImages(images)
        if (steer) client.steer(selection.sessionId, text, references) else client.prompt(selection.sessionId, text, references)
        onAccepted()
    }
    fun abort() = command("已请求停止") { val (client, selection) = selected(); client.abort(selection.sessionId) }
    fun approve(requestId: String, decision: ApprovalDecision) = command("审批已提交") { val (client, selection) = selected(); client.respondApproval(selection.sessionId, requestId, decision) }
    fun answer(requestId: String, answer: String) = command("回答已提交") { val (client, selection) = selected(); client.respondAsk(selection.sessionId, requestId, answer) }
    fun config(provider: String?, model: String?, reasoning: Boolean?, thinking: ThinkingLevel?) = command("设置已更新") {
        val (client, selection) = selected(); client.setConfig(selection.sessionId, provider, model, reasoning, thinking); refresh(selection.hostId)
    }
    fun history() = command { val (client, selection) = selected(); val current = requireNotNull(_state.value.session); val data = client.history(selection.sessionId, current.messages.keys.minOrNull()); _state.update { it.copy(session = it.session?.prependHistory(data)) } }
    fun create(hostId: String, projectId: String, providerId: String, modelId: String, reasoning: Boolean, thinking: ThinkingLevel, onAccepted: () -> Unit) = command {
        val client = clients[hostId] ?: error("电脑未连接")
        val created = client.createSession(projectId, providerId, modelId, reasoning, thinking)
        refresh(hostId); open(hostId, created.sessionId); onAccepted()
    }
    fun forget(hostId: String) = command {
        val next = credentials.filterNot { it.id == hostId }
        withContext(Dispatchers.IO) { store.save(next) }; credentials = next
        if (_state.value.selection?.hostId == hostId) back()
        hostJobs.remove(hostId)?.cancel(); clients.remove(hostId)?.close()
        _state.update { it.copy(computers = it.computers.filterNot { host -> host.id == hostId }) }
    }
    fun setBackground(value: Boolean) { background = value; clients.values.forEach { it.connection.setBackground(value) } }
}
