package io.github.tingyuxuan123.codekiln.ui.conversation

import android.graphics.BitmapFactory
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.FileUpload
import io.codekiln.kit.ImageUpload
import io.codekiln.kit.SlashCommand
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.ensoText
import io.github.tingyuxuan123.codekiln.ui.settings.formatBytes
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.Base64

private val allowedImageTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
private const val MAX_IMAGES = 10
private const val MAX_FILES = 5
private const val MAX_UPLOAD_BYTES = 20L * 1024 * 1024

/**
 * 统一输入区（新建会话 & 会话详情共用）：
 * - 左下角 `+` 展开「传手机文件 / 选相册图片」附件菜单，支持把手机任意文档上传到电脑工作区；
 * - 运行中且有内容时明确展开带文字的双操作条「立即插话」与「加入队列」，消除纯图标误触。
 */
@Composable
internal fun ComposerBar(
    running: Boolean,
    commands: List<SlashCommand>,
    draft: String,
    onDraft: (String) -> Unit,
    images: List<ImageUpload>,
    onImages: (List<ImageUpload>) -> Unit,
    enabled: Boolean,
    files: List<FileUpload> = emptyList(),
    onFiles: ((List<FileUpload>) -> Unit)? = null,
    placeholder: String? = null,
    onSend: () -> Unit,
    onSteer: () -> Unit,
    onEnqueue: () -> Unit,
    onAbort: () -> Unit,
    onFail: (String) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var attachMenuOpen by remember { mutableStateOf(false) }
    val latestEnabled by rememberUpdatedState(enabled)
    LaunchedEffect(enabled) { if (!enabled) attachMenuOpen = false }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (uris.isEmpty() || !enabled) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val imported = withContext(Dispatchers.IO) {
                    uris.map { uri ->
                        val mime = context.contentResolver.getType(uri) ?: error("无法识别图片类型")
                        require(mime in allowedImageTypes) { "仅支持 PNG / JPEG / WebP / GIF" }
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                require(output.size() + count <= MAX_UPLOAD_BYTES) { "单张图片不能超过 20 MiB" }
                                output.write(buffer, 0, count)
                            }
                        } ?: error("无法读取图片")
                        ImageUpload(output.toByteArray(), mime)
                    }
                }
                val next = images + imported
                require(next.size <= MAX_IMAGES && next.sumOf { it.data.size.toLong() } <= MAX_UPLOAD_BYTES) {
                    "最多 $MAX_IMAGES 张图片，总计 20 MiB"
                }
                if (latestEnabled) onImages(next)
            } catch (e: Exception) {
                onFail(e.message ?: "读取图片失败")
            }
        }
    }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty() || onFiles == null || !enabled) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val imported = withContext(Dispatchers.IO) {
                    uris.map { uri ->
                        var displayName: String? = null
                        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                            if (cursor.moveToFirst()) displayName = cursor.getString(0)
                        }
                        val safeName = sanitizeClientFileName(displayName ?: uri.lastPathSegment)
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                require(output.size() + count <= MAX_UPLOAD_BYTES) { "单个文件不能超过 20 MiB" }
                                output.write(buffer, 0, count)
                            }
                        } ?: error("无法读取文件")
                        require(output.size() > 0) { "不能上传空文件" }
                        FileUpload(output.toByteArray(), safeName)
                    }
                }
                val next = files + imported
                require(next.size <= MAX_FILES) { "单次最多上传 $MAX_FILES 个文件" }
                if (latestEnabled) onFiles(next)
            } catch (e: Exception) {
                onFail(e.message ?: "读取文件失败")
            }
        }
    }

    val hasContent = draft.isNotBlank() || images.isNotEmpty() || files.isNotEmpty()
    val showCommands = draft.startsWith("/") && !draft.contains(' ')
    val matches = if (showCommands) commands.filter { it.name.startsWith(draft.drop(1)) }.take(5) else emptyList()

    Column(Modifier.fillMaxWidth().background(Enso.colors.page).padding(horizontal = 12.dp, vertical = 8.dp)) {
        if (matches.isNotEmpty()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .clip(Enso.cardRadius)
                    .background(Enso.colors.card)
                    .border(1.dp, Enso.colors.line, Enso.cardRadius),
            ) {
                matches.forEach { command ->
                    Row(
                        Modifier.fillMaxWidth().clickable(enabled = enabled) { onDraft("/${command.name} ") }.padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("/${command.name}", style = ensoText(13, 18, font = Enso.mono), color = Enso.colors.ink, maxLines = 1)
                        Text(
                            command.description,
                            style = ensoText(12, 16),
                            color = Enso.colors.dim,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f).padding(start = 8.dp),
                        )
                    }
                }
            }
        }

        // 附件选择菜单（传手机文件 / 选相册图片）
        if (attachMenuOpen && enabled) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .clip(Enso.cardRadius)
                    .background(Enso.colors.card)
                    .border(1.dp, Enso.colors.line, Enso.cardRadius)
                    .padding(8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (onFiles != null) {
                    AttachOption(
                        icon = EnsoIcon.FilePlus,
                        title = "传手机文件",
                        hint = "docx / pdf / 代码 ≤20M",
                        modifier = Modifier.weight(1f),
                    ) {
                        attachMenuOpen = false
                        filePicker.launch(arrayOf("*/*"))
                    }
                }
                AttachOption(
                    icon = EnsoIcon.Picture,
                    title = "选相册图片",
                    hint = "最多 10 张",
                    modifier = Modifier.weight(1f),
                ) {
                    attachMenuOpen = false
                    imagePicker.launch("image/*")
                }
            }
        }

        // 已挂载的文档文件附件
        if (files.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 8.dp).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                files.forEachIndexed { index, file ->
                    Row(
                        Modifier
                            .clip(Enso.controlRadius)
                            .background(Enso.colors.card)
                            .border(1.dp, Enso.colors.line, Enso.controlRadius)
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(EnsoIcon.FileText, Modifier.size(16.dp), Enso.colors.yellow)
                        Column(Modifier.padding(horizontal = 8.dp).widthIn(max = 150.dp)) {
                            Text(file.name, style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(formatBytes(file.data.size.toLong()), style = ensoText(10, 14, font = Enso.mono), color = Enso.colors.dim)
                        }
                        Box(
                            Modifier
                                .size(20.dp)
                                .clip(CircleShape)
                                .background(Enso.colors.card2)
                                .clickable(enabled = enabled) { onFiles?.invoke(files.filterIndexed { i, _ -> i != index }) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Glyph(EnsoIcon.Close, Modifier.size(11.dp), Enso.colors.dim, "移除文件")
                        }
                    }
                }
            }
        }

        if (images.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 8.dp).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                images.forEachIndexed { index, upload ->
                    Box {
                        val bitmap = remember(upload) {
                            BitmapFactory.decodeByteArray(upload.data, 0, upload.data.size)?.asImageBitmap()
                        }
                        if (bitmap != null) {
                            Image(
                                bitmap,
                                "已选图片 ${index + 1}",
                                Modifier.size(56.dp).clip(Enso.controlRadius),
                            )
                        }
                        Box(
                            Modifier
                                .align(Alignment.TopEnd)
                                .padding(2.dp)
                                .size(18.dp)
                                .clip(CircleShape)
                                .background(Enso.colors.pill)
                                .clickable(enabled = enabled) { onImages(images.filterIndexed { i, _ -> i != index }) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Glyph(EnsoIcon.Close, Modifier.size(11.dp), Enso.colors.pillInk)
                        }
                    }
                }
            }
        }

        Column(
            Modifier
                .fillMaxWidth()
                .clip(Enso.composerShape)
                .background(Enso.colors.card)
                .border(1.dp, Enso.colors.line, Enso.composerShape)
                .padding(horizontal = 10.dp, vertical = 8.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                Box(
                    Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(if (attachMenuOpen) Enso.colors.pill else androidx.compose.ui.graphics.Color.Transparent)
                        .clickable(enabled = enabled) {
                            if (onFiles != null) attachMenuOpen = !attachMenuOpen else imagePicker.launch("image/*")
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Glyph(
                        if (attachMenuOpen) EnsoIcon.Close else EnsoIcon.Plus,
                        Modifier.size(19.dp),
                        if (attachMenuOpen) Enso.colors.pillInk else if (enabled) Enso.colors.dim else Enso.colors.faint,
                        "添加文件或图片",
                    )
                }
                Box(Modifier.weight(1f).padding(horizontal = 8.dp, vertical = 6.dp)) {
                    if (draft.isEmpty()) {
                        Text(
                            placeholder ?: if (running) "运行中：可以入队或插话" else "发消息、传文件，/ 打开命令",
                            style = ensoText(15, 20),
                            color = Enso.colors.faint,
                            maxLines = 1,
                        )
                    }
                    BasicTextField(
                        value = draft,
                        onValueChange = onDraft,
                        enabled = enabled,
                        textStyle = ensoText(15, 21).copy(color = Enso.colors.ink),
                        cursorBrush = SolidColor(Enso.colors.ink),
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (running && !hasContent) {
                    // 停止不是主操作：描边 + 红图标，和发送的实心药丸拉开层级。
                    ComposerAction(
                        EnsoIcon.Stop,
                        "停止",
                        { if (enabled) onAbort() },
                        Enso.colors.red,
                        filled = false,
                        enabled = enabled,
                        borderColor = Enso.colors.red.copy(alpha = 0.45f),
                    )
                } else if (!running) {
                    ComposerAction(EnsoIcon.ArrowUp, "发送", { if (enabled && hasContent) onSend() }, Enso.colors.pillInk, true, enabled && hasContent)
                }
            }

            if (running && hasContent) {
                Box(Modifier.padding(top = 8.dp).fillMaxWidth().height(1.dp).background(Enso.colors.line))
                Row(
                    Modifier.fillMaxWidth().padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        Modifier
                            .weight(1f)
                            .height(36.dp)
                            .clip(Enso.pillShape)
                            .background(Enso.colors.card2)
                            .border(1.dp, Enso.colors.line, Enso.pillShape)
                            .clickable(enabled = enabled) { onSteer() },
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(EnsoIcon.Zap, Modifier.size(14.dp), Enso.colors.yellow)
                        Text("立即插话", style = ensoText(13, 18, FontWeight.Medium), color = Enso.colors.ink, modifier = Modifier.padding(start = 5.dp))
                    }
                    Row(
                        Modifier
                            .weight(1f)
                            .height(36.dp)
                            .clip(Enso.pillShape)
                            .background(if (enabled) Enso.colors.pill else Enso.colors.card2)
                            .clickable(enabled = enabled) { onEnqueue() },
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(EnsoIcon.ListOrdered, Modifier.size(14.dp), if (enabled) Enso.colors.pillInk else Enso.colors.faint)
                        Text(
                            "加入队列",
                            style = ensoText(13, 18, FontWeight.Medium),
                            color = if (enabled) Enso.colors.pillInk else Enso.colors.faint,
                            modifier = Modifier.padding(start = 5.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AttachOption(
    icon: EnsoIcon,
    title: String,
    hint: String,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    Column(
        modifier
            .clip(Enso.controlRadius)
            .background(Enso.colors.page)
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp, horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Glyph(icon, Modifier.size(18.dp), Enso.colors.ink)
        Text(title, style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.ink, modifier = Modifier.padding(top = 4.dp))
        Text(hint, style = ensoText(10, 14), color = Enso.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun ComposerAction(
    icon: EnsoIcon,
    label: String,
    onClick: () -> Unit,
    tint: androidx.compose.ui.graphics.Color,
    filled: Boolean,
    enabled: Boolean = true,
    fill: androidx.compose.ui.graphics.Color? = null,
    borderColor: androidx.compose.ui.graphics.Color? = null,
) {
    Box(
        Modifier
            .size(36.dp)
            .clip(CircleShape)
            .then(
                when {
                    filled -> Modifier.background(fill ?: if (enabled) Enso.colors.pill else Enso.colors.card2)
                    borderColor != null -> Modifier.border(1.5.dp, if (enabled) borderColor else Enso.colors.line, CircleShape)
                    else -> Modifier.border(1.dp, Enso.colors.line, CircleShape)
                },
            )
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Glyph(icon, Modifier.size(17.dp), if (enabled) tint else Enso.colors.faint, label)
    }
}

/** 会话图片：内联 base64（ProjectedPart.image 只有 data + mimeType）。 */
@Composable
internal fun InlineImage(data: String, onPreview: ((ByteArray, String, String) -> Unit)? = null) {
    val decoded = remember(data) {
        runCatching {
            require(data.length <= 28 * 1024 * 1024)
            val bytes = Base64.getDecoder().decode(data)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1024) sample *= 2
            val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
            if (bmp != null) bytes to bmp else null
        }.getOrNull()
    }
    if (decoded != null) {
        Image(
            decoded.second,
            "会话图片",
            Modifier
                .fillMaxWidth()
                .heightIn(max = 320.dp)
                .clip(Enso.controlRadius)
                .clickable(enabled = onPreview != null) { onPreview?.invoke(decoded.first, "image/png", "session_image.png") },
        )
    } else {
        Text("图片内容不可用", style = ensoText(12, 16), color = Enso.colors.dim)
    }
}
