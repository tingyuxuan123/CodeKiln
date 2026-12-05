package io.codekiln.kit

import kotlinx.serialization.json.*

internal fun JsonObject.textOr(key: String, default: String = "") = (get(key) as? JsonPrimitive)?.contentOrNull ?: default
internal fun JsonObject.intOr(key: String, default: Int = 0) = (get(key) as? JsonPrimitive)?.intOrNull ?: default
internal fun JsonObject.boolOr(key: String, default: Boolean = false) = (get(key) as? JsonPrimitive)?.booleanOrNull ?: default
internal fun JsonObject.objects(key: String) = (get(key) as? JsonArray)?.map { it.jsonObject }.orEmpty()

data class CatalogSession(val id: String, val projectId: String, val title: String, val projectName: String, val status: String,
    val pendingApprovals: Int = 0, val pendingAsks: Int = 0, val providerId: String = "", val modelId: String = "",
    val reasoningEnabled: Boolean = false, val thinkingLevel: String = "medium", val updatedAt: Long = 0,
    val pinned: Boolean = false, val archived: Boolean = false) {
    val priority get() = if (pendingApprovals + pendingAsks > 0) 0 else if (status == "running" || status == "starting") 1 else 2
}
data class CatalogProject(val id: String, val name: String, val kind: String, val archived: Boolean = false)
data class CatalogModel(val id: String, val label: String)
data class CatalogProvider(val id: String, val name: String, val models: List<CatalogModel>)
data class Catalog(val sessions: List<CatalogSession> = emptyList(), val projects: List<CatalogProject> = emptyList(), val providers: List<CatalogProvider> = emptyList()) {
    companion object {
        fun fromJson(value: JsonElement): Catalog {
            val o = value.jsonObject
            return Catalog(o.objects("catalog").map { s -> CatalogSession(s.string("id"), s.string("projectId"), s.string("title"), s.string("projectName"), s.string("status"), s.intOr("pendingApprovalCount"), s.intOr("pendingAskCount"), s.textOr("providerId"), s.textOr("modelId"), s.boolOr("reasoningEnabled"), s.textOr("thinkingLevel", "medium"), (s["updatedAt"] as? JsonPrimitive)?.longOrNull ?: 0, s.boolOr("pinned"), s.boolOr("archived")) },
                o.objects("projects").map { CatalogProject(it.string("id"), it.textOr("alias").ifEmpty { it.string("name") }, it.textOr("kind", "local"), it.boolOr("archived")) },
                o.objects("providers").map { p -> CatalogProvider(p.string("id"), p.string("name"), p.objects("models").map { CatalogModel(it.string("id"), it.textOr("label").ifEmpty { it.string("id") }) }) })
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
data class Approval(val id: String, val tool: String, val summary: String, val reviewing: Boolean, val protected: Boolean) {
    companion object {
        fun fromJson(o: JsonObject): Approval {
            val p = o["protected"]
            val isProtected = p != null && p !is JsonNull && (p !is JsonPrimitive || p.booleanOrNull != false)
            return Approval(o.string("requestId"), o.string("tool"), o.string("summary"), o.textOr("phase") == "reviewing", isProtected)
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
) {
    fun reduce(event: JsonObject): SessionView {
        if (event.string("type") == "snapshot") {
            val snapshot = event.objects("sessions").firstOrNull { it.getValue("identity").jsonObject.string("sessionId") == sessionId } ?: return this
            return fromSnapshot(snapshot, event["seq"]?.jsonPrimitive?.longOrNull ?: seq)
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
            else -> next
        }
        return next
    }
    fun prependHistory(value: JsonElement): SessionView {
        val o = value.jsonObject; check(o.boolean("ok")) { o.textOr("error", "History unavailable") }
        if (o["projection"] != null) return copy(messages = safeMessages(o.getValue("projection").jsonObject) + messages)
        val start = o.intOr("baseIndex")
        return copy(messages = o.objects("messages").mapIndexed { index, m -> (start + index) to SessionMessage.fromJson(m) }.toMap() + messages)
    }
    companion object {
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
                o.objects("pendingApprovals").map(Approval::fromJson), o.objects("pendingAsks").map(Ask::fromJson))
        }
        fun fromOpen(value: JsonElement, sessionId: String = ""): SessionView {
            val o = value.jsonObject; check(o.boolean("ok")) { o.textOr("error", "Session unavailable") }
            return when (o.string("source")) {
                "live" -> fromSnapshot(o.getValue("snapshot").jsonObject, o.long("seq"))
                "tail" -> SessionView(sessionId, messages = o.objects("messages").mapIndexed { i, m -> (o.intOr("baseIndex") + i) to SessionMessage.fromJson(m) }.toMap())
                "history" -> SessionView(sessionId, messages = safeMessages(o.getValue("projection").jsonObject))
                else -> error("Unknown session projection")
            }
        }
    }
}
