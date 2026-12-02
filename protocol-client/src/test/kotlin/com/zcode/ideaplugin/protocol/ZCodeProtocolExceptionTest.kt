package com.zcode.ideaplugin.protocol

import org.junit.jupiter.api.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 请求超时判据（issue#58）：超时是「受理未知」不是「失败」，调用方按 reason
 * 结构化分流（面板 → 前端保留落位哨兵），不能只看文案。
 */
class ZCodeProtocolExceptionTest {

    @Test
    fun `request timeout carries machine readable reason`() {
        val e = ZCodeProtocolException("请求超时: session/send (30000ms)", reason = "requestTimeout")
        assertTrue(ZCodeProtocolException.isRequestTimeout(e))
    }

    @Test
    fun `explicit protocol failures are not request timeouts`() {
        assertFalse(ZCodeProtocolException.isRequestTimeout(ZCodeProtocolException("[-32004] Session is not active", code = -32004)))
        assertFalse(ZCodeProtocolException.isRequestTimeout(ZCodeProtocolException("[-32603] project.session-lineage-invalid", code = -32603)))
        assertFalse(ZCodeProtocolException.isRequestTimeout(null))
    }
}