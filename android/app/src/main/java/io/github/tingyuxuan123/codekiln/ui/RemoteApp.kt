package io.github.tingyuxuan123.codekiln.ui

import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mikepenz.markdown.m3.Markdown
import io.codekiln.kit.*
import io.github.tingyuxuan123.codekiln.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.util.Base64

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RemoteApp(controller: RemoteController, link: String?, consumeLink: () -> Unit) {
    val state by controller.state.collectAsStateWithLifecycle()
    var pairing by rememberSaveable { mutableStateOf(false) }
    var creating by rememberSaveable { mutableStateOf(false) }
    var computers by rememberSaveable { mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(link) { if (link != null) { pairing = true; controller.pair(link); consumeLink() } }
    LaunchedEffect(state.error, state.notice) { (state.error ?: state.notice)?.let { snackbar.showSnackbar(it); controller.clearMessage() } }
    LaunchedEffect(state.pairing, state.notice) { if (!state.pairing && state.notice?.startsWith("已配对") == true) pairing = false }
    val selected = state.selection
    BackHandler(enabled = pairing || computers || selected != null) {
        when { pairing -> { controller.cancelPairing(); pairing = false }; computers -> computers = false; else -> controller.back() }
    }
    Scaffold(
        topBar = {
            TopAppBar(title = { Text(when { pairing -> "添加电脑"; computers -> "我的电脑"; selected != null -> state.computers.find { it.id == selected.hostId }?.catalog?.sessions?.find { it.id == selected.sessionId }?.title ?: "会话"; else -> "CodeKiln" }) },
                navigationIcon = { if (pairing || computers || selected != null) TextButton(onClick = { when { pairing -> { controller.cancelPairing(); pairing = false }; computers -> computers = false; else -> controller.back() } }) { Text("返回") } },
                actions = {
                    if (!pairing && selected == null) {
                        TextButton(onClick = { computers = !computers }) { Text(if (computers) "会话" else "电脑") }
                        TextButton(onClick = { pairing = true }) { Text("配对") }
                        if (!computers) TextButton(onClick = { creating = true }, enabled = state.computers.any { it.connection.status == "online" }) { Text("新建") }
                    }
                })
        }, snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                pairing -> PairScreen(state, controller)
                computers -> ComputersScreen(state, controller)
                selected != null -> ConversationScreen(state, controller)
                !state.loaded -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                else -> InboxScreen(state, controller)
            }
        }
    }
    if (creating) CreateDialog(state, controller) { creating = false }
}

