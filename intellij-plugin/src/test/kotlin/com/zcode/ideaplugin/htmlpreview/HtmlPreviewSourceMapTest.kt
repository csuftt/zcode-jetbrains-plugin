package com.zcode.ideaplugin.htmlpreview

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * HTML 源码投影匹配测试：可见文字映射源码偏移、实体/块级空白归一、上下文消歧、
 * 超长选区 head/tail 分段，以及动态渲染文本无法映射时返回 null（调用方退化为文件引用）。
 */
class HtmlPreviewSourceMapTest {

    private val sample = """
        <!doctype html>
        <html>
        <head>
          <title>标题文字</title>
          <style>.a { color: red; }</style>
        </head>
        <body>
          <!-- 注释文字 -->
          <h1 id="title">容器化部署</h1>
          <p>第一段&nbsp;正文 &amp; 说明</p>
          <div>Alpha</div><div>Beta</div>
          <p>重复文本 前</p><p>重复文本 后</p>
          <script>var secret = "隐藏脚本";</script>
        </body>
        </html>
    """.trimIndent()

    private fun query(text: String, before: String = "", after: String = "") =
        HtmlPreviewSourceMap.SelectionQuery(text = text, before = before, after = after)

    @Test
    fun `普通文字选区映射到源码偏移区间`() {
        val range = HtmlPreviewSourceMap.findSelection(sample, query("容器化部署"))
        assertNotNull(range)
        assertEquals("容器化部署", sample.substring(range.startOffset, range.endOffset))
        // 大小写不敏感（浏览器选区与投影统一小写比较）
        val alpha = HtmlPreviewSourceMap.findSelection(sample, query("ALPHA"))
        assertNotNull(alpha)
        assertEquals("Alpha", sample.substring(alpha.startOffset, alpha.endOffset))
    }

    @Test
    fun `实体解码并保持跨实体区间连续`() {
        val rendered = "第一段 正文 & 说明"
        val range = HtmlPreviewSourceMap.findSelection(sample, query(rendered))
        assertNotNull(range)
        assertEquals("第一段&nbsp;正文 &amp; 说明", sample.substring(range.startOffset, range.endOffset))
    }

    @Test
    fun `块级标签空白归一化后可跨标签匹配`() {
        val range = HtmlPreviewSourceMap.findSelection(sample, query("Alpha Beta"))
        assertNotNull(range)
        val slice = sample.substring(range.startOffset, range.endOffset)
        assertTrue(slice.startsWith("Alpha"))
        assertTrue(slice.endsWith("Beta"))
        assertTrue(slice.contains("</div><div>"))
    }

    @Test
    fun `注释_头部_脚本与样式内容不参与映射`() {
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("标题文字")))
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("注释文字")))
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("隐藏脚本")))
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("color: red")))
    }

    @Test
    fun `重复文本按前后上下文消歧`() {
        val firstSource = sample.indexOf("重复文本 前")
        val secondSource = sample.indexOf("重复文本 后")
        val fromBefore = HtmlPreviewSourceMap.findSelection(
            sample,
            query("重复文本", before = "Beta 重复文本 前"),
        )
        assertNotNull(fromBefore)
        assertEquals(secondSource, fromBefore.startOffset, "应命中上下文在前的第二处")
        assertTrue(fromBefore.startOffset > firstSource)

        val fromAfter = HtmlPreviewSourceMap.findSelection(
            sample,
            query("重复文本", after = "后 隐藏"),
        )
        assertNotNull(fromAfter)
        assertEquals(secondSource, fromAfter.startOffset)
    }

    @Test
    fun `超长选区用 head 与 tail 分段映射起止`() {
        val segment = HtmlPreviewSourceMap.findSelection(
            sample,
            HtmlPreviewSourceMap.SelectionQuery(text = "", head = "容器化部署", tail = "Beta"),
        )
        assertNotNull(segment)
        val slice = sample.substring(segment.startOffset, segment.endOffset)
        assertTrue(slice.startsWith("容器化部署"))
        assertTrue(slice.endsWith("Beta"))
    }

    @Test
    fun `动态渲染文本无法在源码命中时返回 null`() {
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("浏览器动态生成的文字")))
        assertNull(HtmlPreviewSourceMap.findSelection("", query("任意文字")))
        assertNull(HtmlPreviewSourceMap.findSelection(sample, query("   ")))
    }
}