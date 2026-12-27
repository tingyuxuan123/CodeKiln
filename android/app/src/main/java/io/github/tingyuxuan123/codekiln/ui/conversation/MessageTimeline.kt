package io.github.tingyuxuan123.codekiln.ui.conversation

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import io.codekiln.kit.MessagePart
import io.codekiln.kit.SessionMessage
import io.github.tingyuxuan123.codekiln.RemoteImageData
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.settings.formatBytes
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 阅读偏好：控制只读工具是否折叠成一行、流式思考是否默认展开。 */
internal data class TimelineOptions(
    val compactReadOnlyTools: Boolean = true,
    val expandLiveReasoning: Boolean = true,
)

internal data class PreviewImagePayload(
    val bytes: ByteArray,
    val mimeType: String,
    val title: String,
    val relPath: String? = null,
)

private val readOnlyTools = setOf("read", "grep", "glob", "ls", "find")

/** 工具参数里承载「这条操作落在哪」的字段，按优先级取第一个非空的。 */
private val targetKeys = listOf("path", "file_path", "filePath", "pattern", "command", "query", "url", "description")

private val lenientJson = Json { ignoreUnknownKeys = true; isLenient = true }

/** 工具参数 → 一行可读的目标；解析失败就退回首行原文，不把整坨 JSON 甩给用户。 */
private fun toolTarget(raw: String): String {
    val firstLine = raw.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
    val obj = runCatching { lenientJson.parseToJsonElement(raw) as? JsonObject }.getOrNull()
        ?: return firstLine
    targetKeys.firstNotNullOfOrNull { key -> (obj[key] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() } }
        ?.let { return it }
    return obj.entries.firstOrNull { (obj[it.key] as? JsonPrimitive)?.content?.isNotBlank() == true }
        ?.value?.let { (it as? JsonPrimitive)?.content } ?: firstLine
}

/** 只读工具给中文动作名，避免用户去猜 `read` / `grep` 是什么。 */
private fun toolLabel(name: String): String = when (name) {
    "read" -> "读取"
    "grep" -> "搜索"
    "glob", "find" -> "查找"
    "ls" -> "列目录"
    "edit", "str_replace" -> "修改"
    "write" -> "写入"
    "bash", "shell" -> "执行"
    else -> name
}

/** 有执行语义、值得默认展开看输出的工具。 */
private val expandedByDefault = setOf("bash", "shell", "edit", "write", "str_replace")

/** 一条消息：用户消息靠右弱区分，助手消息全宽铺排；支持拉取 AI 生成图与 Markdown 本地图片。 */
@Composable
internal fun MessageBlock(
    message: SessionMessage,
    outputs: Map<String, String>,
    options: TimelineOptions,
    live: Boolean,
    onExpand: () -> Unit,
    onFetchImage: (suspend (String) -> RemoteImageData)? = null,
    onPreviewImage: ((PreviewImagePayload) -> Unit)? = null,
    onSaveImage: ((PreviewImagePayload) -> Unit)? = null,
    onShareImage: ((PreviewImagePayload) -> Unit)? = null,
) {
    when (message.role) {
        "user" -> UserBubble(message)
        "toolResult" -> {
            val generated = remember(message) { extractGeneratedImage(message) }
            if (generated != null && onFetchImage != null) {
                RemoteGeneratedImageCard(
                    relPath = generated.relPath,
                    fallbackMime = generated.mimeType,
                    onFetchImage = onFetchImage,
                    onPreviewImage = onPreviewImage,
                    onSaveImage = onSaveImage,
                    onShareImage = onShareImage,
                )
            } else {
                ToolResultCard(message, onExpand)
            }
        }
        "compactionSummary" -> Text(
            "以上对话已压缩",
            style = ensoText(11, 15),
            color = Enso.colors.faint,
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        )
        else -> AssistantBlock(
            message = message,
            outputs = outputs,
            options = options,
            live = live,
            onExpand = onExpand,
            onFetchImage = onFetchImage,
            onPreviewImage = onPreviewImage,
            onSaveImage = onSaveImage,
            onShareImage = onShareImage,
        )
    }
}

