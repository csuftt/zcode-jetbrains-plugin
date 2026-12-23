package com.zcode.ideaplugin.protocol

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/**
 * modelSelection 档位解析（缺陷CX，issue#25）：send 恒带目录默认档 max 被服务端回合
 * 装配写回会话，冲掉用户设置的思考档。修复=带「最后已知会话档位」，跨模型窗口按目标
 * 模型值集裁决。spawn 路径不测：纯函数，无进程/目录依赖。
 */
class ThoughtLevelResolverTest {

    private val glm = listOf("disabled", "low", "high", "max")
    private val qwen = listOf("enabled", "off")

    @Test
    fun `会话档在值集内则原样使用`() {
        assertEquals("low", resolveSelectionReasoningLevel("low", glm, "max"))
        assertEquals("disabled", resolveSelectionReasoningLevel("disabled", glm, "max"))
        assertEquals("off", resolveSelectionReasoningLevel("off", qwen, "enabled"))
    }

    @Test
    fun `无会话档走目录默认档`() {
        assertEquals("max", resolveSelectionReasoningLevel(null, glm, "max"))
        assertEquals("enabled", resolveSelectionReasoningLevel(null, qwen, "enabled"))
        // 缓存 miss（进程重启后首条）= null 请求，行为与修复前一致
        assertNull(resolveSelectionReasoningLevel(null, glm, null))
    }

    @Test
    fun `跨模型非法档回退目录默认档`() {
        // 切模型落定窗口：缓存还是 GLM 的 max，目标模型 qwen 无 max → 回退默认（防服务端
        // 强校验回合失败）
        assertEquals("enabled", resolveSelectionReasoningLevel("max", qwen, "enabled"))
        assertEquals("enabled", resolveSelectionReasoningLevel("disabled", qwen, "enabled"))
    }

    @Test
    fun `值集缺失时请求档交服务端裁决`() {
        // 目录缺失（fail-soft null）：不武断回退，原样带出由服务端裁决
        assertEquals("low", resolveSelectionReasoningLevel("low", null, null))
        assertNull(resolveSelectionReasoningLevel(null, null, null))
    }

    @Test
    fun `空白串请求档视同无档`() {
        assertEquals("max", resolveSelectionReasoningLevel("", glm, "max"))
        assertEquals("max", resolveSelectionReasoningLevel("   ", glm, "max"))
    }

    @Test
    fun `精确匹配不做大小写归一`() {
        // 档位值全小写同源（服务端 settings 原样值）；大写变体不在值集 → 回退默认档，
        // 不放行大小写改写（服务端强校验按原串匹配，改写反而引入不确定性）
        assertEquals("max", resolveSelectionReasoningLevel("LOW", glm, "max"))
    }

    // ============ setModel 档位裁决（缺陷IY，2026-12-15） ============

    // 真机目录形态：.* 兜底规则值集 [disabled, enabled]；gpt-5.6 有专属规则；astra/smart-split 没有
    private val fallbackOnly = listOf("disabled", "enabled")
    private val lunaLevels = listOf("none", "low", "medium", "high", "xhigh", "max")

    @Test
    fun `setModel 会话档优先于目录默认档`() {
        // 缺陷IY 第一回归：astra 选 medium 后冷恢复 rebind，会话档缓存=medium
        assertEquals(
            "medium",
            resolveSetModelReasoningLevel(null, "medium", fallbackOnly, hasSpecificRule = false, catalogDefault = "enabled"),
        )
        // webview 随请求显式给定时优先于缓存
        assertEquals(
            "high",
            resolveSetModelReasoningLevel("high", "medium", fallbackOnly, hasSpecificRule = false, catalogDefault = "enabled"),
        )
    }

    @Test
    fun `setModel 仅兜底规则命中且无会话档不带虚构默认档`() {
        // 第二回归的直接教训：旧实现在此恒带 enabled → astra 被 not supported 拒；
        // 上一版在此省略 → smart-split 被 required 拒。正确做法=返回 null 交调用方走
        // 会话值集末位兜底（见 ZCodeProtocolClient.modelRefJson）
        assertNull(resolveSetModelReasoningLevel(null, null, fallbackOnly, hasSpecificRule = false, catalogDefault = "enabled"))
    }

    @Test
    fun `setModel 专属规则值集内用会话档跨模型非法档回退专属默认`() {
        // luna 有专属规则：会话档在值集内原样用
        assertEquals(
            "high",
            resolveSetModelReasoningLevel(null, "high", lunaLevels, hasSpecificRule = true, catalogDefault = "max"),
        )
        // 跨模型窗口：会话缓存还是 astra 的 persistent，luna 值集无 → 专属默认档
        assertEquals(
            "max",
            resolveSetModelReasoningLevel(null, "persistent", lunaLevels, hasSpecificRule = true, catalogDefault = "max"),
        )
        // 无会话档 → 专属默认档
        assertEquals(
            "max",
            resolveSetModelReasoningLevel(null, null, lunaLevels, hasSpecificRule = true, catalogDefault = "max"),
        )
    }

    @Test
    fun `setModel 目录缺失时会话档原样透传`() {
        // catalogValues=null（目录缺失 fail-soft）：会话档来自服务端，直接用
        assertEquals("medium", resolveSetModelReasoningLevel(null, "medium", null, hasSpecificRule = false, catalogDefault = null))
        // 全空：交调用方兜底
        assertNull(resolveSetModelReasoningLevel(null, null, null, hasSpecificRule = false, catalogDefault = null))
    }

    @Test
    fun `setModel 空白串视同无档`() {
        // 显式档与缓存档都是空白 → 视同无给定档，走无档分支（仅兜底规则 → null）
        assertNull(resolveSetModelReasoningLevel("  ", "", fallbackOnly, hasSpecificRule = false, catalogDefault = "enabled"))
        // 有专属规则时同理走专属默认档
        assertEquals("max", resolveSetModelReasoningLevel("", "", lunaLevels, hasSpecificRule = true, catalogDefault = "max"))
    }

    // ============ 轻任务轻量档选择（2026-12-18 标题生成失败） ============

    @Test
    fun `轻量档优先 disabled 再 low 否则首值`() {
        assertEquals("disabled", pickLightReasoningLevel(listOf("disabled", "low", "high")))
        assertEquals("low", pickLightReasoningLevel(listOf("low", "medium", "high", "max")))
        // 无 disabled/low 的模型（如只有 medium 起步的档位集）取首值，仍是合法档
        assertEquals("medium", pickLightReasoningLevel(listOf("medium", "high", "xhigh")))
    }

    @Test
    fun `轻量档值集未知返回 null 交目录默认档`() {
        assertNull(pickLightReasoningLevel(null))
        assertNull(pickLightReasoningLevel(emptyList()))
    }

    @Test
    fun `magpie 个人规则值集不再产出非法 disabled`() {
        // 旧实现只读内置目录 `.*` 兜底值集 [disabled,enabled] → 选 disabled，被服务端
        // normalizeModelSelection 剥离 options 后报 Reasoning level is required；
        // 个人规则值集 [low..ultra] 下应选 low
        val magpie = listOf("low", "medium", "high", "xhigh", "max", "ultra")
        assertEquals("low", pickLightReasoningLevel(magpie))
        // 且这个值经 modelSelection 裁决仍保留（专属值集内）
        assertEquals("low", resolveSelectionReasoningLevel("low", magpie, "max"))
    }
}
