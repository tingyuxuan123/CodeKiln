package io.github.tingyuxuan123.codekiln.ui.conversation

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.ApprovalDecision
import io.codekiln.kit.CatalogSession
import io.codekiln.kit.FileUpload
import io.codekiln.kit.ImageUpload
import io.codekiln.kit.SlashCommand
import io.github.tingyuxuan123.codekiln.ComputerUi
import io.github.tingyuxuan123.codekiln.RemoteImageData
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.Selection
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.EnsoTopBar
import io.github.tingyuxuan123.codekiln.ui.common.GlyphButton
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.inbox.contextLabel

@Composable
internal fun ConversationScreen(
    state: RemoteUiState,
    selection: Selection,
    onBack: () -> Unit,
    onApprove: (String, ApprovalDecision) -> Unit,
    onAnswer: (String, String) -> Unit,
    onAbort: () -> Unit,
    onSend: (String, List<ImageUpload>, Boolean, () -> Unit) -> Unit,
    onEnqueue: (String, List<ImageUpload>) -> Unit,
    onHistory: () -> Unit,
    onReload: () -> Unit,
    onModels: () -> Unit,
    onFatal: (String) -> Unit,
    options: TimelineOptions = TimelineOptions(),
    onOpenWorkspace: (WorkspaceSheetTab) -> Unit = {},
    onFetchImage: (suspend (String) -> RemoteImageData)? = null,
    onSaveImage: ((PreviewImagePayload) -> Unit)? = null,
    onShareImage: ((PreviewImagePayload) -> Unit)? = null,
    onSendWithFiles: ((String, List<ImageUpload>, List<FileUpload>, Boolean, () -> Unit) -> Unit)? = null,
    onEnqueueWithFiles: ((String, List<ImageUpload>, List<FileUpload>, () -> Unit) -> Unit)? = null,
) {
    val host: ComputerUi? = state.computers.find { it.id == selection.hostId }
    val session: CatalogSession? = host?.catalog?.sessions?.find { it.id == selection.sessionId }
    val view = state.session
    // Keep drafts across Activity recreation without putting file/image bytes in a saved-state Bundle.
    var draft by retain(selection) { mutableStateOf("") }
    var images by retain(selection) { mutableStateOf(emptyList<ImageUpload>()) }
    var files by retain(selection) { mutableStateOf(emptyList<FileUpload>()) }
    var preview by remember(selection) { mutableStateOf<PreviewImagePayload?>(null) }
    val listState = key(selection) { rememberLazyListState() }
    var followTail by rememberSaveable(selection) { mutableStateOf(true) }
    val online = host?.connection?.status == "online"
    val running = view?.status == "running" || view?.status == "starting" || session?.status == "running"
    val commands: List<SlashCommand> = (view?.commands.orEmpty() + session?.slashCommands.orEmpty()).distinctBy { it.name }

    // Keep the composer state and scroll position alive, but remove the editor from focus while viewing.
    BackHandler(enabled = preview != null) { preview = null }
    val image = preview
    if (image != null) {
        ImagePreviewScreen(
            payload = image,
            onBack = { preview = null },
            onSave = { onSaveImage?.invoke(image) },
            onShare = { onShareImage?.invoke(image) },
        )
        return
    }

    Column(Modifier.fillMaxSize().background(Enso.colors.page).navigationBarsPadding().imePadding()) {
        EnsoTopBar(
            title = session?.title?.ifBlank { "未命名会话" } ?: "会话",
            subtitle = listOfNotNull(session?.projectName, host?.name).joinToString(" · ").ifBlank { null },
            onBack = onBack,
            actions = {
                GlyphButton(EnsoIcon.Files, "文件与产出", { onOpenWorkspace(WorkspaceSheetTab.FILES) }, enabled = online)
                GlyphButton(EnsoIcon.More, "会话工作台", { onOpenWorkspace(WorkspaceSheetTab.QUEUE) }, enabled = online)
            },
        )

        // 仅在异常/断连时浮现轻警告条；在线时不再常驻占行显示底层网络遥测。
        if (host != null && !online) {
            Row(
                Modifier
                    .padding(horizontal = 12.dp, vertical = 2.dp)
                    .fillMaxWidth()
                    .clip(Enso.controlRadius)
                    .background(Enso.colors.yellow.copy(alpha = 0.14f))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Glyph(EnsoIcon.WifiOff, Modifier.size(14.dp), Enso.colors.yellow)
                Text(
                    if (host.connection.status == "connecting") "${host.name} 正在重连…" else "${host.name} 当前离线，仅可浏览已加载记录",
                    style = ensoText(12, 16),
                    color = Enso.colors.yellow,
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
        }

        // 单行上下文条：模型 / 上下文 / 待发 / 任务 / 目标全部收进一行，把纵向空间还给正文。
        Row(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(start = 12.dp, end = 12.dp, top = 2.dp, bottom = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            session?.let { s ->
                PillBox(onClick = if (online) onModels else null) {
                    PillText(modelLine(host, s), Enso.colors.ink, weight = FontWeight.Medium)
                    Glyph(EnsoIcon.Down, Modifier.size(12.dp).padding(start = 3.dp), Enso.colors.faint)
                }
                contextLabel(s)?.let {
                    PillBox(onClick = if (online) ({ onOpenWorkspace(WorkspaceSheetTab.FILES) }) else null) {
                        PillText(it, mono = true)
                    }
                }
                if (s.queued.isNotEmpty()) {
                    PillBox(onClick = if (online) ({ onOpenWorkspace(WorkspaceSheetTab.QUEUE) }) else null) {
                        PillText("待发 ${s.queued.size}")
                    }
                }
            }
            val tasks = (view?.backgroundTasks?.count { it.status == "running" } ?: 0) + (view?.subagents?.count { it.status == "running" } ?: 0)
            if (tasks > 0) {
                PillBox(onClick = if (online) ({ onOpenWorkspace(WorkspaceSheetTab.TASKS) }) else null) {
                    PillText("任务 $tasks", Enso.colors.blue)
                }
            }
            if (view?.compaction != null) {
                PillBox { PillText("压缩中", Enso.colors.yellow) }
            }
        }

        // 目标单独一行：它决定这一轮在为什么忙，不能被横向滚动的胶囊挤出去。
        session?.goal?.let { goal ->
            Row(
                Modifier
                    .padding(horizontal = 12.dp)
                    .padding(bottom = 6.dp)
                    .fillMaxWidth()
                    .clip(Enso.controlRadius)
                    .background(Enso.colors.card)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(goalColor(goal.status)))
                Text(
                    goal.text,
                    style = ensoText(12, 17),
                    color = Enso.colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                )
                Text("第 ${goal.autoTurns} 轮", style = ensoText(11, 15, font = Enso.mono), color = Enso.colors.dim)
            }
        }

        Box(Modifier.weight(1f)) {
            if (view == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (!state.sessionOpenFailed) {
                        Glyph(EnsoIcon.Loader, Modifier.size(22.dp), Enso.colors.dim, "正在读取会话")
                    } else {
                        Text("重新读取会话", style = ensoText(14, 20), color = Enso.colors.ink, modifier = Modifier.clickable(onClick = onReload))
                    }
                }
            } else {
                LaunchedEffect(listState) {
                    // Follow measured content, including async history, growing Markdown and the running row.
                    // A gesture, a history request or opening details pauses following until the end is visible again.
                    snapshotFlow { listState.layoutInfo to listState.isScrollInProgress }.collect { (layout, moving) ->
                        if (layout.totalItemsCount == 0) return@collect
                        if (moving || !listState.canScrollForward) {
                            followTail = !listState.canScrollForward
                        } else if (followTail) {
                            val last = layout.totalItemsCount - 1
                            val visible = layout.visibleItemsInfo.lastOrNull()
                            // If the last item itself exceeds the viewport, target its end, not its top.
                            listState.requestScrollToItem(last, visible?.takeIf { it.index == last }?.size ?: 0)
                        }
                    }
                }
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.Bottom),
                ) {
                    if (view.hasMoreHistory) {
                        item(key = "history") {
                            Text(
                                "加载更早消息",
                                style = ensoText(13, 18),
                                color = Enso.colors.dim,
                                modifier = Modifier.fillMaxWidth().clickable {
                                    followTail = false
                                    onHistory()
                                }.padding(vertical = 4.dp),
                            )
                        }
                    }
                    val entries = view.messages.toSortedMap().entries.toList()
                    items(entries, key = { it.key }) { (index, message) ->
                        MessageBlock(
                            message = message,
                            outputs = view.toolOutput,
                            options = options,
                            live = running && index == entries.lastOrNull()?.key,
                            onExpand = { followTail = false },
                            onFetchImage = onFetchImage,
                            onPreviewImage = { preview = it },
                            onSaveImage = onSaveImage,
                            onShareImage = onShareImage,
                        )
                    }
                    view.error?.let { error ->
                        item(key = "error") {
                            Text(error, style = ensoText(13, 19), color = Enso.colors.red)
                        }
                    }
                    // 运行中指示器独立成项：最后一条是工具结果时也照样可见。
                    if (running) {
                        item(key = "running") { RunningIndicator() }
                    }
                }
            }
        }

        ApprovalAskPanel(
            approvals = view?.approvals.orEmpty(),
            asks = view?.asks.orEmpty(),
            enabled = !state.busy && online,
            onApprove = onApprove,
            onAnswer = onAnswer,
        )

        ComposerBar(
            running = running,
            commands = commands,
            draft = draft,
            onDraft = { draft = it },
            images = images,
            onImages = { images = it },
            files = files,
            onFiles = if (onSendWithFiles != null) ({ files = it }) else null,
            enabled = !state.busy && online,
            onSend = {
                val clear = { draft = ""; images = emptyList(); files = emptyList() }
                onSendWithFiles?.invoke(draft, images, files, false, clear) ?: onSend(draft, images, false, clear)
            },
            onSteer = {
                val clear = { draft = ""; images = emptyList(); files = emptyList() }
                onSendWithFiles?.invoke(draft, images, files, true, clear) ?: onSend(draft, images, true, clear)
            },
            onEnqueue = {
                val clear = { draft = ""; images = emptyList(); files = emptyList() }
                if (onEnqueueWithFiles != null) {
                    onEnqueueWithFiles(draft, images, files, clear)
                } else {
                    onEnqueue(draft, images)
                    clear()
                }
            },
            onAbort = onAbort,
            onFail = onFatal,
        )
    }
}

