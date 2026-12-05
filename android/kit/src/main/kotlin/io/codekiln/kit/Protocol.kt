package io.codekiln.kit

import kotlinx.serialization.json.*

fun JsonObject.string(key: String): String = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Expected $key string")
fun JsonObject.long(key: String): Long = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull?.also { require(it in 0..9_007_199_254_740_991L) } ?: error("Expected $key unsigned integer")
fun JsonObject.boolean(key: String): Boolean = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: error("Expected $key boolean")
fun envelope(type: String, build: JsonObjectBuilder.() -> Unit = {}): JsonObject = buildJsonObject { put("type", type); build() }

object Protocol {
    fun parse(value: JsonElement): JsonObject {
        val o = value as? JsonObject ?: error("Expected envelope object")
        fun fields(required: Set<String>, optional: Set<String> = emptySet()) { require(o.keys.containsAll(required + "type") && o.keys.all { it in required + optional + "type" }) }
        fun text(value: String, max: Int = 256) { require(value.length in 1..max && value.none { it.code < 32 }) }
        fun name(key: String, max: Int = 256) { text(o.string(key), max) }
        fun strings(key: String) { val a = o[key] as? JsonArray ?: error("Expected array"); require(a.size <= 64 && a.distinct().size == a.size); a.forEach { require(it is JsonPrimitive && it.isString); text(it.content) } }
        var nodes = 0
        fun json(value: JsonElement, depth: Int = 0) {
            require(depth <= 64 && ++nodes <= 1_000_000)
            when (value) {
                JsonNull -> Unit
                is JsonPrimitive -> require(value.isString || value.booleanOrNull != null || value.doubleOrNull?.isFinite() == true)
                is JsonArray -> value.forEach { json(it, depth + 1) }
                is JsonObject -> value.forEach { (key, item) -> require(key != "__proto__"); json(item, depth + 1) }
            }
        }
        when (o.string("type")) {
            "hello" -> { fields(setOf("minVersion", "maxVersion", "features"), setOf("resume")); require(o.long("minVersion") >= 1 && o.long("maxVersion") >= o.long("minVersion")); strings("features"); o["resume"]?.let { val r = it.jsonObject; require(r.keys == setOf("token", "seq")); require(r.string("token").length in 1..256); r.long("seq") } }
            "welcome" -> { fields(setOf("version", "features", "token", "resumed")); require(o.long("version") == 1L); strings("features"); name("token"); o.boolean("resumed") }
            "req" -> { fields(setOf("id", "method", "params")); name("id"); name("method"); json(o.getValue("params")) }
            "res" -> { val ok = o.boolean("ok"); fields(setOf("id", "ok", if (ok) "result" else "error"), setOf("seq")); name("id"); if (ok) json(o.getValue("result")) else { val e = o.getValue("error").jsonObject; require(e.keys == setOf("code", "message")); text(e.string("code")); text(e.string("message"), 8192) }; o["seq"]?.let { o.long("seq") } }
            "evt" -> { fields(setOf("event", "data"), setOf("seq")); name("event"); json(o.getValue("data")); o["seq"]?.let { o.long("seq") } }
            "ack" -> { fields(setOf("seq")); o.long("seq") }
            "pace" -> { fields(setOf("mode")); require(o.string("mode") in setOf("foreground", "background")) }
            "closing" -> { fields(setOf("reason")); name("reason", 8192) }
            "resync", "standby.promote" -> fields(emptySet())
            else -> error("Unknown envelope")
        }
        return o
    }
}

class Outbox(private val now: () -> Long = System::currentTimeMillis, private val maxBytes: Int = 32 * 1024 * 1024, private val maxMessages: Int = 4096) {
    private data class Entry(val value: JsonObject, val time: Long, val bytes: Int)
    private val entries = ArrayDeque<Entry>()
    private var highest = 0L
    private var acked = 0L
    private var size = 0
    private var retention = 60_000L
    fun setPace(background: Boolean) { retention = if (background) 300_000 else 60_000; prune() }
    private fun prune() { while (entries.isNotEmpty() && (now() - entries.first().time > retention || entries.size > maxMessages || size > maxBytes)) size -= entries.removeFirst().bytes }
    @Synchronized fun enqueue(message: JsonObject): JsonObject {
        require(message.string("type") in setOf("res", "evt")); check(highest < 9_007_199_254_740_991L)
        val value = JsonObject(message + ("seq" to JsonPrimitive(++highest))); Protocol.parse(value)
        val bytes = value.toString().toByteArray().size; entries.add(Entry(value, now(), bytes)); size += bytes; prune(); return value
    }
    @Synchronized fun ack(seq: Long) { require(seq in acked..highest); acked = seq; while (entries.isNotEmpty() && entries.first().value.long("seq") <= seq) size -= entries.removeFirst().bytes }
    @Synchronized fun replay(after: Long): List<JsonObject>? { require(after in 0..highest); prune(); if (after < highest && (entries.firstOrNull()?.value?.long("seq") ?: (highest + 1)) > after + 1) return null; return entries.map { it.value }.filter { it.long("seq") > after } }
}
