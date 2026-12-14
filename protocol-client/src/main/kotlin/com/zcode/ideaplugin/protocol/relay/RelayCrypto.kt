package com.zcode.ideaplugin.protocol.relay

import java.net.URLEncoder

/**
 * relay 配对 URL 构造。
 *
 * V1 的 passHash/proof 体系已随官方 4.2.0 V2 迁移整体废弃（asar 0 命中，
 * 桌面端 clearLegacy 显式清理 pass_hash 凭据）：认证改为 zcodejwttoken（Bearer）
 * + 短时设备 token，QR 里的 hash/t/theme 三参数官方构造器显式 delete。
 */
object RelayCrypto {

    /**
     * 配对 QR 指向的 H5 URL（V2：对齐官方 buildWebRemoteControlExternalQrUrl @4.2.0）：
     *
     *   {baseUrl}?sid=<deviceSid>&mid=<mid>&name=<deviceName>&app_version=<appVersion>
     *
     * baseUrl = remoteUrl = `${origin}/remote/v4`。hash/t/theme 参数已废弃
     * （官方从 baseUrl 上显式 delete）；appVersion 为 null 时不出参（宿主版本读不到
     * 的场景，实测 H5 可正常加载）。
     */
    fun buildQrUrl(
        credentials: RelayCredentials,
        deviceName: String,
        origin: String = Relay.DEFAULT_ORIGIN,
        appVersion: String? = Relay.APP_VERSION,
    ): String {
        fun enc(v: String) = URLEncoder.encode(v, Charsets.UTF_8)
        return buildString {
            append(origin).append(Relay.REMOTE_PAGE)
            append("?sid=").append(enc(credentials.deviceSid ?: return ""))
            append("&mid=").append(enc(credentials.deviceMid))
            if (deviceName.isNotBlank()) append("&name=").append(enc(deviceName))
            if (!appVersion.isNullOrBlank()) append("&app_version=").append(enc(appVersion))
        }
    }
}
