package com.zcode.ideaplugin.ui

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 内嵌浏览器 popup 接管策略：页内 target=_blank / window.open 由 CefLifeSpanHandler
 * 收进面板新标签页；空目标与非 http(s) 保持 JCEF 原生弹窗。
 */
class ZCodeBrowserPopupAdoptTest {

    @Test
    fun `http与https目标收进面板新标签页`() {
        assertTrue(ZCodeBrowserPanel.shouldAdoptPopupUrl("https://example.com/a"))
        assertTrue(ZCodeBrowserPanel.shouldAdoptPopupUrl("http://10.0.0.1:8080/login?x=1"))
        assertTrue(ZCodeBrowserPanel.shouldAdoptPopupUrl("  https://example.com/path  "))
        assertTrue(ZCodeBrowserPanel.shouldAdoptPopupUrl("HTTPS://EXAMPLE.COM"))
    }

    @Test
    fun `空目标与其它scheme保留原生弹窗`() {
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl(null))
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl(""))
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("   "))
        // window.open() 后 document.write 的写法：没有可导航 URL，取消弹窗会丢内容
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("about:blank"))
        // 非 http(s) 不接管，避免把 javascript:/file:/data: 当作页面加载
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("javascript:alert(1)"))
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("file:///C:/test.html"))
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("data:text/html,hi"))
        // 形似但不是 http(s)（前缀精确匹配）
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("httpfoo://example.com"))
        assertFalse(ZCodeBrowserPanel.shouldAdoptPopupUrl("ftp://example.com"))
    }
}