@Composable
private fun PairScreen(state: RemoteUiState, controller: RemoteController) {
    var code by rememberSaveable { mutableStateOf("") }
    var scanning by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text("在电脑 CodeKiln → 设置 → 设备中生成配对二维码。", style = MaterialTheme.typography.bodyLarge)
        if (state.pairing) {
            CircularProgressIndicator()
            if (state.verification != null) {
                Text(state.verification, style = MaterialTheme.typography.displayLarge, fontFamily = Enso.mono)
                Text("请核对电脑显示的 6 位码，仅在一致时在电脑点击允许。等待桌面确认…")
            } else Text("正在建立端到端加密连接…")
            OutlinedButton(onClick = controller::cancelPairing) { Text("取消配对") }
        } else {
            OutlinedTextField(code, { code = it }, label = { Text("codekiln://pair#…") }, modifier = Modifier.fillMaxWidth(), maxLines = 4)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = { controller.pair(code) }, enabled = code.isNotBlank()) { Text("粘贴配对") }
                OutlinedButton(onClick = { scanning = !scanning }) { Text(if (scanning) "关闭相机" else "扫码") }
            }
            if (scanning) Box(Modifier.fillMaxWidth().height(300.dp)) { PairingScanner { code = it; scanning = false; controller.pair(it) } }
            Text("密钥只在本机 Android Keystore 加密保存；每台电脑独立授权，可随时移除。", style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun ConnectionLabel(computer: ComputerUi) {
    val c = computer.connection
    Text(buildString {
        append(when (c.status) { "online" -> if (c.transport == "direct") "直连 TCP" else "中继"; "connecting" -> "连接中"; else -> "离线" })
        if (c.standby) append(" · 热备就绪")
        c.rtt?.let { append(" · ${it} ms") }
    }, style = MaterialTheme.typography.labelMedium, color = if (c.status == "online") MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun ComputersScreen(state: RemoteUiState, controller: RemoteController) {
    var removing by remember { mutableStateOf<ComputerUi?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (state.computers.isEmpty()) item { Text("尚未配对电脑。点击右上角「配对」开始。") }
        items(state.computers, key = { it.id }) { host ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(host.name, style = MaterialTheme.typography.titleLarge); ConnectionLabel(host)
                    Text("${host.catalog.sessions.size} 个会话", style = MaterialTheme.typography.bodyMedium)
                    host.connection.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    TextButton(onClick = { removing = host }, enabled = !state.busy) { Text("移除本机凭据") }
                }
            }
        }
        item { OutlinedButton(onClick = controller::refreshAll) { Text("刷新所有电脑") } }
    }
    removing?.let { host -> AlertDialog(onDismissRequest = { removing = null }, title = { Text("移除 ${host.name}？") }, text = { Text("将删除手机保存的该电脑密钥。桌面授权请在电脑设备设置中一并撤销。") }, confirmButton = { TextButton(onClick = { controller.forget(host.id); removing = null }) { Text("移除") } }, dismissButton = { TextButton(onClick = { removing = null }) { Text("取消") } }) }
}

internal fun visibleInboxSessions(host: ComputerUi, priority: Int, search: String): List<CatalogSession> {
    val archivedProjects = host.catalog.projects.filter { it.archived }.map { it.id }.toSet()
    return host.catalog.sessions
        .filter { !it.archived && it.projectId !in archivedProjects && it.priority == priority && (search.isBlank() || "${host.name} ${it.title} ${it.projectName}".contains(search, ignoreCase = true)) }
        .sortedWith(compareByDescending<CatalogSession> { it.pinned }.thenByDescending { it.updatedAt })
}

@Composable
private fun InboxScreen(state: RemoteUiState, controller: RemoteController) {
    var search by rememberSaveable { mutableStateOf("") }
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(search, { search = it }, label = { Text("搜索会话、项目或电脑") }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp), singleLine = true)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (state.computers.isEmpty()) item { Text("你的电脑会话，随时接续。\n点击「配对」添加第一台电脑。", modifier = Modifier.padding(vertical = 36.dp), style = MaterialTheme.typography.titleMedium) }
            for ((priority, label) in listOf(0 to "需要关注", 1 to "运行中", 2 to "空闲")) {
                val groups = state.computers.mapNotNull { host ->
                    val sessions = visibleInboxSessions(host, priority, search)
                    if (sessions.isEmpty()) null else host to sessions
                }
                if (groups.isNotEmpty()) item(key = "section-$priority") { Text(label, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(top = 16.dp)) }
                for ((host, sessions) in groups) {
                    item(key = "$priority-${host.id}") { Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(host.name, fontWeight = FontWeight.SemiBold); ConnectionLabel(host) } }
                    items(sessions, key = { "${host.id}-${it.id}" }) { session ->
                        Card(onClick = { controller.open(host.id, session.id) }, modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(session.title.ifBlank { "未命名会话" }, style = MaterialTheme.typography.titleMedium)
                                Text(session.projectName, style = MaterialTheme.typography.bodySmall)
                                if (session.pendingApprovals + session.pendingAsks > 0) Text("${session.pendingApprovals} 项审批 · ${session.pendingAsks} 个提问", color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
            if (state.computers.isNotEmpty() && state.computers.all { it.catalog.sessions.isEmpty() }) item { Text("暂无会话。电脑连接后点击「新建」创建任务。") }
            item { TextButton(onClick = controller::refreshAll) { Text("刷新") } }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConversationScreen(state: RemoteUiState, controller: RemoteController) {
    val selected = requireNotNull(state.selection)
    val host = state.computers.find { it.id == selected.hostId }
    val view = state.session
    var draft by rememberSaveable(selected.hostId, selected.sessionId) { mutableStateOf("") }
    var images by remember(selected) { mutableStateOf(emptyList<ImageUpload>()) }
    var settings by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        scope.launch {
            try {
                val imported = withContext(Dispatchers.IO) { uris.map { uri ->
                    val mime = context.contentResolver.getType(uri) ?: error("无法识别图片类型")
                    require(mime in setOf("image/png", "image/jpeg", "image/webp", "image/gif")) { "仅支持 PNG/JPEG/WebP/GIF" }
                    val output = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                    context.contentResolver.openInputStream(uri)?.use { input -> while (true) { val count = input.read(buffer); if (count < 0) break; require(output.size() + count <= 20 * 1024 * 1024) { "单张图片不能超过 20 MiB" }; output.write(buffer, 0, count) } } ?: error("无法读取图片")
                    ImageUpload(output.toByteArray(), mime)
                } }
                require(images.size + imported.size <= 10 && (images + imported).sumOf { it.data.size.toLong() } <= 20 * 1024 * 1024) { "最多 10 张图片，总计 20 MiB" }
                images = images + imported
            } catch (e: Exception) { controller.fail(e.message ?: "读取图片失败") }
        }
    }
    val listState = rememberLazyListState()
    LaunchedEffect(view?.messages?.size) { if (view?.messages?.isNotEmpty() == true && listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= listState.layoutInfo.totalItemsCount - 3 } != false) listState.animateScrollToItem((listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)) }
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { host?.let { ConnectionLabel(it) }; Text(view?.status ?: "正在读取…", style = MaterialTheme.typography.labelSmall) }
            TextButton(onClick = { settings = true }, enabled = host?.connection?.status == "online" && !state.busy) { Text("模型 / 思考") }
            TextButton(onClick = controller::abort, enabled = !state.busy && host?.connection?.status == "online") { Text("停止") }
        }
        if (view == null) Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { if (state.error == null) CircularProgressIndicator() else TextButton(onClick = { controller.open(selected.hostId, selected.sessionId) }) { Text("重新读取会话") } }
        else LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item { TextButton(onClick = controller::history, enabled = !state.busy) { Text("加载更早消息") } }
            items(view.messages.toSortedMap().entries.toList(), key = { it.key }) { (_, message) -> MessageCard(message, view.toolOutput) }
            view.error?.let { error -> item { Text(error, color = MaterialTheme.colorScheme.error) } }
            items(view.approvals, key = { "approval-${it.id}" }) { approval -> ApprovalCard(approval, state.busy, controller) }
            items(view.asks, key = { "ask-${it.id}" }) { ask -> AskCard(ask, state.busy, controller) }
        }
        if (images.isNotEmpty()) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("${images.size} 张图片 · ${images.sumOf { it.data.size } / 1024} KiB", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = { images = emptyList() }, enabled = !state.busy) { Text("移除图片") }
        }
        OutlinedTextField(draft, { draft = it }, label = { Text("发送消息") }, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp), minLines = 2, maxLines = 6, enabled = !state.busy)
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { picker.launch("image/*") }, enabled = !state.busy) { Text("图片") }
            Spacer(Modifier.weight(1f))
            val sendable = !state.busy && host?.connection?.status == "online" && (draft.isNotBlank() || images.isNotEmpty())
            OutlinedButton(onClick = { controller.send(draft, images, true) { draft = ""; images = emptyList() } }, enabled = sendable) { Text("插话") }
            Button(onClick = { controller.send(draft, images, false) { draft = ""; images = emptyList() } }, enabled = sendable) { Text(if (state.busy) "提交中…" else "发送") }
        }
    }
    if (settings && host != null) ModalBottomSheet(onDismissRequest = { settings = false }) {
        val current = host.catalog.sessions.find { it.id == selected.sessionId }
        ModelConfig(host.catalog, current?.providerId, current?.modelId, current?.reasoningEnabled ?: false, current?.thinkingLevel ?: "medium") { provider, model, reasoning, thinking ->
            controller.config(provider, model, reasoning, thinking); settings = false
        }
    }
}

