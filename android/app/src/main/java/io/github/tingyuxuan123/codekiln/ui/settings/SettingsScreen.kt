package io.github.tingyuxuan123.codekiln.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.BuildConfig
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.storage.AppPrefsStore
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.EnsoTopBar
import io.github.tingyuxuan123.codekiln.ui.common.SectionLabel
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskDefaults

private val themes = listOf(
    AppPrefsStore.THEME_SYSTEM to "跟随系统",
    AppPrefsStore.THEME_LIGHT to "浅色",
    AppPrefsStore.THEME_DARK to "深色",
)

/**
 * 14 · 设置（一级 Tab）：
 * - 首卡承接「我的电脑」汇总入口；
 * - 明确展示「新建会话默认偏好」；
 * - 清晰 3 选 1 外观主题、阅读偏好、缓存清理与版本信息。
 */
@Composable
internal fun SettingsScreen(
    state: RemoteUiState,
    defaults: NewTaskDefaults,
    themeMode: String,
    onThemeMode: (String) -> Unit,
    cacheBytes: Long,
    onClearCache: () -> Unit,
    compactTools: Boolean,
    onCompactTools: (Boolean) -> Unit,
    liveReasoning: Boolean,
    onLiveReasoning: (Boolean) -> Unit,
    onOpenComputers: () -> Unit,
    onOpenNewDefaults: () -> Unit,
) {
    val online = state.computers.filter { it.connection.status == "online" }
    val offline = state.computers.filter { it.connection.status != "online" }
    val defaultHost = state.computers.find { it.id == defaults.hostId }
    val defaultProjectName = defaultHost?.catalog?.projects?.find { it.id == defaults.projectId }?.name
    val defaultModelName = defaultHost?.catalog?.providers
        ?.find { it.id == defaults.providerId }
        ?.models?.find { it.id == defaults.modelId }?.label
        ?: defaults.modelId.ifBlank { null }

    Column(Modifier.fillMaxSize().background(Enso.colors.page)) {
        EnsoTopBar(title = "设置")
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = Enso.gutter, vertical = 2.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // 我的电脑入口卡
            item(key = "computers-entry") {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .ensoCard()
                        .clickable(onClick = onOpenComputers)
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.size(40.dp).clip(Enso.controlRadius).background(Enso.colors.card2),
                        contentAlignment = Alignment.Center,
                    ) {
                        Glyph(EnsoIcon.Laptop, Modifier.size(20.dp), Enso.colors.ink)
                    }
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("我的电脑", style = ensoText(15, 21, FontWeight.SemiBold), color = Enso.colors.ink)
                            Spacer(Modifier.width(8.dp))
                            Box(
                                Modifier
                                    .clip(Enso.pillShape)
                                    .background(Enso.colors.green.copy(alpha = 0.14f))
                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text("${online.size} 台在线", style = ensoText(11, 15, FontWeight.Medium), color = Enso.colors.green)
                            }
                        }
                        Text(
                            buildString {
                                if (online.isNotEmpty()) append(online.joinToString("、") { it.name })
                                if (offline.isNotEmpty()) {
                                    if (isNotEmpty()) append(" · ")
                                    append("${offline.first().name} 离线")
                                }
                                if (isEmpty()) append("尚未配对电脑")
                            },
                            style = ensoText(12, 17),
                            color = Enso.colors.dim,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    Glyph(EnsoIcon.Right, Modifier.size(18.dp), Enso.colors.faint)
                }
            }

            // 新建会话默认偏好
            item(key = "new-defaults") {
                Column(Modifier.fillMaxWidth().ensoCard()) {
                    SectionLabel("新建会话默认", Modifier.padding(start = 14.dp, top = 12.dp, bottom = 4.dp))
                    NavRow(
                        label = "默认项目与电脑",
                        value = defaultProjectName?.let { "记住上次（$it）" } ?: "自动记住上次",
                        onClick = onOpenNewDefaults,
                    )
                    Divider()
                    NavRow(
                        label = "默认模型",
                        value = defaultModelName ?: "跟随桌面默认",
                        onClick = onOpenNewDefaults,
                    )
                }
            }

            // 外观主题（3 选 1）
            item(key = "theme") {
                Column(Modifier.fillMaxWidth().ensoCard().padding(14.dp)) {
                    SectionLabel("外观主题")
                    Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        themes.forEach { (id, label) ->
                            val selected = themeMode == id || (id == AppPrefsStore.THEME_SYSTEM && themeMode == AppPrefsStore.THEME_DESKTOP)
                            Box(
                                Modifier
                                    .weight(1f)
                                    .height(36.dp)
                                    .clip(Enso.pillShape)
                                    .background(if (selected) Enso.colors.pill else Enso.colors.card2)
                                    .clickable { onThemeMode(id) },
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    label,
                                    style = ensoText(13, 18, FontWeight.Medium),
                                    color = if (selected) Enso.colors.pillInk else Enso.colors.ink2,
                                )
                            }
                        }
                    }
                }
            }

            // 阅读体验
            item(key = "reading") {
                Column(Modifier.fillMaxWidth().ensoCard()) {
                    ToggleRow("只读工具自动合并", "read / grep / glob 折叠为一行", compactTools, onCompactTools)
                    Divider()
                    ToggleRow("流式思考自动展开", "思考进行中直接展示内容", liveReasoning, onLiveReasoning)
                }
            }

            // 存储与关于
            item(key = "storage-about") {
                Column(Modifier.fillMaxWidth().ensoCard()) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("图片与文件缓存", style = ensoText(14, 20), color = Enso.colors.ink)
                            Text(formatBytes(cacheBytes), style = ensoText(12, 17, font = Enso.mono), color = Enso.colors.dim)
                        }
                        Box(
                            Modifier
                                .height(32.dp)
                                .clip(Enso.pillShape)
                                .background(Enso.colors.card2)
                                .clickable(onClick = onClearCache)
                                .padding(horizontal = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("清理", style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.ink2)
                        }
                    }
                    Divider()
                    InfoRow("客户端版本", "${BuildConfig.VERSION_NAME} (协议 v1)")
                    Divider()
                    InfoRow("密钥存储", "Android Keystore")
                }
            }
        }
    }
}

