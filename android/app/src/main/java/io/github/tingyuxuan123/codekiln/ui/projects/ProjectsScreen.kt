package io.github.tingyuxuan123.codekiln.ui.projects

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogSession
import io.github.tingyuxuan123.codekiln.ComputerUi
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.EnsoChip
import io.github.tingyuxuan123.codekiln.ui.common.EnsoTopBar
import io.github.tingyuxuan123.codekiln.ui.common.SectionLabel
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

private data class ProjectEntry(
    val host: ComputerUi,
    val project: CatalogProject,
    val groupName: String,
    val sessions: List<CatalogSession>,
)

/**
 * 05 · 项目列表（一级 Tab）：
 * - 按项目（而非机器）组织工作；
 * - 每行右侧提供 `+` 快捷新建按钮，点一下直接在该项目下开聊，0 步选电脑；
 * - 多台电脑时提供顶部按电脑轻筛选，单台电脑时自动隐藏。
 */
@Composable
internal fun ProjectsScreen(
    state: RemoteUiState,
    onOpenSession: (ComputerUi, CatalogSession) -> Unit,
    onNewInProject: (hostId: String, projectId: String) -> Unit,
) {
    var hostFilter by remember { mutableStateOf("all") }
    var query by remember { mutableStateOf("") }
    var showArchived by remember { mutableStateOf(false) }

    val onlineHosts = state.computers.filter { it.connection.status == "online" }
    val allEntries = state.computers.flatMap { host ->
        val groupMap = host.catalog.projectGroups.associate { it.id to it.name }
        host.catalog.projects.map { proj ->
            ProjectEntry(
                host = host,
                project = proj,
                groupName = proj.groupId?.let { groupMap[it] } ?: "未分组项目",
                sessions = host.catalog.sessions
                    .filter { !it.archived && it.projectId == proj.id }
                    .sortedByDescending { it.updatedAt },
            )
        }
    }

    val activeEntries = allEntries.filter { entry ->
        !entry.project.archived &&
            (hostFilter == "all" || entry.host.id == hostFilter) &&
            (query.isBlank() ||
                entry.project.name.contains(query.trim(), ignoreCase = true) ||
                entry.host.name.contains(query.trim(), ignoreCase = true))
    }
    val archivedEntries = allEntries.filter { it.project.archived }
    val grouped = activeEntries.groupBy { it.groupName }

    Column(Modifier.fillMaxSize().background(Enso.colors.page)) {
        EnsoTopBar(title = "项目", subtitle = "${activeEntries.size} 个活跃项目 · 点 + 直接开聊")

        Column(Modifier.padding(horizontal = Enso.gutter)) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(40.dp)
                    .clip(Enso.controlRadius)
                    .background(Enso.colors.card)
                    .border(1.dp, Enso.colors.line, Enso.controlRadius)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Glyph(EnsoIcon.Search, Modifier.size(16.dp), Enso.colors.faint)
                Box(Modifier.weight(1f).padding(start = 8.dp)) {
                    if (query.isEmpty()) Text("搜索项目名或电脑", style = ensoText(14, 19), color = Enso.colors.faint, maxLines = 1)
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = ensoText(14, 19).copy(color = Enso.colors.ink),
                        cursorBrush = SolidColor(Enso.colors.ink),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            if (onlineHosts.size > 1) {
                Row(
                    Modifier.padding(top = 10.dp).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    EnsoChip("全部电脑", hostFilter == "all", { hostFilter = "all" })
                    onlineHosts.forEach { host ->
                        EnsoChip(host.name, hostFilter == host.id, { hostFilter = host.id })
                    }
                }
            }
        }

        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(start = Enso.gutter, end = Enso.gutter, top = 14.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (activeEntries.isEmpty()) {
                item(key = "empty") {
                    Text(
                        if (query.isBlank()) "在线电脑还没有可用项目。" else "没有匹配的项目",
                        style = ensoText(14, 20),
                        color = Enso.colors.dim,
                        modifier = Modifier.fillMaxWidth().padding(top = 40.dp),
                    )
                }
            }

            grouped.forEach { (groupName, rows) ->
                item(key = "group-$groupName") {
                    SectionLabel("$groupName · ${rows.size}")
                    Spacer(Modifier.height(6.dp))
                    Column(Modifier.fillMaxWidth().ensoCard().padding(horizontal = 14.dp)) {
                        rows.forEachIndexed { index, entry ->
                            ProjectRow(
                                entry = entry,
                                onOpen = {
                                    val latest = entry.sessions.firstOrNull()
                                    if (latest != null) {
                                        onOpenSession(entry.host, latest)
                                    } else if (entry.project.kind != "ssh" && entry.host.connection.status == "online") {
                                        onNewInProject(entry.host.id, entry.project.id)
                                    }
                                },
                                onNew = { onNewInProject(entry.host.id, entry.project.id) },
                            )
                            if (index < rows.size - 1) {
                                Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                            }
                        }
                    }
                }
            }

            if (archivedEntries.isNotEmpty()) {
                item(key = "archived") {
                    Column(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .ensoCard()
                                .clickable { showArchived = !showArchived }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Glyph(EnsoIcon.Archive, Modifier.size(16.dp), Enso.colors.dim)
                            Text(
                                "已归档项目（${archivedEntries.size}）",
                                style = ensoText(13, 18),
                                color = Enso.colors.dim,
                                modifier = Modifier.weight(1f).padding(start = 8.dp),
                            )
                            Glyph(if (showArchived) EnsoIcon.Up else EnsoIcon.Down, Modifier.size(16.dp), Enso.colors.faint)
                        }
                        if (showArchived) {
                            Column(Modifier.padding(top = 6.dp).fillMaxWidth().ensoCard().padding(horizontal = 14.dp)) {
                                archivedEntries.forEachIndexed { i, entry ->
                                    Row(
                                        Modifier.fillMaxWidth().padding(vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(entry.project.name, style = ensoText(13, 18), color = Enso.colors.dim, modifier = Modifier.weight(1f))
                                        Text(entry.host.name, style = ensoText(12, 16), color = Enso.colors.faint)
                                    }
                                    if (i < archivedEntries.size - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProjectRow(
    entry: ProjectEntry,
    onOpen: () -> Unit,
    onNew: () -> Unit,
) {
    val isSsh = entry.project.kind == "ssh"
    val online = entry.host.connection.status == "online"
    val pending = entry.sessions.sumOf { it.pendingTotal }
    val running = entry.sessions.count { it.status == "running" }

    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    entry.project.name,
                    style = ensoText(15, 21, FontWeight.Medium),
                    color = Enso.colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (pending > 0) {
                    Spacer(Modifier.width(6.dp))
                    BadgeText("$pending 待处理", Enso.colors.red)
                } else if (running > 0) {
                    Spacer(Modifier.width(6.dp))
                    BadgeText("运行中", Enso.colors.blue)
                }
                if (isSsh) {
                    Spacer(Modifier.width(6.dp))
                    Box(Modifier.clip(Enso.pillShape).background(Enso.colors.card2).padding(horizontal = 6.dp, vertical = 2.dp)) {
                        Text("SSH", style = ensoText(10, 14, font = Enso.mono), color = Enso.colors.dim)
                    }
                }
            }
            Text(
                buildString {
                    append(entry.host.name)
                    append(" · ")
                    when {
                        entry.sessions.isNotEmpty() -> append("${entry.sessions.size} 个会话")
                        isSsh -> append("仅桌面新建")
                        else -> append("暂无会话")
                    }
                },
                style = ensoText(12, 16),
                color = Enso.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 3.dp),
            )
        }
        Spacer(Modifier.width(10.dp))
        if (!isSsh && online) {
            Box(
                Modifier
                    .size(36.dp)
                    .clip(CircleShape)
                    .background(Enso.colors.card2)
                    .clickable(onClick = onNew),
                contentAlignment = Alignment.Center,
            ) {
                Glyph(EnsoIcon.Plus, Modifier.size(18.dp), Enso.colors.ink, "在 ${entry.project.name} 新建会话")
            }
        } else {
            Glyph(EnsoIcon.Right, Modifier.size(16.dp), Enso.colors.faint)
        }
    }
}

@Composable
private fun BadgeText(text: String, color: androidx.compose.ui.graphics.Color) {
    Box(
        Modifier
            .clip(Enso.pillShape)
            .background(color.copy(alpha = 0.14f))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(text, style = ensoText(10, 14, FontWeight.Medium), color = color)
    }
}
