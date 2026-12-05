package io.codekiln.kit

import kotlin.test.*
import org.junit.Test

class NoiseTest {
    @Test fun ikAndPskAuthenticateAndRekey() {
        for (psk in listOf(null, ByteArray(32) { 42 })) {
            val host = NoiseKeyPair.fromPrivate(ByteArray(32) { (it + 1).toByte() })
            val guest = NoiseKeyPair.fromPrivate(ByteArray(32) { (it + 70).toByte() })
            val a = NoiseHandshake(true, guest, host.publicKey, psk)
            val b = NoiseHandshake(false, host, psk = psk)
            assertContentEquals("init".toByteArray(), b.readMessage(a.writeMessage("init".toByteArray())))
            assertContentEquals("host".toByteArray(), a.readMessage(b.writeMessage("host".toByteArray())))
            assertContentEquals(a.handshakeHash, b.handshakeHash)
            assertContentEquals(guest.publicKey, b.remoteStatic)
            val (send, _) = a.split()
            val (_, receive) = b.split()
            assertContentEquals(byteArrayOf(1, 2), receive.decrypt(send.encrypt(byteArrayOf(1, 2))))
            send.rekey(); receive.rekey()
            assertContentEquals(byteArrayOf(3), receive.decrypt(send.encrypt(byteArrayOf(3))))
            assertFails { receive.decrypt(send.encrypt(byteArrayOf(1)).apply { this[0] = (this[0].toInt() xor 1).toByte() }) }
            assertFails { receive.decrypt(send.encrypt(byteArrayOf(2))) }
        }
    }
    @Test fun rejectsLowOrderAllZeroPublicKey() {
        val guest = NoiseKeyPair.fromPrivate(ByteArray(32) { (it + 1).toByte() })
        val hs = NoiseHandshake(true, guest, ByteArray(32))
        assertFails { hs.writeMessage() }
    }
}
