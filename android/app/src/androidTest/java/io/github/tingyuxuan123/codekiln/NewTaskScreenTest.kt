package io.github.tingyuxuan123.codekiln

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.codekiln.kit.*
import io.github.tingyuxuan123.codekiln.ui.EnsoTheme
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskDefaults
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskScreen
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class NewTaskScreenTest {
    @get:Rule val compose = createComposeRule()
    private val target = NewConversationTarget("host", "a", "provider", "model", false, ThinkingLevel.MEDIUM)

    private fun openSecondProject(draft: NewConversationDraft, expectedProject: String, archived: Boolean = false) {
        val catalog = Catalog(
            projects = listOf(CatalogProject("a", "项目 A", "local", archived), CatalogProject("b", "项目 B", "local")),
            providers = listOf(CatalogProvider("provider", "Provider", listOf(CatalogModel("model", "Model")))),
        )
        val state = RemoteUiState(
            computers = listOf(ComputerUi("host", "测试电脑", ConnectionState(status = "online"), catalog)),
            newConversations = mapOf("host" to NewConversationState(draft)),
        )
        var recorded: NewConversationDraft? = null
        compose.setContent {
            EnsoTheme(dark = false) {
                NewTaskScreen(
                    state, NewTaskDefaults(), preselectHostId = "host", preselectProjectId = "b",
                    onBack = {}, onSaveDefaults = {}, onFatal = {}, onDraft = { _, next -> recorded = next },
                    onHostChanged = {}, onEditRejected = {}, onStartDifferent = { false }, onRemoveArchive = { _, _ -> },
                    onCopyDraft = {}, onInspect = { _, _ -> }, onCreate = {},
                )
            }
        }
        if (archived) {
            compose.runOnIdle { assertEquals(draft, recorded) }
            compose.onNodeWithText(draft.text).assertIsDisplayed()
            compose.onNodeWithContentDescription("发送").assertIsNotEnabled()
            compose.onNodeWithText("切换项目 / 电脑").performClick()
            compose.onNodeWithText("项目 B").performClick()
            compose.onNodeWithContentDescription("发送").assertIsEnabled()
        }
        compose.onNodeWithText("项目 ${expectedProject.uppercase()}").assertIsDisplayed()
        compose.runOnIdle { assertEquals(draft.copy(target = target.copy(projectId = expectedProject)), recorded) }
    }

    @Test fun explicitProjectWinsAfterLeavingAnEmptyDraft() = openSecondProject(NewConversationDraft(target), "b")

    @Test fun aDraftWithTextStaysWithItsOriginalProject() = openSecondProject(NewConversationDraft(target, "草稿"), "a")

    @Test fun aFileAloneIsNotAnEmptyDraft() = openSecondProject(
        NewConversationDraft(target, files = listOf(FileUpload(byteArrayOf(1), "existing.txt"))), "a",
    )

    @Test fun archivedProjectRequiresAnExplicitChoiceBeforeMovingTheDraft() = openSecondProject(
        NewConversationDraft(target, "原项目的草稿"), "b", archived = true,
    )
}
