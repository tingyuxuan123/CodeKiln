package io.github.tingyuxuan123.codekiln.ui.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.ZeroCornerSize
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
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
import kotlin.math.ceil

private val filters = listOf(
    Triple(InboxFilter.ALL, "全部", null),
    Triple(InboxFilter.ATTENTION, "待处理", "attention"),
    Triple(InboxFilter.RUNNING, "运行中", "running"),
)

/**
 * 04 · 会话收件箱（一级 Tab）：
 * - 顶栏右侧轻量「在线状态胶囊」入口，点击进入二级「我的电脑」；
 * - 筛选标签与分组命名统一为「待处理」；
 * - 右下角拇指区悬浮「+ 新会话」直达零前置配置新建会话。
 */
@Composable
internal fun InboxScreen(
    state: RemoteUiState,
    onOpen: (ComputerUi, CatalogSession) -> Unit,
    onNewTask: () -> Unit,
    onOpenComputers: () -> Unit,
    onRefresh: () -> Unit,
    onReconnect: (String) -> Unit,
) {
    var filter by remember { mutableStateOf(InboxFilter.ALL) }
    var query by remember { mutableStateOf("") }
    val counts = inboxCounts(state.computers)
    val sections = inboxSections(state.computers, filter, query)
    val online = state.computers.filter { it.connection.status == "online" }
    val offline = state.computers.filter { it.connection.status != "online" }

    Box(Modifier.fillMaxSize().background(Enso.colors.page)) {
        Column(Modifier.fillMaxSize()) {
            EnsoTopBar(
                title = "CodeKiln",
                actions = {
                    Row(
                        Modifier
                            .padding(end = 6.dp)
                            .height(32.dp)
                            .clip(Enso.pillShape)
                            .background(Enso.colors.card)
                            .border(1.dp, Enso.colors.line, Enso.pillShape)
                            .clickable(onClick = onOpenComputers)
                            .padding(horizontal = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(
                                    when {
                                        online.isEmpty() -> Enso.colors.red
                                        offline.isNotEmpty() -> Enso.colors.yellow
                                        else -> Enso.colors.green
                                    },
                                ),
                        )
                        Text(
                            "${online.size}/${state.computers.size} 台在线",
                            style = ensoText(12, 16, FontWeight.Medium),
                            color = Enso.colors.ink2,
                            modifier = Modifier.padding(start = 6.dp),
                        )
                        Glyph(EnsoIcon.Right, Modifier.size(14.dp).padding(start = 2.dp), Enso.colors.faint)
                    }
                },
            )

            Column(Modifier.padding(horizontal = Enso.gutter)) {
                SearchField(query) { query = it }
                Row(
                    Modifier.padding(top = 10.dp).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    filters.forEach { (id, label, countKey) ->
                        val count = when (countKey) {
                            "attention" -> counts.attention.takeIf { it > 0 }?.toString()
                            "running" -> counts.running.takeIf { it > 0 }?.toString()
                            else -> null
                        }
                        EnsoChip(label, filter == id, { filter = id }, suffix = count)
                    }
                    if (online.isNotEmpty()) {
                        Box(
                            Modifier
                                .height(36.dp)
                                .clip(Enso.pillShape)
                                .clickable(onClick = onRefresh)
                                .padding(horizontal = 10.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Glyph(EnsoIcon.Refresh, Modifier.size(16.dp), Enso.colors.dim, "刷新")
                        }
                    }
                }
            }

            val listGap = 12.dp
            LazyColumn(
                Modifier.weight(1f),
                contentPadding = PaddingValues(start = Enso.gutter, end = Enso.gutter, top = 14.dp, bottom = 84.dp),
            ) {
                if (offline.isNotEmpty()) {
                    item(key = "offline-banner") {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clip(Enso.cardRadius)
                                .background(Enso.colors.card2)
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Glyph(EnsoIcon.WifiOff, Modifier.size(15.dp), Enso.colors.dim)
                            Text(
                                offline.joinToString("、") { it.name } + " 离线",
                                style = ensoText(13, 18),
                                color = Enso.colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f).padding(horizontal = 10.dp),
                            )
                            Text(
                                "重连",
                                style = ensoText(13, 18, FontWeight.Medium),
                                color = Enso.colors.ink,
                                modifier = Modifier.clickable { offline.first().let { onReconnect(it.id) } },
                            )
                        }
                    }
                }

                if (sections.isEmpty()) {
                    item(key = "empty") {
                        val gap = if (offline.isEmpty()) 0.dp else listGap
                        Text(
                            if (query.isBlank()) "这里还很安静。点右下角「新会话」即可立刻开始。" else "没有匹配的会话",
                            style = ensoText(14, 20),
                            color = Enso.colors.dim,
                            modifier = Modifier.fillMaxWidth().padding(top = 40.dp + gap),
                        )
                    }
                }

                var lastKind: InboxSection? = null
                sections.forEachIndexed { groupIndex, group ->
                    if (group.kind != lastKind) {
                        lastKind = group.kind
                        val gap = if (groupIndex == 0 && offline.isEmpty()) 0.dp else listGap
                        item(key = "label-${group.kind}-${group.host.id}") {
                            SectionLabel(
                                when (group.kind) {
                                    InboxSection.ATTENTION -> "待你处理"
                                    InboxSection.RUNNING -> "运行中"
                                    InboxSection.RESTING -> "最近空闲"
                                    InboxSection.PROJECT -> group.projectName
                                },
                                Modifier.padding(top = gap + 2.dp),
                            )
                        }
                    }
                    if (group.kind == InboxSection.ATTENTION) {
                        items(group.sessions, key = { "a-${group.host.id}-${it.id}" }) { session ->
                            Box(Modifier.padding(top = listGap)) {
                                AttentionCard(group.host, session) { onOpen(group.host, session) }
                            }
                        }
                    } else {
                        itemsIndexed(
                            group.sessions,
                            key = { _, session -> "row-${group.kind}-${group.host.id}-${session.id}" },
                            contentType = { _, _ -> "session-row" },
                        ) { index, session ->
                            val first = index == 0
                            val last = index == group.sessions.lastIndex
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .padding(top = if (first) listGap else 0.dp)
                                    .groupCardRow(first = first, last = last)
                                    .padding(horizontal = 14.dp),
                            ) {
                                SessionRow(group.host, session) { onOpen(group.host, session) }
                                if (!last) {
                                    Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                                }
                            }
                        }
                    }
                }
            }
        }

        // 右下角拇指区悬浮新建按钮：默认带入上次项目与模型，一步开聊
        Row(
            Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 16.dp, bottom = 16.dp)
                .shadow(6.dp, Enso.pillShape)
                .height(48.dp)
                .clip(Enso.pillShape)
                .background(Enso.colors.pill)
                .clickable(onClick = onNewTask)
                .padding(horizontal = 18.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Glyph(EnsoIcon.Plus, Modifier.size(18.dp), Enso.colors.pillInk)
            Text(
                "新会话",
                style = ensoText(14, 19, FontWeight.Medium),
                color = Enso.colors.pillInk,
                modifier = Modifier.padding(start = 6.dp),
            )
        }
    }
}