private fun modelLine(host: ComputerUi?, session: CatalogSession): String {
    val provider = host?.catalog?.providers?.firstOrNull { it.id == session.providerId }
    val label = provider?.models?.firstOrNull { it.id == session.modelId }?.label
        ?.let { full -> provider.name.takeIf { full.startsWith("$it ") }?.let { full.removePrefix("$it ") } ?: full }
        ?: session.modelId
    if (label.isBlank()) return "未设置模型"
    return if (session.reasoningEnabled) "$label · 思考 ${session.thinkingLevel}" else label
}

@Composable
private fun goalColor(status: String) = when (status) {
    "active", "paused", "waiting" -> Enso.colors.yellow
    "completed" -> Enso.colors.green
    "blocked" -> Enso.colors.red
    else -> Enso.colors.dim
}

@Composable
private fun PillBox(onClick: (() -> Unit)? = null, content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier
            .clip(Enso.pillShape)
            .background(Enso.colors.card)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
private fun PillText(
    text: String,
    color: androidx.compose.ui.graphics.Color? = null,
    mono: Boolean = false,
    weight: FontWeight = FontWeight.Normal,
    modifier: Modifier = Modifier,
) {
    Text(
        text,
        style = ensoText(12, 16, weight = weight, font = if (mono) Enso.mono else androidx.compose.ui.text.font.FontFamily.SansSerif),
        color = color ?: Enso.colors.ink2,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier,
    )
}
