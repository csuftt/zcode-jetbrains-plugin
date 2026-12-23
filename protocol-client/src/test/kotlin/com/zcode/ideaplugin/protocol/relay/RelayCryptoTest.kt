package com.zcode.ideaplugin.protocol.relay

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** QR URL 构造（V2：对齐官方 buildWebRemoteControlExternalQrUrl @4.2.0） */
class RelayCryptoTest {

    @Test
    fun `QR URL V2 参数面 sid mid name app_version`() {
        val cred = RelayCredentials(deviceMid = "mid-1", deviceSid = "sid-1", passHash = "")
        val url = RelayCrypto.buildQrUrl(cred, deviceName = "我的 IDE")
        assertTrue(url.startsWith("https://zcode.z.ai/remote/v4?"), url)
        assertTrue(url.contains("sid=sid-1"), url)
        assertTrue(url.contains("mid=mid-1"), url)
        assertTrue(url.contains("app_version=${Relay.APP_VERSION}"), url)
        assertTrue(url.contains("name="), url)
        // 中文名也须编码
        assertTrue(!url.contains("我的"), "非 ASCII 须编码: $url")
    }

    @Test
    fun `QR URL V2 不再携带 hash t theme（pass_hash 体系废弃）`() {
        val cred = RelayCredentials(deviceMid = "mid-1", deviceSid = "sid-1", passHash = "/n2t+KB=w")
        val url = RelayCrypto.buildQrUrl(cred, deviceName = "n")
        assertTrue(!url.contains("hash="), "V2 QR 不得再带 hash: $url")
        assertTrue(!url.contains("&t="), "V2 QR 不得再带 t: $url")
        assertTrue(!url.contains("theme="), "V2 QR 不得再带 theme: $url")
    }

    @Test
    fun `deviceSid 为空时 QR URL 返回空串`() {
        val cred = RelayCredentials(deviceMid = "mid", deviceSid = null, passHash = "")
        assertEquals("", RelayCrypto.buildQrUrl(cred, "n"))
    }
}
