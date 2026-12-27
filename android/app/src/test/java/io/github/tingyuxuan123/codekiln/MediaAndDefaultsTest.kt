package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.Catalog
import io.codekiln.kit.CatalogModel
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogProvider
import io.codekiln.kit.ConnectionState
import io.codekiln.kit.MessagePart
import io.codekiln.kit.SessionMessage
import io.codekiln.kit.ThinkingLevel
import io.codekiln.kit.UploadedFile
import io.github.tingyuxuan123.codekiln.ui.conversation.composePromptWithFiles
import io.github.tingyuxuan123.codekiln.ui.conversation.extractGeneratedImage
import io.github.tingyuxuan123.codekiln.ui.conversation.extractMarkdownImageRels
import io.github.tingyuxuan123.codekiln.ui.conversation.normalizeImageRel
import io.github.tingyuxuan123.codekiln.ui.conversation.sanitizeClientFileName
import io.github.tingyuxuan123.codekiln.friendlyRemoteError
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskDefaults
import io.github.tingyuxuan123.codekiln.ui.newtask.resolveNewTaskSelection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaAndDefaultsTest {
    @Test fun invalidPairingLinkOffersARecoveryStep() {
        assertEquals("配对链接无效或已过期，请在电脑端重新生成后再试。", friendlyRemoteError("Invalid or expired pairing link"))
    }

    @Test
    fun parsesGenerateAndEditImageToolResults() {
        val message = SessionMessage(
            role = "toolResult",
            toolName = "generate_image",
            toolCallId = "gen-1",
            content = listOf(
                MessagePart(
                    "text",
                    """{"ok":true,"image":{"id":"abc","path":".codekiln/images/abc.png","mimeType":"image/png"}}""",
                ),
            ),
        )
        val parsed = extractGeneratedImage(message)
        assertEquals(".codekiln/images/abc.png", parsed?.relPath)
        assertEquals("image/png", parsed?.mimeType)

        val failed = message.copy(error = true)
        assertNull(extractGeneratedImage(failed))

        val traversal = message.copy(
            content = listOf(MessagePart("text", """{"ok":true,"image":{"path":"../secret.png"}}""")),
        )
        assertNull(extractGeneratedImage(traversal))
    }

    @Test
    fun extractsSafeRelativeMarkdownImagesAndRejectsUrlsOrTraversal() {
        val md = """
            生成好了：
            ![banner](.codekiln/images/banner.png)
            ![remote](https://example.com/a.png)
            ![bad](../etc/passwd.png)
            ![doc](docs/diagram.webp "title")
        """.trimIndent()
        assertEquals(
            listOf(".codekiln/images/banner.png", "docs/diagram.webp"),
            extractMarkdownImageRels(md),
        )
        assertNull(normalizeImageRel("/abs/path.png"))
        assertNull(normalizeImageRel("C:\\win\\a.png"))
        assertNull(normalizeImageRel("a/../b.png"))
        assertEquals("a/b.png", normalizeImageRel("./a//b.png"))
    }

    @Test
    fun resolvesSavedNewTaskDefaultsAndFallsBackWhenHostOfflineOrProjectArchived() {
        val mbp = ComputerUi(
            id = "mbp",
            name = "MacBook Pro",
            connection = ConnectionState(status = "online"),
            catalog = Catalog(
                projects = listOf(
                    CatalogProject("p1", "EnsoCode/kit", "local"),
                    CatalogProject("p-ssh", "build-box", "ssh"),
                    CatalogProject("p-arch", "old", "local", archived = true),
                ),
                providers = listOf(
                    CatalogProvider("anthropic", "Anthropic", listOf(CatalogModel("sonnet", "Claude Sonnet 4.5"))),
                ),
            ),
        )
        val studio = ComputerUi(
            id = "studio",
            name = "台式机",
            connection = ConnectionState(status = "online"),
            catalog = Catalog(
                projects = listOf(CatalogProject("p2", "blog-engine", "local")),
                providers = listOf(
                    CatalogProvider("openai", "OpenAI", listOf(CatalogModel("gpt", "GPT-5.1"))),
                ),
            ),
        )
        val offline = mbp.copy(id = "mini", connection = ConnectionState(status = "offline"))

        // 命中已保存偏好
        val hit = resolveNewTaskSelection(
            computers = listOf(mbp, studio, offline),
            defaults = NewTaskDefaults("studio", "p2", "openai", "gpt", true, ThinkingLevel.HIGH),
            preselectHostId = null,
            preselectProjectId = null,
        )
        assertEquals("studio", hit?.hostId)
        assertEquals("p2", hit?.projectId)
        assertEquals("openai", hit?.providerId)
        assertEquals("gpt", hit?.modelId)
        assertEquals(true, hit?.reasoning)
        assertEquals(ThinkingLevel.HIGH, hit?.thinking)

        // 从项目列表快捷 `+` 传入特定项目时优先覆盖上次默认
        val preselected = resolveNewTaskSelection(
            computers = listOf(mbp, studio),
            defaults = NewTaskDefaults("studio", "p2", "openai", "gpt", true, ThinkingLevel.HIGH),
            preselectHostId = "mbp",
            preselectProjectId = "p1",
        )
        assertEquals("mbp", preselected?.hostId)
        assertEquals("p1", preselected?.projectId)
        assertEquals("anthropic", preselected?.providerId)

        // 保存的电脑离线或项目变成 SSH/归档时安全回退到首个在线本地项目
        val fallback = resolveNewTaskSelection(
            computers = listOf(offline, mbp),
            defaults = NewTaskDefaults("mini", "p-ssh", "missing", "missing", false, ThinkingLevel.LOW),
            preselectHostId = null,
            preselectProjectId = null,
        )
        assertEquals("mbp", fallback?.hostId)
        assertEquals("p1", fallback?.projectId)
        assertEquals("anthropic", fallback?.providerId)
        assertEquals("sonnet", fallback?.modelId)
    }

    @Test
    fun composesUploadedWorkspaceFilesIntoPromptAndSanitizesNames() {
        val uploaded = listOf(
            UploadedFile(".codekiln/uploads/a1b2-季度复盘.docx", "季度复盘.docx", 1024),
        )
        assertEquals(
            "[手机上传文件] .codekiln/uploads/a1b2-季度复盘.docx\n帮我修改结论部分",
            composePromptWithFiles("帮我修改结论部分", uploaded),
        )
        assertEquals(
            "[手机上传文件] .codekiln/uploads/a1b2-季度复盘.docx\n请查看我上传的文件。",
            composePromptWithFiles("   ", uploaded),
        )
        assertEquals("普通消息", composePromptWithFiles("普通消息", emptyList()))
        assertEquals("季度复盘.docx", sanitizeClientFileName("foo/bar/季度复盘.docx"))
        assertEquals("attachment.bin", sanitizeClientFileName("../.."))
    }

    @Test
    fun interruptedAttachmentIsNotAnUnsupportedDesktopOrAnAcceptedMessage() {
        for (raw in listOf("File upload unavailable or too large", "Image upload unavailable or too large")) {
            val explanation = friendlyRemoteError(raw)
            assertTrue(explanation.contains("附件"))
            assertFalse(explanation.contains("更新电脑"))
        }
    }

    @Test
    fun translatesCrypticProtocolErrorsIntoActionableChinese() {
        assertEquals(
            "当前手机是「仅查看」权限，无法发消息或操作。请在电脑 CodeKiln「设置 → 设备」把本手机切为「可操作」。",
            friendlyRemoteError("Operate scope required"),
        )
        assertEquals(
            "当前手机是「仅查看」权限，无法发消息或操作。请在电脑 CodeKiln「设置 → 设备」把本手机切为「可操作」。",
            friendlyRemoteError("Upload forbidden"),
        )
        assertEquals(
            "当前电脑端版本暂不支持此操作，请先更新电脑端 CodeKiln。",
            friendlyRemoteError("Unknown RPC method"),
        )
        assertEquals(
            "该项目已不可用或未开放给手机端，请切换其他项目。",
            friendlyRemoteError("Project not enabled"),
        )
        assertEquals(
            "该模型当前不可用，请在下方切换其他模型后再试。",
            friendlyRemoteError("Model not enabled"),
        )
        assertEquals(
            "已经是很清楚的中文提示",
            friendlyRemoteError("已经是很清楚的中文提示"),
        )
    }
}
