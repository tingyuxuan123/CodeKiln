package io.codekiln.kit

import kotlinx.serialization.json.*

internal fun JsonObject.textOr(key: String, default: String = "") = (get(key) as? JsonPrimitive)?.contentOrNull ?: default
internal fun JsonObject.intOr(key: String, default: Int = 0) = (get(key) as? JsonPrimitive)?.intOrNull ?: default
internal fun JsonObject.boolOr(key: String, default: Boolean = false) = (get(key) as? JsonPrimitive)?.booleanOrNull ?: default
internal fun JsonObject.longOr(key: String, default: Long = 0) = (get(key) as? JsonPrimitive)?.longOrNull ?: default
internal fun JsonObject.objects(key: String) = (get(key) as? JsonArray)?.map { it.jsonObject }.orEmpty()
internal fun JsonObject.strings(key: String) = (get(key) as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()

/** One queued message: `CatalogEntry.queued[]` (catalog.ts). */
data class QueuedMessage(val id: String, val text: String, val hasImages: Boolean = false)

/** `CatalogEntry.goal`; status is active | paused | completed | blocked | waiting. */
data class SessionGoal(val text: String, val status: String, val autoTurns: Int, val note: String? = null)

/** `CatalogEntry.slashCommands[]`. */
data class SlashCommand(val name: String, val description: String)

/** `CatalogEntry.context`; window is absent when the worker never reported one. */
data class ContextUsage(val used: Long, val window: Long? = null)

/** `CatalogEntry.usageTotals`. */
data class UsageTotals(
    val inputTokens: Long = 0, val outputTokens: Long = 0, val cacheHitPercent: Int? = null,
    val ttftAvgMs: Int? = null, val tokensPerSecond: Int? = null,
)

/** `projectGroups[]` pushed with the catalog. */
data class ProjectGroup(val id: String, val name: String)

/**
 * Desktop appearance. The host flattens these onto the catalog root (`...appearance` in
 * catalog.ts:301), so there is no nested object on the wire.
 */
data class DesktopAppearance(
    val theme: String = "system",
    val compactReadOnlyTools: Boolean = false,
    val expandLiveEdits: Boolean = false,
    val expandLiveReasoning: Boolean = false,
    val autoCollapseTurns: Boolean = false,
    val collapseCompletedActivity: Boolean = false,
    val pinUnfinishedTodos: Boolean = false,
)

/** `BackgroundTaskInfo`; status is running | done | failed. */
data class BackgroundTask(
    val taskId: String, val command: String, val status: String,
    val tail: String = "", val startedAt: Long = 0, val exitCode: Int? = null,
)

/** `SubagentInfo`; status is running | done | failed. */
data class SubagentInfo(
    val id: String, val description: String, val status: String,
    val steps: Int = 0, val currentActivity: String = "", val startedAt: Long = 0,
)

data class CatalogSession(val id: String, val projectId: String, val title: String, val projectName: String, val status: String,
    val pendingApprovals: Int = 0, val pendingAsks: Int = 0, val providerId: String = "", val modelId: String = "",
    val reasoningEnabled: Boolean = false, val thinkingLevel: String = "medium", val updatedAt: Long = 0,
    val pinned: Boolean = false, val archived: Boolean = false, val unread: Boolean = false,
    val muted: Boolean = false, val parentId: String? = null, val queued: List<QueuedMessage> = emptyList(),
    val goal: SessionGoal? = null, val slashCommands: List<SlashCommand> = emptyList(),
    val context: ContextUsage? = null, val usageTotals: UsageTotals? = null) {
    val priority get() = if (pendingApprovals + pendingAsks > 0) 0 else if (status == "running" || status == "starting") 1 else 2

    /** baseIndex is absent on the wire; "load earlier" is offered while the oldest known index is above zero. */
    val pendingTotal get() = pendingApprovals + pendingAsks
}
data class CatalogProject(val id: String, val name: String, val kind: String, val archived: Boolean = false,
    val groupId: String? = null, val sshConnectionName: String? = null)
data class CatalogModel(val id: String, val label: String)
data class CatalogProvider(val id: String, val name: String, val models: List<CatalogModel>)
data class Catalog(
    val sessions: List<CatalogSession> = emptyList(),
    val projects: List<CatalogProject> = emptyList(),
    val providers: List<CatalogProvider> = emptyList(),
    val projectGroups: List<ProjectGroup> = emptyList(),
    val pinnedOrder: List<String> = emptyList(),
    val appearance: DesktopAppearance = DesktopAppearance(),
) {
    companion object {
        fun fromJson(value: JsonElement): Catalog {
            val o = value.jsonObject
            return Catalog(o.objects("catalog").map { s ->
                CatalogSession(
                    s.string("id"), s.string("projectId"), s.string("title"), s.string("projectName"), s.string("status"),
                    s.intOr("pendingApprovalCount"), s.intOr("pendingAskCount"), s.textOr("providerId"), s.textOr("modelId"),
                    s.boolOr("reasoningEnabled"), s.textOr("thinkingLevel", "medium"), s.longOr("updatedAt"),
                    s.boolOr("pinned"), s.boolOr("archived"), s.boolOr("unread"), s.boolOr("muted"),
                    (s["parentId"] as? JsonPrimitive)?.contentOrNull,
                    s.objects("queued").map { QueuedMessage(it.string("id"), it.textOr("text"), it.boolOr("hasImages")) },
                    (s["goal"] as? JsonObject)?.let { g -> SessionGoal(g.textOr("text"), g.textOr("status"), g.intOr("autoTurns"), (g["note"] as? JsonPrimitive)?.contentOrNull) },
                    s.objects("slashCommands").map { SlashCommand(it.textOr("name"), it.textOr("description")) },
                    (s["context"] as? JsonObject)?.let { c -> ContextUsage(c.longOr("used"), (c["window"] as? JsonPrimitive)?.longOrNull) },
                    (s["usageTotals"] as? JsonObject)?.let { u ->
                        UsageTotals(u.longOr("inputTokens"), u.longOr("outputTokens"),
                            (u["cacheHitPercent"] as? JsonPrimitive)?.intOrNull,
                            (u["ttftAvgMs"] as? JsonPrimitive)?.intOrNull,
                            (u["tokensPerSecond"] as? JsonPrimitive)?.intOrNull)
                    },
                )
            },
                o.objects("projects").map { CatalogProject(it.string("id"), it.textOr("alias").ifEmpty { it.string("name") }, it.textOr("kind", "local"), it.boolOr("archived"), (it["groupId"] as? JsonPrimitive)?.contentOrNull, (it["sshConnectionName"] as? JsonPrimitive)?.contentOrNull) },
                o.objects("providers").map { p -> CatalogProvider(p.string("id"), p.string("name"), p.objects("models").map { CatalogModel(it.string("id"), it.textOr("label").ifEmpty { it.string("id") }) }) },
                o.objects("projectGroups").map { ProjectGroup(it.string("id"), it.textOr("name")) },
                o.strings("pinnedOrder"),
                DesktopAppearance(
                    o.textOr("theme", "system"), o.boolOr("compactReadOnlyTools"), o.boolOr("expandLiveEdits"),
                    o.boolOr("expandLiveReasoning"), o.boolOr("autoCollapseTurns"),
                    o.boolOr("collapseCompletedActivity"), o.boolOr("pinUnfinishedTodos"),
                ))
        }
    }
}
data class MessagePart(val type: String, val text: String, val name: String = "", val id: String = "", val raw: JsonObject = buildJsonObject {})
data class SessionMessage(val role: String, val content: List<MessagePart>, val toolName: String = "", val toolCallId: String = "", val error: Boolean = false) {
    companion object {
        fun fromJson(o: JsonObject): SessionMessage = SessionMessage(o.string("role"), o.objects("content").map { p ->
            val type = p.string("type")
            MessagePart(type, when (type) { "text", "thinking" -> p.textOr("text"); "toolCall" -> p["arguments"]?.toString().orEmpty(); else -> "" }, p.textOr("name"), p.textOr("id"), p)
        }, o.textOr("toolName"), o.textOr("toolCallId"), o.boolOr("isError"))
    }
}
data class Approval(val id: String, val tool: String, val summary: String, val reviewing: Boolean, val protected: Boolean,
    val kind: String = "", val filePaths: List<String> = emptyList()) {
    companion object {
        fun fromJson(o: JsonObject): Approval {
            val p = o["protected"]
            val isProtected = p != null && p !is JsonNull && (p !is JsonPrimitive || p.booleanOrNull != false)
            return Approval(o.string("requestId"), o.string("tool"), o.string("summary"), o.textOr("phase") == "reviewing", isProtected,
                o.textOr("kind"), o.strings("filePaths"))
        }
    }
}
data class Ask(val id: String, val question: String, val options: List<String>, val selectionOnly: Boolean) {
    companion object { fun fromJson(o: JsonObject) = Ask(o.string("requestId"), o.string("question"), (o["options"] as? JsonArray)?.map { it.jsonPrimitive.content }.orEmpty(), o.boolOr("selectionOnly")) }
}

/** Disposable projection. Whole-message upserts and exact-generation worker seq are authoritative. */
data class SessionView(
    val sessionId: String, val generation: String = "", val seq: Long = 0, val status: String = "idle",
    val messages: Map<Int, SessionMessage> = emptyMap(), val approvals: List<Approval> = emptyList(), val asks: List<Ask> = emptyList(),
    val toolOutput: Map<String, String> = emptyMap(), val error: String? = null,
    val commands: List<SlashCommand> = emptyList(), val baseIndex: Int = 0, val compaction: String? = null,
    val backgroundTasks: List<BackgroundTask> = emptyList(), val subagents: List<SubagentInfo> = emptyList(),
) {
    /** "Load earlier" is possible while the oldest message index sits above zero. */
    val hasMoreHistory get() = baseIndex > 0

    fun reduce(event: JsonObject): SessionView {
        if (event.string("type") == "snapshot") {
            val snapshot = event.objects("sessions").firstOrNull { it.getValue("identity").jsonObject.string("sessionId") == sessionId } ?: return this
            // A resumed worker starts its own sequence; its initial snapshot may have no seq.
            val sameGeneration = snapshot.getValue("identity").jsonObject.string("generation") == generation
            val watermark = event["seq"]?.jsonPrimitive?.longOrNull
            if (sameGeneration && watermark != null && watermark < seq) return this
            return fromSnapshot(snapshot, watermark ?: if (sameGeneration) seq else 0L)
        }
        val identity = event["identity"] as? JsonObject ?: return this
        if (identity.string("sessionId") != sessionId || (generation.isNotEmpty() && identity.string("generation") != generation)) return this
        val nextSeq = event.long("seq"); if (nextSeq <= seq) return this
        var next = copy(generation = identity.string("generation"), seq = nextSeq)
        next = when (event.string("type")) {
            "message-upsert" -> next.copy(messages = messages + (event.long("index").toInt() to SessionMessage.fromJson(event.getValue("message").jsonObject)))
            "messages-truncated" -> next.copy(messages = messages.filterKeys { it < event.long("length") })
            "status" -> next.copy(status = event.string("status"), error = event["error"]?.jsonPrimitive?.content)
            "approval-request" -> { val request = Approval.fromJson(event.getValue("request").jsonObject); next.copy(approvals = approvals.filterNot { it.id == request.id } + request) }
            "approval-resolved" -> next.copy(approvals = approvals.filterNot { it.id == event.string("requestId") })
            "ask-request" -> { val ask = Ask.fromJson(event.getValue("ask").jsonObject); next.copy(asks = asks.filterNot { it.id == ask.id } + ask) }
            "ask-resolved" -> next.copy(asks = asks.filterNot { it.id == event.string("requestId") })
            "tool-output" -> next.copy(toolOutput = toolOutput + (event.string("toolCallId") to event.string("output")))
            "turn-failed" -> next.copy(status = "failed", error = event.string("error"))
            "commands" -> next.copy(commands = event.objects("commands").map { SlashCommand(it.textOr("name"), it.textOr("description")) })
            "compaction" -> next.copy(compaction = when (event.string("state")) { "queued", "start" -> "running"; else -> null })
            "task-started" -> (event["task"] as? JsonObject)?.let { t ->
                val task = backgroundTask(t)
                next.copy(backgroundTasks = backgroundTasks.filterNot { it.taskId == task.taskId } + task)
            } ?: next
            "task-output" -> next.copy(backgroundTasks = backgroundTasks.map {
                if (it.taskId == event.string("taskId")) it.copy(tail = event.string("tail"), status = event.textOr("status", it.status)) else it
            })
            "task-ended" -> next.copy(backgroundTasks = backgroundTasks.map {
                if (it.taskId == event.string("taskId")) it.copy(status = event.textOr("status", it.status), exitCode = (event["exitCode"] as? JsonPrimitive)?.intOrNull) else it
            })
            "background-tasks-level" -> next.copy(backgroundTasks = event.objects("tasks").map(::backgroundTask))
            "subagent-update" -> (event["agent"] as? JsonObject)?.let { a ->
                val agent = subagent(a)
                next.copy(subagents = subagents.filterNot { it.id == agent.id } + agent)
            } ?: next
            else -> next
        }
        return next
    }
    fun prependHistory(value: JsonElement): SessionView {
        val o = value.jsonObject; check(o.boolean("ok")) { o.textOr("error", "History unavailable") }
        if (o["projection"] != null) return copy(messages = safeMessages(o.getValue("projection").jsonObject) + messages, baseIndex = 0)
        val start = o.intOr("baseIndex")
        return copy(messages = o.objects("messages").mapIndexed { index, m -> (start + index) to SessionMessage.fromJson(m) }.toMap() + messages, baseIndex = start)
    }
    companion object {
        private fun backgroundTask(o: JsonObject) = BackgroundTask(o.string("taskId"), o.textOr("command"), o.textOr("status", "running"),
            o.textOr("tail"), (o["startedAt"] as? JsonPrimitive)?.longOrNull ?: 0, (o["exitCode"] as? JsonPrimitive)?.intOrNull)
        private fun subagent(o: JsonObject) = SubagentInfo(o.string("id"), o.textOr("description"), o.textOr("status", "running"),
            o.intOr("steps"), o.textOr("currentActivity"), (o["startedAt"] as? JsonPrimitive)?.longOrNull ?: 0)

        private fun safeMessages(projection: JsonObject): Map<Int, SessionMessage> = projection.objects("records").mapIndexedNotNull { index, r ->
            when (r.textOr("type")) {
                "safe-user-text", "safe-assistant-text" -> index to SessionMessage(if (r.string("type") == "safe-user-text") "user" else "assistant", listOf(MessagePart("text", r.string("text"))))
                "safe-tool-call" -> index to SessionMessage("toolResult", listOf(MessagePart("text", r.toString())), toolName = r.textOr("name", "Tool"))
                else -> null
            }
        }.toMap()
        fun fromSnapshot(o: JsonObject, seq: Long = 0): SessionView {
            val identity = o.getValue("identity").jsonObject
            val start = o.intOr("baseIndex")
            return SessionView(identity.string("sessionId"), identity.string("generation"), seq, o.string("status"),
                o.objects("messages").mapIndexed { index, m -> (start + index) to SessionMessage.fromJson(m) }.toMap(),
                o.objects("pendingApprovals").map(Approval::fromJson), o.objects("pendingAsks").map(Ask::fromJson),
                commands = o.objects("commands").map { SlashCommand(it.textOr("name"), it.textOr("description")) },
                baseIndex = start, compaction = o.textOr("compaction").ifEmpty { null },
                backgroundTasks = o.objects("backgroundTasks").map(::backgroundTask),
                subagents = o.objects("subagents").map(::subagent))
        }
        fun fromOpen(value: JsonElement, sessionId: String = ""): SessionView {
            val o = value.jsonObject; check(o.boolean("ok")) { o.textOr("error", "Session unavailable") }
            return when (o.string("source")) {
                "live" -> fromSnapshot(o.getValue("snapshot").jsonObject, o.long("seq"))
                "tail" -> SessionView(sessionId, messages = o.objects("messages").mapIndexed { i, m -> (o.intOr("baseIndex") + i) to SessionMessage.fromJson(m) }.toMap(), baseIndex = o.intOr("baseIndex"))
                "history" -> SessionView(sessionId, messages = safeMessages(o.getValue("projection").jsonObject))
                else -> error("Unknown session projection")
            }
        }
    }
}
