package io.github.tingyuxuan123.codekiln.ui.computers

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.PrimaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SecondaryButton
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

/** 01 · 首次启动引导页：尚未配对任何电脑时直接引导扫码或粘贴链接。 */
@Composable
internal fun OnboardingScreen(
    onScanPair: () -> Unit,
    onPastePair: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(Enso.colors.page)
            .navigationBarsPadding()
            .padding(horizontal = 20.dp, vertical = 20.dp),
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.Center,
        ) {
            Box(
                Modifier
                    .size(56.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(Enso.colors.pill),
                contentAlignment = Alignment.Center,
            ) {
                Glyph(EnsoIcon.Flame, Modifier.size(28.dp), Enso.colors.pillInk)
            }
            Text(
                "口袋里的 CodeKiln",
                style = ensoText(28, 34, FontWeight.SemiBold),
                color = Enso.colors.ink,
                modifier = Modifier.padding(top = 20.dp),
            )
            Text(
                "连接电脑上的 CodeKiln 桌面端，随时查看进度、审批工具、看生成图或下载改完的文件。",
                style = ensoText(15, 22),
                color = Enso.colors.ink2,
                modifier = Modifier.padding(top = 8.dp),
            )

            Spacer(Modifier.height(24.dp))
            FeatureItem(
                EnsoIcon.ShieldCheck,
                "离桌随时审批与回复",
                "敏感命令审批、AI 提问第一时间同步到手机，不用守在屏幕前",
            )
            Spacer(Modifier.height(10.dp))
            FeatureItem(
                EnsoIcon.FolderOpen,
                "多台电脑按项目聚合",
                "Mac 与台式机上的 AI 会话统一浏览，点一下项目直接开聊",
            )
            Spacer(Modifier.height(10.dp))
            FeatureItem(
                EnsoIcon.Lock,
                "端到端加密直连",
                "局域网自动直连，出门自动切中继，密钥仅保存在本机安全芯片",
            )
        }

        Column(Modifier.padding(top = 16.dp)) {
            PrimaryButton("扫码配对第一台电脑", onClick = onScanPair, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(10.dp))
            SecondaryButton("粘贴配对链接", onClick = onPastePair, modifier = Modifier.fillMaxWidth())
            Text(
                "在电脑端打开「设置 → 手机配对」即可生成二维码",
                style = ensoText(12, 17),
                color = Enso.colors.dim,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            )
        }
    }
}

@Composable
private fun FeatureItem(icon: EnsoIcon, title: String, desc: String) {
    Row(
        Modifier.fillMaxWidth().ensoCard().padding(14.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier
                .size(36.dp)
                .clip(Enso.controlRadius)
                .background(Enso.colors.card2),
            contentAlignment = Alignment.Center,
        ) {
            Glyph(icon, Modifier.size(18.dp), Enso.colors.ink)
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(title, style = ensoText(14, 20, FontWeight.SemiBold), color = Enso.colors.ink)
            Text(desc, style = ensoText(12, 18), color = Enso.colors.dim, modifier = Modifier.padding(top = 2.dp))
        }
    }
}