@Composable
private fun UserBubble(message: SessionMessage) {
    val text = message.content.filter { it.type == "text" }.joinToString("\n\n") { it.text }
    val images = message.content.count { it.type == "image" }
    if (text.isBlank() && images == 0) return
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Column(
            Modifier
                .widthIn(max = 320.dp)
                .clip(Enso.cardRadius)
                .background(Enso.colors.card2)
                .padding(horizontal = 14.dp, vertical = 9.dp),
        ) {
            if (text.isNotBlank()) SelectionContainer {
                Text(text, style = ensoText(15, 22), color = Enso.colors.ink)
            }
            if (images > 0) {
                Row(Modifier.padding(top = if (text.isBlank()) 0.dp else 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Glyph(EnsoIcon.Picture, Modifier.size(14.dp), Enso.colors.dim)
                    Text("$images 张图片", style = ensoText(12, 16), color = Enso.colors.dim, modifier = Modifier.padding(start = 4.dp))
                }
            }
        }
    }
}

@Composable
private fun AssistantBlock(
    message: SessionMessage,
    outputs: Map<String, String>,
    options: TimelineOptions,
    live: Boolean,
    onExpand: () -> Unit,
    onFetchImage: (suspend (String) -> RemoteImageData)?,
    onPreviewImage: ((PreviewImagePayload) -> Unit)?,
    onSaveImage: ((PreviewImagePayload) -> Unit)?,
    onShareImage: ((PreviewImagePayload) -> Unit)?,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        message.content.forEach { part ->
            when (part.type) {
                "text" -> if (part.text.isNotBlank()) {
                    SelectionContainer {
                        Markdown(
                            part.text,
                            colors = markdownColor(text = Enso.colors.ink),
                            typography = markdownTypography(
                                text = ensoText(15, 22),
                                paragraph = ensoText(15, 22),
                                list = ensoText(15, 22),
                                quote = ensoText(15, 22),
                                code = ensoText(13, 19, font = Enso.mono),
                                inlineCode = ensoText(13, 19, font = Enso.mono),
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (onFetchImage != null) {
                        val relImages = remember(part.text) { extractMarkdownImageRels(part.text) }
                        relImages.forEach { rel ->
                            RemoteGeneratedImageCard(
                                relPath = rel,
                                fallbackMime = null,
                                onFetchImage = onFetchImage,
                                onPreviewImage = onPreviewImage,
                                onSaveImage = onSaveImage,
                                onShareImage = onShareImage,
                            )
                        }
                    }
                }
                "thinking" -> ThinkingStrip(part.text, defaultOpen = live && options.expandLiveReasoning, onExpand = onExpand)
                "toolCall" -> ToolCallCard(
                    part,
                    outputs[part.id],
                    compact = options.compactReadOnlyTools && part.name in readOnlyTools,
                    onExpand = onExpand,
                    live = live,
                )
                "image" -> ((part.raw["data"] as? JsonPrimitive)?.content)?.let { data ->
                    InlineImage(data) { bytes, mime, name ->
                        onPreviewImage?.invoke(PreviewImagePayload(bytes, mime, name))
                    }
                }
            }
        }
        if (message.error) {
            Text(
                message.content.firstOrNull { it.type == "text" }?.text ?: "工具执行失败",
                style = ensoText(13, 19),
                color = Enso.colors.red,
            )
        }
    }
}

/** 流式进行中的锚点：唯一一处持续动的东西，AI 在忙时一眼可见。 */
@Composable
internal fun RunningIndicator() {
    val transition = rememberInfiniteTransition()
    val phase by transition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse),
    )
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(Enso.colors.blue.copy(alpha = phase)))
        Text("正在工作…", style = ensoText(12, 16), color = Enso.colors.dim, modifier = Modifier.padding(start = 6.dp))
    }
}

