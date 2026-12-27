package io.codekiln.kit

import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

class ClientModelsTest {
    @Test fun unsequencedResumeSnapshotStartsANewGenerationAtItsOwnWatermark() {
        val previous = SessionView("s", generation = "old", seq = 100)
        fun event(json: String) = Json.parseToJsonElement(json).jsonObject
        val resumed = previous.reduce(event("""{"type":"snapshot","partial":true,"sessions":[{"identity":{"sessionId":"s","generation":"new"},"status":"idle","messages":[]}]}"""))
        val running = resumed.reduce(event("""{"type":"status","identity":{"sessionId":"s","generation":"new"},"seq":1,"status":"running"}"""))
        val reply = running.reduce(event("""{"type":"message-upsert","identity":{"sessionId":"s","generation":"new"},"seq":2,"index":0,"message":{"role":"assistant","content":[{"type":"text","text":"new reply"}]}}"""))
        assertEquals("running", reply.status)
        assertEquals("new reply", reply.messages[0]?.content?.single()?.text)
        assertEquals(reply, reply.reduce(event("""{"type":"status","identity":{"sessionId":"s","generation":"old"},"seq":101,"status":"idle"}""")))
    }

    @Test fun sameGenerationSnapshotKeepsItsWatermarkAndCannotRewindIt() {
        val initial = SessionView("s", generation = "g", seq = 100, status = "running")
        fun snapshot(seq: String) = Json.parseToJsonElement("""{"type":"snapshot",$seq"sessions":[{"identity":{"sessionId":"s","generation":"g"},"status":"idle"}]}""").jsonObject
        val refreshed = initial.reduce(snapshot(""))
        assertEquals("idle", refreshed.status)
        assertEquals(100L, refreshed.seq)
        assertEquals(initial, initial.reduce(snapshot("\"seq\":99,")))
        assertEquals(101L, initial.reduce(snapshot("\"seq\":101,")).seq)
    }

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

    @Test fun catalogParsesAttentionQueueGoalContextAndAppearance() {
        val c = Catalog.fromJson(Json.parseToJsonElement("""{
            "catalog":[{"id":"s","projectId":"p","title":"Work","projectName":"Repo","status":"running",
                "pendingApprovalCount":2,"pendingAskCount":1,"unread":true,"muted":false,"parentId":null,
                "queued":[{"id":"q1","text":"later","hasImages":true}],
                "goal":{"text":"ship it","status":"paused","autoTurns":7,"note":"waiting"},
                "slashCommands":[{"name":"compact","description":"compress"}],
                "context":{"used":84200,"window":200000},
                "usageTotals":{"inputTokens":10,"outputTokens":5,"cacheHitPercent":87,"ttftAvgMs":620,"tokensPerSecond":74},
                "updatedAt":1700000000000}],
            "projects":[{"id":"p","name":"Repo","kind":"ssh","sshConnectionName":"root@box","groupId":"g1","archived":false}],
            "projectGroups":[{"id":"g1","name":"Group","order":0}],
            "pinnedOrder":["s"],
            "theme":"dark","compactReadOnlyTools":true,"expandLiveReasoning":true,
            "providers":[{"id":"v","name":"Vendor","models":[{"id":"m","label":"Model"}]}]}"""))
        val s = c.sessions.single()
        assertEquals(1, s.pendingAsks)
        assertTrue(s.unread)
        assertEquals(null, s.parentId)
        assertEquals(listOf(QueuedMessage("q1", "later", true)), s.queued)
        assertEquals(SessionGoal("ship it", "paused", 7, "waiting"), s.goal)
        assertEquals(listOf(SlashCommand("compact", "compress")), s.slashCommands)
        assertEquals(ContextUsage(84_200, 200_000), s.context)
        assertEquals(87, s.usageTotals?.cacheHitPercent)
        assertEquals(listOf(ProjectGroup("g1", "Group")), c.projectGroups)
        assertEquals(listOf("s"), c.pinnedOrder)
        assertEquals("dark", c.appearance.theme)
        assertTrue(c.appearance.compactReadOnlyTools)
        assertTrue(c.appearance.expandLiveReasoning)
        assertEquals("root@box", c.projects.single().sshConnectionName)
        assertEquals("g1", c.projects.single().groupId)
    }

    @Test fun catalogToleratesMissingOptionalFields() {
        val c = Catalog.fromJson(Json.parseToJsonElement("""{"catalog":[{"id":"s","projectId":"p","title":"T","projectName":"R","status":"idle"}],"projects":[],"providers":[]}"""))
        val s = c.sessions.single()
        assertTrue(s.queued.isEmpty())
        assertEquals(null, s.goal)
        assertEquals(null, s.context)
        assertTrue(s.slashCommands.isEmpty())
        assertFalse(s.unread)
        assertEquals("system", c.appearance.theme)
        assertTrue(c.projectGroups.isEmpty())
    }

    @Test fun sessionViewTracksCommandsCompactionTasksAndSubagents() {
        val view = SessionView.fromOpen(Json.parseToJsonElement("""{"ok":true,"source":"live","seq":1,"snapshot":{"identity":{"sessionId":"s","generation":"g"},"status":"running","baseIndex":4,"messages":[],"commands":[{"name":"compact","description":"compress"}],"compaction":"queued"}}"""))
        assertEquals(4, view.baseIndex)
        assertEquals("queued", view.compaction)
        assertEquals(listOf(SlashCommand("compact", "compress")), view.commands)

        fun event(json: String) = Json.parseToJsonElement(json).jsonObject
        val started = view
            .reduce(event("""{"type":"task-started","seq":2,"identity":{"sessionId":"s","generation":"g"},"task":{"taskId":"t1","command":"./gradlew test","status":"running","tail":"","startedAt":1}}"""))
        assertEquals(1, started.backgroundTasks.size)
        assertEquals("./gradlew test", started.backgroundTasks.single().command)

        val output = started.reduce(event("""{"type":"task-output","seq":3,"identity":{"sessionId":"s","generation":"g"},"taskId":"t1","tail":"ok","status":"running"}"""))
        assertEquals("ok", output.backgroundTasks.single().tail)

        val ended = output.reduce(event("""{"type":"task-ended","seq":4,"identity":{"sessionId":"s","generation":"g"},"taskId":"t1","status":"done","exitCode":0}"""))
        assertEquals("done", ended.backgroundTasks.single().status)

        val replaced = ended.reduce(event("""{"type":"background-tasks-level","seq":5,"identity":{"sessionId":"s","generation":"g"},"tasks":[{"taskId":"t2","command":"ls","status":"running","tail":"","startedAt":2}]}"""))
        assertEquals(listOf("t2"), replaced.backgroundTasks.map { it.taskId })

        val agent = replaced.reduce(event("""{"type":"subagent-update","seq":6,"identity":{"sessionId":"s","generation":"g"},"agent":{"id":"a1","description":"scout","status":"running","steps":2,"currentActivity":"reading","startedAt":3}}"""))
        assertEquals("scout", agent.subagents.single().description)

        val compacted = agent
            .reduce(event("""{"type":"compaction","seq":7,"identity":{"sessionId":"s","generation":"g"},"state":"start"}"""))
            .reduce(event("""{"type":"compaction","seq":8,"identity":{"sessionId":"s","generation":"g"},"state":"end"}"""))
        assertEquals(null, compacted.compaction)
    }
}
