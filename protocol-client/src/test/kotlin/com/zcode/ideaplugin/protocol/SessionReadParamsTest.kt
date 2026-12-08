package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Path
import kotlin.io.path.writeText
import kotlin.io.path.readText
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

/**
 * session/read 出参回归锁 —— 假 app-server 驱动。
 *
 * issue#57：session/read 默认把整条转录重建进应答（实测 2227 条 → 14.9MB），慢机器上贴近
 * 10s 读超时。三个只取非消息字段的调用方各有瘦身口径：
 * - readSettings 只取 settings：messageLimit=1（应答 14.9MB → 5KB，settings 逐字节一致）；
 * - contextUsage 全量读（会话打开/回合结束）/ readGoalState：contentProfile=index（应答降到约
 *   1/3，runtime / goalStats 逐字节一致）。全量读不能用 messageLimit——hitRate 与 toolCallCount
 *   是服务端从消息列表汇总的，截断后数值会变（2026-12-01 沙箱实测 hitRate 0.980→0.999）；
 * - contextUsage(light=true) 流式轮询轻读：contentProfile=index + messageLimit 小窗口
 *   （2026-12-03 真机：大会话每次全量重建 snapshot 1~13s，把 app-server 单线程占满，
 *   session/list 连带 10s×2 超时）；used/size/breakdown 与全量读一致，hitRate 退化为
 *   尾窗聚合、由前端保留上次全量值。
 *
 * session/read 的参数 schema 是 strict 的：旧版 cjs 不认识 contentProfile 会 -32602 拒整条。
 * 与 mcpServers 两键同款按 cjs 内容探测（枚举字面量标记），被拒则裁键重发并进程内降级。
 */
class SessionReadParamsTest {

    @TempDir
    lateinit var tempDir: Path

    /** [supportsContentProfile]=false 模拟旧版 cjs（脚本里没有枚举标记）；[rejectOnce] 模拟探测漏网；
     *  [modelRefJs] = 应答 settings.model.current 的 JS 字面量（默认 null = 会话未选模型/旧 CLI 无该字段）；
     *  [messagesJs] = 应答 messages 数组的 JS 字面量（压缩 timeline 信号扫描用） */
    private fun newFakeServerJs(
        echoFile: String,
        supportsContentProfile: Boolean,
        rejectOnce: Boolean,
        modelRefJs: String = "null",
        messagesJs: String = "[]",
    ): String {
        val marker = if (supportsContentProfile) "enum([\"full\",\"index\"])" else "no-content-profile-key"
        return """
            import readline from 'node:readline';
            import fs from 'node:fs';
            if (process.argv.includes('--version')) {
                process.stdout.write('0.16.5\n');
                process.exit(0);
            }
            // cjs 内容探测标记：$marker
            const echoPath = ${"\"$echoFile\""};
            const rejectOnce = $rejectOnce;
            let rejected = false;
            const rl = readline.createInterface({ input: process.stdin });
            rl.on('line', line => {
                let m; try { m = JSON.parse(line); } catch { return; }
                if (m.id === undefined || !m.method) return;
                if (m.method === 'session/read') {
                    fs.appendFileSync(echoPath, JSON.stringify({ params: m.params || {} }) + '\n');
                    if (rejectOnce && !rejected && m.params && m.params.contentProfile) {
                        rejected = true;
                        process.stdout.write(JSON.stringify({ id: m.id, error: { code: -32602, message: "Unrecognized key(s) in object: 'contentProfile'" } }) + '\n');
                        return;
                    }
                    process.stdout.write(JSON.stringify({ id: m.id, result: {
                        settings: { mode: { current: 'build' }, thoughtLevel: { current: 'high' }, model: { current: $modelRefJs } },
                        runtime: { contextUsage: { used: 123456 } },
                        messages: $messagesJs,
                        session: { target: { objective: 'goal-x' } },
                        goalStats: { toolCallCount: 7 },
                    } }) + '\n');
                } else {
                    process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n');
                }
            });
        """.trimIndent()
    }

    private fun writeScript(
        name: String,
        echoFile: Path,
        supportsContentProfile: Boolean,
        rejectOnce: Boolean = false,
        modelRefJs: String = "null",
        messagesJs: String = "[]",
    ): Path = tempDir.resolve(name).also {
        it.writeText(newFakeServerJs(echoFile.toString().replace('\\', '/'), supportsContentProfile, rejectOnce, modelRefJs, messagesJs))
    }