/** 通过 `images.get` 二进制流拉取并展示 AI 生成图片 / 工作区图片，支持查看大图、存相册与转发。 */
@Composable
private fun RemoteGeneratedImageCard(
    relPath: String,
    fallbackMime: String?,
    onFetchImage: suspend (String) -> RemoteImageData,
    onPreviewImage: ((PreviewImagePayload) -> Unit)?,
    onSaveImage: ((PreviewImagePayload) -> Unit)?,
    onShareImage: ((PreviewImagePayload) -> Unit)?,
) {
    var data by remember(relPath) { mutableStateOf<RemoteImageData?>(null) }
    var failed by remember(relPath) { mutableStateOf<String?>(null) }

    LaunchedEffect(relPath) {
        failed = null
        try {
            data = onFetchImage(relPath)
        } catch (e: Exception) {
            failed = e.message ?: "加载图片失败"
        }
    }

    val decoded = remember(data) {
        val loaded = data ?: return@remember null
        runCatching {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(loaded.bytes, 0, loaded.bytes.size, bounds)
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1280) sample *= 2
            val bmp = BitmapFactory.decodeByteArray(
                loaded.bytes,
                0,
                loaded.bytes.size,
                BitmapFactory.Options().apply { inSampleSize = sample },
            )?.asImageBitmap()
            if (bmp != null) Triple(bmp, bounds.outWidth, bounds.outHeight) else null
        }.getOrNull()
    }

    val fileName = relPath.substringAfterLast('/')
    val payload = data?.let { PreviewImagePayload(it.bytes, it.mimeType.ifBlank { fallbackMime ?: "image/png" }, fileName, relPath) }

    Column(Modifier.fillMaxWidth().ensoCard()) {
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 140.dp, max = 260.dp)
                .background(Enso.colors.card2)
                .clickable(enabled = payload != null && onPreviewImage != null) {
                    payload?.let { onPreviewImage?.invoke(it) }
                },
            contentAlignment = Alignment.Center,
        ) {
            when {
                decoded != null -> {
                    Image(
                        bitmap = decoded.first,
                        contentDescription = fileName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 160.dp, max = 260.dp),
                    )
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .padding(10.dp)
                            .size(30.dp)
                            .clip(Enso.pillShape)
                            .background(androidx.compose.ui.graphics.Color(0x88000000)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Glyph(EnsoIcon.Maximize, Modifier.size(14.dp), androidx.compose.ui.graphics.Color.White, "查看大图")
                    }
                }
                failed != null -> {
                    Text(failed ?: "图片暂不可用", style = ensoText(12, 17), color = Enso.colors.dim, modifier = Modifier.padding(16.dp))
                }
                else -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Glyph(EnsoIcon.Loader, Modifier.size(16.dp), Enso.colors.dim)
                        Text("正在加载图片…", style = ensoText(12, 16), color = Enso.colors.dim, modifier = Modifier.padding(start = 8.dp))
                    }
                }
            }
        }

        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(fileName, style = ensoText(12, 16, FontWeight.Medium, Enso.mono), color = Enso.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val meta = buildString {
                    decoded?.let { append("${it.second}×${it.third}") }
                    data?.let {
                        if (isNotEmpty()) append(" · ")
                        append(formatBytes(it.bytes.size.toLong()))
                    }
                }
                if (meta.isNotBlank()) {
                    Text(meta, style = ensoText(11, 15, font = Enso.mono), color = Enso.colors.dim)
                }
            }
            if (payload != null && onSaveImage != null) {
                Row(
                    Modifier
                        .height(32.dp)
                        .clip(Enso.pillShape)
                        .background(Enso.colors.pill)
                        .clickable { onSaveImage(payload) }
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Glyph(EnsoIcon.Download, Modifier.size(13.dp), Enso.colors.pillInk)
                    Text("存相册", style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.pillInk, modifier = Modifier.padding(start = 4.dp))
                }
            }
            if (payload != null && onShareImage != null) {
                Spacer(Modifier.width(6.dp))
                Box(
                    Modifier
                        .size(32.dp)
                        .clip(Enso.pillShape)
                        .background(Enso.colors.card2)
                        .clickable { onShareImage(payload) },
                    contentAlignment = Alignment.Center,
                ) {
                    Glyph(EnsoIcon.Share, Modifier.size(14.dp), Enso.colors.ink, "转发图片")
                }
            }
        }
    }
}

@Composable
private fun ThinkingStrip(text: String, defaultOpen: Boolean, onExpand: () -> Unit) {
    var open by remember(text) { mutableStateOf(defaultOpen) }
    val lineColor = Enso.colors.line
    // 思考是过程不是结论：用左侧一条随内容延伸的细线收住，不给它一整张卡片的分量。
    Column(
        Modifier
            .fillMaxWidth()
            .drawBehind {
                drawLine(
                    color = lineColor,
                    start = Offset(0f, 0f),
                    end = Offset(0f, size.height),
                    strokeWidth = 2.dp.toPx(),
                )
            }
            .padding(start = 12.dp),
    ) {
        Row(Modifier.clickable { if (!open) onExpand(); open = !open }, verticalAlignment = Alignment.CenterVertically) {
            Glyph(EnsoIcon.Brain, Modifier.size(14.dp), Enso.colors.yellow)
            Text(
                "思考 · ${text.length} 字",
                style = ensoText(12, 18),
                color = Enso.colors.dim,
                modifier = Modifier.weight(1f).padding(start = 6.dp),
                maxLines = 1,
            )
            Glyph(if (open) EnsoIcon.Up else EnsoIcon.Down, Modifier.size(14.dp), Enso.colors.faint)
        }
        if (open) {
            SelectionContainer {
                Text(
                    text,
                    style = ensoText(13, 20),
                    color = Enso.colors.dim,
                    modifier = Modifier.padding(top = 6.dp, bottom = 2.dp),
                )
            }
        }
    }
}

