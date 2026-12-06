package io.github.tingyuxuan123.codekiln.ui.conversation

import io.codekiln.kit.SessionMessage
import io.codekiln.kit.UploadedFile
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

internal data class GeneratedImageRef(
    val relPath: String,
    val mimeType: String?,
)

private val imageTools = setOf("generate_image", "edit_image")
private val imageExtensions = setOf("png", "jpg", "jpeg", "webp", "gif")
private val markdownImageRegex = Regex("""!\[[^\]]*]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)""")

/**
 * 与桌面端 `normalizeSessionImageRel` 保持同口径：
 * 仅允许工作区相对路径，拒绝绝对路径、盘符、反斜杠、NUL 与 `..`。
 */
internal fun normalizeImageRel(raw: String?): String? {
    val value = raw?.trim()?.removeSurrounding("<", ">") ?: return null
    if (value.isEmpty() || value.length > 4096) return null
    if (value.contains('\\') || value.contains('\u0000')) return null
    if (value.startsWith('/') || value.startsWith("http://", true) || value.startsWith("https://", true) || value.startsWith("data:", true)) return null
    if (value.length >= 2 && value[0].isLetter() && value[1] == ':') return null
    val parts = value.split('/')
    if (parts.any { it == ".." }) return null
    val clean = parts.filter { it.isNotEmpty() && it != "." }.joinToString("/")
    return clean.ifEmpty { null }
}

/** 从 `generate_image` / `edit_image` 的 `toolResult` 中解析工作区相对图片路径。 */
internal fun extractGeneratedImage(message: SessionMessage): GeneratedImageRef? {
    if (message.role != "toolResult" || message.error || message.toolName !in imageTools) return null
    val rawText = message.content.firstOrNull { it.type == "text" }?.text?.trim().orEmpty()
    if (rawText.isEmpty()) return null
    val parsed = runCatching { Json.parseToJsonElement(rawText) as? JsonObject }.getOrNull() ?: return null
    val ok = (parsed["ok"] as? JsonPrimitive)?.booleanOrNull ?: true
    if (!ok) return null
    val imageObj = parsed["image"] as? JsonObject ?: return null
    val rel = normalizeImageRel((imageObj["path"] as? JsonPrimitive)?.contentOrNull) ?: return null
    val mime = (imageObj["mimeType"] as? JsonPrimitive)?.contentOrNull
    return GeneratedImageRef(relPath = rel, mimeType = mime)
}

/** 从助手 Markdown 正文中提取合法的工作区相对路径图片。 */
internal fun extractMarkdownImageRels(markdown: String): List<String> =
    markdownImageRegex.findAll(markdown)
        .mapNotNull { match ->
            val candidate = normalizeImageRel(match.groupValues.getOrNull(1)) ?: return@mapNotNull null
            val ext = candidate.substringAfterLast('.', "").lowercase()
            candidate.takeIf { ext in imageExtensions }
        }
        .distinct()
        .toList()

/** 将手机文档选择器的展示名收窄为单段安全文件名，匹配桌面 `files.upload` 校验口径。 */
internal fun sanitizeClientFileName(raw: String?): String {
    val base = raw.orEmpty()
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .filter { it.code >= 0x20 && it.code != 0x7F }
        .trim()
        .take(180)
    return if (base.isEmpty() || base == "." || base == "..") "attachment.bin" else base
}

/** 把已上传到工作区的文件路径自然拼到消息前部，兼容所有模型与工具，并让 `files.list` 自动收录。 */
internal fun composePromptWithFiles(text: String, uploaded: List<UploadedFile>): String {
    if (uploaded.isEmpty()) return text
    val header = uploaded.joinToString("\n") { "[手机上传文件] ${it.rel}" }
    val body = text.trim().ifEmpty { "请查看我上传的文件。" }
    return "$header\n$body"
}