/** 连续卡片的局部：首尾保留圆角，中间行只画左右边。 */
@Composable
private fun Modifier.groupCardRow(first: Boolean, last: Boolean): Modifier {
    if (first && last) return ensoCard()
    val card = Enso.cardRadius
    val shape = card.copy(
        topStart = if (first) card.topStart else ZeroCornerSize,
        topEnd = if (first) card.topEnd else ZeroCornerSize,
        bottomStart = if (last) card.bottomStart else ZeroCornerSize,
        bottomEnd = if (last) card.bottomEnd else ZeroCornerSize,
    )
    val line = Enso.colors.line
    return clip(shape).background(Enso.colors.card).drawWithCache {
        val corner = card.topStart.toPx(size, this)
        val width = ceil(1.dp.toPx())
        val inset = width / 2f
        // 把不属于本行的端部拉到裁剪范围之外，保留纵向连续描边。
        val top = if (first) 0f else -corner
        val bottom = if (last) size.height else size.height + corner
        val rectSize = Size((size.width - width).coerceAtLeast(0f), bottom - top - width)
        val rectRadius = CornerRadius((corner - inset).coerceAtLeast(0f))
        val stroke = Stroke(width)
        onDrawWithContent {
            drawContent()
            drawRoundRect(line, Offset(inset, top + inset), rectSize, rectRadius, style = stroke)
        }
    }
}

@Composable
private fun SearchField(value: String, onChange: (String) -> Unit) {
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
            if (value.isEmpty()) Text("搜索会话、项目或电脑", style = ensoText(14, 19), color = Enso.colors.faint, maxLines = 1)
            BasicTextField(
                value = value,
                onValueChange = onChange,
                singleLine = true,
                textStyle = ensoText(14, 19).copy(color = Enso.colors.ink),
                cursorBrush = SolidColor(Enso.colors.ink),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