@Composable
private fun MessageCard(message: SessionMessage, outputs: Map<String, String>) {
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = if (message.role == "user") MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (message.role == "toolResult") message.toolName else message.role, style = MaterialTheme.typography.labelMedium)
            for (part in message.content) when (part.type) {
                "text" -> if (message.role == "toolResult") FoldCard("工具结果", part.text) else SelectionContainer { Markdown(part.text) }
                "thinking" -> FoldCard("思考", part.text)
                "toolCall" -> FoldCard(part.name, part.text + outputs[part.id]?.let { "\n\n$it" }.orEmpty())
                "image" -> PartImage(part)
                else -> Text("不支持的消息内容", style = MaterialTheme.typography.bodySmall)
            }
            if (message.error) Text("工具执行失败", color = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
private fun FoldCard(title: String, text: String) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp)) {
            Text((if (expanded) "▾ " else "▸ ") + title, Modifier.fillMaxWidth().clickable { expanded = !expanded }, fontWeight = FontWeight.Medium)
            if (expanded) SelectionContainer { Text(text, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

@Composable
private fun PartImage(part: MessagePart) {
    val bitmap = remember(part.raw) {
        runCatching {
            val encoded = part.raw["data"]?.jsonPrimitive?.content ?: return@runCatching null
            require(encoded.length <= 28 * 1024 * 1024)
            val bytes = Base64.getDecoder().decode(encoded)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            var sample = 1; while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1024) sample *= 2
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
        }.getOrNull()
    }
    if (bitmap != null) Image(bitmap, "会话图片", Modifier.fillMaxWidth().heightIn(max = 320.dp)) else Text("图片内容不可用")
}

@Composable
private fun ApprovalCard(approval: Approval, busy: Boolean, controller: RemoteController) {
    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("审批 · ${approval.tool}", style = MaterialTheme.typography.titleMedium)
            SelectionContainer { Text(approval.summary) }
            if (approval.reviewing) Text("桌面正在代审…") else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { controller.approve(approval.id, ApprovalDecision.ALLOW) }, enabled = !busy) { Text("允许一次") }
                    OutlinedButton(onClick = { controller.approve(approval.id, ApprovalDecision.DENY) }, enabled = !busy) { Text("拒绝") }
                }
                if (!approval.protected) TextButton(onClick = { controller.approve(approval.id, ApprovalDecision.ALLOW_SESSION) }, enabled = !busy) { Text("本会话允许") }
            }
        }
    }
}

