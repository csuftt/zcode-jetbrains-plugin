package com.zcode.ideaplugin.htmlpreview

import com.intellij.openapi.fileTypes.PlainTextFileType
import com.intellij.testFramework.LightVirtualFile
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * HtmlPreviewSupport 纯函数测试：扩展名判定、只接受本地文件、file URI 语义比较。
 */
class HtmlPreviewSupportTest {

    @Test
    fun `html 扩展名大小写不敏感且拒绝其他后缀`() {
        assertTrue(HtmlPreviewSupport.isHtmlFileName("index.html"))
        assertTrue(HtmlPreviewSupport.isHtmlFileName("A.HTML"))
        assertTrue(HtmlPreviewSupport.isHtmlFileName("page.htm"))
        assertTrue(HtmlPreviewSupport.isHtmlFileName("x.HtM"))
        assertFalse(HtmlPreviewSupport.isHtmlFileName("page.xhtml"))
        assertFalse(HtmlPreviewSupport.isHtmlFileName("index.html.bak"))
        assertFalse(HtmlPreviewSupport.isHtmlFileName("html"))
        assertFalse(HtmlPreviewSupport.isHtmlFileName("page."))
        assertFalse(HtmlPreviewSupport.isHtmlFileName("index.js"))
    }

    @Test
    fun `非本地虚拟文件不被接管`() {
        val light = LightVirtualFile("fake.html", PlainTextFileType.INSTANCE, "<html></html>")
        assertFalse(HtmlPreviewSupport.isPreviewableLocalHtml(light))
    }

    @Test
    fun `file URI 允许 query 与 fragment 但必须同一路径`() {
        val dir = Files.createTempDirectory("zcp-html-test")
        try {
            val file = dir.resolve("a b.html")
            Files.writeString(file, "<html></html>")
            val uri = file.toUri().toASCIIString()
            assertTrue(uri.startsWith("file:///"), "Path.toUri 应产出规范 file:/// 形态: $uri")

            assertTrue(HtmlPreviewSupport.sameLocalFileUrl(uri, uri))
            assertTrue(HtmlPreviewSupport.sameLocalFileUrl(uri, "$uri#section"))
            assertTrue(HtmlPreviewSupport.sameLocalFileUrl("$uri?x=1", "$uri#top"))

            val other = dir.resolve("other.html").toUri().toASCIIString()
            assertFalse(HtmlPreviewSupport.sameLocalFileUrl(uri, other))
            assertFalse(HtmlPreviewSupport.sameLocalFileUrl(uri, "https://example.com/a%20b.html"))
            assertFalse(HtmlPreviewSupport.sameLocalFileUrl(uri, "about:blank"))
            assertFalse(HtmlPreviewSupport.sameLocalFileUrl(null, uri))
            assertFalse(HtmlPreviewSupport.sameLocalFileUrl(uri, null))
        } finally {
            Files.deleteIfExists(dir.resolve("a b.html"))
            Files.deleteIfExists(dir)
        }
    }

    @Test
    fun `java file 单斜杠 URI 与 Chromium 规范 URI 等价`() {
        val dir = Files.createTempDirectory("zcp-html-test2")
        try {
            val file = dir.resolve("页面 1.html")
            Files.writeString(file, "<html></html>")
            val canonical = file.toUri().toASCIIString()
            // Java File.toURI() / VFS 常见单斜杠形态：file:/C:/...
            val singleSlash = canonical.replaceFirst("file:///", "file:/")
            assertTrue(
                HtmlPreviewSupport.sameLocalFileUrl(canonical, singleSlash),
                "应忽略 file:/ 与 file:/// 前缀差异: $canonical vs $singleSlash",
            )
            val decodedPath = HtmlPreviewSupport.normalizedLocalPath(canonical)
            assertNotNull(decodedPath)
            assertEquals("页面 1.html", decodedPath.fileName.toString())
        } finally {
            Files.deleteIfExists(dir.resolve("页面 1.html"))
            Files.deleteIfExists(dir)
        }
    }

    @Test
    fun `normalizedLocalPath 拒绝非 file URL`() {
        assertEquals(null, HtmlPreviewSupport.normalizedLocalPath("https://example.com/index.html"))
        assertEquals(null, HtmlPreviewSupport.normalizedLocalPath("about:blank"))
        assertEquals(null, HtmlPreviewSupport.normalizedLocalPath("not a url"))
    }
}