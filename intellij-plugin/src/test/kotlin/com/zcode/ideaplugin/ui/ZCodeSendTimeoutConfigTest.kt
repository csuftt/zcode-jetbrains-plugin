package com.zcode.ideaplugin.ui

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * ZCodeSendTimeoutConfig.parseConfig 纯解析测试（webview kv 通道 JSON → Config）：
 * 与前端 utils/sendTimeoutConfig.ts 的读写语义对齐——缺失/损坏/类型不对回默认，
 * 越界钳制到 [10,120]，保证"前端写、Kotlin 读"两端默认值与钳制口径一致（默认 30s）。
 */
class ZCodeSendTimeoutConfigTest {

    private fun kv(confJson: String?): String =
        """{"zcode.language":"zh","zcode.sendTimeout.config":${confJson?.let { "\"$it\"" } ?: "null"}}"""

    @Test
    fun `kvstore 缺失或无配置键回默认值（默认 30s）`() {
        assertEquals(ZCodeSendTimeoutConfig.Config(), ZCodeSendTimeoutConfig.parseConfig(null))
        assertEquals(ZCodeSendTimeoutConfig.Config(), ZCodeSendTimeoutConfig.parseConfig("""{"zcode.language":"zh"}"""))
    }

    @Test
    fun `正常解析超时秒数`() {
        val raw = kv("""{\"timeoutSeconds\":60}""")
        assertEquals(60, ZCodeSendTimeoutConfig.parseConfig(raw).timeoutSeconds)
    }

    @Test
    fun `越界钳制到 10–120（与前端 clampSendTimeoutSeconds 同口径）`() {
        assertEquals(10, ZCodeSendTimeoutConfig.parseConfig(kv("""{\"timeoutSeconds\":5}""")).timeoutSeconds)
        assertEquals(120, ZCodeSendTimeoutConfig.parseConfig(kv("""{\"timeoutSeconds\":500}""")).timeoutSeconds)
        assertEquals(10, ZCodeSendTimeoutConfig.parseConfig(kv("""{\"timeoutSeconds\":10}""")).timeoutSeconds)
        assertEquals(120, ZCodeSendTimeoutConfig.parseConfig(kv("""{\"timeoutSeconds\":120}""")).timeoutSeconds)
    }

    @Test
    fun `类型不对回默认（字符串数字不生效，对齐前端语义）`() {
        val badType = kv("""{\"timeoutSeconds\":\"60\"}""")
        assertEquals(30, ZCodeSendTimeoutConfig.parseConfig(badType).timeoutSeconds)
    }

    @Test
    fun `损坏 JSON 各级均回默认值不抛异常`() {
        assertEquals(ZCodeSendTimeoutConfig.Config(), ZCodeSendTimeoutConfig.parseConfig("{broken"))
        assertEquals(ZCodeSendTimeoutConfig.Config(), ZCodeSendTimeoutConfig.parseConfig(kv("{broken")))
    }

    @Test
    fun `默认值契约：默认 30s（前端 DEFAULT_SEND_TIMEOUT_CONFIG 同源）`() {
        assertEquals(30, ZCodeSendTimeoutConfig.Config().timeoutSeconds)
    }
}