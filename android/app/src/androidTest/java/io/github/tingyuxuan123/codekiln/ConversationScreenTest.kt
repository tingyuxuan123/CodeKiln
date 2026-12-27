package io.github.tingyuxuan123.codekiln

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.platform.app.InstrumentationRegistry
import io.codekiln.kit.Approval
import io.codekiln.kit.Catalog
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogProvider
import io.codekiln.kit.CatalogSession
import io.codekiln.kit.ContextUsage
import io.codekiln.kit.ConnectionState
import io.codekiln.kit.MessagePart
import io.codekiln.kit.SessionGoal
import io.codekiln.kit.SessionMessage
import io.codekiln.kit.SessionView
import io.codekiln.kit.SlashCommand
import io.github.tingyuxuan123.codekiln.ui.EnsoTheme
import io.github.tingyuxuan123.codekiln.ui.conversation.ComposerBar
import io.github.tingyuxuan123.codekiln.ui.conversation.ConversationScreen
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * 会话屏在没有配对电脑时点不开，这里用与线协议同形的假状态渲染它，
 * 断言真实内容（标题、Goal、上下文胶囊、审批卡、输入框）都能出现。
 */
class ConversationScreenTest {
    @get:Rule val compose = createComposeRule()

    private val session = CatalogSession(
        id = "s1", projectId = "p1", title = "把 Noise 握手换成 IKpsk1", projectName = "EnsoCode/kit",
        status = "running", pendingApprovals = 1, pendingAsks = 1, providerId = "anthropic", modelId = "sonnet",
        reasoningEnabled = true, thinkingLevel = "high", updatedAt = System.currentTimeMillis(),
        goal = SessionGoal("握手改造完成且联调通过", "active", 12),
        context = ContextUsage(84_200, 200_000),
        queued = listOf(io.codekiln.kit.QueuedMessage("q1", "顺手更新向量", false)),
    )

    private val state = RemoteUiState(
        computers = listOf(
            ComputerUi(
                id = "host-1", name = "MacBook Pro",
                connection = ConnectionState(status = "online", transport = "direct", standby = true, rtt = 24),
                catalog = Catalog(
                    sessions = listOf(session),
                    projects = listOf(CatalogProject("p1", "EnsoCode/kit", "local")),
                    providers = listOf(
                        CatalogProvider("anthropic", "Anthropic", listOf(io.codekiln.kit.CatalogModel("sonnet", "Claude Sonnet 4.5"))),
                    ),
                ),
            ),
        ),
        selection = Selection("host-1", "s1"),
        session = SessionView(
            sessionId = "s1", generation = "g", seq = 4, status = "running",
            messages = mapOf(
                0 to SessionMessage("user", listOf(MessagePart("text", "把握手换成 IKpsk1"))),
                1 to SessionMessage(
                    "assistant",
                    listOf(
                        MessagePart("text", "先跑一遍黄金向量。"),
                        MessagePart("thinking", "IKpsk1 需要低阶公钥拒绝逻辑。"),
                        MessagePart("toolCall", "{\"path\":\"kit/Channel.kt\"}", name = "read", id = "t-read"),
                    ),
                ),
                2 to SessionMessage("toolResult", listOf(MessagePart("text", "BUILD SUCCESSFUL")), toolName = "bash"),
            ),
            approvals = listOf(
                Approval("r1", "rm", "rm kit/src/test/legacy/HandshakeV1Test.kt", reviewing = false, protected = true, kind = "command"),
            ),
            asks = listOf(io.codekiln.kit.Ask("a1", "新握手要兼容 v1 设备吗？", listOf("不兼容", "保留兼容"), selectionOnly = false)),
            commands = listOf(SlashCommand("compact", "压缩上下文")),
        ),
    )

    @Test
    fun rendersHeaderGoalContextApprovalAndComposer() {
        compose.setContent {
            EnsoTheme(dark = false) {
                ConversationScreen(
                    state = state,
                    selection = Selection("host-1", "s1"),
                    onBack = {},
                    onReload = {},
                    onApprove = { _, _ -> },
                    onAnswer = { _, _ -> },
                    onAbort = {},
                    onSend = { _, _, _, _ -> },
                    onEnqueue = { _, _ -> },
                    onHistory = {},
                    onModels = {},
                    onFatal = {},
                )
            }
        }
        compose.onNodeWithText("把 Noise 握手换成 IKpsk1").assertIsDisplayed()
        compose.onNodeWithText("握手改造完成且联调通过").assertIsDisplayed()
        compose.onNodeWithText("84k / 200k · 42%").assertIsDisplayed()
        compose.onNodeWithText("审批 · rm · 命令").assertIsDisplayed()
        compose.onNodeWithText("受保护操作 · 只能单次放行").assertIsDisplayed()
        // 会话在运行中，输入框占位提示的是入队/插话而不是普通发送。
        compose.onNodeWithText("运行中：可以入队或插话").assertIsDisplayed()
    }

