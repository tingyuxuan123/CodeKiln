package io.codekiln.kit

import java.io.*
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

data class RelayAddress(val origin: String, val hostId: String, val pin: String? = null)
data class PairingData(
    val version: Int, val expiresAt: Long, val id: ByteArray, val hostKey: ByteArray,
    val psk: ByteArray, val name: String, val addresses: List<String>, val relay: RelayAddress? = null,
)

object PairingCode {
    private fun validate(data: PairingData) {
        require(data.version in 1..3 && data.expiresAt in 1..9_007_199_254_740_991L)
        require(data.id.size == 16 && data.hostKey.size == 32 && data.psk.size == 32)
        require(data.name.isNotEmpty() && data.name.toByteArray().size <= 256 && data.name.none { it.code < 32 })
        require(data.addresses.size <= 255)
        data.addresses.forEach { TcpDirectTransport.parseAddress(it) }
        require(data.addresses.isNotEmpty() || data.relay != null)
        if (data.version == 1) require(data.relay == null)
        else {
            val relay = requireNotNull(data.relay); validateOrigin(relay.origin)
            validateHostId(relay.hostId)
            if (data.version == 3) require(decodeBase64Url(requireNotNull(relay.pin)).size == 32) else require(relay.pin == null)
        }
    }
    fun binary(data: PairingData): ByteArray {
        validate(data)
        val output = ByteArrayOutputStream()
        DataOutputStream(output).use { out ->
            fun text(value: String) { val b = value.toByteArray(); require(b.size <= 65535); out.writeShort(b.size); out.write(b) }
            out.writeByte(data.version); out.writeLong(data.expiresAt); out.write(data.id); out.write(data.hostKey); out.write(data.psk)
            text(data.name); out.writeByte(data.addresses.size); data.addresses.forEach(::text)
            if (data.version >= 2) { text(data.relay!!.origin); text(data.relay.hostId) }
            if (data.version == 3) out.write(decodeBase64Url(data.relay!!.pin!!))
        }
        return output.toByteArray()
    }
    fun encode(data: PairingData): String = "codekiln://pair#" + binary(data).base64Url()
    fun decode(code: String, now: Long = System.currentTimeMillis()): PairingData {
        require(code.startsWith("codekiln://pair#") && code.length <= 100_000)
        val input = DataInputStream(ByteArrayInputStream(decodeBase64Url(code.removePrefix("codekiln://pair#"))))
        fun bytes(size: Int) = ByteArray(size).also(input::readFully)
        fun text(): String = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes(input.readUnsignedShort()))).toString()
        val version = input.readUnsignedByte(); require(version in 1..3)
        val expires = input.readLong(); require(expires > now && expires - now <= 360_000)
        val id = bytes(16); val key = bytes(32); val psk = bytes(32); val name = text()
        val addresses = List(input.readUnsignedByte()) { text() }
        val relay = if (version >= 2) RelayAddress(text(), text(), if (version == 3) bytes(32).base64Url() else null) else null
        require(input.available() == 0)
        return PairingData(version, expires, id, key, psk, name, addresses, relay).also(::validate)
    }
    fun verificationCode(hash: ByteArray): String = ((ByteBuffer.wrap(sha256(hash)).int.toLong() and 0xffffffffL) % 1_000_000).toString().padStart(6, '0')
}

fun validateOrigin(origin: String) {
    val uri = URI(origin)
    require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null && uri.rawPath.isNullOrEmpty())
    require(uri.host != null && uri.port in -1..65535 && uri.port != 0)
    val loopback = uri.host in setOf("localhost", "[::1]", "::1") || uri.host.matches(Regex("127(?:\\.\\d{1,3}){3}"))
    require(uri.scheme == "https" || (uri.scheme == "http" && loopback))
    val canonical = "${uri.scheme}://${uri.host.lowercase()}" + if (uri.port == -1 || uri.port == (if (uri.scheme == "https") 443 else 80)) "" else ":${uri.port}"
    require(origin == canonical)
}
fun validateHostId(id: String) { require(id.matches(Regex("[a-z2-7]{25}[aeimquy4]"))) }

data class RelayLink(val origin: String, val accessKey: String, val pin: String?) {
    companion object {
        fun parse(link: String): RelayLink {
            val parts = link.split('#'); require(parts.size == 2); validateOrigin(parts[0])
            val fields = parts[1].split('&').associate { val kv = it.split('=', limit = 2); require(kv.size == 2); kv[0] to kv[1] }
            val key = requireNotNull(fields["key"]); require(key.startsWith("krk_") && decodeBase64Url(key.removePrefix("krk_")).size == 32)
            val pin = fields["pin"]?.also { require(decodeBase64Url(it).size == 32) }
            return RelayLink(parts[0], key, pin)
        }
    }
}

class PairingWindow(val data: PairingData, private val now: () -> Long = System::currentTimeMillis) {
    init { PairingCode.binary(data); require(data.expiresAt - now() <= 300_000) }
    private var failures = 0
    private var consumed = false
    fun valid() = !consumed && failures < 5 && now() < data.expiresAt
    fun fail() { failures++ }
    fun consume() { check(valid()); consumed = true }
}
