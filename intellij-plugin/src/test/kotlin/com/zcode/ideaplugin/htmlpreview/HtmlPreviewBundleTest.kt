package com.zcode.ideaplugin.htmlpreview

import java.io.File
import java.nio.charset.StandardCharsets
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * HTML 预览五语言文案与 JS 资源完整性测试：新增 key 必须五语齐全且非空。
 */
class HtmlPreviewBundleTest {

    private val expectedKeys = setOf(
        "htmlPreview.editor.name",
        "htmlPreview.toolbar.search",
        "htmlPreview.toolbar.refresh",
        "htmlPreview.toolbar.prev",
        "htmlPreview.toolbar.next",
        "htmlPreview.toolbar.close",
        "htmlPreview.contextMenu.sendToZcGui",
        "htmlPreview.contextMenu.adjustFontSize",
        "htmlPreview.contextMenu.find",
        "htmlPreview.fontSize.title",
        "htmlPreview.fontSize.prompt",
        "htmlPreview.fontSize.invalid",
        "htmlPreview.mode.text",
        "htmlPreview.mode.css",
        "htmlPreview.mode.xpath",
        "htmlPreview.search.noMatches",
        "htmlPreview.search.count",
        "htmlPreview.search.invalidCss",
        "htmlPreview.search.invalidXpath",
        "htmlPreview.search.error",
        "htmlPreview.search.unknownError",
        "htmlPreview.notify.navigateAwayTitle",
        "htmlPreview.notify.navigateAwayBody",
    )

    private fun messagesDir(): File {
        val candidates = listOf(
            File("src/main/resources/messages"),
            File("intellij-plugin/src/main/resources/messages"),
            File("build/resources/main/messages"),
        )
        return candidates.firstOrNull { it.isDirectory }
            ?: error("messages directory not found: ${candidates.joinToString()}")
    }

    private fun parseProperties(file: File): Map<String, String> {
        val map = LinkedHashMap<String, String>()
        file.readLines(StandardCharsets.UTF_8).forEach { line ->
            val trimmed = line.trim()
            if (trimmed.isEmpty() || trimmed.startsWith("#")) return@forEach
            val idx = trimmed.indexOf('=')
            if (idx > 0) {
                map[trimmed.substring(0, idx).trim()] = trimmed.substring(idx + 1).trim()
            }
        }
        return map
    }

    @Test
    fun `五种语言包含全部 htmlPreview key 且与默认语言一致`() {
        val dir = messagesDir()
        val files = listOf(
            "ZCodeBundle.properties",
            "ZCodeBundle_en.properties",
            "ZCodeBundle_ja.properties",
            "ZCodeBundle_ko.properties",
            "ZCodeBundle_zh_TW.properties",
        )
        val base = parseProperties(File(dir, files.first()))
        val baseKeys = base.keys.filter { it.startsWith("htmlPreview.") }.toSet()
        assertEquals(expectedKeys, baseKeys, "默认 bundle 的 htmlPreview key 集合应与测试清单一致")

        for (name in files) {
            val props = parseProperties(File(dir, name))
            val keys = props.keys.filter { it.startsWith("htmlPreview.") }.toSet()
            assertEquals(expectedKeys, keys, "$name 缺少或多出 htmlPreview key")
            for (key in expectedKeys) {
                assertTrue(
                    props[key].notNullOrBlank(),
                    "$name 中 $key 不能为空",
                )
            }
        }
    }

    private fun String?.notNullOrBlank(): Boolean = !this.isNullOrBlank()

    @Test
    fun `DOM 脚本资源随 classpath 打包且含必备 API`() {
        val resource = javaClass.getResourceAsStream("/htmlpreview/zcode-html-preview.js")
        if (resource == null) {
            // 未 processResources 时回退源码路径，避免仅跑 compileTestKotlin 阶段误报
            val src = listOf(
                File("src/main/resources/htmlpreview/zcode-html-preview.js"),
                File("intellij-plugin/src/main/resources/htmlpreview/zcode-html-preview.js"),
            ).firstOrNull { it.isFile } ?: error("zcode-html-preview.js not found")
            val text = src.readText(Charsets.UTF_8)
            assertScriptContainsApi(text)
            return
        }
        val text = resource.bufferedReader(Charsets.UTF_8).use { it.readText() }
        assertScriptContainsApi(text)
        assertTrue(!text.contains("activeCount"), "页面脚本不应触碰 CDP/宿主计数")
    }

    @Test
    fun `图标染色使用跨版本稳定的 JVM 方法签名`() {
        // 233 编译时省略 keepGray 会生成 colorize$default，262 增加默认参数后旧签名已消失。
        // 检查实际编译字节码，避免单纯运行 233 单测掩盖新平台的 NoSuchMethodError。
        val bytecode = requireNotNull(javaClass.getResourceAsStream("PreviewIconButton.class"))
            .use { it.readBytes().toString(Charsets.ISO_8859_1) }
        assertTrue(!bytecode.contains("colorize\$default"), "图标染色不得调用平台 Kotlin 默认参数桥")
        assertTrue(bytecode.contains("(Ljavax/swing/Icon;Ljava/awt/Color;Z)Ljavax/swing/Icon;"))
    }

    @Test
    fun `HTML 预览刷新图标规格与菜单标识资源可打包`() {
        val iconTexts = listOf("/icons/html-preview-refresh.svg", "/icons/zcgui.svg")
            .associateWith { path ->
                val stream = javaClass.getResourceAsStream(path)
                if (stream != null) {
                    stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                } else {
                    val fileName = path.substringAfterLast('/')
                    val src = listOf(
                        File("src/main/resources/icons/$fileName"),
                        File("intellij-plugin/src/main/resources/icons/$fileName"),
                    ).firstOrNull { it.isFile } ?: error("icon not found: $path")
                    src.readText(Charsets.UTF_8)
                }
            }
        val refresh = iconTexts.getValue("/icons/html-preview-refresh.svg")
        assertTrue(refresh.contains("viewBox=\"0 0 16 16\""))
        assertTrue(refresh.contains("width=\"16\" height=\"16\""))
        assertTrue(refresh.contains("stroke-width=\"1.3\""))
        assertTrue(iconTexts.getValue("/icons/zcgui.svg").isNotBlank())
    }

    private fun assertScriptContainsApi(text: String) {
        for (marker in listOf(
            "__ZCODE_HTML_PREVIEW__",
            "setSearch",
            "selectionReference",
            "adjustFontSize",
            "sendState",
            "setSearchBarOpen",
            "openSearch",
            "hideContextMenu",
            "MutationObserver",
            "data-zcp-overlay",
            "data-zcp-context-menu",
            "data-zcp-menu-item",
            "data-zcp-menu-separator",
            "data-zcp-menu-shortcut",
            "data-zcp-menu-icon",
            "__ZCP_MENU_ICON__",
            "__ZCP_MENU_FONT_LABEL__",
            "__ZCP_MENU_FIND_LABEL__",
            "__ZCP_SEARCH_SHORTCUT__",
            "zcp-search-all",
            "::highlight",
        )) {
            assertTrue(text.contains(marker), "脚本缺少 API/标记: $marker")
        }
        for (removed in listOf("startPick", "exitPick", "menuCandidate")) {
            assertTrue(!text.contains(removed), "脚本不应残留旧拾取/元素发送标记: $removed")
        }
    }
}