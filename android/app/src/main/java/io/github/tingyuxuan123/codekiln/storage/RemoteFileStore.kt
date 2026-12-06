package io.github.tingyuxuan123.codekiln.storage

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File

/**
 * 手机端文件与图片落地工具：
 * - 产出文件统一落盘到 `cacheDir/downloaded-artifacts/`（与 res/xml/artifact_paths.xml 对齐）；
 * - 支持系统相册保存（MediaStore）、系统转发分享（Share Sheet）与外部应用打开。
 */
internal object RemoteFileStore {
    private fun artifactsDir(context: Context): File =
        File(context.cacheDir, "downloaded-artifacts").apply { mkdirs() }

    private fun safeName(raw: String, fallback: String = "artifact"): String {
        val base = raw.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._\\-\\u4E00-\\u9FFF]"), "_")
            .trim('.')
            .take(120)
        return base.ifBlank { fallback }
    }

    fun writeArtifact(context: Context, id: String, displayName: String, bytes: ByteArray): File {
        val clean = safeName(displayName)
        val prefix = id.take(12).replace(Regex("[^a-zA-Z0-9]"), "")
        val target = File(artifactsDir(context), "${prefix}_$clean")
        target.writeBytes(bytes)
        return target
    }

    fun findArtifact(context: Context, id: String, displayName: String): File? {
        val clean = safeName(displayName)
        val prefix = id.take(12).replace(Regex("[^a-zA-Z0-9]"), "")
        val target = File(artifactsDir(context), "${prefix}_$clean")
        return target.takeIf { it.isFile && it.length() >= 0 }
    }

    fun mimeTypeFor(name: String, explicit: String? = null): String {
        if (!explicit.isNullOrBlank()) return explicit
        val ext = name.substringAfterLast('.', "").lowercase()
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }

    fun saveImageToGallery(context: Context, displayName: String, mimeType: String, bytes: ByteArray): Boolean {
        val resolver = context.contentResolver
        val clean = safeName(displayName, "codekiln_image.png")
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, clean)
            put(MediaStore.Images.Media.MIME_TYPE, mimeType)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/CodeKiln")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
        return try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            true
        } catch (_: Exception) {
            resolver.delete(uri, null, null)
            false
        }
    }

    fun openFile(context: Context, file: File, mimeType: String? = null) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val mime = mimeTypeFor(file.name, mimeType)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(Intent.createChooser(intent, "打开文件"))
    }

    fun shareFile(context: Context, file: File, mimeType: String? = null) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val mime = mimeTypeFor(file.name, mimeType)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(intent, "转发文件").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(chooser)
    }
}
