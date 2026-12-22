package com.zcode.ideaplugin.htmlpreview

import java.util.concurrent.atomic.AtomicInteger

/** HTML 预览与内嵌浏览器共享 JCEF 调试端口，存在预览时需按浏览器实例确认 CDP 目标。 */
internal object HtmlPreviewTargets {
    private val activeCount = AtomicInteger()

    fun opened() {
        activeCount.incrementAndGet()
    }

    fun closed() {
        activeCount.decrementAndGet()
    }

    fun hasActivePreviews(): Boolean = activeCount.get() > 0
}
