package io.github.tingyuxuan123.codekiln.ui.computers

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.ComputerUi
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.EnsoTopBar
import io.github.tingyuxuan123.codekiln.ui.common.GlyphButton
import io.github.tingyuxuan123.codekiln.ui.common.SecondaryButton
import io.github.tingyuxuan123.codekiln.ui.common.TransportLabel
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

/**
 * 13 · 我的电脑（二级推入管理页）：
 * - 顶栏右上角 `+` 为唯一添加电脑入口（去掉底部重复大按钮）；
 * - 技术遥测默认收进「连接详情」，离线电脑才高亮「重新连接」；
 * - 「移除凭据」改为更自然的「移除电脑」。
 */
@Composable
internal fun ComputersScreen(
    state: RemoteUiState,
    onBack: () -> Unit,
    onPair: () -> Unit,
    onOpenProjects: () -> Unit,
    onReconnect: (String) -> Unit,
    onForget: (String) -> Unit,
    onCopyDiagnostics: (String) -> Unit,
) {
    var removing by remember { mutableStateOf<ComputerUi?>(null) }
    var expanded by remember { mutableStateOf<String?>(null) }
    var copied by remember { mutableStateOf<String?>(null) }
    val online = state.computers.count { it.connection.status == "online" }

    Column(Modifier.fillMaxSize().background(Enso.colors.page).navigationBarsPadding()) {
        EnsoTopBar(
            title = "我的电脑",
            subtitle = "${state.computers.size} 台已配对 · $online 台在线",
            onBack = onBack,
            actions = { GlyphButton(EnsoIcon.Plus, "添加电脑", onPair) },
        )
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = Enso.gutter, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.computers.isEmpty()) {
                item(key = "empty") {
                    Column(Modifier.fillMaxWidth().ensoCard().padding(20.dp)) {
                        Text("还没有配对的电脑", style = ensoText(16, 22, FontWeight.SemiBold), color = Enso.colors.ink)
                        Text(
                            "点击右上角 + 扫码即可连接你的电脑。",
                            style = ensoText(13, 20),
                            color = Enso.colors.dim,
                            modifier = Modifier.padding(top = 6.dp),
                        )
                    }
                }
            }

            items(state.computers, key = { it.id }) { host ->
                val isOffline = host.connection.status != "online"
                val isOpen = expanded == host.id
                val activeProjects = host.catalog.projects.count { !it.archived }
                val activeSessions = host.catalog.sessions.count { !it.archived }

                Column(Modifier.fillMaxWidth().ensoCard().padding(14.dp)) {
                    Row(verticalAlignment = Alignment.Top) {
                        Box(
                            Modifier
                                .size(40.dp)
                                .clip(Enso.controlRadius)
                                .background(Enso.colors.card2),
                            contentAlignment = Alignment.Center,
                        ) {
                            Glyph(EnsoIcon.Laptop, Modifier.size(20.dp), if (isOffline) Enso.colors.faint else Enso.colors.ink)
                        }
                        Column(Modifier.weight(1f).padding(start = 12.dp)) {
                            Text(
                                host.name,
                                style = ensoText(16, 22, FontWeight.SemiBold),
                                color = Enso.colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            TransportLabel(host.connection, Modifier.padding(top = 3.dp))
                        }
                        if (!isOffline) {
                            Box(
                                Modifier
                                    .clip(Enso.pillShape)
                                    .background(Enso.colors.card2)
                                    .clickable(onClick = onOpenProjects)
                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                            ) {
                                Text("$activeProjects 项目 · $activeSessions 会话", style = ensoText(11, 15), color = Enso.colors.ink2)
                            }
                        }
                    }

                    host.connection.error?.let { err ->
                        Row(
                            Modifier
                                .padding(top = 10.dp)
                                .fillMaxWidth()
                                .clip(Enso.controlRadius)
                                .background(Enso.colors.red.copy(alpha = 0.12f))
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Glyph(EnsoIcon.WifiOff, Modifier.size(14.dp), Enso.colors.red)
                            Text(err, style = ensoText(12, 17), color = Enso.colors.red, modifier = Modifier.padding(start = 8.dp))
                        }
                    }

                    Box(Modifier.padding(top = 12.dp).fillMaxWidth().height(1.dp).background(Enso.colors.line))

                    Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (isOffline) {
                            Box(
                                Modifier
                                    .height(32.dp)
                                    .clip(Enso.pillShape)
                                    .background(Enso.colors.pill)
                                    .clickable { onReconnect(host.id) }
                                    .padding(horizontal = 14.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("重新连接", style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.pillInk)
                            }
                            Spacer(Modifier.width(12.dp))
                        }
                        Row(
                            Modifier.clickable { expanded = if (isOpen) null else host.id },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(if (isOpen) "收起详情" else "连接详情", style = ensoText(13, 18), color = Enso.colors.ink2)
                            Glyph(if (isOpen) EnsoIcon.Up else EnsoIcon.Down, Modifier.size(14.dp).padding(start = 2.dp), Enso.colors.dim)
                        }
                        Spacer(Modifier.weight(1f))
                        Text(
                            "移除电脑",
                            style = ensoText(13, 18),
                            color = Enso.colors.red,
                            modifier = Modifier.clickable { removing = host },
                        )
                    }

                    if (isOpen) {
                        Column(
                            Modifier
                                .padding(top = 10.dp)
                                .fillMaxWidth()
                                .clip(Enso.controlRadius)
                                .background(Enso.colors.page)
                                .padding(12.dp),
                        ) {
                            Row(Modifier.fillMaxWidth()) {
                                Column(Modifier.weight(1f)) {
                                    Text("连接通道", style = ensoText(11, 15), color = Enso.colors.dim)
                                    Text(
                                        if (host.connection.transport == "direct") "局域网直连 TCP" else "公网加密中继",
                                        style = ensoText(12, 17, font = Enso.mono),
                                        color = Enso.colors.ink,
                                        modifier = Modifier.padding(top = 2.dp),
                                    )
                                }
                                Column(Modifier.weight(1f)) {
                                    Text("局域网热备", style = ensoText(11, 15), color = Enso.colors.dim)
                                    Text(
                                        if (host.connection.standby) "就绪" else "未建立",
                                        style = ensoText(12, 17, font = Enso.mono),
                                        color = Enso.colors.ink,
                                        modifier = Modifier.padding(top = 2.dp),
                                    )
                                }
                            }
                            Row(
                                Modifier
                                    .padding(top = 10.dp)
                                    .clickable {
                                        onCopyDiagnostics(diagnostics(host))
                                        copied = host.id
                                    },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Glyph(EnsoIcon.Copy, Modifier.size(14.dp), Enso.colors.ink2)
                                Text(
                                    if (copied == host.id) "已复制诊断信息" else "复制诊断信息（不含密钥与 IP）",
                                    style = ensoText(12, 17, FontWeight.Medium),
                                    color = Enso.colors.ink2,
                                    modifier = Modifier.padding(start = 6.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    removing?.let { host ->
        ConfirmDialog(
            title = "移除 ${host.name}？",
            body = "会删除手机上保存的配对密钥、此电脑的草稿与恢复记录，并断开连接；已发出的操作无法撤回。如需彻底撤销权限，请在电脑的「设置 → 手机配对」里一并移除本设备。",
            confirm = "确认移除",
            onDismiss = { removing = null },
            onConfirm = {
                onForget(host.id)
                removing = null
            },
        )
    }
}

private fun diagnostics(host: ComputerUi): String = buildString {
    appendLine("codekiln android · protocol v1")
    appendLine("${host.name} · ${host.connection.status} · ${host.connection.transport ?: "-"}")
    appendLine("rtt ${host.connection.rtt ?: "-"} ms · standby ${host.connection.standby}")
    append(host.connection.error ?: "no error")
}

@Composable
internal fun ConfirmDialog(title: String, body: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit, cancel: String = "取消") {
    Box(
        Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color(0x99000000)).clickable(onClick = onDismiss),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .padding(horizontal = 24.dp)
                .clip(RoundedCornerShape(26.dp))
                .background(Enso.colors.card)
                .clickable(enabled = false) {}
                .padding(20.dp),
        ) {
            Text(title, style = ensoText(17, 23, FontWeight.SemiBold), color = Enso.colors.ink)
            Text(body, style = ensoText(14, 21), color = Enso.colors.ink2, modifier = Modifier.padding(top = 8.dp))
            Row(Modifier.padding(top = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                SecondaryButton(cancel, onDismiss, Modifier.weight(1f))
                Spacer(Modifier.width(10.dp))
                Box(
                    Modifier
                        .weight(1f)
                        .height(48.dp)
                        .clip(Enso.pillShape)
                        .background(Enso.colors.red)
                        .clickable(onClick = onConfirm),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(confirm, style = ensoText(15, 20, FontWeight.Medium), color = androidx.compose.ui.graphics.Color.White)
                }
            }
        }
    }
}
