package io.github.tingyuxuan123.codekiln.ui.computers

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.PairingScanner
import io.github.tingyuxuan123.codekiln.ui.common.EnsoTopBar
import io.github.tingyuxuan123.codekiln.ui.common.PrimaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SecondaryButton
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText

/**
 * 02/03 · 配对流程：默认沉浸式扫码取景框，底部次要入口拉起「粘贴配对链接」弹层；
 * 识别成功后自动进入加密握手与 6 位安全核验码页。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PairScreen(
    pairing: Boolean,
    verification: String?,
    initialPaste: Boolean = false,
    onBack: () -> Unit,
    onPair: (String) -> Unit,
    onCancel: () -> Unit,
) {
    var code by rememberSaveable { mutableStateOf("") }
    var pasteOpen by rememberSaveable { mutableStateOf(initialPaste) }

    Column(Modifier.fillMaxSize().background(Enso.colors.page).navigationBarsPadding()) {
        EnsoTopBar(
            title = if (verification != null) "核对验证码" else "添加电脑",
            subtitle = if (verification != null) null else "扫描电脑端配对二维码",
            onBack = onBack,
        )
        Column(Modifier.weight(1f).padding(horizontal = Enso.gutter)) {
            when {
                verification != null -> VerifyStep(verification, onCancel)
                pairing -> HandshakeStep(onCancel)
                else -> {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(Enso.cardRadius)
                            .background(Enso.colors.card)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                    ) {
                        Text(
                            "在电脑 CodeKiln 打开「设置 → 手机配对」，将镜头对准屏幕二维码。",
                            style = ensoText(13, 19),
                            color = Enso.colors.ink2,
                        )
                    }
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .padding(vertical = 14.dp)
                            .clip(RoundedCornerShape(26.dp))
                            .background(Enso.colors.camera),
                    ) {
                        PairingScanner { scanned ->
                            code = scanned
                            onPair(scanned)
                        }
                    }
                    SecondaryButton(
                        "改用配对链接粘贴",
                        onClick = { pasteOpen = true },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        "端到端加密 · 密钥仅保存于本机 Android Keystore，每台电脑独立授权",
                        style = ensoText(11, 16),
                        color = Enso.colors.dim,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 12.dp),
                    )
                }
            }
        }
    }

    if (pasteOpen && !pairing && verification == null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { pasteOpen = false },
            sheetState = sheetState,
            containerColor = Enso.colors.card,
        ) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 28.dp)) {
                Text("粘贴配对链接", style = ensoText(17, 23, FontWeight.SemiBold), color = Enso.colors.ink)
                Text(
                    "从电脑端复制以 codekiln://pair# 开头的配对链接。",
                    style = ensoText(13, 19),
                    color = Enso.colors.dim,
                    modifier = Modifier.padding(top = 4.dp),
                )
                Box(
                    Modifier
                        .fillMaxWidth()
                        .padding(top = 12.dp)
                        .heightIn(min = 92.dp)
                        .clip(Enso.controlRadius)
                        .background(Enso.colors.page)
                        .border(1.dp, Enso.colors.line, Enso.controlRadius)
                        .padding(12.dp),
                ) {
                    if (code.isEmpty()) {
                        Text("codekiln://pair#v3/…", style = ensoText(13, 19, font = Enso.mono), color = Enso.colors.faint)
                    }
                    BasicTextField(
                        value = code,
                        onValueChange = { code = it },
                        textStyle = ensoText(13, 19, font = Enso.mono).copy(color = Enso.colors.ink),
                        cursorBrush = SolidColor(Enso.colors.ink),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                PrimaryButton(
                    "开始配对",
                    enabled = code.isNotBlank(),
                    onClick = {
                        pasteOpen = false
                        onPair(code)
                    },
                    modifier = Modifier.fillMaxWidth().padding(top = 14.dp),
                )
            }
        }
    }
}

@Composable
private fun HandshakeStep(onCancel: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 72.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Glyph(EnsoIcon.Loader, Modifier.size(28.dp), Enso.colors.dim)
        Text("正在建立端到端加密连接…", style = ensoText(15, 22), color = Enso.colors.ink2, modifier = Modifier.padding(top = 12.dp))
        Text(
            "取消配对",
            style = ensoText(14, 20),
            color = Enso.colors.dim,
            modifier = Modifier.padding(top = 16.dp).clickable(onClick = onCancel),
        )
    }
}

@Composable
private fun VerifyStep(verification: String, onCancel: () -> Unit) {
    val formatted = if (verification.length == 6) "${verification.take(3)} ${verification.drop(3)}" else verification
    Column(Modifier.fillMaxSize().padding(top = 12.dp, bottom = 16.dp)) {
        Text(
            "请确认电脑屏幕上显示的 6 位安全码与下方完全一致，然后在电脑端点击「允许配对」。",
            style = ensoText(14, 21),
            color = Enso.colors.ink2,
        )
        Column(
            Modifier
                .fillMaxWidth()
                .padding(top = 20.dp)
                .ensoCard()
                .padding(vertical = 28.dp, horizontal = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("安全核验码", style = ensoText(12, 16), color = Enso.colors.dim)
            Text(
                formatted,
                style = ensoText(38, 46, FontWeight.SemiBold, Enso.mono),
                color = Enso.colors.ink,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            )
            Row(
                Modifier
                    .padding(top = 16.dp)
                    .clip(Enso.pillShape)
                    .background(Enso.colors.card2)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(Enso.colors.yellow))
                Text("等待桌面确认…", style = ensoText(12, 16), color = Enso.colors.yellow, modifier = Modifier.padding(start = 8.dp))
            }
        }
        Text(
            "若两侧字符不一致，请立即取消，不要在电脑端点击允许。",
            style = ensoText(12, 18),
            color = Enso.colors.dim,
            modifier = Modifier.padding(top = 14.dp),
        )
        Spacer(Modifier.weight(1f))
        SecondaryButton("取消配对", onClick = onCancel, modifier = Modifier.fillMaxWidth())
    }
}
