package io.codekiln.kit

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel as Queue
import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

class ChannelPairingTest {
    @Test fun invalidInvitesFailBeforeDialingWithAnActionableReason() = runBlocking<Unit> {
        val expired = PairingCode.encode(PairingData(1, 1, ByteArray(16), ByteArray(32), ByteArray(32), "Test", listOf("127.0.0.1:1234")))
        for (code in listOf("invalid", "codekiln://pair#AQ", expired)) {
            val failure = assertFailsWith<IllegalArgumentException> {
                PairingClient().pair(code, "phone", "test") { fail("Invalid invite reached confirmation") }
            }
            assertEquals("Invalid or expired pairing link", failure.message)
        }
    }

    @Test fun pairingRoundTripAndExpiry() {
        val data = PairingData(1, 100_000, ByteArray(16), ByteArray(32) { 1 }, ByteArray(32) { 2 }, "电脑", listOf("[::1]:2345"))
        val code = PairingCode.encode(data)
        val parsed = PairingCode.decode(code, 0)
        assertEquals(data.name, parsed.name)
        assertContentEquals(data.psk, parsed.psk)
        assertFails { PairingCode.decode(code, 100_000) }
        assertFails { PairingCode.decode(code + "=", 0) }
        assertEquals(data.name, PairingCode.decode(PairingCode.encode(data.copy(expiresAt = 330_000)), 0).name)
        assertFails { PairingCode.decode(PairingCode.encode(data.copy(expiresAt = 360_001)), 0) }
        assertFails { PairingCode.encode(data.copy(addresses = listOf("::1:2345"))) }
    }
    @Test fun channelFragmentsCompressesAndStreams() = runBlocking {
        val (a, b) = MemoryTransport.pair()
        val k = ByteArray(32) { 3 }
        val first = Channel(a, CipherState(k), CipherState(k))
        val second = Channel(b, CipherState(k), CipherState(k))
        val data = buildJsonObject { put("text", "abc".repeat(30_000)) }
        first.sendJson(data)
        assertEquals(data, withTimeout(3000) { second.json.receive() })
        val payload = ByteArray(70_000) { it.toByte() }
        first.sendBytes(7, payload, true)
        val event = withTimeout(3000) { second.bytes.receive() }
        assertEquals(7, event.streamId); assertTrue(event.final); assertContentEquals(payload, event.data)
        first.close(); second.close()
    }
    @Test fun malformedPaddingClosesChannel() = runBlocking {
        val (a, b) = MemoryTransport.pair()
        val key = ByteArray(32)
        val c = Channel(b, CipherState(key), CipherState(key))
        a.send(CipherState(key).encrypt(ByteArray(32).apply { this[31] = 1 }))
        withTimeout(3000) { c.closed.await() }
        // Non-minimal power-of-2 padding (64 bytes for a 2-byte body that fits in 32) also closes.
        val (a2, b2) = MemoryTransport.pair()
        val c2 = Channel(b2, CipherState(key), CipherState(key))
        val nonMinimal = java.nio.ByteBuffer.allocate(64).put(0).put(0).putInt(1).putShort(0).putShort(1).putInt(0).putInt(2).put("{}".toByteArray()).array()
        a2.send(CipherState(key).encrypt(nonMinimal))
        withTimeout(3000) { c2.closed.await() }
    }
    @Test fun rejectsMalformedAddressesAndOriginCanonicalization() {
        for (address in listOf("[not-v6]:1234", "host/path:1234", "evil@host:1234", "::1:1234")) assertFails { TcpDirectTransport.parseAddress(address) }
        for (origin in listOf("https://EXAMPLE.COM", "https://example.com:443", "https://example.com/", "http://example.com")) assertFails { validateOrigin(origin) }
    }
}
