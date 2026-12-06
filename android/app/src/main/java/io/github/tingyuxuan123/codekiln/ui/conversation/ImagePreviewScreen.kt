package io.github.tingyuxuan123.codekiln.ui.conversation

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.settings.formatBytes

/** 11 · 沉浸式大图预览器：支持双指缩放、一键保存到系统相册与系统转发分享。 */
@Composable
internal fun ImagePreviewScreen(
    payload: PreviewImagePayload,
    onBack: () -> Unit,
    onSave: () -> Unit,
    onShare: () -> Unit,
) {
    var scale by remember(payload) { mutableStateOf(1f) }
    var offset by remember(payload) { mutableStateOf(Offset.Zero) }
    var saved by remember(payload) { mutableStateOf(false) }
    val decoded = remember(payload) {
        runCatching {
            val bmp = BitmapFactory.decodeByteArray(payload.bytes, 0, payload.bytes.size)
            bmp?.let { Triple(it.asImageBitmap(), it.width, it.height) }
        }.getOrNull()
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(Color(0xFF08090C))
            .navigationBarsPadding(),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 6.dp, end = 12.dp, top = 8.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onBack),
                contentAlignment = Alignment.Center,
            ) {
                Glyph(EnsoIcon.Back, Modifier.size(22.dp), Color.White, "关闭预览")
            }
            Column(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                Text(
                    payload.title,
                    style = ensoText(14, 19, FontWeight.Medium, Enso.mono),
                    color = Color.White,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val meta = buildString {
                    decoded?.let { append("${it.second}×${it.third} · ") }
                    append(formatBytes(payload.bytes.size.toLong()))
                }
                Text(meta, style = ensoText(11, 15, font = Enso.mono), color = Color(0x99FFFFFF))
            }
            Box(
                Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(Color(0x1FFFFFFF))
                    .clickable(onClick = onShare),
                contentAlignment = Alignment.Center,
            ) {
                Glyph(EnsoIcon.Share, Modifier.size(18.dp), Color.White, "转发图片")
            }
        }

        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .pointerInput(payload) {
                    detectTransformGestures { _, pan, zoom, _ ->
                        val next = (scale * zoom).coerceIn(1f, 4f)
                        scale = next
                        offset = if (next > 1f) offset + pan else Offset.Zero
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            if (decoded != null) {
                Image(
                    bitmap = decoded.first,
                    contentDescription = payload.title,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 12.dp)
                        .graphicsLayer(
                            scaleX = scale,
                            scaleY = scale,
                            translationX = offset.x,
                            translationY = offset.y,
                        ),
                )
            } else {
                Text("无法解码图片", style = ensoText(14, 20), color = Color(0xAAFFFFFF))
            }
        }

        Text(
            "双指可缩放 · 端到端加密原图传输",
            style = ensoText(11, 16),
            color = Color(0x80FFFFFF),
            modifier = Modifier.align(Alignment.CenterHorizontally).padding(bottom = 8.dp),
        )

        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                Modifier
                    .weight(1f)
                    .height(48.dp)
                    .clip(Enso.pillShape)
                    .background(if (saved) Color(0xFF22C55E) else Color.White)
                    .clickable {
                        onSave()
                        saved = true
                    },
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Glyph(if (saved) EnsoIcon.Check else EnsoIcon.Download, Modifier.size(16.dp), Color(0xFF08090C))
                Text(
                    if (saved) "已保存到相册" else "保存到相册",
                    style = ensoText(14, 19, FontWeight.Medium),
                    color = Color(0xFF08090C),
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
            Row(
                Modifier
                    .weight(1f)
                    .height(48.dp)
                    .clip(Enso.pillShape)
                    .background(Color(0x1AFFFFFF))
                    .border(1.dp, Color(0x33FFFFFF), Enso.pillShape)
                    .clickable(onClick = onShare),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Glyph(EnsoIcon.Share, Modifier.size(16.dp), Color.White)
                Text("转发给好友", style = ensoText(14, 19, FontWeight.Medium), color = Color.White, modifier = Modifier.padding(start = 6.dp))
            }
        }
    }
}