    private fun start(script: Path): ZCodeProtocolClient = ZCodeProtocolClient.start(
        zcodePath = script,
        credentials = ZCodeCredentials("test-model", "http://127.0.0.1:9", "test-key")
    )

    private fun readParams(echoFile: Path): List<JsonObject> =
        echoFile.readText().trim().lines().map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject }

    @Test
    fun `readSettings 恒带 messageLimit 等于 1 且不带 contentProfile`() {
        val echoFile = tempDir.resolve("echo-read.jsonl")
        val script = writeScript("fake-read-settings.mjs", echoFile, supportsContentProfile = true)
        start(script).use { client ->
            val settings = client.readSettings("sess_fake")
            assertEquals("high", settings["thoughtLevel"]?.jsonObject?.get("current")?.jsonPrimitive?.content)
        }
        val params = readParams(echoFile).single()
        assertEquals("sess_fake", params["sessionId"]?.jsonPrimitive?.content)
        assertEquals(1, params["messageLimit"]?.jsonPrimitive?.int, "不带 messageLimit 会重建整条转录")
        assertFalse(params.containsKey("contentProfile"))
    }

    @Test
    fun `contextUsage 全量读与 readGoalState 带 contentProfile 等于 index（cjs 实含该键）`() {
        val echoFile = tempDir.resolve("echo-profile.jsonl")
        val script = writeScript("fake-read-profile.mjs", echoFile, supportsContentProfile = true)
        start(script).use { client ->
            assertEquals(123456, client.contextUsage("sess_fake")["contextUsage"]?.jsonObject?.get("used")?.jsonPrimitive?.int)
            val goal = client.readGoalState("sess_fake")
            assertEquals("goal-x", goal["target"]?.jsonObject?.get("objective")?.jsonPrimitive?.content)
            assertEquals(7, goal["goalStats"]?.jsonObject?.get("toolCallCount")?.jsonPrimitive?.int)
        }
        val params = readParams(echoFile)
        assertEquals(2, params.size, "contextUsage 与 readGoalState 各一次；回显：${echoFile.readText()}")
        params.forEach {
            assertEquals("index", it["contentProfile"]?.jsonPrimitive?.content)
            assertFalse(it.containsKey("messageLimit"), "全量读用 messageLimit 会改变 hitRate / toolCallCount 的统计口径")
        }
    }

    @Test
    fun `contextUsage light 轻读带 messageLimit 小窗口（流式轮询专用）`() {
        val echoFile = tempDir.resolve("echo-usage-light.jsonl")
        val script = writeScript("fake-usage-light.mjs", echoFile, supportsContentProfile = true)
        start(script).use { client ->
            val runtime = client.contextUsage("sess_fake", light = true)
            assertEquals(123456, runtime["contextUsage"]?.jsonObject?.get("used")?.jsonPrimitive?.int)
        }
        val params = readParams(echoFile).single()
        assertEquals("sess_fake", params["sessionId"]?.jsonPrimitive?.content)
        assertEquals("index", params["contentProfile"]?.jsonPrimitive?.content)
        assertEquals(64, params["messageLimit"]?.jsonPrimitive?.int, "轻读只留尾部窗口，别重建整条转录")
    }

    @Test
    fun `contextUsageWithModel 取 settings model current 作会话模型，轻读同样带出`() {
        val echoFile = tempDir.resolve("echo-usage-model.jsonl")
        val script = writeScript(
            "fake-usage-model.mjs", echoFile, supportsContentProfile = true,
            modelRefJs = "{ providerId: 'acct-1', modelId: 'GLM-5.4', options: { reasoningLevel: 'max' } }",
        )
        start(script).use { client ->
            val light = client.contextUsageWithModel("sess_fake", light = true)
            assertEquals(123456, light.runtime["contextUsage"]?.jsonObject?.get("used")?.jsonPrimitive?.int)
            assertEquals("acct-1" to "GLM-5.4", light.sessionModel, "分母解析依据必须是本会话实际模型")
            val full = client.contextUsageWithModel("sess_fake")
            assertEquals("acct-1" to "GLM-5.4", full.sessionModel)
            // 老入口行为不变：只回 runtime
            assertEquals(123456, client.contextUsage("sess_fake")["contextUsage"]?.jsonObject?.get("used")?.jsonPrimitive?.int)
        }
    }

    @Test
    fun `settings 无 model current 时会话模型为 null`() {
        val echoFile = tempDir.resolve("echo-usage-nomodel.jsonl")
        val script = writeScript("fake-usage-nomodel.mjs", echoFile, supportsContentProfile = true)
        start(script).use { client ->
            assertNull(client.contextUsageWithModel("sess_fake").sessionModel, "会话未选模型/旧 CLI 无该字段 → 交调用方回落")
        }
    }

    @Test
    fun `cjs 不含 contentProfile 时不下发（旧版兼容）`() {
        val echoFile = tempDir.resolve("echo-legacy.jsonl")
        val script = writeScript("fake-read-legacy.mjs", echoFile, supportsContentProfile = false)
        start(script).use { client ->
            client.contextUsage("sess_fake")
            client.readGoalState("sess_fake")
        }
        val params = readParams(echoFile)
        assertEquals(2, params.size)
        params.forEach { assertEquals(setOf("sessionId"), it.keys, "旧版 cjs 的 strict schema 不认 contentProfile") }
    }

    @Test
    fun `被 strict schema 拒收后裁键重发并进程内降级`() {
        val echoFile = tempDir.resolve("echo-heal.jsonl")
        val script = writeScript("fake-read-heal.mjs", echoFile, supportsContentProfile = true, rejectOnce = true)
        start(script).use { client ->
            // 首发 -32602 → 裁键重发成功
            assertEquals(123456, client.contextUsage("sess_fake")["contextUsage"]?.jsonObject?.get("used")?.jsonPrimitive?.int)
            // 进程内已降级：后续请求不再带
            client.readGoalState("sess_fake")
        }
        val params = readParams(echoFile)
        assertEquals(3, params.size)
        assertEquals("index", params[0]["contentProfile"]?.jsonPrimitive?.content, "首发按探测结果带上")
        assertFalse(params[1].containsKey("contentProfile"), "被拒后裁键重发")
        assertFalse(params[2].containsKey("contentProfile"), "降级在进程内保持")
    }

    @Test
    fun `contextUsageWithModel 扫描尾窗 marker timeline：started 视为压缩中`() {
        val echoFile = tempDir.resolve("echo-compact-started.jsonl")
        val messagesJs = """[
            { info: { role: 'assistant' }, parts: [
                { type: 'text', text: 'hi' },
                { type: 'timeline', timelineType: 'context_compaction', status: 'started',
                  trigger: 'auto', phase: 'mid_turn', preCompactTokenCount: 382798 }
            ] }
        ]"""
        val script = writeScript("fake-compact-started.mjs", echoFile, supportsContentProfile = true, messagesJs = messagesJs)
        start(script).use { client ->
            val read = client.contextUsageWithModel("sess_fake", light = true)
            assertEquals("started", read.compact?.status)
            assertEquals(true, read.compact?.inFlight)
            assertEquals("auto", read.compact?.trigger)
            assertEquals("mid_turn", read.compact?.phase)
        }
    }

    @Test
    fun `contextUsageWithModel 尾窗无压缩 part 时信号为 null（不误判）`() {
        val echoFile = tempDir.resolve("echo-compact-none.jsonl")
        val script = writeScript("fake-compact-none.mjs", echoFile, supportsContentProfile = true)
        start(script).use { client ->
            assertNull(client.contextUsageWithModel("sess_fake", light = true).compact)
        }
    }

    @Test
    fun `compress part 的 metadata timelineStatus 也认（4x compaction wire）`() {
        val echoFile = tempDir.resolve("echo-compact-meta.jsonl")
        val messagesJs = """[
            { info: { role: 'assistant' }, parts: [] },
            { info: { role: 'assistant' }, parts: [
                { type: 'compaction', auto: true,
                  metadata: { timelineStatus: 'completed', trigger: 'auto', phase: 'mid_turn',
                              boundaryId: 'compact_x', preCompactTokenCount: 1000 } }
            ] }
        ]"""
        val script = writeScript("fake-compact-meta.mjs", echoFile, supportsContentProfile = true, messagesJs = messagesJs)
        start(script).use { client ->
            val read = client.contextUsageWithModel("sess_fake", light = true)
            assertEquals("completed", read.compact?.status)
            assertEquals(false, read.compact?.inFlight)
        }
    }
}