@Composable
private fun AskCard(ask: Ask, busy: Boolean, controller: RemoteController) {
    var answer by rememberSaveable(ask.id) { mutableStateOf("") }
    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("需要你的回答", style = MaterialTheme.typography.titleMedium); Text(ask.question)
            ask.options.forEach { option -> OutlinedButton(onClick = { controller.answer(ask.id, option) }, enabled = !busy) { Text(option) } }
            if (!ask.selectionOnly) {
                OutlinedTextField(answer, { answer = it }, label = { Text("回答") }, modifier = Modifier.fillMaxWidth(), enabled = !busy)
                Button(onClick = { controller.answer(ask.id, answer) }, enabled = !busy && answer.isNotBlank()) { Text("提交回答") }
            }
            TextButton(onClick = { controller.answer(ask.id, "") }, enabled = !busy) { Text("取消回答") }
        }
    }
}

@Composable
private fun Choice(label: String, value: String, choices: List<Pair<String, String>>, onSelect: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium)
        Box {
            OutlinedButton(onClick = { expanded = true }, enabled = choices.isNotEmpty(), modifier = Modifier.fillMaxWidth()) { Text(choices.find { it.first == value }?.second ?: "请选择") }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                choices.forEach { (id, title) -> DropdownMenuItem(text = { Text(title) }, onClick = { onSelect(id); expanded = false }) }
            }
        }
    }
}

@Composable
private fun ModelConfig(catalog: Catalog, initialProvider: String?, initialModel: String?, initialReasoning: Boolean, initialThinking: String, onSave: (String, String, Boolean, ThinkingLevel) -> Unit) {
    var provider by remember { mutableStateOf(initialProvider?.takeIf { id -> catalog.providers.any { it.id == id } } ?: catalog.providers.firstOrNull()?.id.orEmpty()) }
    var model by remember { mutableStateOf(initialModel?.takeIf { id -> catalog.providers.find { it.id == provider }?.models?.any { it.id == id } == true } ?: catalog.providers.find { it.id == provider }?.models?.firstOrNull()?.id.orEmpty()) }
    var reasoning by remember { mutableStateOf(initialReasoning) }
    var thinking by remember { mutableStateOf(ThinkingLevel.entries.find { it.wire == initialThinking } ?: ThinkingLevel.MEDIUM) }
    Column(Modifier.fillMaxWidth().padding(20.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Choice("模型服务", provider, catalog.providers.map { it.id to it.name }) { provider = it; model = catalog.providers.find { p -> p.id == it }?.models?.firstOrNull()?.id.orEmpty() }
        Choice("模型", model, catalog.providers.find { it.id == provider }?.models.orEmpty().map { it.id to it.label }) { model = it }
        Row(verticalAlignment = Alignment.CenterVertically) { Text("启用思考", Modifier.weight(1f)); Switch(reasoning, { reasoning = it }) }
        Choice("思考深度", thinking.wire, ThinkingLevel.entries.map { it.wire to it.wire }) { value -> thinking = ThinkingLevel.entries.first { it.wire == value } }
        Button(onClick = { onSave(provider, model, reasoning, thinking) }, enabled = provider.isNotEmpty() && model.isNotEmpty(), modifier = Modifier.fillMaxWidth()) { Text("确认") }
    }
}

@Composable
private fun CreateDialog(state: RemoteUiState, controller: RemoteController, dismiss: () -> Unit) {
    val hosts = state.computers.filter { it.connection.status == "online" }
    var hostId by remember { mutableStateOf(hosts.firstOrNull()?.id.orEmpty()) }
    val host = hosts.find { it.id == hostId }
    var project by remember(hostId) { mutableStateOf(host?.catalog?.projects?.firstOrNull { it.kind != "ssh" && !it.archived }?.id.orEmpty()) }
    AlertDialog(onDismissRequest = { if (!state.busy) dismiss() }, title = { Text("新建任务") }, confirmButton = {}, dismissButton = { TextButton(onClick = dismiss, enabled = !state.busy) { Text("取消") } }, text = {
        Column(Modifier.heightIn(max = 560.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Choice("电脑", hostId, hosts.map { it.id to it.name }) { hostId = it }
            Choice("项目", project, host?.catalog?.projects.orEmpty().filter { it.kind != "ssh" && !it.archived }.map { it.id to it.name }) { project = it }
            if (host != null && project.isNotEmpty()) key(hostId) { ModelConfig(host.catalog, null, null, false, "medium") { provider, model, reasoning, thinking -> controller.create(hostId, project, provider, model, reasoning, thinking, dismiss) } }
            if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    })
}
