package com.zcode.ideaplugin.protocol

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * ProviderModelFetcher 单测：URL 候选、鉴权头、常见响应形状与错误文案。
 * 用本机 HttpServer 起真实 HTTP，不触外网；每个用例独立端口/上下文。
 */
class ProviderModelFetcherTest {

    private fun withServer(
        handler: (HttpExchange) -> Unit,
        block: (base: String, lastAuth: AtomicReference<String>, lastApiKey: AtomicReference<String>) -> Unit,
    ) {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val lastAuth = AtomicReference("")
        val lastApiKey = AtomicReference("")
        server.createContext("/") { exchange ->
            lastAuth.set(exchange.requestHeaders.getFirst("Authorization") ?: "")
            lastApiKey.set(exchange.requestHeaders.getFirst("x-api-key") ?: "")
            handler(exchange)
        }
        server.start()
        try {
            block("http://127.0.0.1:${server.address.port}", lastAuth, lastApiKey)
        } finally {
            server.stop(0)
        }
    }

    private fun HttpExchange.reply(code: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        responseHeaders.add("Content-Type", "application/json")
        sendResponseHeaders(code, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    @Test
    fun `openai compatible parses data ids and sends bearer`() {
        withServer({ ex -> ex.reply(200, """{"data":[{"id":"m-b"},{"id":"m-a"},{"id":"m-a"}]}""") }) { base, auth, _ ->
            val r = ProviderModelFetcher.fetch(base, "openai-compatible", "sk-test")
            assertNull(r.failure)
            assertEquals(listOf("m-a", "m-b"), r.models)
            assertEquals("Bearer sk-test", auth.get())
        }
    }

    @Test
    fun `falls back to v1 models when base models returns 404`() {
        withServer({ ex ->
            if (ex.requestURI.path == "/models") ex.reply(404, """{"error":"not found"}""")
            else ex.reply(200, """{"models":[{"name":"qwen3"},{"name":"glm-5"}]}""")
        }) { base, _, _ ->
            val r = ProviderModelFetcher.fetch(base, "openai-compatible", "sk-test")
            assertNull(r.failure)
            assertEquals(listOf("glm-5", "qwen3"), r.models)
        }
    }

    @Test
    fun `anthropic sends x-api-key and version header`() {
        val version = AtomicReference("")
        withServer({ ex ->
            version.set(ex.requestHeaders.getFirst("anthropic-version") ?: "")
            ex.reply(200, """{"data":[{"id":"claude-sonnet"}]}""")
        }) { base, _, apiKey ->
            val r = ProviderModelFetcher.fetch(base, "anthropic", "sk-ant")
            assertNull(r.failure)
            assertEquals(listOf("claude-sonnet"), r.models)
            assertEquals("sk-ant", apiKey.get())
            assertEquals("2023-06-01", version.get())
        }
    }

    @Test
    fun `401 returns readable auth error without key`() {
        withServer({ ex -> ex.reply(401, """{"error":"unauthorized"}""") }) { base, _, _ ->
            val r = ProviderModelFetcher.fetch(base, "openai-compatible", "sk-secret")
            assertNotNull(r.failure)
            assertEquals(ProviderModelFetcher.FetchFailure.Kind.Auth, r.failure!!.kind)
            assertEquals(401, r.failure!!.status)
            assertTrue(!(r.failure!!.detail ?: "").contains("sk-secret"))
            assertTrue(r.models.isEmpty())
        }
    }

    @Test
    fun `empty or non-http base returns validation error`() {
        assertEquals(ProviderModelFetcher.FetchFailure.Kind.InvalidUrl, ProviderModelFetcher.fetch("", "openai-compatible", "sk").failure?.kind)
        assertEquals(ProviderModelFetcher.FetchFailure.Kind.InvalidUrl, ProviderModelFetcher.fetch("ftp://x", "openai-compatible", "sk").failure?.kind)
        assertEquals(ProviderModelFetcher.FetchFailure.Kind.MissingKey, ProviderModelFetcher.fetch("https://x", "openai-compatible", " ").failure?.kind)
    }

    @Test
    fun `network failure message names exception class and host`() {
        // JDK HttpClient 连接失败常抛 message=null 的 ConnectException，旧文案只剩「unknown」
        assertEquals(
            "ConnectException（api.example.com）",
            ProviderModelFetcher.networkFailureDetail(java.net.ConnectException(), "https://api.example.com/models"),
        )
        // message 非空时类名与原文都保留；host 带非默认端口
        assertEquals(
            "HttpConnectTimeoutException：HTTP connect timed out（proxy.internal:8080）",
            ProviderModelFetcher.networkFailureDetail(
                java.net.http.HttpConnectTimeoutException("HTTP connect timed out"),
                "http://proxy.internal:8080/models",
            ),
        )
    }

    @Test
    fun `parseModels accepts top level array and model fields`() {
        assertEquals(listOf("a", "b"), ProviderModelFetcher.parseModels("""[{"id":"a"},{"model":"b"}]"""))
        assertEquals(emptyList(), ProviderModelFetcher.parseModels("not json"))
        assertEquals(emptyList(), ProviderModelFetcher.parseModels("""{"data":[]}"""))
    }

    @Test
    fun `parseModelEntries reads qianfan context and output metadata`() {
        val body = """{"object":"list","data":[
            {"id":"glm-5.3-flash","context_length":1000000,"max_tokens":131072},
            {"id":"deepseek-v4-flash","context_length":"1000000","max_completions_tokens":65536},
            {"id":"plain"}
        ]}"""
        val entries = ProviderModelFetcher.parseModelEntries(body).associateBy { it.id }
        assertEquals(1_000_000L, entries.getValue("glm-5.3-flash").contextTokens)
        assertEquals(131_072L, entries.getValue("glm-5.3-flash").maxOutputTokens)
        // 字符串数字也能读；max_tokens 缺省时用 max_completions_tokens 兜底
        assertEquals(1_000_000L, entries.getValue("deepseek-v4-flash").contextTokens)
        assertEquals(65_536L, entries.getValue("deepseek-v4-flash").maxOutputTokens)
        assertNull(entries.getValue("plain").contextTokens)
        assertNull(entries.getValue("plain").maxOutputTokens)
    }

    @Test
    fun `fetch returns model metadata alongside ids`() {
        withServer({ ex ->
            ex.reply(200, """{"data":[{"id":"glm-5.3-flash","context_length":1000000,"max_tokens":131072}]}""")
        }) { base, _, _ ->
            val r = ProviderModelFetcher.fetch(base, "openai-compatible", "sk-test")
            assertNull(r.failure)
            assertEquals(listOf("glm-5.3-flash"), r.models)
            assertEquals(1_000_000L, r.modelMeta.getValue("glm-5.3-flash").contextTokens)
            assertEquals(131_072L, r.modelMeta.getValue("glm-5.3-flash").maxOutputTokens)
        }
    }

    @Test
    fun `vendor fallback points at openai compatible model catalog`() {
        // 百炼中国站 Anthropic 兼容入口：兜底问 compatible-mode
        assertEquals(
            listOf("https://dashscope.aliyuncs.com/compatible-mode/v1/models"),
            ProviderModelFetcher.vendorFallbackUrls("https://dashscope.aliyuncs.com/apps/anthropic"),
        )
        // 千问 Token Plan 个人版：同一路径规律
        assertEquals(
            listOf("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models"),
            ProviderModelFetcher.vendorFallbackUrls("https://token-plan.maas.qianwenaiapi.com/apps/anthropic"),
        )
        // 千帆：官方「获取模型列表」（按账号）
        assertEquals(
            listOf("https://qianfan.baidubce.com/v2/models"),
            ProviderModelFetcher.vendorFallbackUrls("https://qianfan.baidubce.com/anthropic"),
        )
        // 未知厂商不猜端点
        assertEquals(emptyList(), ProviderModelFetcher.vendorFallbackUrls("https://api.example.com/v1"))
    }

    @Test
    fun `candidate order keeps primary auth then vendor fallback as bearer`() {
        val candidates = ProviderModelFetcher.candidateUrls("https://dashscope.aliyuncs.com/apps/anthropic", "anthropic")
        assertEquals(
            listOf(
                "https://dashscope.aliyuncs.com/apps/anthropic/models",
                "https://dashscope.aliyuncs.com/apps/anthropic/v1/models",
                "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
            ),
            candidates.map { it.url },
        )
        assertEquals(listOf(true, true, false), candidates.map { it.anthropicAuth })
        // base 已带版本段时不再拼 /v1/models
        assertEquals(
            listOf("https://dashscope.aliyuncs.com/compatible-mode/v1/models"),
            ProviderModelFetcher.candidateUrls("https://dashscope.aliyuncs.com/compatible-mode/v1", "openai-compatible")
                .map { it.url },
        )
        // v2 基址同样视为版本段，且与厂商兜底端点重合时去重
        assertEquals(
            listOf("https://qianfan.baidubce.com/v2/models"),
            ProviderModelFetcher.candidateUrls("https://qianfan.baidubce.com/v2", "openai-compatible").map { it.url },
        )
        // 千帆 Anthropic 兼容入口：主候选 404 后落到官方模型列表
        assertEquals(
            listOf(
                "https://qianfan.baidubce.com/anthropic/models",
                "https://qianfan.baidubce.com/anthropic/v1/models",
                "https://qianfan.baidubce.com/v2/models",
            ),
            ProviderModelFetcher.candidateUrls("https://qianfan.baidubce.com/anthropic", "anthropic").map { it.url },
        )
    }
}