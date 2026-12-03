package com.zcode.ideaplugin.ui

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

/**
 * 「发送确认超时」配置（插件自有配置，issue#58：用户问 10s 超时能否设置）
 *
 * 存储：复用 webview kv 通道（PropertiesComponent KEY_WEBVIEW_KV）的
 * `zcode.sendTimeout.config` 键——前端行为设置页经 utils/sendTimeoutConfig.ts 写入，
 * Kotlin 侧在 handleSend 即时读取，无消息往返。
 *
 * 语义：session/send 请求级超时（秒）。超时≠未送达——请求已写入 app-server stdin，
 * 服务端可能只是忙窗口/大历史冷载入而迟到处理；超时按未知态上抛（reason=requestTimeout），
 * 由前端落位看门狗继续确认，不当失败退回队列（退回后 flushQueue 会重发同一条，issue#58）。
 * 默认 30s（0.4.8 从 10s 放宽），用户可调 10–120s。
 */
object ZCodeSendTimeoutConfig {

    /** kv 通道里的配置键（前端 utils/sendTimeoutConfig.ts 同源）*/
    const val KV_KEY = "zcode.sendTimeout.config"

    const val MIN_SECONDS = 10
    const val MAX_SECONDS = 120
    const val DEFAULT_SECONDS = 30

    /** 配置（前端 JSON 持久化镜像；字段缺席/越界走默认或钳制）*/
    data class Config(
        val timeoutSeconds: Int = DEFAULT_SECONDS,
    )

    /** 从 kv store 解析配置（缺失/损坏回默认值，绝不因配置问题抛异常）*/
    fun readConfig(): Config = try {
        parseConfig(
            com.intellij.ide.util.PropertiesComponent.getInstance()
                .getValue(ZCodeLanguageService.KEY_WEBVIEW_KV)
        )
    } catch (_: Exception) {
        Config()
    }

    /** 纯解析（单测覆盖）：kvstore JSON 原文 → Config */
    internal fun parseConfig(kvStoreRaw: String?): Config {
        val root = try {
            kotlinx.serialization.json.Json.parseToJsonElement(kvStoreRaw ?: return Config())
                as? kotlinx.serialization.json.JsonObject ?: return Config()
        } catch (_: Exception) {
            return Config()
        }
        val conf = try {
            (root[KV_KEY] as? JsonPrimitive)?.content ?: return Config()
        } catch (_: Exception) {
            return Config()
        }
        val obj = try {
            kotlinx.serialization.json.Json.parseToJsonElement(conf) as? kotlinx.serialization.json.JsonObject
                ?: return Config()
        } catch (_: Exception) {
            return Config()
        }
        return Config(timeoutSeconds = clamp(obj.intOr("timeoutSeconds", DEFAULT_SECONDS)))
    }

    /** 钳制到 [MIN_SECONDS, MAX_SECONDS]（与前端 clampSendTimeoutSeconds 同口径）*/
    internal fun clamp(seconds: Int): Int = seconds.coerceIn(MIN_SECONDS, MAX_SECONDS)

    /** 整数字段解析（对齐前端 TS 语义：只认 JSON 数字字面量；字符串/缺失回默认）*/
    private fun kotlinx.serialization.json.JsonObject.intOr(key: String, def: Int): Int {
        val p = this[key] as? JsonPrimitive ?: return def
        if (p.isString) return def
        return p.intOrNull ?: def
    }
}