@Composable
private fun ToolCallCard(part: MessagePart, output: String?, compact: Boolean, onExpand: () -> Unit, live: Boolean = false) {
    val name = part.name.ifBlank { "tool" }
    var open by remember(part.id, part.text) {
        mutableStateOf(live && name in expandedByDefault)
    }
    val target = remember(part.text) { toolTarget(part.text) }
    if (compact && !open) {
        // 只读工具压成一行胶囊：读文件不占正文空间，但保留「读了哪个文件」。
        Row(
            Modifier
                .fillMaxWidth()
                .clip(Enso.pillShape)
                .background(Enso.colors.card2)
                .clickable { onExpand(); open = true }
                .padding(horizontal = 12.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Glyph(EnsoIcon.Search, Modifier.size(13.dp), Enso.colors.faint)
            Text(toolLabel(name), style = ensoText(12, 18, FontWeight.Medium), color = Enso.colors.ink2, maxLines = 1, modifier = Modifier.padding(start = 6.dp))
            Text(
                target,
                style = ensoText(12, 18, font = Enso.mono),
                color = Enso.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
        }
        return
    }
    // 有副作用的工具：描边卡片，命令原文等宽展示，输出折叠在下面。
    Column(
        Modifier
            .fillMaxWidth()
            .clip(Enso.controlRadius)
            .background(Enso.colors.card)
            .border(1.dp, Enso.colors.line, Enso.controlRadius)
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Row(Modifier.clickable { if (!open) onExpand(); open = !open }, verticalAlignment = Alignment.CenterVertically) {
            Glyph(
                if (name in expandedByDefault) EnsoIcon.Terminal else EnsoIcon.Wrench,
                Modifier.size(14.dp),
                Enso.colors.dim,
            )
            Text(toolLabel(name), style = ensoText(12, 18, FontWeight.Medium), color = Enso.colors.ink2, maxLines = 1, modifier = Modifier.padding(start = 6.dp))
            Text(
                target,
                style = ensoText(12, 18, font = Enso.mono),
                color = Enso.colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
            Glyph(if (open) EnsoIcon.Up else EnsoIcon.Down, Modifier.size(14.dp), Enso.colors.faint)
        }
        if (open) {
            SelectionContainer {
                Column {
                    if (!output.isNullOrBlank()) {
                        Text(
                            output,
                            style = ensoText(12, 18, font = Enso.mono),
                            color = Enso.colors.ink2,
                            modifier = Modifier.padding(top = 8.dp).heightIn(max = 220.dp),
                        )
                    } else {
                        Text("还没有输出", style = ensoText(12, 18), color = Enso.colors.faint, modifier = Modifier.padding(top = 8.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun ToolResultCard(message: SessionMessage, onExpand: () -> Unit) {
    val text = message.content.joinToString("\n") { it.text }
    if (text.isBlank()) return
    var open by remember(message) { mutableStateOf(false) }
    val title = message.toolName.ifBlank { "工具结果" }
    // 摘要给首行内容而不是字数：用户要的是「跑没跑通」，不是「输出多长」。
    val preview = remember(text) {
        text.lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(80).orEmpty()
    }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(Enso.controlRadius)
            .background(if (message.error) Enso.colors.red.copy(alpha = 0.08f) else Enso.colors.card2)
            .padding(horizontal = 12.dp, vertical = 7.dp),
    ) {
        Row(Modifier.clickable { if (!open) onExpand(); open = !open }, verticalAlignment = Alignment.CenterVertically) {
            Glyph(
                if (message.error) EnsoIcon.Error else EnsoIcon.Terminal,
                Modifier.size(13.dp),
                if (message.error) Enso.colors.red else Enso.colors.faint,
            )
            Text(
                title,
                style = ensoText(12, 18, FontWeight.Medium),
                color = if (message.error) Enso.colors.red else Enso.colors.ink2,
                maxLines = 1,
                modifier = Modifier.padding(start = 6.dp),
            )
            Text(
                preview,
                style = ensoText(12, 18, font = Enso.mono),
                color = Enso.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
            Glyph(if (open) EnsoIcon.Up else EnsoIcon.Down, Modifier.size(14.dp), Enso.colors.faint)
        }
        if (open) SelectionContainer {
            Text(
                text,
                style = ensoText(12, 18, font = Enso.mono),
                color = Enso.colors.ink2,
                modifier = Modifier.padding(top = 8.dp).heightIn(max = 260.dp),
            )
        }
    }
}
