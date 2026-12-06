package io.github.tingyuxuan123.codekiln.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.ensoText

/** 三个高频一级目的地：会话 / 项目 / 设置。「我的电脑」收进顶栏状态胶囊与设置首卡。 */
internal enum class Tab(val label: String, val icon: EnsoIcon) {
    INBOX("会话", EnsoIcon.Inbox),
    PROJECTS("项目", EnsoIcon.FolderOpen),
    SETTINGS("设置", EnsoIcon.Settings),
}

@Composable
internal fun BottomTabs(selected: Tab, attention: Int, onSelect: (Tab) -> Unit) {
    Column(Modifier.fillMaxWidth().background(Enso.colors.page)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
        Row(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(top = 8.dp, bottom = 10.dp),
        ) {
            Tab.entries.forEach { tab ->
                val active = tab == selected
                Column(
                    Modifier
                        .weight(1f)
                        .clickable { onSelect(tab) }
                        .padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box {
                        Glyph(tab.icon, Modifier.size(20.dp), if (active) Enso.colors.ink else Enso.colors.dim)
                        if (tab == Tab.INBOX && attention > 0) {
                            Box(
                                Modifier
                                    .align(Alignment.TopEnd)
                                    .offset(x = 5.dp, y = (-3).dp)
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(Enso.colors.red),
                            )
                        }
                    }
                    Text(
                        tab.label,
                        style = ensoText(11, 15, if (active) FontWeight.SemiBold else FontWeight.Normal),
                        color = if (active) Enso.colors.ink else Enso.colors.dim,
                        modifier = Modifier.padding(top = 3.dp),
                    )
                }
            }
        }
    }
}
