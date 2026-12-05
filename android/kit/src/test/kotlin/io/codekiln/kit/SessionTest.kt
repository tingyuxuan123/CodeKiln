package io.codekiln.kit

import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

class SessionTest {
    @Test fun strictEnvelopes() {
        assertEquals("ack", Protocol.parse(buildJsonObject { put("type", "ack"); put("seq", 0) }).string("type"))
        for (text in listOf("""{"type":"ack","seq":-1}""", """{"type":"ack","seq":1,"extra":0}""", """{"type":"req","id":1,"method":"x","params":{}}""")) {
            assertFails { Protocol.parse(Json.parseToJsonElement(text)) }
        }
    }
    @Test fun outboxAckReplayAndRetention() {
        var now = 0L
        val box = Outbox(now = { now })
        val event = buildJsonObject { put("type", "evt"); put("event", "x"); put("data", JsonNull) }
        assertEquals(1, box.enqueue(event).long("seq"))
        assertEquals(1, box.replay(0)?.size)
        assertFails { box.ack(2) }
        box.ack(1); assertEquals(0, box.replay(1)?.size)
        box.enqueue(event); now = 60_001
        assertNull(box.replay(1))
    }
    @Test fun rejectsControlNamesDuplicateFeaturesAndUnsafeJson() {
        for (text in listOf(
            """{"type":"hello","minVersion":1,"maxVersion":1,"features":["same","same"]}""",
            """{"type":"req","id":"bad\nname","method":"host.info","params":{}}""",
            """{"type":"evt","event":"event","data":{"__proto__":{}}}"""
        )) assertFails { Protocol.parse(Json.parseToJsonElement(text)) }
        assertEquals("evt", Protocol.parse(Json.parseToJsonElement("""{"type":"evt","event":"session.event","data":{"constructor":"Foo","prototype":{}}}""")).string("type"))
    }
}
