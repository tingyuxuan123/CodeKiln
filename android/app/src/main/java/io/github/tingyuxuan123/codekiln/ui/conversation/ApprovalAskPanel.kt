package io.github.tingyuxuan123.codekiln.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.unit.dp
import io.codekiln.kit.Approval
import io.codekiln.kit.ApprovalDecision
import io.codekiln.kit.Ask
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.common.PrimaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SecondaryButton
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

/**
 * 待处理面板：固定在输入框上方，可折叠成一条吸顶条回看上方上下文；
 * 多条并发时用「下一条」轮换，同一时刻只展开一条。
 */
@Composable
internal fun ApprovalAskPanel(
    approvals: List<Approval>,
    asks: List<Ask>,
    enabled: Boolean,
    onApprove: (String, ApprovalDecision) -> Unit,
    onAnswer: (String, String) -> Unit,
) {
    val total = approvals.size + asks.size
    if (total == 0) return
    var open by remember { mutableStateOf(true) }
    var index by remember { mutableStateOf(0) }
    if (index >= total) index = 0

    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(Enso.colors.red))
            Text(
                buildString {
                    if (approvals.isNotEmpty()) append("审批 ${approvals.size}")
                    if (approvals.isNotEmpty() && asks.isNotEmpty()) append(" · ")
                    if (asks.isNotEmpty()) append("提问 ${asks.size}")
                },
                style = ensoText(12, 16, FontWeight.Medium),
                color = Enso.colors.ink2,
                modifier = Modifier.padding(start = 8.dp),
            )
            Spacer(Modifier.weight(1f))
            if (open && total > 1) {
                Text("${index + 1} / $total", style = ensoText(12, 16, font = Enso.mono), color = Enso.colors.dim)
                Text(
                    "下一条",
                    style = ensoText(12, 16),
                    color = Enso.colors.ink2,
                    modifier = Modifier.padding(start = 10.dp).clickable { index = (index + 1) % total },
                )
            }
            Text(
                if (open) "收起" else "展开",
                style = ensoText(12, 16),
                color = Enso.colors.dim,
                modifier = Modifier.padding(start = 12.dp).clickable { open = !open },
            )
        }
        if (open) {
            Spacer(Modifier.height(6.dp))
            if (index < approvals.size) {
                ApprovalRequestCard(approvals[index], enabled, onApprove)
            } else {
                AskRequestCard(asks[index - approvals.size], enabled, onAnswer)
            }
        }
    }
}

@Composable
private fun ApprovalRequestCard(approval: Approval, enabled: Boolean, onApprove: (String, ApprovalDecision) -> Unit) {
    val kindLabel = when (approval.kind) {
        "command" -> "命令"
        "file-edit" -> "改文件"
        "file-write" -> "写文件"
        "mcp" -> "MCP"
        else -> null
    }
    Column(Modifier.fillMaxWidth().ensoCard().padding(14.dp)) {
        // 面板头已经有一个红点，卡片内不再重复；用图标承接「这是哪类操作」。
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                buildString {
                    append("审批 · ")
                    append(approval.tool)
                    kindLabel?.let { append(" · $it") }
                },
                style = ensoText(14, 20, FontWeight.SemiBold),
                color = Enso.colors.ink,
                maxLines = 1,
                modifier = Modifier.weight(1f),
            )
            if (approval.protected) {
                Text(
                    "受保护操作 · 只能单次放行",
                    style = ensoText(11, 15, FontWeight.Medium),
                    color = Enso.colors.red,
                    modifier = Modifier
                        .clip(Enso.pillShape)
                        .background(Enso.colors.red.copy(alpha = 0.12f))
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
        // 命令原文放进次级面，等宽字体，和审批动作拉开层次。
        Text(
            approval.summary,
            style = ensoText(13, 20, font = Enso.mono),
            color = Enso.colors.ink,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp)
                .clip(Enso.controlRadius)
                .background(Enso.colors.card2)
                .padding(horizontal = 10.dp, vertical = 8.dp),
        )
        if (approval.reviewing) {
            Text("桌面正在 AI 代审…", style = ensoText(13, 19), color = Enso.colors.yellow, modifier = Modifier.padding(top = 10.dp))
        } else {
            Row(Modifier.padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                PrimaryButton("允许一次", { onApprove(approval.id, ApprovalDecision.ALLOW) }, Modifier.weight(1f), enabled = enabled)
                Spacer(Modifier.width(8.dp))
                SecondaryButton("拒绝", { onApprove(approval.id, ApprovalDecision.DENY) }, Modifier.weight(1f), enabled)
                if (!approval.protected) {
                    Text(
                        "本会话允许",
                        style = ensoText(13, 18),
                        color = if (enabled) Enso.colors.ink2 else Enso.colors.faint,
                        modifier = Modifier.padding(start = 12.dp).clickable(enabled) { onApprove(approval.id, ApprovalDecision.ALLOW_SESSION) },
                    )
                }
            }
        }
    }
}

@Composable
private fun AskRequestCard(ask: Ask, enabled: Boolean, onAnswer: (String, String) -> Unit) {
    var answer by remember(ask.id) { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().ensoCard().padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "需要你的回答",
                style = ensoText(14, 20, FontWeight.SemiBold),
                color = Enso.colors.ink,
                modifier = Modifier.weight(1f),
            )
            Text(
                "暂不回答",
                style = ensoText(12, 16),
                color = Enso.colors.dim,
                modifier = Modifier.clickable(enabled) { onAnswer(ask.id, "") },
            )
        }
        Text(ask.question, style = ensoText(15, 22), color = Enso.colors.ink, modifier = Modifier.padding(top = 8.dp))
        ask.options.forEach { option ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp)
                    .height(44.dp)
                    .clip(Enso.controlRadius)
                    .border(1.dp, Enso.colors.line, Enso.controlRadius)
                    .clickable(enabled = enabled) { onAnswer(ask.id, option) }
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(option, style = ensoText(14, 20), color = Enso.colors.ink, maxLines = 1)
            }
        }
        if (!ask.selectionOnly) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .weight(1f)
                        .height(44.dp)
                        .clip(Enso.controlRadius)
                        .border(1.dp, Enso.colors.line, Enso.controlRadius)
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (answer.isEmpty()) Text("或者自己写一个", style = ensoText(14, 20), color = Enso.colors.faint, maxLines = 1)
                    BasicTextField(
                        value = answer,
                        onValueChange = { answer = it },
                        textStyle = ensoText(14, 20).copy(color = Enso.colors.ink),
                        cursorBrush = SolidColor(Enso.colors.ink),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.width(8.dp))
                PrimaryButton("提交", { onAnswer(ask.id, answer) }, Modifier.width(88.dp), enabled && answer.isNotBlank())
            }
        }
    }
}
