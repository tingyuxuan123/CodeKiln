package io.github.tingyuxuan123.codekiln.ui.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.CatalogModel
import io.codekiln.kit.CatalogSession
import io.github.tingyuxuan123.codekiln.ComputerUi
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

internal fun modelLabel(host: ComputerUi, session: CatalogSession): String {
    val model = host.catalog.providers
        .firstOrNull { it.id == session.providerId }
        ?.models?.firstOrNull { it.id == session.modelId }
    return model?.let(::shortModel) ?: session.modelId
}

private fun shortModel(model: CatalogModel): String = model.label

/** 待你处理工单卡片：突出红标计数、目标进度与待处理状态。 */
@Composable
internal fun AttentionCard(host: ComputerUi, session: CatalogSession, onClick: () -> Unit) {
    val pending = session.pendingApprovals + session.pendingAsks
    Column(
        Modifier
            .fillMaxWidth()
            .ensoCard()
            .clickable(onClick = onClick)
            .padding(14.dp),
    ) {
        Row(verticalAlignment = Alignment.Top) {
            Box(Modifier.padding(top = 6.dp).size(8.dp).clip(CircleShape).background(Enso.colors.red))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    session.title.ifBlank { "未命名会话" },
                    style = ensoText(15, 21, FontWeight.SemiBold),
                    color = Enso.colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${session.projectName} · ${host.name}",
                    style = ensoText(12, 16),
                    color = Enso.colors.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
            Spacer(Modifier.width(8.dp))
            Box(
                Modifier
                    .clip(Enso.pillShape)
                    .background(Enso.colors.red.copy(alpha = 0.14f))
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            ) {
                Text("$pending 待处理", style = ensoText(11, 15, FontWeight.Medium, Enso.mono), color = Enso.colors.red, maxLines = 1)
            }
        }

        val hint = session.goal?.text
            ?: session.queued.firstOrNull()?.text
            ?: buildString {
                if (session.pendingApprovals > 0) append("有 ${session.pendingApprovals} 项工具审批等待放行")
                if (session.pendingApprovals > 0 && session.pendingAsks > 0) append(" · ")
                if (session.pendingAsks > 0) append("有 ${session.pendingAsks} 个提问等待回答")
            }
        if (hint.isNotBlank()) {
            Row(
                Modifier
                    .padding(top = 10.dp)
                    .fillMaxWidth()
                    .clip(Enso.controlRadius)
                    .background(Enso.colors.card2)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (session.pendingApprovals > 0) "审批" else "提问",
                    style = ensoText(11, 15, FontWeight.Medium),
                    color = if (session.pendingApprovals > 0) Enso.colors.red else Enso.colors.blue,
                )
                Text(
                    hint,
                    style = ensoText(12, 17),
                    color = Enso.colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                )
            }
        }

        Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (session.pendingApprovals > 0) MetaText("审批 ${session.pendingApprovals}", Enso.colors.ink2)
            if (session.pendingAsks > 0) MetaText("提问 ${session.pendingAsks}", Enso.colors.ink2)
            session.goal?.let { MetaText("目标 · 第 ${it.autoTurns} 轮", Enso.colors.yellow) }
            if (session.queued.isNotEmpty()) MetaText("待发 ${session.queued.size}")
            Spacer(Modifier.weight(1f))
            MetaText(relativeTime(session.updatedAt, System.currentTimeMillis()))
        }
    }
}

@Composable
private fun MetaText(text: String, color: androidx.compose.ui.graphics.Color? = null) {
    if (text.isBlank()) return
    Text(text, style = ensoText(12, 16), color = color ?: Enso.colors.dim, maxLines = 1, modifier = Modifier.padding(end = 10.dp))
}

/** 安静会话行：精简掉拥挤的 Token 占比与截断模型名，突出状态点、标题、实时目标/队列提示与项目归属。 */
@Composable
internal fun SessionRow(host: ComputerUi, session: CatalogSession, onClick: () -> Unit) {
    val dotColor = when {
        session.status == "running" -> Enso.colors.blue
        session.status == "failed" -> Enso.colors.red
        session.unread -> Enso.colors.ink
        else -> Enso.colors.line
    }
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(Modifier.padding(top = 6.dp).size(7.dp).clip(CircleShape).background(dotColor))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (session.pinned) {
                    Glyph(EnsoIcon.Pin, Modifier.size(13.dp), Enso.colors.dim)
                    Spacer(Modifier.width(4.dp))
                }
                Text(
                    session.title.ifBlank { "未命名会话" },
                    style = ensoText(15, 21, FontWeight.Medium),
                    color = Enso.colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                val time = relativeTime(session.updatedAt, System.currentTimeMillis())
                if (time.isNotBlank()) {
                    Text(time, style = ensoText(12, 16), color = Enso.colors.dim, maxLines = 1, modifier = Modifier.padding(start = 8.dp))
                }
            }
            val summary = when {
                session.status == "failed" -> "执行失败，点进可一键重试"
                session.goal != null -> "${session.goal?.text}${session.goal?.note?.let { " · $it" } ?: ""}"
                session.status == "running" -> "正在运行中…"
                session.queued.isNotEmpty() -> "${session.queued.size} 条指令排队待发"
                else -> null
            }
            if (!summary.isNullOrBlank()) {
                Text(
                    summary,
                    style = ensoText(13, 18),
                    color = if (session.status == "failed") Enso.colors.red else Enso.colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 3.dp),
                )
            }
            Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "${session.projectName} · ${host.name}",
                    style = ensoText(12, 16),
                    color = Enso.colors.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (session.queued.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Box(
                        Modifier
                            .clip(Enso.pillShape)
                            .background(Enso.colors.card2)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text("待发 ${session.queued.size}", style = ensoText(11, 14), color = Enso.colors.ink2)
                    }
                }
                if (session.muted) {
                    Spacer(Modifier.width(6.dp))
                    Glyph(EnsoIcon.BellOff, Modifier.size(13.dp), Enso.colors.faint)
                }
            }
        }
    }
}
