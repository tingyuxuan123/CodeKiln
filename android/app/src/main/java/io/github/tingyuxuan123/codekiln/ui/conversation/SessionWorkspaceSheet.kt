package io.github.tingyuxuan123.codekiln.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.CatalogSession
import io.codekiln.kit.SessionView
import io.github.tingyuxuan123.codekiln.SessionFileEntry
import io.github.tingyuxuan123.codekiln.storage.RemoteFileStore
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.SectionLabel
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.inbox.contextLabel
import io.github.tingyuxuan123.codekiln.ui.settings.formatBytes
import kotlinx.coroutines.launch
import java.io.File

internal enum class WorkspaceSheetTab { FILES, QUEUE, TASKS }

/**
 * 12 · 会话工作台 BottomSheet：
 * - 文件与产出：调用 `files.list` + `files.read` 下载改完的任意文件并直接打开/转发；
 * - 待发队列：插话发 / 删除；
 * - 后台任务与子代理：查看进度与停止；
 * - 会话维护：压缩上下文 / 重试本轮 / 回退上轮 / 切换模型。
 */
@Composable
internal fun SessionWorkspaceSheetContent(
    session: CatalogSession?,
    view: SessionView?,
    initialTab: WorkspaceSheetTab,
    onListFiles: suspend () -> List<SessionFileEntry>,
    onDownloadFile: suspend (SessionFileEntry) -> File,
    onRemoveQueue: (String) -> Unit,
    onInterruptQueue: (String) -> Unit,
    onStopTask: (String) -> Unit,
    onStopSubagent: (String) -> Unit,
    onCompact: () -> Unit,
    onRetry: () -> Unit,
    onRewind: () -> Unit,
    onOpenModels: () -> Unit,
    onNotify: (String) -> Unit,
    onFail: (String) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var tab by remember(initialTab) { mutableStateOf(initialTab) }
    var files by remember { mutableStateOf<List<SessionFileEntry>>(emptyList()) }
    var loadingFiles by remember { mutableStateOf(false) }
    var downloadingId by remember { mutableStateOf<String?>(null) }
    var downloadedIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    LaunchedEffect(tab) {
        if (tab == WorkspaceSheetTab.FILES) {
            loadingFiles = true
            try {
                files = onListFiles()
                downloadedIds = files.filter { RemoteFileStore.findArtifact(context, it.id, it.name) != null }.map { it.id }.toSet()
            } catch (e: Exception) {
                onFail(e.message ?: "读取产出文件失败")
            } finally {
                loadingFiles = false
            }
        }
    }

    val queued = session?.queued.orEmpty()
    val tasksCount = (view?.backgroundTasks?.size ?: 0) + (view?.subagents?.size ?: 0)

    Column(
        Modifier
            .fillMaxWidth()
            .heightIn(max = 580.dp)
            .padding(horizontal = 16.dp)
            .padding(bottom = 24.dp),
    ) {
        Text("会话工作台", style = ensoText(17, 23, FontWeight.SemiBold), color = Enso.colors.ink)
        session?.let { contextLabel(it) }?.let { usage ->
            Text("上下文 $usage", style = ensoText(12, 16, font = Enso.mono), color = Enso.colors.dim, modifier = Modifier.padding(top = 2.dp))
        }

        // 三分段 Tab
        Row(
            Modifier
                .fillMaxWidth()
                .padding(top = 12.dp)
                .clip(Enso.pillShape)
                .background(Enso.colors.card2)
                .padding(4.dp),
        ) {
            SegmentTab("文件 (${files.size})", tab == WorkspaceSheetTab.FILES, Modifier.weight(1f)) { tab = WorkspaceSheetTab.FILES }
            SegmentTab("队列 (${queued.size})", tab == WorkspaceSheetTab.QUEUE, Modifier.weight(1f)) { tab = WorkspaceSheetTab.QUEUE }
            SegmentTab("任务 ($tasksCount)", tab == WorkspaceSheetTab.TASKS, Modifier.weight(1f)) { tab = WorkspaceSheetTab.TASKS }
        }

        Column(Modifier.weight(1f, fill = false).padding(top = 12.dp).verticalScroll(rememberScrollState())) {
            when (tab) {
                WorkspaceSheetTab.FILES -> {
                    when {
                        loadingFiles -> Text("正在读取会话涉及的文件…", style = ensoText(13, 19), color = Enso.colors.dim, modifier = Modifier.padding(vertical = 16.dp))
                        files.isEmpty() -> Text("当前会话还没有可下载的工作区文件或产出。", style = ensoText(13, 19), color = Enso.colors.dim, modifier = Modifier.padding(vertical = 16.dp))
                        else -> {
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .clip(Enso.cardRadius)
                                    .background(Enso.colors.page)
                                    .border(1.dp, Enso.colors.line, Enso.cardRadius)
                                    .padding(horizontal = 12.dp),
                            ) {
                                files.forEachIndexed { idx, entry ->
                                    val isSaved = entry.id in downloadedIds
                                    val isDownloading = downloadingId == entry.id
                                    Row(
                                        Modifier.fillMaxWidth().padding(vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Glyph(EnsoIcon.FileText, Modifier.size(16.dp), Enso.colors.dim)
                                        Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                            Text(entry.name, style = ensoText(13, 18, FontWeight.Medium), color = Enso.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            Text("${entry.rel} · ${formatBytes(entry.size)}", style = ensoText(11, 15, font = Enso.mono), color = Enso.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                        Box(
                                            Modifier
                                                .height(30.dp)
                                                .clip(Enso.pillShape)
                                                .background(if (isSaved) Enso.colors.green.copy(alpha = 0.14f) else Enso.colors.card)
                                                .clickable(enabled = !isDownloading) {
                                                    scope.launch {
                                                        try {
                                                            val existing = RemoteFileStore.findArtifact(context, entry.id, entry.name)
                                                            val local = existing ?: run {
                                                                downloadingId = entry.id
                                                                onDownloadFile(entry).also {
                                                                    downloadedIds = downloadedIds + entry.id
                                                                    onNotify("已下载 ${entry.name}")
                                                                }
                                                            }
                                                            RemoteFileStore.openFile(context, local)
                                                        } catch (e: Exception) {
                                                            onFail(e.message ?: "下载失败")
                                                        } finally {
                                                            downloadingId = null
                                                        }
                                                    }
                                                }
                                                .padding(horizontal = 10.dp),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Text(
                                                when {
                                                    isDownloading -> "下载中…"
                                                    isSaved -> "打开"
                                                    else -> "下载"
                                                },
                                                style = ensoText(11, 15, FontWeight.Medium),
                                                color = if (isSaved) Enso.colors.green else Enso.colors.ink,
                                            )
                                        }
                                        Spacer(Modifier.width(6.dp))
                                        Box(
                                            Modifier
                                                .size(30.dp)
                                                .clip(CircleShape)
                                                .background(Enso.colors.card)
                                                .clickable(enabled = !isDownloading) {
                                                    scope.launch {
                                                        try {
                                                            val local = RemoteFileStore.findArtifact(context, entry.id, entry.name) ?: run {
                                                                downloadingId = entry.id
                                                                onDownloadFile(entry).also { downloadedIds = downloadedIds + entry.id }
                                                            }
                                                            RemoteFileStore.shareFile(context, local)
                                                        } catch (e: Exception) {
                                                            onFail(e.message ?: "转发失败")
                                                        } finally {
                                                            downloadingId = null
                                                        }
                                                    }
                                                },
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Glyph(EnsoIcon.Share, Modifier.size(13.dp), Enso.colors.ink2, "转发文件")
                                        }
                                    }
                                    if (idx < files.size - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                                }
                            }
                            Text(
                                "AI 改过或产出的工作区文件可直接拉取到手机（单文件上限 32 MiB）。",
                                style = ensoText(11, 16),
                                color = Enso.colors.dim,
                                modifier = Modifier.padding(top = 8.dp),
                            )
                        }
                    }
                }

                WorkspaceSheetTab.QUEUE -> {
                    if (queued.isEmpty()) {
                        Text("当前没有排队待发的消息。", style = ensoText(13, 19), color = Enso.colors.dim, modifier = Modifier.padding(vertical = 16.dp))
                    } else {
                        queued.forEachIndexed { idx, item ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 8.dp)
                                    .clip(Enso.controlRadius)
                                    .background(Enso.colors.page)
                                    .border(1.dp, Enso.colors.line, Enso.controlRadius)
                                    .padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("${idx + 1}", style = ensoText(11, 15, font = Enso.mono), color = Enso.colors.dim, modifier = Modifier.padding(end = 8.dp))
                                Text(item.text.ifBlank { "[图片消息]" }, style = ensoText(13, 18), color = Enso.colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                Spacer(Modifier.width(8.dp))
                                Box(
                                    Modifier
                                        .height(28.dp)
                                        .clip(Enso.pillShape)
                                        .background(Enso.colors.card)
                                        .clickable { onInterruptQueue(item.id) }
                                        .padding(horizontal = 10.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text("插话发", style = ensoText(11, 15, FontWeight.Medium), color = Enso.colors.ink)
                                }
                                Spacer(Modifier.width(4.dp))
                                Box(
                                    Modifier.size(28.dp).clip(CircleShape).clickable { onRemoveQueue(item.id) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Glyph(EnsoIcon.Trash, Modifier.size(14.dp), Enso.colors.dim, "删除")
                                }
                            }
                        }
                    }
                }

                WorkspaceSheetTab.TASKS -> {
                    val tasks = view?.backgroundTasks.orEmpty()
                    val agents = view?.subagents.orEmpty()
                    if (tasks.isEmpty() && agents.isEmpty()) {
                        Text("当前没有运行中的后台任务或子代理。", style = ensoText(13, 19), color = Enso.colors.dim, modifier = Modifier.padding(vertical = 16.dp))
                    } else {
                        agents.forEach { agent ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 8.dp)
                                    .clip(Enso.controlRadius)
                                    .background(Enso.colors.page)
                                    .border(1.dp, Enso.colors.line, Enso.controlRadius)
                                    .padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(Modifier.size(7.dp).clip(CircleShape).background(if (agent.status == "running") Enso.colors.blue else Enso.colors.green))
                                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                    Text(agent.description.ifBlank { "子代理" }, style = ensoText(13, 18, FontWeight.Medium), color = Enso.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(agent.currentActivity.ifBlank { "第 ${agent.steps} 步 · ${agent.status}" }, style = ensoText(11, 15), color = Enso.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                if (agent.status == "running") {
                                    Text("停止", style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.red, modifier = Modifier.clickable { onStopSubagent(agent.id) })
                                }
                            }
                        }
                        tasks.forEach { task ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(bottom = 8.dp)
                                    .clip(Enso.controlRadius)
                                    .background(Enso.colors.page)
                                    .border(1.dp, Enso.colors.line, Enso.controlRadius)
                                    .padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(Modifier.size(7.dp).clip(CircleShape).background(if (task.status == "running") Enso.colors.blue else Enso.colors.green))
                                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                    Text(task.command, style = ensoText(12, 17, font = Enso.mono), color = Enso.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    if (task.tail.isNotBlank()) {
                                        Text(task.tail.lineSequence().lastOrNull().orEmpty(), style = ensoText(11, 15, font = Enso.mono), color = Enso.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                                if (task.status == "running") {
                                    Text("停止", style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.red, modifier = Modifier.clickable { onStopTask(task.taskId) })
                                }
                            }
                        }
                    }
                }
            }

            // 会话维护快捷动作
            Box(Modifier.padding(top = 14.dp, bottom = 10.dp).fillMaxWidth().height(1.dp).background(Enso.colors.line))
            SectionLabel("会话维护")
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MaintenanceTile(EnsoIcon.Compress, "压缩上下文", Modifier.weight(1f), onCompact)
                MaintenanceTile(EnsoIcon.Retry, "重试本轮", Modifier.weight(1f), onRetry)
                MaintenanceTile(EnsoIcon.Rewind, "回退上轮", Modifier.weight(1f), onRewind)
                MaintenanceTile(EnsoIcon.Cpu, "切换模型", Modifier.weight(1f), onOpenModels)
            }
        }
    }
}

@Composable
private fun SegmentTab(label: String, active: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Box(
        modifier
            .height(32.dp)
            .clip(Enso.pillShape)
            .background(if (active) Enso.colors.pill else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, style = ensoText(12, 16, FontWeight.Medium), color = if (active) Enso.colors.pillInk else Enso.colors.ink2, maxLines = 1)
    }
}

@Composable
private fun MaintenanceTile(icon: EnsoIcon, label: String, modifier: Modifier, onClick: () -> Unit) {
    Column(
        modifier
            .clip(Enso.controlRadius)
            .background(Enso.colors.page)
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Glyph(icon, Modifier.size(16.dp), Enso.colors.ink2)
        Text(label, style = ensoText(11, 15), color = Enso.colors.ink2, maxLines = 1, modifier = Modifier.padding(top = 5.dp))
    }
}
