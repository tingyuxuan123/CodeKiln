package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel as Signal
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.util.concurrent.ConcurrentHashMap

data class HostCredential(
    val id: String, val name: String, val hostKey: ByteArray, val devicePrivateKey: ByteArray,
    val addresses: List<String>, val relay: RelayAddress?,
)
data class AuthenticatedChannel(val channel: Channel, val transport: String, val hostName: String)
data class PairingResult(val credential: HostCredential, val connection: AuthenticatedChannel)
data class ConnectionState(val status: String = "offline", val transport: String? = null, val standby: Boolean = false, val rtt: Long? = null, val error: String? = null)

internal suspend fun authenticate(raw: RawTransport, transport: String, key: NoiseKeyPair, host: ByteArray, name: String, model: String, pairing: PairingData? = null): Pair<AuthenticatedChannel, ByteArray> {
    try {
        val handshake = NoiseHandshake(true, key, host, pairing?.psk)
        val init = buildJsonObject { put("name", name); put("model", model) }.toString().toByteArray()
        raw.send(byteArrayOf(if (pairing == null) 1 else 2) + (pairing?.id ?: byteArrayOf()) + handshake.writeMessage(init))
        val payload = withTimeout(10_000) { raw.incoming.receive() }
        val hostInfo = Json.parseToJsonElement(handshake.readMessage(payload).decodeToString(throwOnInvalidSequence = true)).jsonObject
        require(hostInfo.keys == setOf("name") && hostInfo.string("name").length in 1..256)
        val (send, receive) = handshake.split()
        return AuthenticatedChannel(Channel(raw, send, receive), transport, hostInfo.string("name")) to handshake.handshakeHash
    } catch (e: Exception) { raw.close(); throw e }
}

class PairingClient {
    suspend fun pair(code: String, deviceName: String, model: String, onVerification: (String) -> Unit): PairingResult {
        val data = try { PairingCode.decode(code) }
        catch (e: Exception) { throw IllegalArgumentException("Invalid or expired pairing link", e) }
        val key = NoiseKeyPair.generate()
        val (raw, transport) = dialPreferred(data.addresses, data.relay)
        val (connection, hash) = authenticate(raw, transport, key, data.hostKey, deviceName, model, data)
        try {
            val verify = PairingCode.verificationCode(hash)
            onVerification(verify)
            withTimeout((data.expiresAt - System.currentTimeMillis()).coerceAtLeast(1)) {
                var pending = false
                while (true) {
                    val event = Protocol.parse(connection.channel.json.receive())
                    require(event.string("type") == "evt")
                    val body = event.getValue("data").jsonObject
                    when (event.string("event")) {
                        "pair.pending" -> { require(body.string("code") == verify); require(body.string("name") == deviceName && body.string("model") == model); pending = true }
                        "pair.result" -> {
                            check(pending); check(body.boolean("ok")) { "Desktop denied pairing" }
                            require(decodeBase64Url(body.string("hostKey")).contentEquals(data.hostKey))
                            break
                        }
                        "connection.ping" -> connection.channel.sendJson(envelope("evt") { put("event", "connection.pong"); put("data", body) }, true)
                        else -> error("Unexpected pairing event")
                    }
                }
            }
            return PairingResult(HostCredential(data.hostKey.base64Url(), connection.hostName, data.hostKey, key.privateKey, data.addresses, data.relay), connection)
        } catch (e: Exception) { connection.channel.close(); throw e }
    }
}

private suspend fun dialPreferred(addresses: List<String>, relay: RelayAddress?): Pair<RawTransport, String> {
    var last: Exception? = null
    for (address in addresses) try { return TcpDirectTransport.connect(address) to "direct" } catch (e: Exception) { last = e }
    if (relay != null) return RelayDialer(relay).connect() to "relay"
    throw last ?: IllegalStateException("No reachable desktop address")
}

