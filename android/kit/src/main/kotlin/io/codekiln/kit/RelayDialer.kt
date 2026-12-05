package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel as Queue
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.serialization.json.*
import okhttp3.*
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.security.cert.X509Certificate
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.net.ssl.*

/** Protocol-1 device dialer. Pin-only trust runs during TLS, before discovery or WS application bytes. */
class RelayDialer(private val address: RelayAddress) {
    private val client: OkHttpClient
    init {
        validateOrigin(address.origin); require(address.hostId.matches(Regex("[a-z2-7]{26}")))
        val builder = sharedHttpClient.newBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS)
        address.pin?.let { pin ->
            val expected = decodeBase64Url(pin); require(expected.size == 32)
            val trust = object : X509TrustManager {
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
                override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw java.security.cert.CertificateException("Client certificates unsupported")
                override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                    if (chain.isEmpty() || !MessageDigest.isEqual(sha256(chain[0].publicKey.encoded), expected)) throw java.security.cert.CertificateException("Relay SPKI mismatch")
                }
            }
            val ssl = SSLContext.getInstance("TLS"); ssl.init(null, arrayOf(trust), random)
            builder.sslSocketFactory(ssl.socketFactory, trust).hostnameVerifier { _, _ -> true }
        }
        client = builder.build()
    }
    suspend fun connect(): RelayTransport = withContext(Dispatchers.IO) {
        val discoveryClient = client.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()
        discoveryClient.newCall(Request.Builder().url("${address.origin}/v1").build()).execute().use { response ->
            require(response.isSuccessful)
            val body = requireNotNull(response.body); require(body.contentLength() <= 65536)
            val output = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(4096)
            body.byteStream().use { input -> while (true) { val size = input.read(buffer); if (size < 0) break; require(output.size() + size <= 65536); output.write(buffer, 0, size) } }
            val text = output.toByteArray().decodeToString(throwOnInvalidSequence = true)
            val discovery = Json.parseToJsonElement(text).jsonObject
            require(discovery.string("relay") == "kettu" && discovery.long("protocol") == 1L)
            require(discovery["regions"] is JsonArray && discovery["features"] is JsonArray)
        }
        val transport = RelayTransport()
        val url = address.origin.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/v1/hosts/${address.hostId}/connect"
        transport.socket = client.newWebSocket(Request.Builder().url(url).build(), transport.listener)
        try { withTimeout(12_000) { transport.joined.await() }; transport } catch (e: Exception) { transport.close(); throw e }
    }
    companion object {
        private val sharedHttpClient = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
    }
}

class RelayTransport internal constructor() : RawTransport {
    internal lateinit var socket: WebSocket
    internal val joined = CompletableDeferred<Unit>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Queue<ByteArray>(128)
    override val incoming: ReceiveChannel<ByteArray> get() = queue
    override val closed = CompletableDeferred<Unit>()
    @Volatile var rtt: Long? = null; private set
    @Volatile private var pingAt = 0L
    @Volatile private var pendingPing = false
    internal val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            socket = webSocket
            webSocket.send("""{"type":"connect","features":["drain"]}""")
        }
        override fun onMessage(webSocket: WebSocket, text: String) {
            try {
                require(text.toByteArray().size <= 65536)
                if (text == "ping") { webSocket.send("pong"); return }
                if (text == "pong") {
                    if (pendingPing && pingAt > 0) rtt = (System.nanoTime() - pingAt) / 1_000_000
                    pendingPing = false
                    return
                }
                val value = Json.parseToJsonElement(text).jsonObject
                when (value.string("type")) {
                    "joined" -> {
                        check(joined.complete(Unit))
                        scope.launch {
                            while (isActive) {
                                delay(15_000)
                                if (pendingPing && (System.nanoTime() - pingAt) > 25_000_000_000L) { close(); break }
                                if (!pendingPing) {
                                    pingAt = System.nanoTime(); pendingPing = true
                                    if (!socket.send("ping")) { close(); break }
                                }
                            }
                        }
                    }
                    "drain" -> close()
                    // Protocol 1 grows by adding fields/messages; ignore unknown text controls.
                }
            } catch (e: Exception) { fail(e) }
        }
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (!joined.isCompleted || bytes.size !in 1..65535 || !queue.trySend(bytes.toByteArray()).isSuccess) fail(IllegalStateException("Invalid or overflowing relay record"))
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { fail(IllegalStateException("Relay closed $code: $reason")) }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { fail(t) }
    }
    private fun fail(cause: Throwable) { joined.completeExceptionally(cause); close() }
    override suspend fun send(data: ByteArray) { require(data.size in 1..65535); check(joined.isCompleted && !closed.isCompleted && socket.send(data.toByteString())) }
    override fun close() { if (closed.complete(Unit)) { joined.completeExceptionally(IllegalStateException("Relay closed")); if (::socket.isInitialized) socket.cancel(); queue.close(); scope.cancel() } }
}
