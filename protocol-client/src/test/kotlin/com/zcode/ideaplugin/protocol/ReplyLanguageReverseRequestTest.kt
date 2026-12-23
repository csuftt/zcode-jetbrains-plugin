package com.zcode.ideaplugin.protocol

import com.zcode.ideaplugin.protocol.model.ErrorCodes
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * session/readReplyLanguage 反向请求回归测试 —— 假 app-server 驱动。
 *
 * ZCode 3.19+ 在每个 main_turn 前反向请求 session/readReplyLanguage {sessionId}，
 * 宿主 2 秒内必须严格返回 {language: string|null}（单键、显式 JSON null）。
 */
class ReplyLanguageReverseRequestTest {

    @TempDir
    lateinit var tempDir: Path

    private fun credentials() = ZCodeCredentials("test-model", "http://127.0.0.1:9", "test-key")

    /**
     * 假服务器：首个 session/list 是 start() 就绪探测，直接应答；之后每个 session/list
     * 先发一条反向请求并挂起，等宿主应答写入 [responsesFile] 后再回原请求，确保测试
     * 拿到完整的往返顺序。
     */
    private fun writeFakeServer(
        name: String,
        responsesFile: Path,
        reverseReplyLanguage: Boolean,
        unknownReverseRequest: Boolean = false,
    ): Path {
        val responsesPath = responsesFile.toString().replace('\\', '/')
        val js = """
            import readline from 'node:readline';
            import fs from 'node:fs';
            if (process.argv.includes('--version')) {
                process.stdout.write('0.16.5\n');
                process.exit(0);
            }
            const responsesPath = "$responsesPath";
            const enableReplyLanguage = $reverseReplyLanguage;
            const enableUnknown = $unknownReverseRequest;
            let listCount = 0;
            let serverSeq = 0;
            let pendingListId = null;
            const rl = readline.createInterface({ input: process.stdin });
            rl.on('line', line => {
                let m; try { m = JSON.parse(line); } catch { return; }
                if (m && typeof m.id === 'string' && m.id.startsWith('server-')) {
                    fs.appendFileSync(responsesPath, line.trim() + '\n');
                    if (pendingListId !== null) {
                        const id = pendingListId;
                        pendingListId = null;
                        process.stdout.write(JSON.stringify({ id, result: { sessions: [] } }) + '\n');
                    }
                    return;
                }
                if (!m || m.id === undefined || !m.method) return;
                if (m.method !== 'session/list') {
                    process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n');
                    return;
                }
                listCount += 1;
                if (listCount > 1 && enableReplyLanguage) {
                    serverSeq += 1;
                    pendingListId = m.id;
                    process.stdout.write(JSON.stringify({
                        id: 'server-' + serverSeq,
                        method: 'session/readReplyLanguage',
                        params: { sessionId: 'sess_reply_' + serverSeq },
                    }) + '\n');
                    return;
                }
                if (listCount > 1 && enableUnknown) {
                    serverSeq += 1;
                    pendingListId = m.id;
                    process.stdout.write(JSON.stringify({
                        id: 'server-' + serverSeq,
                        method: 'demo/unknownReverseRequest',
                        params: { foo: 'bar' },
                    }) + '\n');
                    return;
                }
                process.stdout.write(JSON.stringify({ id: m.id, result: { sessions: [] } }) + '\n');
            });
        """.trimIndent()
        return tempDir.resolve(name).also { it.writeText(js) }
    }

    private fun readResponses(file: Path): List<Pair<String, JsonObject>> =
        file.readText().trim().lines().filter { it.isNotBlank() }.map { raw ->
            raw to Json.parseToJsonElement(raw).jsonObject
        }

    @Test
    fun `固定值 trim 后严格单键应答，保留字符串 id 且后续请求仍可用`() {
        val responsesFile = tempDir.resolve("responses-fixed.jsonl")
        val script = writeFakeServer("fake-reply-fixed.mjs", responsesFile, reverseReplyLanguage = true)
        val capturedSessions = CopyOnWriteArrayList<String>()

        ZCodeProtocolClient.start(zcodePath = script, credentials = credentials()).use { client ->
            client.replyLanguageResponder = { sessionId ->
                capturedSessions.add(sessionId)
                "  简体中文  "
            }

            client.listSessions(workspacePath = null, limit = 1)
            val first = readResponses(responsesFile).single().second
            assertTrue(first["id"]!!.jsonPrimitive.isString, "字符串 server id 必须原样应答")
            assertEquals("server-1", first["id"]!!.jsonPrimitive.content)
            assertEquals(setOf("id", "result"), first.keys, "应答信封只含 id/result")
            assertFalse(first.containsKey("error"), "不得返回 JSON-RPC error")
            val result = first["result"]!!.jsonObject
            assertEquals(setOf("language"), result.keys, "result 严格单键")
            assertEquals("简体中文", result["language"]!!.jsonPrimitive.content)

            // 反向请求往返后连接仍可用：再来一次业务请求（会触发下一轮反向请求）照常完成
            client.listSessions(workspacePath = null, limit = 1)
            val all = readResponses(responsesFile)
            assertEquals(2, all.size)
            assertEquals("server-2", all[1].second["id"]!!.jsonPrimitive.content)
            assertEquals(listOf("sess_reply_1", "sess_reply_2"), capturedSessions.toList())
        }
    }

