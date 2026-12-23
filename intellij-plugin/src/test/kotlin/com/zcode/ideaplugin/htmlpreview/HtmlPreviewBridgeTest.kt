package com.zcode.ideaplugin.htmlpreview

import com.zcode.ideaplugin.ZCodeBundle
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * HTML 预览 JS 桥协议测试：注入转义、体积保护、搜索状态与划选引用解析。
 */
class HtmlPreviewBridgeTest {

    @Test
    fun `jsString 转义引号换行控制字符与 HTML 敏感字符`() {
        val raw = "a'b\"c\\d\ne\r\t\u0001<tag>\u2028\u2029"
        val escaped = HtmlPreviewBridge.jsString(raw)
        assertTrue(escaped.startsWith("'") && escaped.endsWith("'"), "应是 JS 单引号字面量")
        assertTrue(escaped.contains("\\'"), "单引号需转义")
        assertTrue(escaped.contains("\\\\"), "反斜杠需转义")
        assertTrue(escaped.contains("\\n") && escaped.contains("\\r") && escaped.contains("\\t"))
        assertTrue(escaped.contains("\\u0001"))
        assertTrue(escaped.contains("\\u003c") && escaped.contains("\\u003e"), "< > 需转义防提前闭合")
        assertTrue(escaped.contains("\\u2028") && escaped.contains("\\u2029"))
        assertFalse(escaped.contains('\n'))
        assertEquals("'plain'", HtmlPreviewBridge.jsString("plain"))
    }

    @Test
    fun `parseObject 拒绝超长与非法 JSON`() {
        assertNull(HtmlPreviewBridge.parseObject(null))
        assertNull(HtmlPreviewBridge.parseObject(""))
        assertNull(HtmlPreviewBridge.parseObject("{broken"))
        assertNull(HtmlPreviewBridge.parseObject("[1,2,3]"))
        assertNull(HtmlPreviewBridge.parseObject("{\"a\":1} " + "x".repeat(HtmlPreviewBridge.MAX_MESSAGE_CHARS)))
        assertNotNull(HtmlPreviewBridge.parseObject("{\"type\":\"state\"}"))
    }

    @Test
    fun `parseState 解析并夹取索引`() {
        val msg = buildJsonObject {
            put("type", "state")
            put("matches", 5)
            put("index", 99)
            put("error", "")
            put("truncated", true)
        }
        val state = HtmlPreviewBridge.parseState(msg)
        assertNotNull(state)
        assertEquals(5, state.matches)
        assertEquals(4, state.index)
        assertTrue(state.truncated)

        val zero = HtmlPreviewBridge.parseState(buildJsonObject {
            put("type", "state")
            put("matches", 0)
            put("index", 3)
        })
        assertNotNull(zero)
        assertEquals(-1, zero.index)
        assertFalse(zero.truncated)

        assertNull(HtmlPreviewBridge.parseState(buildJsonObject { put("type", "selectionReference") }))
    }

    @Test
    fun `parseSelectionReference 解析选区并截断超长字段`() {
        val msg = buildJsonObject {
            put("type", "selectionReference")
            put("text", "t".repeat(HtmlPreviewBridge.MAX_SELECTION_TEXT_CHARS + 100))
            put("head", "h".repeat(HtmlPreviewBridge.MAX_SELECTION_EDGE_CHARS + 100))
            put("tail", "a".repeat(HtmlPreviewBridge.MAX_SELECTION_EDGE_CHARS + 100))
            put("before", "b".repeat(HtmlPreviewBridge.MAX_CONTEXT_CHARS + 100))
            put("after", "f".repeat(HtmlPreviewBridge.MAX_CONTEXT_CHARS + 100))
        }
        val selection = HtmlPreviewBridge.parseSelectionReference(msg)
        assertNotNull(selection)
        assertEquals(HtmlPreviewBridge.MAX_SELECTION_TEXT_CHARS, selection.text.length)
        assertEquals(HtmlPreviewBridge.MAX_SELECTION_EDGE_CHARS, selection.head.length)
        assertEquals(HtmlPreviewBridge.MAX_SELECTION_EDGE_CHARS, selection.tail.length)
        assertEquals(HtmlPreviewBridge.MAX_CONTEXT_CHARS, selection.before.length)
        assertEquals(HtmlPreviewBridge.MAX_CONTEXT_CHARS, selection.after.length)
    }

    @Test
    fun `parseSelectionReference 拒绝空选区与非选区消息`() {
        assertNull(HtmlPreviewBridge.parseSelectionReference(buildJsonObject {
            put("type", "selectionReference")
            put("text", "   ")
            put("before", "上下文")
        }))
        assertNull(HtmlPreviewBridge.parseSelectionReference(buildJsonObject {
            put("type", "state")
            put("text", "内容")
            put("head", "内容")
            put("tail", "内容")
        }))
        // 超大选区只回传 head/tail 也合法
        val headTailOnly = HtmlPreviewBridge.parseSelectionReference(buildJsonObject {
            put("type", "selectionReference")
            put("text", "")
            put("head", "开头")
            put("tail", "结尾")
        })
        assertNotNull(headTailOnly)
        assertEquals("开头", headTailOnly.head)
        assertEquals("结尾", headTailOnly.tail)
    }

    @Test
    fun `statusText 错误与匹配计数文案`() {
        val active = HtmlPreviewBridge.State(
            matches = 3, index = 1, errorCode = "", errorDetail = "", truncated = false,
        )
        assertEquals(ZCodeBundle.message("htmlPreview.search.count", 2, 3), HtmlPreviewBridge.statusText(active, true))
        assertEquals("", HtmlPreviewBridge.statusText(active, false))

        val truncated = active.copy(matches = 1000, index = 0, truncated = true)
        assertTrue(HtmlPreviewBridge.statusText(truncated, true).endsWith("+"))

        val noMatch = active.copy(matches = 0, index = -1)
        assertEquals(ZCodeBundle.message("htmlPreview.search.noMatches"), HtmlPreviewBridge.statusText(noMatch, true))

        val invalidCss = active.copy(
            matches = 0, index = -1, errorCode = "invalid-css", errorDetail = "bad selector",
        )
        val cssText = HtmlPreviewBridge.statusText(invalidCss, true)
        assertTrue(cssText.contains("bad selector"))
        assertTrue(cssText.contains(ZCodeBundle.message("htmlPreview.search.invalidCss", "bad selector")))
        // 搜索栏关闭/无活动查询时不展示陈旧错误
        assertEquals("", HtmlPreviewBridge.statusText(invalidCss, false))

        val invalidXpath = invalidCss.copy(errorCode = "invalid-xpath", errorDetail = "unclosed [")
        assertTrue(HtmlPreviewBridge.statusText(invalidXpath, true).contains("unclosed ["))
    }
}