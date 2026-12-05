package io.codekiln.kit

import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.macs.HMac
import org.bouncycastle.crypto.modes.GCMBlockCipher
import org.bouncycastle.crypto.engines.AESEngine
import org.bouncycastle.crypto.params.AEADParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import java.util.Base64

internal val random = SecureRandom()
fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }
fun String.unhex(): ByteArray { require(length % 2 == 0); return chunked(2).map { it.toInt(16).toByte() }.toByteArray() }
fun ByteArray.base64Url(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)
fun decodeBase64Url(value: String): ByteArray {
    require(value.matches(Regex("[A-Za-z0-9_-]*")))
    return Base64.getUrlDecoder().decode(value).also { require(it.base64Url() == value) }
}
fun sha256(data: ByteArray): ByteArray = SHA256Digest().let { d -> d.update(data, 0, data.size); ByteArray(32).also { d.doFinal(it, 0) } }
private fun hmac(key: ByteArray, data: ByteArray): ByteArray = HMac(SHA256Digest()).let { h -> h.init(KeyParameter(key)); h.update(data, 0, data.size); ByteArray(32).also { h.doFinal(it, 0) } }
private fun hkdf(key: ByteArray, input: ByteArray, count: Int): List<ByteArray> {
    val temp = hmac(key, input)
    var previous = byteArrayOf()
    return (1..count).map { i -> hmac(temp, previous + byteArrayOf(i.toByte())).also { previous = it } }
}
data class NoiseKeyPair(val privateKey: ByteArray, val publicKey: ByteArray) {
    companion object {
        fun generate() = fromPrivate(ByteArray(32).also(random::nextBytes))
        fun fromPrivate(raw: ByteArray): NoiseKeyPair {
            require(raw.size == 32)
            return NoiseKeyPair(raw.copyOf(), X25519PrivateKeyParameters(raw, 0).generatePublicKey().encoded)
        }
    }
    internal fun dh(remote: ByteArray): ByteArray {
        require(remote.size == 32)
        val secret = ByteArray(32).also { X25519PrivateKeyParameters(privateKey, 0).generateSecret(X25519PublicKeyParameters(remote, 0), it, 0) }
        require(secret.any { it != 0.toByte() }) { "Invalid DH" }
        return secret
    }
}

/** A failed authentication permanently poisons this state; nonce reuse is never allowed. */
class CipherState(key: ByteArray) {
    private var key = key.copyOf().also { require(it.size == 32) }
    private var nonce: ULong = 0u
    private var failed = false
    private fun crypt(encrypt: Boolean, data: ByteArray, ad: ByteArray, n: ULong): ByteArray {
        val iv = ByteBuffer.allocate(12).order(ByteOrder.BIG_ENDIAN).putInt(0).putLong(n.toLong()).array()
        val cipher = GCMBlockCipher.newInstance(AESEngine.newInstance())
        cipher.init(encrypt, AEADParameters(KeyParameter(key), 128, iv, ad))
        val output = ByteArray(cipher.getOutputSize(data.size))
        val written = cipher.processBytes(data, 0, data.size, output, 0)
        val total = written + cipher.doFinal(output, written)
        return output.copyOf(total)
    }
    @Synchronized private fun run(encrypt: Boolean, data: ByteArray, ad: ByteArray): ByteArray {
        check(!failed && nonce != ULong.MAX_VALUE) { "Cipher exhausted or failed" }
        return try { crypt(encrypt, data, ad, nonce).also { nonce++ } } catch (e: Exception) { failed = true; throw e }
    }
    fun encrypt(data: ByteArray, ad: ByteArray = byteArrayOf()) = run(true, data, ad)
    fun decrypt(data: ByteArray, ad: ByteArray = byteArrayOf()) = run(false, data, ad)
    @Synchronized fun rekey() { check(!failed); key = crypt(true, ByteArray(32), byteArrayOf(), ULong.MAX_VALUE).copyOf(32) }
}

