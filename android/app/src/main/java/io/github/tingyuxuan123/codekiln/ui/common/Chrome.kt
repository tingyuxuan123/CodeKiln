package io.github.tingyuxuan123.codekiln.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.ConnectionState
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.ensoText

/** 44dp 触控区的图标按钮；没有底、没有描边，让导航退后。 */
@Composable
internal fun GlyphButton(
    icon: EnsoIcon,
    label: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    tint: Color? = null,
) {
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Glyph(icon, Modifier.size(22.dp), tint ?: if (enabled) Enso.colors.ink else Enso.colors.faint, label)
    }
}

/** 全应用唯一的顶栏：返回 / 标题+副标题 / 右侧动作。 */
@Composable
internal fun EnsoTopBar(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().padding(start = if (onBack != null) 4.dp else 16.dp, end = 8.dp, top = 8.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) GlyphButton(EnsoIcon.Back, "返回", onBack)
        Column(Modifier.weight(1f).padding(start = if (onBack != null) 2.dp else 0.dp)) {
            Text(
                title,
                style = ensoText(20, 24, FontWeight.SemiBold),
                color = Enso.colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle != null) Text(
                subtitle,
                style = ensoText(13, 17),
                color = Enso.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, content = actions)
    }
}

/** 传输遥测：状态点 + 直连/中继 + 热备 + RTT，等宽字只用于这一行设备读数。 */
@Composable
internal fun TransportLabel(connection: ConnectionState, modifier: Modifier = Modifier) {
    val online = connection.status == "online"
    val text = when {
        connection.status == "connecting" -> "连接中"
        !online -> "离线"
        connection.transport == "direct" -> "直连 TCP"
        else -> "中继"
    }
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.size(6.dp).clip(CircleShape).background(
                when {
                    online -> Enso.colors.green
                    connection.status == "connecting" -> Enso.colors.yellow
                    else -> Enso.colors.faint
                },
            ),
        )
        Spacer(Modifier.width(6.dp))
        Text(text, style = ensoText(12, 16, font = Enso.mono), color = if (online) Enso.colors.ink2 else Enso.colors.dim)
        if (connection.standby) TelemetrySuffix("· 热备")
        if (online && connection.rtt != null) TelemetrySuffix("· ${connection.rtt}ms")
    }
}

@Composable
private fun TelemetrySuffix(text: String) {
    Text(text, style = ensoText(12, 16, font = Enso.mono), color = Enso.colors.dim, modifier = Modifier.padding(start = 4.dp))
}

/** 会话状态：NodeStatus 只有 idle / running / failed。 */
@Composable
internal fun StatusLabel(status: String) {
    val (color, label) = when (status) {
        "running" -> Enso.colors.blue to "运行中"
        "failed" -> Enso.colors.red to "失败"
        else -> null to "空闲"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (color != null) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(color))
            Spacer(Modifier.width(6.dp))
        }
        Text(label, style = ensoText(12, 16), color = color ?: Enso.colors.dim)
    }
}

/** 筛选芯片 / 选择芯片；选中用近黑（深色模式近白）药丸，不用强调色。 */
@Composable
internal fun EnsoChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    suffix: String? = null,
) {
    Row(
        modifier
            .height(36.dp)
            .clip(Enso.pillShape)
            .background(if (selected) Enso.colors.pill else Enso.colors.card)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = ensoText(14, 18), color = if (selected) Enso.colors.pillInk else Enso.colors.ink2, maxLines = 1)
        if (suffix != null) Text(
            suffix,
            style = ensoText(13, 18, font = Enso.mono),
            color = (if (selected) Enso.colors.pillInk else Enso.colors.dim),
            modifier = Modifier.padding(start = 4.dp),
            maxLines = 1,
        )
    }
}

/** 主操作药丸：全屏只有一枚。 */
@Composable
internal fun PrimaryButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Box(
        modifier
            .heightIn(min = 48.dp)
            .clip(Enso.pillShape)
            .background(if (enabled) Enso.colors.pill else Enso.colors.card2)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        // 禁用态不是把主色淡掉：换成次级面 + 说明性墨色，仍然读得清。
        Text(
            label,
            style = ensoText(15, 20, FontWeight.Medium),
            color = if (enabled) Enso.colors.pillInk else Enso.colors.dim,
            maxLines = 1,
        )
    }
}

@Composable
internal fun SecondaryButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Box(
        modifier
            .heightIn(min = 48.dp)
            .clip(Enso.pillShape)
            .border(1.dp, Enso.colors.line, Enso.pillShape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, style = ensoText(15, 20), color = if (enabled) Enso.colors.ink else Enso.colors.dim, maxLines = 1)
    }
}

/** 分区标题：13sp、次要色，不用全大写也不用装饰线。 */
@Composable
internal fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, style = ensoText(13, 18, FontWeight.Medium), color = Enso.colors.dim, modifier = modifier)
}

/** 卡片：16dp 圆角、1dp 描边、纸面底色。 */
@Composable
internal fun Modifier.ensoCard(radius: androidx.compose.ui.graphics.Shape = Enso.cardRadius) = this
    .clip(radius)
    .background(Enso.colors.card)
    .border(1.dp, Enso.colors.line, radius)
