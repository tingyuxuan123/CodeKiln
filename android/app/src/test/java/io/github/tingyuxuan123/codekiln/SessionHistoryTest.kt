package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.MessagePart
import io.codekiln.kit.SessionMessage
import io.codekiln.kit.SessionView
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionHistoryTest {
    private val owner = Selection("host", "alpha")
    private val initial = SessionView("alpha", generation = "g1", baseIndex = 1)
    private val state = RemoteUiState(selection = owner, session = initial)
    private val page = Json.parseToJsonElement("""{"ok":true,"baseIndex":0,"messages":[{"role":"user","content":[{"type":"text","text":"Alpha only"}]}]}""")

    @Test fun aLatePageDoesNotReplaceAnotherTimelineOrItsCursor() {
        for (current in listOf(
            state.copy(selection = Selection("host", "beta"), session = initial.copy(sessionId = "beta")),
            state.copy(selection = Selection("other-host", "alpha")),
            state.copy(session = initial.copy(generation = "g2")),
            state.copy(session = initial.copy(baseIndex = 5)),
            state.copy(selection = null, session = null),
        )) {
            assertEquals(current, current.withEarlierMessages(owner, initial, page))
        }
    }

    @Test fun samePageKeepsLiveMessagesThatArrivedDuringTheRequest() {
        val live = SessionMessage("assistant", listOf(MessagePart("text", "live")))
        val updated = state.copy(session = initial.copy(seq = 42, messages = mapOf(1 to live)))
        val merged = requireNotNull(updated.withEarlierMessages(owner, initial, page).session)
        assertEquals("Alpha only", merged.messages.getValue(0).content.single().text)
        assertEquals(live, merged.messages[1])
        assertEquals(42L, merged.seq)
        assertEquals(0, merged.baseIndex)
    }
}
