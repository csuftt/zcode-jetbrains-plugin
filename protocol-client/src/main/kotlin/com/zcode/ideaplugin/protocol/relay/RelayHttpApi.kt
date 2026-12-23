package com.zcode.ideaplugin.protocol.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.ProxySelector
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

/**
 * relay V2 HTTP 面（2026-12-14 asar 逆向定案，对齐官方 createWebRemoteControlV2Http）：
 *
 *  POST /api/v1/remote/device          {device_mid}           → data.device_sid（注册）
 *  POST /api/v1/remote/token           {role:"device"}        → data.token（短时 WS 握手 token）
 *  POST /api/v1/remote/device/delete   {device_sid}           → 解除注册
 *
 * 统一 Bearer JWT（zcodejwttoken），响应信封 {code:0, msg, data}；code≠0 按不可用处理。
 * 官方细节对齐：请求超时 15s、redirect:"error"、401 → auth-required（不可重试）、
 * 非 2xx → relay-unavailable（5xx 才标记可重试）。代理与 relay WS 同源（同一 ProxySelector）。
 *
 * 官方另有 GET /api/v1/remote/device（列表）与 notification 推送面，插件宿主暂不需要。
 */
class RelayHttpApi(
    origin: String = Relay.DEFAULT_ORIGIN,
    proxySelector: ProxySelector? = null,
) : RelayV2Http {

    class RelayHttpException(
        val reason: Reason,
        message: String,
        val retryable: Boolean = false,
    ) : Exception(message) {
        enum class Reason { AUTH_REQUIRED, UNAVAILABLE }
    }

    private val json = Json { ignoreUnknownKeys = true }
    private val client = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .apply { proxySelector?.let { proxy(it) } }
        .build()

    private val registerUrl = "$origin/api/v1/remote/device"
    private val tokenUrl = "$origin/api/v1/remote/token"
    private val deleteUrl = "$origin/api/v1/remote/device/delete"

    /** 注册设备（幂等语义由服务端定；返回 device_sid） */
    override fun register(jwt: String, deviceMid: String): String {
        val data = post(registerUrl, jwt, buildJsonObject { put("device_mid", deviceMid) })
        val sid = data?.get("device_sid")?.jsonPrimitive?.contentOrNull
            ?: throw RelayHttpException(RelayHttpException.Reason.UNAVAILABLE, "register 响应缺 device_sid")
        return sid
    }

    /** 换短时 WS 握手 token（官方 token 格式 22 字符 [A-Za-z0-9_-]{21}[AQgw]） */
    override fun deviceToken(jwt: String): String {
        val data = post(tokenUrl, jwt, buildJsonObject { put("role", "device") })
        val token = data?.get("token")?.jsonPrimitive?.contentOrNull
            ?: throw RelayHttpException(RelayHttpException.Reason.UNAVAILABLE, "token 响应缺 token 字段")
        return token
    }

    /** 解除设备注册（尽力而为：失败只记日志不抛，调用方自行决定后续） */
    override fun deleteDevice(jwt: String, deviceSid: String) {
        try {
            post(deleteUrl, jwt, buildJsonObject { put("device_sid", deviceSid) })
        } catch (e: Exception) {
            println("[zcode-relay] deleteDevice 失败（忽略）: ${e.message?.take(120)}")
        }
    }

    /** 统一 POST + 信封解析；非 2xx / code≠0 / 结构异常 → RelayHttpException */
    private fun post(url: String, jwt: String, body: JsonObject): JsonObject? {
        val request = HttpRequest.newBuilder()
            .uri(URI.create(url))
            .timeout(Duration.ofSeconds(HTTP_TIMEOUT_SECONDS))
            .header("Authorization", "Bearer $jwt")
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json.encodeToString(JsonObject.serializer(), body)))
            .build()
        val response = try {
            client.send(request, HttpResponse.BodyHandlers.ofString())
        } catch (e: Exception) {
            throw RelayHttpException(RelayHttpException.Reason.UNAVAILABLE, "HTTP ${url.substringAfterLast('/')}: ${e.message?.take(120)}", retryable = true)
        }
        if (response.statusCode() == 401) {
            throw RelayHttpException(RelayHttpException.Reason.AUTH_REQUIRED, "登录态失效（HTTP 401）：zcodejwttoken 过期或账号未登录")
        }
        if (response.statusCode() !in 200..299) {
            throw RelayHttpException(
                RelayHttpException.Reason.UNAVAILABLE,
                "HTTP ${response.statusCode()} ${url.substringAfterLast('/')}",
                retryable = response.statusCode() >= 500,
            )
        }
        val envelope = try {
            json.parseToJsonElement(response.body()).jsonObject
        } catch (e: Exception) {
            throw RelayHttpException(RelayHttpException.Reason.UNAVAILABLE, "响应非 JSON: ${e.message?.take(80)}")
        }
        val code = envelope["code"]?.jsonPrimitive?.contentOrNull?.toIntOrNull() ?: -1
        if (code != 0) {
            val msg = envelope["msg"]?.jsonPrimitive?.contentOrNull ?: ""
            throw RelayHttpException(RelayHttpException.Reason.UNAVAILABLE, "relay code=$code msg=$msg".take(160))
        }
        return envelope["data"] as? JsonObject
    }

    companion object {
        private const val HTTP_TIMEOUT_SECONDS = 15L
    }
}

/** V2 HTTP 缝（测试注入 fake 用） */
interface RelayV2Http {
    fun register(jwt: String, deviceMid: String): String
    fun deviceToken(jwt: String): String
    fun deleteDevice(jwt: String, deviceSid: String)
}
