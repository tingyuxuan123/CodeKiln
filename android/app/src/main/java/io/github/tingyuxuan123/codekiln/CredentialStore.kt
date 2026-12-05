package io.github.tingyuxuan123.codekiln

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.codekiln.kit.*
import kotlinx.serialization.json.*
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Entire multi-host document is encrypted with a non-exportable Android Keystore AES key. */
class CredentialStore(file: File, private val alias: String = "codekiln.remote.credentials.v1") {
    private val storage = AtomicFile(file)
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
        }.generateKey()
    }
    @Synchronized fun load(): List<HostCredential> {
        if (!storage.baseFile.exists()) return emptyList()
        val bytes = storage.readFully()
        require(bytes.size in 29..(1024 * 1024) && bytes[0] == 1.toByte())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD("CodeKiln remote credentials v1".toByteArray())
        val plaintext = cipher.doFinal(bytes.copyOfRange(13, bytes.size))
        return try { Json.parseToJsonElement(plaintext.decodeToString(throwOnInvalidSequence = true)).jsonArray.map { decode(it.jsonObject) }.also { require(it.map { host -> host.id }.distinct().size == it.size) } }
        finally { plaintext.fill(0) }
    }
    @Synchronized fun save(hosts: List<HostCredential>) {
        require(hosts.size <= 100 && hosts.map { it.id }.distinct().size == hosts.size)
        val plaintext = buildJsonArray { hosts.forEach { add(encode(it)) } }.toString().toByteArray()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD("CodeKiln remote credentials v1".toByteArray())
        val encrypted = try { byteArrayOf(1) + cipher.iv + cipher.doFinal(plaintext) } finally { plaintext.fill(0) }
        val output = storage.startWrite()
        try { output.write(encrypted); storage.finishWrite(output) } catch (e: Exception) { storage.failWrite(output); throw e }
    }
    private fun encode(host: HostCredential) = buildJsonObject {
        put("id", host.id); put("name", host.name); put("hostKey", host.hostKey.base64Url()); put("privateKey", host.devicePrivateKey.base64Url())
        put("addresses", buildJsonArray { host.addresses.forEach { add(it) } })
        host.relay?.let { relay -> put("relay", buildJsonObject { put("origin", relay.origin); put("hostId", relay.hostId); relay.pin?.let { put("pin", it) } }) }
    }
    private fun decode(o: JsonObject): HostCredential {
        val key = decodeBase64Url(o.string("hostKey")); val privateKey = decodeBase64Url(o.string("privateKey"))
        require(key.size == 32 && privateKey.size == 32 && o.string("id") == key.base64Url())
        val addresses = o.getValue("addresses").jsonArray.map { it.jsonPrimitive.content.also(TcpDirectTransport::parseAddress) }
        val relay = (o["relay"] as? JsonObject)?.let { r ->
            val origin = r.string("origin"); validateOrigin(origin)
            val hostId = r.string("hostId"); require(hostId.matches(Regex("[a-z2-7]{26}")))
            val pin = r["pin"]?.jsonPrimitive?.content?.also { require(decodeBase64Url(it).size == 32) }
            RelayAddress(origin, hostId, pin)
        }
        return HostCredential(o.string("id"), o.string("name"), key, privateKey, addresses, relay)
    }
}
