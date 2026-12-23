package com.zcode.ideaplugin.htmlpreview

import com.zcode.ideaplugin.ZCodeBundle
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * HTML 预览 JS 桥（JBCefJSQuery 回传 -> Kotlin）的协议解析与文案拼装。
 *
 * 页面 JS 回传的展示状态只包含搜索匹配信息；对话投递只接受右键菜单点击产生的
 * selectionReference（选中文字 + 少量前后上下文），由编辑器映射源码行号后投递。
 */
internal object HtmlPreviewBridge {

    /** 单条桥消息上限（字符数）：页面回传选区等有界数据，拒绝异常大包 */
    const val MAX_MESSAGE_CHARS = 192 * 1024

    const val MAX_SELECTION_TEXT_CHARS = 12000
    const val MAX_SELECTION_EDGE_CHARS = 4000
    const val MAX_CONTEXT_CHARS = 240

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    private val HTML_ESCAPES = mapOf(
        '\\' to "\\\\",
        '\'' to "\\'",
        '"' to "\\\"",
        '\n' to "\\n",
        '\r' to "\\r",
        '\t' to "\\t",
        '\b' to "\\b",
        '\u000C' to "\\f",
        '<' to "\\u003c",
        '>' to "\\u003e",
        '\u2028' to "\\u2028",
        '\u2029' to "\\u2029",
    )

    /**
     * JS 单引号字符串字面量（含首尾单引号）。
     * 转义引号、反斜杠、换行/制表等控制字符，以及 `<`/`>`（防止嵌入 HTML 时提前闭合 script）；
     * U+2028/U+2029 在旧 JS 引擎里是行终止符，一并转义。
     */
    fun jsString(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('\'')
        for (ch in value) {
            val mapped = HTML_ESCAPES[ch]
            if (mapped != null) {
                sb.append(mapped)
            } else if (ch.code < 0x20 || ch.code == 0x7F) {
                sb.append("\\u")
                sb.append(ch.code.toString(16).padStart(4, '0'))
            } else {
                sb.append(ch)
            }
        }
        sb.append('\'')
        return sb.toString()
    }

    /** 解析并做体积保护；非法 JSON/非对象一律返回 null */
    fun parseObject(raw: String?): JsonObject? {
        if (raw == null || raw.length > MAX_MESSAGE_CHARS) return null
        return runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()
    }

    fun stringField(obj: JsonObject, key: String): String? =
        (obj[key] as? JsonPrimitive)?.contentOrNull

    fun intField(obj: JsonObject, key: String): Int? =
        (obj[key] as? JsonPrimitive)?.intOrNull

    fun boolField(obj: JsonObject, key: String): Boolean? =
        (obj[key] as? JsonPrimitive)?.booleanOrNull

    /** 页面状态：搜索匹配数/当前索引/错误/是否截断 */
    data class State(
        val matches: Int,
        val index: Int,
        val errorCode: String,
        val errorDetail: String,
        val truncated: Boolean = false,
    )

    fun parseState(msg: JsonObject): State? {
        if (stringField(msg, "type") != "state") return null
        val matches = (intField(msg, "matches") ?: 0).coerceAtLeast(0).coerceAtMost(1_000_000)
        val index = intField(msg, "index") ?: -1
        return State(
            matches = matches,
            index = if (matches > 0) index.coerceIn(0, matches - 1) else -1,
            errorCode = (stringField(msg, "error") ?: "").take(80),
            errorDetail = (stringField(msg, "errorDetail") ?: "").take(200),
            truncated = boolField(msg, "truncated") ?: false,
        )
    }

    /** 解析右键菜单「发送选中内容到 ZC GUI」回传（type=selectionReference），字段按上限截断。 */
    fun parseSelectionReference(msg: JsonObject): HtmlPreviewSourceMap.SelectionQuery? {
        if (stringField(msg, "type") != "selectionReference") return null
        val text = (stringField(msg, "text") ?: "").take(MAX_SELECTION_TEXT_CHARS)
        val head = (stringField(msg, "head") ?: "").take(MAX_SELECTION_EDGE_CHARS)
        val tail = (stringField(msg, "tail") ?: "").take(MAX_SELECTION_EDGE_CHARS)
        if (text.isBlank() && head.isBlank() && tail.isBlank()) return null
        return HtmlPreviewSourceMap.SelectionQuery(
            text = text,
            head = head,
            tail = tail,
            before = (stringField(msg, "before") ?: "").take(MAX_CONTEXT_CHARS),
            after = (stringField(msg, "after") ?: "").take(MAX_CONTEXT_CHARS),
        )
    }

    /** 匹配计数/错误提示文案（UI 展示用）*/
    fun statusText(state: State, queryActive: Boolean): String {
        if (!queryActive) return ""
        if (state.errorCode.isNotEmpty()) {
            return when (state.errorCode) {
                "invalid-css" -> ZCodeBundle.message(
                    "htmlPreview.search.invalidCss",
                    state.errorDetail.ifBlank { ZCodeBundle.message("htmlPreview.search.unknownError") },
                )
                "invalid-xpath" -> ZCodeBundle.message(
                    "htmlPreview.search.invalidXpath",
                    state.errorDetail.ifBlank { ZCodeBundle.message("htmlPreview.search.unknownError") },
                )
                else -> ZCodeBundle.message(
                    "htmlPreview.search.error",
                    state.errorDetail.ifBlank { state.errorCode },
                )
            }
        }
        if (!queryActive) return ""
        if (state.matches <= 0) return ZCodeBundle.message("htmlPreview.search.noMatches")
        val text = ZCodeBundle.message("htmlPreview.search.count", state.index + 1, state.matches)
        // 匹配数触顶截断时显式加 "+"，避免用户误以为只有 1000 个匹配
        return if (state.truncated) "$text+" else text
    }
}