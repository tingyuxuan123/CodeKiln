package io.codekiln.kit

import java.io.File
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import org.junit.Test
import kotlin.test.*

/** The opt-in harness owns a disposable host profile + files, not developer credentials. */
class RemoteHostInteropTest {
    @Test fun realNodePairRpcStreamAndResume() = runBlocking {
        val path = System.getProperty("codekiln.interop.fixture") ?: System.getenv("CODEKILN_INTEROP_FIXTURE") ?: error("Pass -Dcodekiln.interop.fixture=/absolute/fixture.json")
        val fixture = Json.parseToJsonElement(File(path).readText()).jsonObject
        val relay = (fixture["relay"] as? JsonObject)?.let { RelayAddress(it.string("origin"), it.string("hostId"), it["pin"]?.jsonPrimitive?.content) }
        val data = fixture["inviteUri"]?.jsonPrimitive?.content?.let { PairingCode.decode(it) } ?: PairingData(if (relay == null) 1 else if (relay.pin == null) 2 else 3,
            fixture["expiresAt"]?.jsonPrimitive?.long ?: System.currentTimeMillis() + 290_000,
            fixture.string("pairingId").unhex(), fixture.string("hostKey").unhex(), fixture.string("psk").unhex(), "Node Host",
            fixture["address"]?.jsonPrimitive?.content?.let { listOf(it) } ?: emptyList(), relay)
        val directData = fixture["address"]?.jsonPrimitive?.content?.let { data.copy(addresses = listOf(it)) } ?: data
        val paired = withTimeout(30_000) { PairingClient().pair(PairingCode.encode(directData), fixture["name"]?.jsonPrimitive?.content ?: "JVM Test", "JVM") { println("CODEKILN_INTEROP_VERIFICATION=$it") } }
        val connection = SessionConnection(paired.credential, "JVM Test", "JVM", paired.connection)
        val client = CodeKilnClient(connection)
        try {
            connection.start()
            withTimeout(20_000) { connection.state.first { it.status == "online" } }
            val hostInfo = client.hostInfo(); assertTrue(hostInfo.isNotEmpty())
            println("CODEKILN_INTEROP_HOST_INFO=$hostInfo")
            if (fixture["mode"]?.jsonPrimitive?.content == "electron-create-prompt") {
                createAndPrompt(client, fixture)
                return@runBlocking
            }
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

    /** Real Main/worker mode. The fixture/result paths belong to a disposable harness. */
    private suspend fun createAndPrompt(client: CodeKilnClient, fixture: JsonObject) {
        withTimeout(20_000) {
            while (!File(fixture.string("operateReadyPath")).exists()) delay(100)
        }
        val projectId = fixture.string("projectId")
        println("CODEKILN_INTEROP_STAGE=catalog.get:begin")
        assertTrue(client.catalog().projects.any { it.id == projectId })
        println("CODEKILN_INTEROP_STAGE=sessions.create:begin")
        val created = client.createSession(projectId, fixture.string("providerId"), fixture.string("modelId"))
        assertEquals(projectId, created.projectId)
        println("CODEKILN_INTEROP_CREATED=${created.sessionId}")
        println("CODEKILN_INTEROP_STAGE=resume:begin")
        val before = client.connection.resumeCount.value
        client.connection.reconnectNow()
        withTimeout(25_000) { client.connection.resumeCount.first { it > before } }
        withTimeout(10_000) { client.connection.state.first { it.status == "online" } }
        assertEquals(created.sessionId, client.openSession(created.sessionId).sessionId)
        println("CODEKILN_INTEROP_STAGE=resume:complete")
        val fileBytes = fixture.string("fileText").toByteArray(Charsets.UTF_8)
        println("CODEKILN_INTEROP_STAGE=files.upload:begin")
        val uploaded = client.uploadFile(created.sessionId, FileUpload(fileBytes, "jvm-proof.txt"))
        assertEquals(fileBytes.size.toLong(), uploaded.size)
        val png = Base64.getDecoder().decode(fixture.string("pngBase64"))
        println("CODEKILN_INTEROP_STAGE=images.upload:begin")
        val images = client.uploadImages(listOf(ImageUpload(png, "image/png")))
        val prompt = "${fixture.string("prompt")}\n@${uploaded.rel}"
        println("CODEKILN_INTEROP_STAGE=sessions.prompt:begin")
        assertTrue(client.prompt(created.sessionId, prompt, images).accepted)
        println("CODEKILN_INTEROP_STAGE=sessions.prompt:accepted")
        // Acceptance is not completion: wait for observable assistant output in Main history.
        withTimeout(90_000) {
            while (!client.history(created.sessionId, null).toString().contains("fake-ok")) delay(250)
        }
        val history = client.history(created.sessionId, null)
        assertTrue(history.toString().contains(fixture.string("prompt")))
        withTimeout(15_000) {
            while (client.catalog().sessions.none { it.id == created.sessionId }) delay(250)
        }
        val digest = { bytes: ByteArray -> MessageDigest.getInstance("SHA-256").digest(bytes).hex() }
        val result = buildJsonObject {
            put("sessionId", created.sessionId); put("projectId", projectId)
            put("prompt", prompt); put("fileRel", uploaded.rel)
            put("fileSha256", digest(fileBytes)); put("imageSha256", digest(png))
            put("history", history)
        }
        File(fixture.string("resultPath")).writeText(result.toString())
        println("CODEKILN_INTEROP_OK=real-electron,create,resume,file-upload,png-upload,prompt,history,catalog")
    }
}