/** Standard Noise IK / IKpsk1, with responder static pre-message and empty prologue. */
class NoiseHandshake(
    private val initiator: Boolean,
    private val staticKey: NoiseKeyPair,
    remoteStatic: ByteArray? = null,
    private val psk: ByteArray? = null,
    private val ephemeralKey: NoiseKeyPair = NoiseKeyPair.generate(),
) {
    private var hash: ByteArray
    private var chaining: ByteArray
    private var cipher: CipherState? = null
    private var step = 0
    private var failed = false
    private var remoteEphemeral = byteArrayOf()
    private var splitUsed = false
    var remoteStatic: ByteArray? = remoteStatic?.copyOf(); private set
    val handshakeHash get() = hash.copyOf()
    val complete get() = step == 2 && !failed
    init {
        require(psk == null || psk.size == 32)
        val name = "Noise_IK${if (psk != null) "psk1" else ""}_25519_AESGCM_SHA256".toByteArray()
        hash = if (name.size <= 32) name.copyOf(32) else sha256(name)
        chaining = hash.copyOf()
        mixHash(byteArrayOf())
        mixHash(if (initiator) requireNotNull(remoteStatic) else staticKey.publicKey)
    }
    private fun mixHash(data: ByteArray) { hash = sha256(hash + data) }
    private fun mixKey(data: ByteArray) { val k = hkdf(chaining, data, 2); chaining = k[0]; cipher = CipherState(k[1]) }
    private fun mixPsk() { val k = hkdf(chaining, requireNotNull(psk), 3); chaining = k[0]; mixHash(k[1]); cipher = CipherState(k[2]) }
    private fun encrypt(data: ByteArray): ByteArray = (cipher?.encrypt(data, hash) ?: data).also(::mixHash)
    private fun decrypt(data: ByteArray): ByteArray { val plain = cipher?.decrypt(data, hash) ?: data; mixHash(data); return plain }
    private inline fun <T> guard(block: () -> T): T { check(!failed && step < 2); return try { block() } catch (e: Exception) { failed = true; throw e } }
    fun writeMessage(payload: ByteArray = byteArrayOf()): ByteArray = guard {
        val e = ephemeralKey.publicKey
        val message = if (initiator) {
            check(step == 0)
            mixHash(e); if (psk != null) mixKey(e)
            mixKey(ephemeralKey.dh(requireNotNull(remoteStatic)))
            val s = encrypt(staticKey.publicKey)
            mixKey(staticKey.dh(requireNotNull(remoteStatic)))
            if (psk != null) mixPsk()
            e + s + encrypt(payload)
        } else {
            check(step == 1)
            mixHash(e); if (psk != null) mixKey(e)
            mixKey(ephemeralKey.dh(remoteEphemeral))
            mixKey(ephemeralKey.dh(requireNotNull(remoteStatic)))
            e + encrypt(payload)
        }
        step++; message
    }
    fun readMessage(message: ByteArray): ByteArray = guard {
        require(message.size >= if (initiator) 48 else 96)
        remoteEphemeral = message.copyOfRange(0, 32)
        mixHash(remoteEphemeral); if (psk != null) mixKey(remoteEphemeral)
        val payload = if (initiator) {
            check(step == 1)
            mixKey(ephemeralKey.dh(remoteEphemeral)); mixKey(staticKey.dh(remoteEphemeral))
            decrypt(message.copyOfRange(32, message.size))
        } else {
            check(step == 0)
            mixKey(staticKey.dh(remoteEphemeral))
            remoteStatic = decrypt(message.copyOfRange(32, 80))
            mixKey(staticKey.dh(requireNotNull(remoteStatic)))
            if (psk != null) mixPsk()
            decrypt(message.copyOfRange(80, message.size))
        }
        step++; payload
    }
    fun split(): Pair<CipherState, CipherState> {
        check(complete && !splitUsed)
        splitUsed = true
        val k = hkdf(chaining, byteArrayOf(), 2)
        return if (initiator) CipherState(k[0]) to CipherState(k[1]) else CipherState(k[1]) to CipherState(k[0])
    }
}

object RelayIdentity {
    fun publicKey(privateKey: ByteArray): ByteArray = Ed25519PrivateKeyParameters(privateKey, 0).generatePublicKey().encoded
    fun hostId(publicKey: ByteArray): String {
        val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
        var bits = 0; var buffer = 0
        val out = StringBuilder()
        for (byte in sha256(publicKey).copyOf(16)) {
            buffer = (buffer shl 8) or (byte.toInt() and 255); bits += 8
            while (bits >= 5) { bits -= 5; out.append(alphabet[(buffer ushr bits) and 31]) }
        }
        if (bits > 0) out.append(alphabet[(buffer shl (5 - bits)) and 31])
        return out.toString()
    }
    fun sign(privateKey: ByteArray, origin: String, hostId: String, nonce: String): String {
        val message = "kettu-relay/1\n$origin\n$hostId\n$nonce".toByteArray()
        return Ed25519Signer().let { it.init(true, Ed25519PrivateKeyParameters(privateKey, 0)); it.update(message, 0, message.size); it.generateSignature().base64Url() }
    }
}