internal fun formatBytes(bytes: Long): String = when {
    bytes >= 1024L * 1024 * 1024 -> "${bytes / (1024L * 1024 * 1024)} GiB"
    bytes >= 1024L * 1024 -> String.format("%.1f MiB", bytes / (1024.0 * 1024.0))
    bytes >= 1024 -> "${bytes / 1024} KiB"
    else -> "$bytes B"
}

@Composable
private fun NavRow(label: String, value: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = ensoText(14, 20), color = Enso.colors.ink, modifier = Modifier.weight(1f))
        Text(
            value,
            style = ensoText(13, 18),
            color = Enso.colors.dim,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 180.dp),
        )
        Glyph(EnsoIcon.Right, Modifier.size(16.dp).padding(start = 4.dp), Enso.colors.faint)
    }
}

@Composable
private fun ToggleRow(label: String, hint: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable { onChange(!checked) }.padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, style = ensoText(14, 20, FontWeight.Medium), color = Enso.colors.ink)
            Text(hint, style = ensoText(12, 17), color = Enso.colors.dim)
        }
        Box(
            Modifier
                .size(width = 46.dp, height = 26.dp)
                .clip(RoundedCornerShape(13.dp))
                .background(if (checked) Enso.colors.pill else Enso.colors.card2),
        ) {
            Box(
                Modifier
                    .padding(3.dp)
                    .align(if (checked) Alignment.CenterEnd else Alignment.CenterStart)
                    .size(20.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (checked) Enso.colors.pillInk else Enso.colors.faint),
            )
        }
    }
}

@Composable
private fun Divider() {
    Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = ensoText(14, 20), color = Enso.colors.ink, modifier = Modifier.weight(1f))
        Text(value, style = ensoText(12, 17, font = Enso.mono), color = Enso.colors.dim)
    }
}
