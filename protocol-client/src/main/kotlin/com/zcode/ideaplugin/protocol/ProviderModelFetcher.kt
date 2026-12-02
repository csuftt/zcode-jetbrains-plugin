package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

/**
 * 自定义渠道模型目录拉取（设置页「模型管理 → 添加/编辑渠道」的辅助能力）。
 *
 * 只做「读接口 + 解析模型 ID」这一件事：
 * - OpenAI 兼容渠道：GET `{baseURL}/models`（兼容 baseURL 已带 /v1 与未带 /v1 两种拼法）
 * - Anthropic 兼容渠道：GET `{baseURL}/v1/models`，用 x-api-key + anthropic-version
 * - 厂商兜底：百炼/千问 Token Plan/千帆的 Anthropic 兼容入口不代理模型目录，
 *   404 后再问同厂商 OpenAI 兼容面的目录端点（见 [vendorFallbackUrls]）
 * - 解析 `data[].id` / `models[].id|name` / 顶层数组，去重排序
 *
 * 不落盘、不写日志；apiKey 只在本次 HTTP 请求头里使用，诊断细节不回显 key。
 * 失败返回结构化原因（见 [FetchFailure]），用户文案由 webview 按语言渲染；
 * 渠道不支持模型目录时前端回退手填，不阻塞渠道保存。
 */
object ProviderModelFetcher {

    data class Result(
        val models: List<String>,
        /** null = 成功；非 null = 结构化失败原因（用户文案由宿主 UI 多语言渲染）*/
        val failure: FetchFailure?,
        /** 渠道接口附带的模型能力（context/output），供前端新增行时预填；未知字段不出现 */
        val modelMeta: Map<String, ModelEntry> = emptyMap(),
    )

    /**
     * 拉取失败的结构化原因：协议层不写用户文案（0.4.4 文案上移规则），
     * kind 由 webview 按语言映射；status/detail 只作诊断补充，detail 不含密钥。
     */
    data class FetchFailure(
        val kind: Kind,
        val status: Int? = null,
        val detail: String? = null,
    ) {
        enum class Kind(val wire: String) {
            InvalidUrl("invalidUrl"),
            MissingKey("missingKey"),
            BadUrl("badUrl"),
            EmptyList("emptyList"),
            Auth("auth"),
            NotSupported("notSupported"),
            Http("http"),
            Network("network"),
            NoEndpoint("noEndpoint"),
        }
    }

    /** 一条模型目录项：id + 接口能提供的上下文/最大输出（token） */
    data class ModelEntry(val id: String, val contextTokens: Long? = null, val maxOutputTokens: Long? = null)

    /** 候选端点：URL + 该端点应使用的鉴权方式 */
    internal data class Candidate(val url: String, val anthropicAuth: Boolean)

    private val json = Json { ignoreUnknownKeys = true }

    /** 模型目录里常见的上下文长度字段（按优先级取第一个正数）*/
    private val CONTEXT_KEYS = listOf(
        "context_length", "context_window", "max_context_length",
        "max_model_len", "max_input_tokens", "input_token_limit",
    )

    /** 最大输出字段（按优先级；max_completions_tokens 含思考，排最后兜底）*/
    private val OUTPUT_KEYS = listOf(
        "max_output_length", "max_output_tokens", "max_completion_tokens",
        "output_token_limit", "max_tokens", "max_completions_tokens",
    )