    @Test
    fun `空白 超长 null 与 responder 异常全部返回显式 null`() {
        val responsesFile = tempDir.resolve("responses-null.jsonl")
        val script = writeFakeServer("fake-reply-null.mjs", responsesFile, reverseReplyLanguage = true)

        val cases = listOf<Pair<String, (String) -> String?>>(
            "blank" to { _: String -> "   " },
            "too-long" to { _: String -> "a".repeat(257) },
            "exception" to { _: String -> throw IllegalStateException("boom") },
            "null" to { _: String -> null },
        )

        ZCodeProtocolClient.start(zcodePath = script, credentials = credentials()).use { client ->
            cases.forEach { (name, responder) ->
                client.replyLanguageResponder = responder
                client.listSessions(workspacePath = null, limit = 1)
                val (raw, response) = readResponses(responsesFile).last()
                assertEquals(setOf("id", "result"), response.keys, "case=$name")
                assertFalse(response.containsKey("error"), "case=$name 不得返回 JSON-RPC error")
                val result = response["result"]!!.jsonObject
                assertEquals(setOf("language"), result.keys, "case=$name result 严格单键")
                assertTrue(result.containsKey("language"), "case=$name 必须显式发送 language 字段")
                assertTrue(result["language"] is JsonNull, "case=$name 应序列化为 JSON null")
                assertTrue(raw.contains("\"language\":null"), "case=$name 原始帧需显式写出 null: $raw")
            }
        }
        assertEquals(cases.size, readResponses(responsesFile).size)
    }

    @Test
    fun `默认 responder 读取共享 setting_json 的 replyLanguage`() {
        val home = tempDir.resolve("fake-user-home")
        val setting = home.resolve(".zcode/v2/setting.json")
        Files.createDirectories(setting.parent)
        setting.writeText("""{"replyLanguage":"  日本語  "}""")

        val responsesFile = tempDir.resolve("responses-default.jsonl")
        val script = writeFakeServer("fake-reply-default.mjs", responsesFile, reverseReplyLanguage = true)
        val previousHome = System.getProperty("user.home")
        try {
            System.setProperty("user.home", home.toString())
            ZCodeProtocolClient.start(zcodePath = script, credentials = credentials()).use { client ->
                client.listSessions(workspacePath = null, limit = 1)
                val response = readResponses(responsesFile).single().second
                assertEquals(
                    "日本語",
                    response["result"]!!.jsonObject["language"]!!.jsonPrimitive.content,
                )
            }
        } finally {
            if (previousHome == null) System.clearProperty("user.home")
            else System.setProperty("user.home", previousHome)
        }
    }

    @Test
    fun `默认 responder 缺失 null 非字符串 非法 JSON 全部返回显式 null`() {
        val responsesFile = tempDir.resolve("responses-default-null.jsonl")
        val script = writeFakeServer("fake-reply-default-null.mjs", responsesFile, reverseReplyLanguage = true)
        val cases = listOf(
            "missing" to null,
            "null" to """{"replyLanguage":null}""",
            "blank" to """{"replyLanguage":"  "}""",
            "non-string" to """{"replyLanguage":123}""",
            "too-long" to """{"replyLanguage":"${"a".repeat(257)}"}""",
            "broken-json" to """{"replyLanguage":""",
        )
        val previousHome = System.getProperty("user.home")
        try {
            ZCodeProtocolClient.start(zcodePath = script, credentials = credentials()).use { client ->
                cases.forEach { (name, content) ->
                    val home = tempDir.resolve("default-home-$name")
                    if (content != null) {
                        val setting = home.resolve(".zcode/v2/setting.json")
                        Files.createDirectories(setting.parent)
                        setting.writeText(content)
                    } else {
                        Files.createDirectories(home)
                    }
                    System.setProperty("user.home", home.toString())
                    client.listSessions(workspacePath = null, limit = 1)
                    val (raw, response) = readResponses(responsesFile).last()
                    val result = response["result"]!!.jsonObject
                    assertEquals(setOf("language"), result.keys, "case=$name")
                    assertTrue(result["language"] is JsonNull, "case=$name 应返回显式 null")
                    assertTrue(raw.contains("\"language\":null"), "case=$name 原始帧需显式写出 null: $raw")
                }
            }
        } finally {
            if (previousHome == null) System.clearProperty("user.home")
            else System.setProperty("user.home", previousHome)
        }
        assertEquals(cases.size, readResponses(responsesFile).size)
    }

    @Test
    fun `未知反向请求仍返回 -32601 且不影响后续请求`() {
        val responsesFile = tempDir.resolve("responses-unknown.jsonl")
        val script = writeFakeServer(
            "fake-reply-unknown.mjs",
            responsesFile,
            reverseReplyLanguage = false,
            unknownReverseRequest = true,
        )
        ZCodeProtocolClient.start(zcodePath = script, credentials = credentials()).use { client ->
            // 旧形态兼容：服务端不发 readReplyLanguage 时，未知反向请求照旧回 -32601
            assertTrue(client.listSessions(workspacePath = null, limit = 1).isEmpty())
            val response = readResponses(responsesFile).single().second
            assertEquals("server-1", response["id"]!!.jsonPrimitive.content)
            val error = response["error"]!!.jsonObject
            assertEquals(ErrorCodes.METHOD_NOT_FOUND, error["code"]!!.jsonPrimitive.int)
            assertFalse(response.containsKey("result"))

            // 后续业务请求仍可用（不再触发未知请求）
            assertTrue(client.listSessions(workspacePath = null, limit = 1).isEmpty())
        }
    }
}
