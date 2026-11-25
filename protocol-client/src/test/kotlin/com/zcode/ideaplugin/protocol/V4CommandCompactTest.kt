package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Path
import kotlin.io.path.writeText
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * v4/command compact（上下文阈值自动压缩的触发通道）回归测试 —— 假 app-server 驱动，无真实模型调用：
 *
 * 假服务器行为：
 *   - accepted：回 status:accepted + 信封关键字段回显（diag-auto-compact-v4-command 实测形态）
 *   - locked：回 status:failed + reasonCode:compactOperationLock（已在压缩或已排队）
 *   - none：回 -32601 Method not found（老版本 CLI 无 v4 面）
 *   - 其余方法 → 回空 result
 *
 * 场景1：compactViaV4 信封形状正确（type=compact / sessionId / 空 payload / clientMode）
 * 场景2：拒绝是正常应答里的 status:failed，不抛异常（面板据 status 分流，不走通用 error）
 * 场景3：老 CLI 报 -32601 时抛 ZCodeProtocolException 且 code 可判
 */
class V4CommandCompactTest {

    @TempDir
    lateinit var tempDir: Path

    private enum class CompactMode(val fileTag: String) {
        ACCEPTED("accepted"), LOCKED("locked"), NONE("none")
    }

    private fun newFakeServerJs(mode: CompactMode): String = """
        import readline from 'node:readline';
        if (process.argv.includes('--version')) {
            process.stdout.write('0.16.5\n');
            process.exit(0);
        }
        const rl = readline.createInterface({ input: process.stdin });
        rl.on('line', line => {
            let m; try { m = JSON.parse(line); } catch { return; }
            if (m.id === undefined || !m.method) return;
            if (m.method === 'v4/command') {
                ${when (mode) {
        CompactMode.ACCEPTED -> """
                const p = m.params || {};
                process.stdout.write(JSON.stringify({ id: m.id, result: {
                    commandId: p.commandId, status: 'accepted', revisionAtDecision: 15, memoryEnabled: false,
                    echoType: p.type, echoSessionId: p.sessionId, echoClientMode: p.clientMode,
                    echoPayloadEmpty: p.payload !== undefined && Object.keys(p.payload).length === 0,
                    hasCommandId: typeof p.commandId === 'string' && p.commandId.length > 0,
                    hasIssuedAt: typeof p.issuedAt === 'number'
                } }) + '\n');
        """
        CompactMode.LOCKED -> """
                const p = m.params || {};
                process.stdout.write(JSON.stringify({ id: m.id, result: {
                    commandId: p.commandId, status: 'failed', revisionAtDecision: 17,
                    reasonCode: 'compactOperationLock', message: 'Compact is already running or queued'
                } }) + '\n');
        """
        CompactMode.NONE -> """
                process.stdout.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
        """
        } }
            } else {
                process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n');
            }
        });
    """.trimIndent()

    private fun startFakeClient(mode: CompactMode): ZCodeProtocolClient {
        val script = tempDir.resolve("fake-app-server-compact-${mode.fileTag}.mjs")
            .also { it.writeText(newFakeServerJs(mode)) }
        return ZCodeProtocolClient.start(
            zcodePath = script,
            credentials = ZCodeCredentials("test-model", "http://127.0.0.1:9", "test-key")
        )
    }

    @Test
    fun `v4 compact 信封形状正确且受理应答透传`() {
        startFakeClient(CompactMode.ACCEPTED).use { client ->
            val r = client.compactViaV4("sess_fake")
            assertEquals("accepted", r["status"]?.jsonPrimitive?.content, "应答应为 accepted")
            assertEquals("compact", r["echoType"]?.jsonPrimitive?.content, "命令 type 必须是 compact")
            assertEquals("sess_fake", r["echoSessionId"]?.jsonPrimitive?.content, "sessionId 应原样送达")
            assertEquals("desktop-continuous", r["echoClientMode"]?.jsonPrimitive?.content, "clientMode 固定 desktop-continuous")
            assertEquals("true", r["echoPayloadEmpty"]?.jsonPrimitive?.content, "payload 应为空对象")
            assertEquals("true", r["hasCommandId"]?.jsonPrimitive?.content, "commandId 必填且非空")
            assertEquals("true", r["hasIssuedAt"]?.jsonPrimitive?.content, "issuedAt 必填且为数字")
        }
    }

    @Test
    fun `压缩被拒是正常应答里的 status failed 不抛异常`() {
        startFakeClient(CompactMode.LOCKED).use { client ->
            val r = client.compactViaV4("sess_fake")
            assertEquals("failed", r["status"]?.jsonPrimitive?.content, "拒绝应答 status=failed")
            assertEquals("compactOperationLock", r["reasonCode"]?.jsonPrimitive?.content, "reasonCode 透传供面板分流")
        }
    }

    @Test
    fun `老版本 CLI 无 v4 面时报 -32601 且 code 可判`() {
        startFakeClient(CompactMode.NONE).use { client ->
            val e = assertFailsWith<ZCodeProtocolException>("v4/command 不可用应抛协议异常") {
                client.compactViaV4("sess_fake")
            }
            assertEquals(-32601, e.code, "错误码必须是 -32601（Method not found）")
            assertTrue(e.message?.contains("32601") == true, "异常消息应携带错误码")
        }
    }
}