    @Test
    fun showsInlineApprovalAmountsAndAbortWhenIdleDraft() {
        compose.setContent {
            EnsoTheme(dark = true) {
                ConversationScreen(
                    state = state,
                    selection = Selection("host-1", "s1"),
                    onBack = {},
                    onReload = {},
                    onApprove = { _, _ -> },
                    onAnswer = { _, _ -> },
                    onAbort = {},
                    onSend = { _, _, _, _ -> },
                    onEnqueue = { _, _ -> },
                    onHistory = {},
                    onModels = {},
                    onFatal = {},
                )
            }
        }
        compose.onNodeWithText("审批 1 · 提问 1").assertIsDisplayed()
        // 运行中且输入为空：主按钮是停止
        compose.onNodeWithText("下一条").assertIsDisplayed().performClick()
        compose.onNodeWithText("需要你的回答").assertIsDisplayed()
    }

    @Test
    fun capturesLightScreenForReview() = capture(dark = false)

    @Test
    fun capturesDarkScreenForReview() = capture(dark = true)

    @Test
    fun closingAnInlineImageKeepsTheUnsentDraft() {
        val image = MessagePart("image", "", raw = buildJsonObject {
            put("data", "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==")
        })
        val view = SessionView("s1", messages = mapOf(0 to SessionMessage("assistant", listOf(image))))
        compose.setContent {
            EnsoTheme(dark = false) {
                ConversationScreen(
                    state = state.copy(session = view), selection = Selection("host-1", "s1"),
                    onBack = { error("Preview must not close the conversation") },
                    onReload = {},
                    onApprove = { _, _ -> }, onAnswer = { _, _ -> }, onAbort = {},
                    onSend = { _, _, _, _ -> }, onEnqueue = { _, _ -> }, onHistory = {}, onModels = {}, onFatal = {},
                )
            }
        }
        compose.onNode(hasSetTextAction()).performTextInput("还没发送的文字")
        compose.onNodeWithContentDescription("会话图片").performClick()
        compose.onNodeWithContentDescription("关闭预览").performClick()
        compose.onNodeWithText("还没发送的文字").assertIsDisplayed()
    }

    @Test
    fun retryIsAvailableAfterTheTransientErrorClearsAndDoesNotNavigateBack() {
        var reloaded = false
        compose.setContent {
            EnsoTheme(dark = false) {
                ConversationScreen(
                    state = state.copy(session = null, sessionOpenFailed = true, error = null),
                    selection = Selection("host-1", "s1"),
                    onBack = { error("Retry navigated away") }, onReload = { reloaded = true },
                    onApprove = { _, _ -> }, onAnswer = { _, _ -> }, onAbort = {},
                    onSend = { _, _, _, _ -> }, onEnqueue = { _, _ -> }, onHistory = {}, onModels = {}, onFatal = {},
                )
            }
        }
        compose.onNodeWithText("重新读取会话").assertIsDisplayed().performClick()
        compose.runOnIdle { check(reloaded) }
    }

    @Test
    fun disabledComposerShowsDraftButDoesNotOfferEditing() {
        compose.setContent {
            EnsoTheme(dark = false) {
                ComposerBar(
                    running = false, commands = emptyList(), draft = "等待首发确认",
                    onDraft = { error("Disabled composer changed the draft") },
                    images = emptyList(), onImages = {}, enabled = false,
                    onSend = { error("Disabled composer sent a message") },
                    onSteer = {}, onEnqueue = {}, onAbort = {}, onFail = {},
                )
            }
        }
        compose.onNodeWithText("等待首发确认").assertIsDisplayed().assertIsNotEnabled()
    }

    private fun capture(dark: Boolean) {
        compose.setContent {
            EnsoTheme(dark = dark) {
                ConversationScreen(
                    state = state,
                    selection = Selection("host-1", "s1"),
                    onBack = {},
                    onReload = {},
                    onApprove = { _, _ -> },
                    onAnswer = { _, _ -> },
                    onAbort = {},
                    onSend = { _, _, _, _ -> },
                    onEnqueue = { _, _ -> },
                    onHistory = {},
                    onModels = {},
                    onFatal = {},
                )
            }
        }
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = context.getExternalFilesDir(null) ?: context.filesDir
        val file = File(dir, if (dark) "conversation-dark.png" else "conversation-light.png")
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }
}
