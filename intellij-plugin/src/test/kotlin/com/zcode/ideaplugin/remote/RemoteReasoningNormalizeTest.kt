package com.zcode.ideaplugin.remote

import com.zcode.ideaplugin.protocol.PersonalModelConfigRules
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Test

/**
 * 手机远程思考档位有效值集与 v4 命令信封归一（缺陷JE，2026-12-22）。
 * 根因：model-selection 视图对目录无专属条目的模型（magpie/group/coding）直接用了
 * `.*` 兜底虚构值集 disabled/enabled，默认档落成 enabled 被 H5 当成合法档发进
 * v4 信封，服务端 registry 按个人规则值集 low..ultra 拒收 → 回合失败。
 */
class RemoteReasoningNormalizeTest {

    private val magpieLevels = listOf("low", "medium", "high", "xhigh", "max", "ultra")
    private val fallbackLevels = listOf("disabled", "enabled")

    private fun rule(provider: String, model: String, values: List<String>?) =
        PersonalModelConfigRules.ModelRule(
            providerId = provider,
            modelId = model,
            contextWindow = null,
            supportsImage = null,
            supportsVideo = null,
            supportsPdf = null,
            enabled = null,
            reasoningValues = values,
        )

    private fun envelope(payloadJson: String): JsonObject =
        Json.parseToJsonElement("""{"commandId":"cmd-1","type":"test","payload":$payloadJson}""").jsonObject

    @Test
    fun `effective values prefer personal rule over catalog fallback`() {
        val values = effectiveReasoningValuesFor(
            "magpie", "group/coding",
            listOf(rule("magpie", "group/coding", magpieLevels)),
            fallbackLevels,
        )
        assertEquals(magpieLevels, values)
    }

    @Test
    fun `effective values fall back to catalog when no personal rule`() {
        assertEquals(
            listOf("low", "high", "max"),
            effectiveReasoningValuesFor("x", "GLM-5.3", emptyList(), listOf("low", "high", "max")),
        )
        assertEquals(fallbackLevels, effectiveReasoningValuesFor("x", "any", emptyList(), fallbackLevels))
        assertEquals(null, effectiveReasoningValuesFor("x", "any", emptyList(), null))
    }

    @Test
    fun `empty personal values do not shadow catalog`() {
        assertEquals(
            fallbackLevels,
            effectiveReasoningValuesFor(
                "magpie", "group/coding",
                listOf(rule("magpie", "group/coding", emptyList())),
                fallbackLevels,
            ),
        )
    }

    @Test
    fun `default level is last effective value`() {
        assertEquals("ultra", defaultRemoteReasoningLevel(magpieLevels))
        assertEquals("enabled", defaultRemoteReasoningLevel(fallbackLevels))
        assertEquals(null, defaultRemoteReasoningLevel(null))
    }

    @Test
    fun `sendText selection enabled normalized to effective default`() {
        val env = envelope(
            """{"text":"hi","mode":"build","modelSelection":{"providerId":"magpie","modelId":"group/coding","options":{"reasoningLevel":"enabled"}}}"""
        )
        val out = normalizeRemoteEnvelopeReasoning(env) { pid, mid ->
            if (pid == "magpie" && mid == "group/coding") magpieLevels else null
        }
        val payload = out["payload"]!!.jsonObject
        assertEquals("hi", payload["text"]!!.jsonPrimitive.content)
        assertEquals("build", payload["mode"]!!.jsonPrimitive.content)
        assertEquals(
            "ultra",
            payload["modelSelection"]!!.jsonObject["options"]!!.jsonObject["reasoningLevel"]!!.jsonPrimitive.content,
        )
        // 原信封不原地修改
        assertEquals(
            "enabled",
            env["payload"]!!.jsonObject["modelSelection"]!!.jsonObject["options"]!!.jsonObject["reasoningLevel"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun `valid level preserved and unknown model untouched`() {
        val valid = envelope(
            """{"text":"hi","modelSelection":{"providerId":"magpie","modelId":"group/coding","options":{"reasoningLevel":"medium"}}}"""
        )
        assertSame(valid, normalizeRemoteEnvelopeReasoning(valid) { _, _ -> magpieLevels })

        val unknown = envelope(
            """{"text":"hi","modelSelection":{"providerId":"p","modelId":"m","options":{"reasoningLevel":"enabled"}}}"""
        )
        assertSame(unknown, normalizeRemoteEnvelopeReasoning(unknown) { _, _ -> null })
    }

    @Test
    fun `createSession firstInput selection normalized`() {
        val env = envelope(
            """{"workspaceId":"ws","firstInput":{"text":"hi","mode":"build","planEnabled":false,"modelSelection":{"providerId":"magpie","modelId":"group/coding","options":{"reasoningLevel":"enabled"}}}}"""
        )
        val out = normalizeRemoteEnvelopeReasoning(env) { _, _ -> magpieLevels }
        val sel = out["payload"]!!.jsonObject["firstInput"]!!.jsonObject["modelSelection"]!!.jsonObject
        assertEquals("ultra", sel["options"]!!.jsonObject["reasoningLevel"]!!.jsonPrimitive.content)
    }

    @Test
    fun `draft config keeps thought in sync with normalized selection`() {
        val env = envelope(
            """{"workspaceId":"ws","config":{"mode":"build","planEnabled":false,"provider":"magpie","model":"group/coding","thought":"enabled","modelSelection":{"providerId":"magpie","modelId":"group/coding","options":{"reasoningLevel":"enabled"}}}}"""
        )
        val out = normalizeRemoteEnvelopeReasoning(env) { _, _ -> magpieLevels }
        val cfg = out["payload"]!!.jsonObject["config"]!!.jsonObject
        assertEquals("ultra", cfg["thought"]!!.jsonPrimitive.content)
        assertEquals(
            "ultra",
            cfg["modelSelection"]!!.jsonObject["options"]!!.jsonObject["reasoningLevel"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun `switchModelConfig thought normalized`() {
        val env = envelope("""{"provider":"magpie","model":"group/coding","thought":"enabled"}""")
        val out = normalizeRemoteEnvelopeReasoning(env) { _, _ -> magpieLevels }
        assertEquals("ultra", out["payload"]!!.jsonObject["thought"]!!.jsonPrimitive.content)
    }

    @Test
    fun `missing options gets effective default`() {
        val env = envelope("""{"modelSelection":{"providerId":"magpie","modelId":"group/coding"}}""")
        val out = normalizeRemoteEnvelopeReasoning(env) { _, _ -> magpieLevels }
        val level = out["payload"]!!.jsonObject["modelSelection"]!!.jsonObject["options"]!!.jsonObject["reasoningLevel"]!!
            .jsonPrimitive.content
        assertEquals("ultra", level)
    }

    @Test
    fun `system info platform and arch naming`() {
        assertEquals("win32", remoteOsPlatformName("Windows 11"))
        assertEquals("darwin", remoteOsPlatformName("Mac OS X"))
        assertEquals("linux", remoteOsPlatformName("Linux"))
        assertEquals("x64", remoteOsArchName("amd64"))
        assertEquals("arm64", remoteOsArchName("aarch64"))
    }
}
