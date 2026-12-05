package io.codekiln.kit

import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

class ClientModelsTest {
    @Test fun reducerReplacesWholeMessageAndDropsStaleGeneration() {
        val initial = SessionView.fromOpen(Json.parseToJsonElement("""{"ok":true,"source":"live","seq":3,"snapshot":{"identity":{"sessionId":"s","generation":"g"},"status":"running","baseIndex":5,"messages":[{"role":"assistant","content":[{"type":"text","text":"old"}]}]}}"""))
        fun event(seq: Int, generation: String = "g") = Json.parseToJsonElement("""{"type":"message-upsert","seq":$seq,"identity":{"sessionId":"s","generation":"$generation"},"index":5,"message":{"role":"assistant","content":[{"type":"text","text":"new"}]}}""").jsonObject
        assertEquals("old", initial.reduce(event(2)).messages[5]?.content?.first()?.text)
        assertEquals("old", initial.reduce(event(4, "other")).messages[5]?.content?.first()?.text)
        assertEquals("new", initial.reduce(event(4)).messages[5]?.content?.first()?.text)
    }
    @Test fun catalogAttentionAndModelFields() {
        val c = Catalog.fromJson(Json.parseToJsonElement("""{"catalog":[{"id":"s","projectId":"p","title":"Work","projectName":"Repo","status":"idle","pendingApprovalCount":1,"pinned":true,"archived":false},{"id":"s2","projectId":"p","title":"Old","projectName":"Repo","status":"idle","archived":true}],"projects":[{"id":"p","name":"Repo","archived":false}],"providers":[{"id":"v","name":"Vendor","models":[{"id":"m","label":"Model"}]}]}"""))
        assertEquals(0, c.sessions.first().priority)
        assertTrue(c.sessions.first().pinned)
        assertFalse(c.sessions.first().archived)
        assertTrue(c.sessions[1].archived)
        assertEquals("Model", c.providers.first().models.first().label)
    }
    @Test fun approvalProtectedParsesBooleanAndNullProperly() {
        val f = Approval.fromJson(Json.parseToJsonElement("""{"requestId":"1","tool":"bash","summary":"ls","protected":false}""").jsonObject)
        val n = Approval.fromJson(Json.parseToJsonElement("""{"requestId":"2","tool":"bash","summary":"ls","protected":null}""").jsonObject)
        val t = Approval.fromJson(Json.parseToJsonElement("""{"requestId":"3","tool":"bash","summary":"ls","protected":true}""").jsonObject)
        val o = Approval.fromJson(Json.parseToJsonElement("""{"requestId":"4","tool":"bash","summary":"ls","protected":{"reason":"policy"}}""").jsonObject)
        assertFalse(f.protected)
        assertFalse(n.protected)
        assertTrue(t.protected)
        assertTrue(o.protected)
    }
}