    fun fetch(
        baseURL: String,
        kind: String,
        apiKey: String,
        timeoutMs: Long = 10_000,
        httpClient: HttpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofMillis(timeoutMs))
            .build(),
    ): Result {
        val base = baseURL.trim().trimEnd('/')
        if (base.isBlank() || (!base.startsWith("http://") && !base.startsWith("https://"))) {
            return Result(emptyList(), FetchFailure(FetchFailure.Kind.InvalidUrl))
        }
        if (apiKey.isBlank()) {
            return Result(emptyList(), FetchFailure(FetchFailure.Kind.MissingKey))
        }

        val candidates = candidateUrls(base, kind)
        var lastFailure: FetchFailure? = null
        for (candidate in candidates) {
            val request = try {
                buildRequest(candidate, apiKey, timeoutMs)
            } catch (e: Exception) {
                return Result(
                    emptyList(),
                    FetchFailure(FetchFailure.Kind.BadUrl, detail = e.message ?: candidate.url),
                )
            }
            try {
                val response = httpClient.send(request, HttpResponse.BodyHandlers.ofString())
                val code = response.statusCode()
                if (code in 200..299) {
                    val entries = parseModelEntries(response.body())
                    if (entries.isNotEmpty()) {
                        return Result(
                            models = entries.map { it.id },
                            modelMeta = entries.associateBy { it.id },
                            failure = null,
                        )
                    }
                    lastFailure = FetchFailure(FetchFailure.Kind.EmptyList)
                    continue
                }
                if (code == 401 || code == 403) {
                    // 不立即收口：Anthropic 兼容入口对不存在的路径也可能先回 401/403，
                    // 继续尝试后续候选（含厂商兜底），全部失败时再报鉴权错误
                    lastFailure = FetchFailure(FetchFailure.Kind.Auth, status = code)
                    continue
                }
                if (code == 404) {
                    lastFailure = FetchFailure(FetchFailure.Kind.NotSupported, status = code)
                    continue
                }
                lastFailure = FetchFailure(FetchFailure.Kind.Http, status = code)
            } catch (e: Exception) {
                lastFailure = FetchFailure(
                    FetchFailure.Kind.Network,
                    detail = networkFailureDetail(e, candidate.url),
                )
            }
        }
        return Result(emptyList(), lastFailure ?: FetchFailure(FetchFailure.Kind.NoEndpoint))
    }

    /**
     * 网络层失败的诊断细节：JDK HttpClient 对连接失败（含 DNS 解析失败、代理连不上）
     * 常抛 message=null 的 ConnectException，直接拼 message 只会得到「unknown」
     * （用户真机 2026-12 反馈）。带上异常类名与目标主机，排障时能区分 DNS/连接
     * 超时/代理问题；不含密钥。文案前缀由 UI 层按语言拼接。
     */
    internal fun networkFailureDetail(e: Exception, url: String): String {
        val uri = runCatching { URI.create(url) }.getOrNull()
        val host = uri?.host?.let { h ->
            uri.port.takeIf { it > 0 }?.let { "$h:$it" } ?: h
        }
        val detail = buildString {
            append(e.javaClass.simpleName)
            e.message?.takeIf { it.isNotBlank() }?.let { append("：").append(it) }
        }
        return detail + (host?.let { "（$it）" } ?: "")
    }

    /**
     * 候选端点：优先 `{base}/models`；base 未带版本段时再试 `{base}/v1/models`；
     * 最后追加厂商兜底（同厂商 OpenAI 兼容面的目录端点）。
     * 顺序固定、去重；不支持列表的渠道由 404 分支给出可读文案。
     */
    internal fun candidateUrls(base: String, kind: String): List<Candidate> {
        val primaryAuth = kind == "anthropic"
        val out = LinkedHashSet<Candidate>()
        out.add(Candidate("$base/models", primaryAuth))
        val normalized = base.lowercase()
        val hasVersionSegment = normalized.endsWith("/v1") ||
            normalized.endsWith("/v2") ||
            normalized.endsWith("/api/v1") ||
            normalized.endsWith("/v3") ||
            normalized.contains("/v1/")
        if (!hasVersionSegment) out.add(Candidate("$base/v1/models", primaryAuth))
        for (url in vendorFallbackUrls(base)) out.add(Candidate(url, anthropicAuth = false))
        return out.toList()
    }

    /**
     * 厂商 OpenAI 兼容模型目录兜底（2026-12 实测）：
     * 百炼、千问 Token Plan、千帆的 Anthropic 兼容入口都不代理 `GET /v1/models`（404），
     * 但同一厂商的 OpenAI 兼容面提供模型目录：
     * - dashscope(-intl).aliyuncs.com → /compatible-mode/v1/models（Bearer）
     * - token-plan.maas.qianwenaiapi.com → /compatible-mode/v1/models（Bearer）
     * - qianfan.baidubce.com → /v2/models（官方「获取模型列表」，Bearer，按账号返回）
     * 只按已知厂商域名映射，不猜测任意代理地址；密钥只会发往同厂商域名。
     */
    internal fun vendorFallbackUrls(base: String): List<String> {
        val host = runCatching { URI.create(base).host?.lowercase() }.getOrNull() ?: return emptyList()
        val fallback = when (host) {
            "dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com",
            "token-plan.maas.qianwenaiapi.com",
            -> "https://$host/compatible-mode/v1/models"
            "qianfan.baidubce.com" -> "https://qianfan.baidubce.com/v2/models"
            else -> null
        }
        return listOfNotNull(fallback)
    }

    private fun buildRequest(candidate: Candidate, apiKey: String, timeoutMs: Long): HttpRequest {
        val builder = HttpRequest.newBuilder(URI.create(candidate.url))
            .timeout(Duration.ofMillis(timeoutMs))
            .header("Accept", "application/json")
        if (candidate.anthropicAuth) {
            builder.header("x-api-key", apiKey)
            builder.header("anthropic-version", "2023-06-01")
        } else {
            builder.header("Authorization", "Bearer $apiKey")
        }
        return builder.GET().build()
    }

    /** 宽松解析常见形状：{data:[{id}]} / {models:[{id|name}]} / 顶层数组 */
    internal fun parseModels(body: String): List<String> = parseModelEntries(body).map { it.id }

    /**
     * 解析模型目录条目：id 之外顺带读接口给出的上下文长度与最大输出
     * （千帆 /v2/models 的 context_length / max_tokens 等；没有该字段的渠道留空，
     * 前端新增行时再回落到默认值）。
     */
    internal fun parseModelEntries(body: String): List<ModelEntry> {
        val root = runCatching { json.parseToJsonElement(body) }.getOrNull() ?: return emptyList()
        val arr = when (root) {
            is JsonArray -> root
            is JsonObject -> (root["data"] as? JsonArray)
                ?: (root["models"] as? JsonArray)
                ?: (root["result"] as? JsonArray)
            else -> null
        } ?: return emptyList()
        return arr.mapNotNull { element ->
            val obj = element as? JsonObject ?: return@mapNotNull null
            val id = sequenceOf("id", "name", "model")
                .mapNotNull { key -> (obj[key] as? JsonPrimitive)?.contentOrNull?.trim() }
                .firstOrNull { it.isNotEmpty() }
                ?: return@mapNotNull null
            ModelEntry(
                id = id,
                contextTokens = obj.firstPositiveLong(CONTEXT_KEYS),
                maxOutputTokens = obj.firstPositiveLong(OUTPUT_KEYS),
            )
        }.distinctBy { it.id }.sortedBy { it.id }
    }

    private fun JsonObject.firstPositiveLong(keys: List<String>): Long? =
        keys.firstNotNullOfOrNull { key ->
            (this[key] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()?.takeIf { it > 0 }
        }
}
