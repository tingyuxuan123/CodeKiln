package io.github.tingyuxuan123.codekiln

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.codekiln.kit.ConnectionState
import io.codekiln.kit.MessagePart
import io.codekiln.kit.SessionMessage
import io.codekiln.kit.SessionView
import io.github.tingyuxuan123.codekiln.ui.EnsoTheme
import io.github.tingyuxuan123.codekiln.ui.conversation.ConversationScreen
import org.junit.Rule
import org.junit.Test

class ConversationTimelineTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val selection = mutableStateOf(Selection("host", "s1"))
    private val state = RemoteUiState(
        computers = listOf(ComputerUi("host", "QA", ConnectionState(status = "online"))),
    )
    private val view = mutableStateOf<SessionView?>(null)

    private fun display() {
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                EnsoTheme(dark = false) {
                    ConversationScreen(
                        state = state.copy(selection = selection.value, session = view.value), selection = selection.value,
                        onBack = {}, onApprove = { _, _ -> }, onAnswer = { _, _ -> }, onAbort = {},
                        onSend = { _, _, _, _ -> }, onEnqueue = { _, _ -> },
                        onHistory = { view.value = SessionView("s1", messages = (0..101).associateWith(::message)) },
                        onReload = {}, onModels = {}, onFatal = {},
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private fun message(i: Int) = SessionMessage("user", listOf(MessagePart("text", "Record $i")))
    private fun reply(lines: Int) = SessionMessage("assistant", List(lines) { MessagePart("text", "Line ${it + 1}") })

    @Test fun delayedHistoryOpensAtTheNewestRecordWithAPagingHeader() {
        display()
        compose.onNodeWithContentDescription("正在读取会话").assertIsDisplayed()
        compose.runOnIdle { view.value = SessionView("s1", messages = (100..179).associateWith(::message), baseIndex = 100) }
        compose.onNodeWithText("Record 179").assertIsDisplayed()
        compose.onNodeWithText("Record 100").assertDoesNotExist()
    }

    @Test fun openingATallLastReplyShowsItsEndNotItsFirstLine() {
        view.value = SessionView("s1", messages = mapOf(0 to reply(55)))
        display()
        compose.onNodeWithText("Line 55").assertIsDisplayed()
    }

    @Test fun requestingAnOlderPageFromAShortTailDoesNotImmediatelyJumpBackToLatest() {
        view.value = SessionView("s1", messages = (100..101).associateWith(::message), baseIndex = 100)
        display()
        compose.onNodeWithText("加载更早消息").performClick()
        compose.onNodeWithText("Record 0").assertIsDisplayed()
        compose.onNodeWithText("Record 101").assertDoesNotExist()
    }

    @Test fun expandingLongReasoningKeepsItsHeadingWithinReach() {
        val details = (1..80).joinToString("\n") { "Reasoning $it" }
        val message = SessionMessage("assistant", listOf(MessagePart("thinking", details), MessagePart("text", "Answer")))
        view.value = SessionView("s1", messages = mapOf(0 to message))
        display()
        val heading = compose.onNodeWithText("思考 · ${details.length} 字")
        heading.performClick()
        heading.assertIsDisplayed()
        compose.onNodeWithText(details).assertIsDisplayed()
    }

    @Test fun growingOneReplyFollowsTheTailUntilTheReaderScrollsAway() {
        fun update(lines: Int) {
            view.value = SessionView("s1", status = "running", messages = mapOf(0 to reply(lines)))
        }
        update(2)
        display()
        compose.onNodeWithText("Line 2").assertIsDisplayed()
        compose.runOnIdle { update(48) }
        compose.onNodeWithText("Line 48").assertIsDisplayed()
        compose.onNodeWithText("正在工作…").assertIsDisplayed()
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown(durationMillis = 500) }
        compose.onNodeWithText("Line 48").assertIsNotDisplayed()
        compose.runOnIdle { update(70) }
        compose.onNodeWithText("Line 70").assertIsNotDisplayed()
        compose.onNodeWithText("正在工作…").assertIsNotDisplayed()
    }

    @Test fun rotatingAnOpenConversationKeepsItsUnsentText() {
        view.value = SessionView("s1")
        display()
        compose.onNode(hasSetTextAction()).performTextInput("draft-K17")
        compose.activityRule.scenario.recreate()
        display()
        compose.onNodeWithText("draft-K17").assertIsDisplayed()
        compose.runOnIdle { selection.value = Selection("another-host", "s1") }
        compose.onNodeWithText("draft-K17").assertDoesNotExist()
    }
}
