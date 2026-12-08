package io.github.tingyuxuan123.codekiln

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import io.codekiln.kit.Catalog
import io.codekiln.kit.CatalogSession
import io.codekiln.kit.ConnectionState
import io.github.tingyuxuan123.codekiln.ui.EnsoTheme
import io.github.tingyuxuan123.codekiln.ui.inbox.InboxScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class InboxScreenTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun longRestingGroupOnlyCreatesRowsNearTheViewport() {
        val sessions = List(120) { index ->
            CatalogSession("idle-$index", "project", "空闲任务 $index", "项目", "idle")
        }
        val host = ComputerUi("host", "Mac", ConnectionState(status = "online"), Catalog(sessions = sessions))
        val state = RemoteUiState(computers = listOf(host))
        var openedSessionId: String? = null

        compose.setContent {
            EnsoTheme(dark = false) {
                InboxScreen(
                    state = state,
                    onOpen = { _, session -> openedSessionId = session.id },
                    onNewTask = {},
                    onOpenComputers = {},
                    onRefresh = {},
                    onReconnect = {},
                )
            }
        }

        compose.onNodeWithText("最近空闲").assertIsDisplayed()
        compose.onNodeWithText(sessions.first().title).assertIsDisplayed()
        compose.onNodeWithText(sessions.last().title).assertDoesNotExist()

        // The section header occupies the first index. Each session is a scroll target of its own.
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex))
            .performScrollToIndex(sessions.size)
        compose.onNodeWithText(sessions.last().title).assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(sessions.last().id, openedSessionId) }
    }
}
