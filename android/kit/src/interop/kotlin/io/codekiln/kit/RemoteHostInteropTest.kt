package io.codekiln.kit

import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

/** The harness owns a disposable Node host + file, not developer credentials. */
class RemoteHostInteropTest {
    @Test fun realNodePairRpcStreamAndResume() = runBlocking {
        val path = System.getProperty("codekiln.interop.fixture") ?: System.getenv("CODEKILN_INTEROP_FIXTURE") ?: error("Pass -Dcodekiln.interop.fixture=/absolute/fixture.json")
        val fixture = Json.parseToJsonElement(File(path).readText()).jsonObject
        val relay = (fixture["relay"] as? JsonObject)?.let { RelayAddress(it.string("origin"), it.string("hostId"), it["pin"]?.jsonPrimitive?.content) }
        val data = PairingData(if (relay == null) 1 else if (relay.pin == null) 2 else 3,
            fixture["expiresAt"]?.jsonPrimitive?.long ?: System.currentTimeMillis() + 290_000,
            fixture.string("pairingId").unhex(), fixture.string("hostKey").unhex(), fixture.string("psk").unhex(), "Node Host",
            fixture["address"]?.jsonPrimitive?.content?.let { listOf(it) } ?: emptyList(), relay)
        val paired = withTimeout(30_000) { PairingClient().pair(PairingCode.encode(data), fixture["name"]?.jsonPrimitive?.content ?: "JVM Test", "JVM") { println("CODEKILN_INTEROP_VERIFICATION=$it") } }
        val connection = SessionConnection(paired.credential, "JVM Test", "JVM", paired.connection)
        val client = CodeKilnClient(connection)
        try {
            connection.start()
            withTimeout(20_000) { connection.state.first { it.status == "online" } }
            val hostInfo = client.hostInfo(); assertTrue(hostInfo.isNotEmpty())
            println("CODEKILN_INTEROP_HOST_INFO=$hostInfo")
            val sessionId = fixture.string("sessionId"); val fileId = fixture.string("fileId")
            val binary = client.readFile(sessionId, fileId)
            assertEquals(fixture.string("expectedBinaryHex"), binary.data.hex())
            println("CODEKILN_INTEROP_BINARY=${binary.data.hex()}")
            val before = connection.resumeCount.value
            connection.reconnectNow()
            withTimeout(25_000) { connection.resumeCount.first { it > before } }
            withTimeout(10_000) { connection.state.first { it.status == "online" } }
            assertEquals(hostInfo, client.hostInfo())
            println("CODEKILN_INTEROP_OK=pair,hello,rpc,binary,resume")
        } finally { client.close() }
    }
}