/** One logical session, two independently authenticated paths, message ACK/resume and stable RPC IDs. */
class SessionConnection(
    val credential: HostCredential,
    private val deviceName: String,
    private val model: String,
    private val initial: AuthenticatedChannel? = null,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _state = MutableStateFlow(ConnectionState())
    val state = _state.asStateFlow()
    private val _events = MutableSharedFlow<JsonObject>(extraBufferCapacity = 128)
    val events = _events.asSharedFlow()
    private val _bytes = MutableSharedFlow<BytesEvent>(extraBufferCapacity = 128)
    val bytes = _bytes.asSharedFlow()
    private val pending = RequestReceipts(scope)
    private val links = ConcurrentHashMap<Channel, AuthenticatedChannel>()
    @Volatile private var active: Channel? = null
    @Volatile private var token: String? = null
    private var sequence = 0L
    @Volatile private var background = false
    private var reconnect: Job? = null
    private val wakeReconnect = Signal<Unit>(Signal.CONFLATED)
    private var stopped = false
    @Volatile private var addresses = credential.addresses
    private val _resumeCount = MutableStateFlow(0)
    val resumeCount = _resumeCount.asStateFlow()
    @Volatile private var secondaryRetryAt = 0L
    @Volatile private var secondaryDelayMs = 3000L
    private val gate = kotlinx.coroutines.sync.Mutex()

    fun start() { check(reconnect == null); reconnect = scope.launch { reconnectLoop(initial) } }
    private suspend fun open(transport: String? = null): AuthenticatedChannel {
        val (raw, type) = when (transport) {
            "relay" -> RelayDialer(requireNotNull(credential.relay)).connect() to "relay"
            "direct" -> dialPreferred(addresses, null)
            else -> dialPreferred(addresses, credential.relay)
        }
        return authenticate(raw, type, NoiseKeyPair.fromPrivate(credential.devicePrivateKey), credential.hostKey, deviceName, model).first
    }
    // RemoteHost sends a ping every 10 s on both paths, but not while waiting for pairing approval.
    internal suspend fun install(link: AuthenticatedChannel, idleTimeoutMs: Long = 45_000) {
        val channel = link.channel
        try {
            channel.sendJson(envelope("hello") {
                put("minVersion", 1); put("maxVersion", 1); put("features", buildJsonArray { add("rpc"); add("bytes"); add("resume"); add("standby"); add("pace") })
                token?.let { value -> put("resume", buildJsonObject { put("token", value); put("seq", sequence) }) }
            }, true)
            val welcome = withTimeout(12_000) { Protocol.parse(channel.json.receive()) }
            require(welcome.string("type") == "welcome")
            val resync = !welcome.boolean("resumed") && token != null
            if (welcome.boolean("resumed")) _resumeCount.update { it + 1 }
            if (!welcome.boolean("resumed")) {
                if (token != null) {
                    // Retire the old authority before any observer can register a fresh request.
                    val previous = links.keys.toList()
                    active = null; links.clear(); previous.forEach(Channel::close)
                    pending.sessionLost()
                }
                sequence = 0
            }
            token = welcome.string("token")
            val refresh = active == null || resync
            links[channel] = link
            if (active == null || link.transport == "direct") active = channel
            updateState()
            scope.launch { pump(link, refresh, resync, idleTimeoutMs) }
            scope.launch { try { for (chunk in channel.bytes) if (active == channel) _bytes.emit(chunk) } catch (_: Exception) {} }
            if (active == channel) {
                channel.sendJson(envelope("pace") { put("mode", if (background) "background" else "foreground") }, true)
                if (welcome.boolean("resumed")) pending.replay().forEach { channel.sendJson(it) }
            }
        } catch (e: Exception) { channel.close(); throw e }
    }
    private fun updateState() {
      val link = active?.let { links[it] }
      _state.value = ConnectionState(if (link == null) "offline" else "online", link?.transport, links.size > 1, _state.value.rtt)
    }
    private suspend fun pump(link: AuthenticatedChannel, refresh: Boolean, resync: Boolean, idleTimeoutMs: Long) {
        val channel = link.channel
        try {
            // One projection refresh after the link and token are usable. A rejected resume also
            // carries a redundant resync immediately after welcome; later resets are independent.
            if (refresh) _events.emit(envelope("resync"))
            var first = true
            while (true) {
                val value = withTimeoutOrNull(idleTimeoutMs) { channel.json.receiveCatching().getOrNull() } ?: break
                val message = Protocol.parse(value)
                val type = message.string("type")
                val duplicate = first && resync && type == "resync"
                first = false
                if (duplicate) continue
                if (type == "evt" && message.string("event") == "connection.ping") {
                    channel.sendJson(envelope("evt") { put("event", "connection.pong"); put("data", message.getValue("data")) }, true); continue
                }
                if (type == "evt" && message.string("event") == "connection.state") {
                    val data = message.getValue("data").jsonObject
                    require(data.string("transport") == link.transport)
                    when (data.string("role")) { "active" -> active = channel; "standby" -> if (active == channel) active = links.keys.firstOrNull { it != channel }; else -> error("Invalid channel role") }
                    updateState()
                    if (active == channel && data["rttMs"] != null) _state.value = _state.value.copy(rtt = data.long("rttMs"))
                    continue
                }
                if (type == "standby.promote") { active = channel; updateState(); continue }
                if (active != channel) continue
                gate.lock()
                try {
                    val seq = message["seq"]?.let { message.long("seq") }
                    if (seq != null && seq <= sequence) { channel.sendJson(envelope("ack") { put("seq", sequence) }, true); continue }
                    if (seq != null) require(seq == sequence + 1) { "Session sequence gap" }
                    when (type) {
                        "res" -> {
                            if (message.boolean("ok")) pending.complete(message.string("id"), message.getValue("result"), null)
                            else { val error = message.getValue("error").jsonObject; pending.complete(message.string("id"), null, RpcException(error.string("code"), error.string("message"))) }
                        }
                        "evt" -> { if (message.string("event") == "host.addresses") {
                            val next = message.getValue("data").jsonObject.getValue("addresses").jsonArray.map { it.jsonPrimitive.content.also(TcpDirectTransport::parseAddress) }
                            addresses = next
                        }; _events.emit(message) }
                        "resync" -> { sequence = 0; _events.emit(message) }
                        "closing" -> error(message.string("reason"))
                        else -> error("Unexpected server message")
                    }
                    if (seq != null) { sequence = seq; channel.sendJson(envelope("ack") { put("seq", sequence) }, true) }
                } finally { gate.unlock() }
            }
        } catch (e: Exception) { _state.value = _state.value.copy(error = e.message) }
        finally {
            channel.close(); links.remove(channel)
            if (active == channel) { active = null; promote() }
            updateState()
        }
    }
    private suspend fun reconnectLoop(first: AuthenticatedChannel?) {
        var next = first; var delayMs = 500L
        while (scope.isActive && !stopped) {
            try {
                if (active == null) {
                    _state.value = ConnectionState("connecting")
                    val link = next ?: open()
                    next = null // Even a failed hello consumes the pairing channel.
                    install(link)
                    delayMs = 500; secondaryDelayMs = 3000L; secondaryRetryAt = 0L
                }
                val primary = active?.let { links[it] }
                if (primary != null && links.size < 2 && System.currentTimeMillis() >= secondaryRetryAt) {
                    val type = if (primary.transport == "direct") "relay" else "direct"
                    if ((type == "relay" && credential.relay != null) || (type == "direct" && addresses.isNotEmpty())) {
                        try { install(open(type)); secondaryDelayMs = 3000L; secondaryRetryAt = 0L }
                        catch (_: Exception) { secondaryRetryAt = System.currentTimeMillis() + secondaryDelayMs; secondaryDelayMs = minOf(secondaryDelayMs * 2, 60_000L) }
                    }
                }
                withTimeoutOrNull(3000) { wakeReconnect.receive() }
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                _state.value = ConnectionState("offline", error = e.message)
                delayMs = if (withTimeoutOrNull(delayMs) { wakeReconnect.receive() } != null) 500 else minOf(delayMs * 2, 30_000)
            }
        }
    }
    suspend fun promote() {
        val backup = links.keys.firstOrNull { it != active && !it.closed.isCompleted } ?: return
        backup.sendJson(envelope("standby.promote"), true); active = backup; updateState()
        backup.sendJson(envelope("pace") { put("mode", if (background) "background" else "foreground") }, true)
        pending.replay().forEach { backup.sendJson(it) }
    }
    fun setBackground(value: Boolean) { background = value; scope.launch { active?.sendJson(envelope("pace") { put("mode", if (value) "background" else "foreground") }, true) } }
    fun networkChanged() { secondaryDelayMs = 3000L; secondaryRetryAt = 0L; scope.launch { val old = active; try { promote() } finally { old?.close(); wakeReconnect.trySend(Unit) } } }
    /** Drops physical paths only. The logical identity, ACK cursor and stable pending IDs survive. */
    fun reconnectNow() { links.keys.toList().forEach(Channel::close); wakeReconnect.trySend(Unit) }
    internal fun streamSession(): String {
        if (active == null) throw RequestNotSentException()
        return token ?: throw RequestNotSentException()
    }
    suspend fun request(method: String, params: JsonElement = buildJsonObject {}, expectedSession: String? = null): JsonElement {
        check(!stopped)
        val channel = active ?: throw RequestNotSentException()
        val sessionToken = token
        if (expectedSession != null && expectedSession != sessionToken) throw RequestNotSentException("Attachment session changed; upload again before sending")
        return pending.request(method, params) {
            if (token != sessionToken || !links.containsKey(channel)) throw RequestNotSentException()
            channel.sendJson(it)
        }
    }
    suspend fun sendBytes(streamId: Int, data: ByteArray, final: Boolean = true, expectedSession: String? = null) {
        val channel = active ?: throw RequestNotSentException()
        if (expectedSession != null && expectedSession != token) throw RequestNotSentException("Attachment session changed; upload again before sending")
        try {
            if (withTimeoutOrNull(60_000) { channel.sendBytes(streamId, data, final); true } != true)
                throw RequestNotSentException("Attachment transfer timed out; no consuming command was sent")
        } catch (e: CancellationException) { throw e }
        catch (e: RequestNotSentException) { throw e }
        catch (e: Exception) { throw RequestNotSentException("Attachment transfer interrupted; no consuming command was sent") }
    }
    fun close() { stopped = true; links.keys.toList().forEach(Channel::close); links.clear(); active = null; pending.sessionLost(); scope.cancel(); _state.value = ConnectionState() }
}

class RpcException(val code: String, message: String) : Exception(message)
