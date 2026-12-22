package com.zcode.ideaplugin.htmlpreview

/**
 * HTML 渲染选区 -> 源文件行号的近似映射（不依赖外部 HTML 解析器）。
 *
 * 思路：把 HTML 源码投影成「渲染后可见文字」并保留每个投影字符对应的源码偏移：
 * - 跳过标签/注释/`<head>`/`<script>`/`<style>`/`<template>` 等不可见内容；
 * - 解码常见 HTML 实体与数字实体；
 * - 块级标签边界折叠为单个空格，连续空白归一化，与浏览器选区 `toString()` 的空白形态对齐。
 *
 * 映射成功时返回选区首尾在源码中的字符偏移区间；动态渲染文本不在源码中、定位失败返回 null，
 * 由调用方退化为仅文件引用（绝不编造假行号）。
 */
internal object HtmlPreviewSourceMap {

    data class SelectionQuery(
        val text: String,
        val head: String = "",
        val tail: String = "",
        val before: String = "",
        val after: String = "",
    )

    /** 源码字符偏移区间，[endOffset] 为开区间末尾（最后一个选中字符之后）。 */
    data class SourceRange(val startOffset: Int, val endOffset: Int)

    private class Projection(
        val text: String,
        val starts: IntArray,
        val ends: IntArray,
    )

    private class Builder {
        val chars = StringBuilder()
        val starts = ArrayList<Int>()
        val ends = ArrayList<Int>()

        fun appendSpace(start: Int, end: Int) {
            if (chars.isNotEmpty() && chars[chars.length - 1] != ' ') {
                chars.append(' ')
                starts.add(start)
                ends.add(end)
            }
        }

        fun appendText(value: String, start: Int, end: Int) {
            for (ch in value) {
                if (ch.isWhitespace()) {
                    appendSpace(start, end)
                } else {
                    chars.append(ch.lowercaseChar())
                    starts.add(start)
                    ends.add(end)
                }
            }
        }

        fun build(): Projection {
            var from = 0
            var to = chars.length
            while (from < to && chars[from] == ' ') from++
            while (to > from && chars[to - 1] == ' ') to--
            return Projection(
                text = chars.substring(from, to),
                starts = starts.subList(from, to).toIntArray(),
                ends = ends.subList(from, to).toIntArray(),
            )
        }
    }

    private val BLOCK_TAGS = setOf(
        "address", "article", "aside", "blockquote", "body", "br", "caption", "colgroup", "dd",
        "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
        "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "html", "li", "main", "nav", "ol",
        "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
    )

    private val SKIP_CONTENT_TAGS = setOf("head", "script", "style", "title", "template", "noscript")

    private val NAMED_ENTITIES = mapOf(
        "amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ",
        "ensp" to " ", "emsp" to " ", "mdash" to "—", "ndash" to "–", "hellip" to "…",
        "middot" to "·", "copy" to "©", "reg" to "®", "times" to "×", "rarr" to "→",
        "larr" to "←", "uarr" to "↑", "darr" to "↓", "laquo" to "«", "raquo" to "»",
        "bull" to "•", "check" to "✓", "ldquo" to "“", "rdquo" to "”", "lsquo" to "‘", "rsquo" to "’",
    )

    fun findSelection(source: String, query: SelectionQuery): SourceRange? {
        val projection = project(source)
        if (projection.text.isEmpty()) return null

        val text = normalize(query.text)
        if (text.isNotEmpty()) {
            val start = findBestOccurrence(
                projection.text, text, normalize(query.before), normalize(query.after), 0,
            )
            if (start >= 0) return rangeOf(projection, start, start + text.length)
            // 超大选区被 JS 截为 head/tail 时走下方分段匹配；普通选区不命中则继续尝试前后分片
        }

        var head = normalize(query.head)
        var tail = normalize(query.tail)
        if (head.isEmpty() && tail.isEmpty() && text.length > 80) {
            head = text.take(80)
            tail = text.takeLast(80)
        }
        if (head.isNotEmpty() || tail.isNotEmpty()) {
            val hi = if (head.isNotEmpty()) {
                findBestOccurrence(projection.text, head, normalize(query.before), "", 0)
            } else -1
            val tailFrom = if (hi >= 0) hi + head.length.coerceAtLeast(1) else 0
            val ti = if (tail.isNotEmpty()) {
                findBestOccurrence(projection.text, tail, "", normalize(query.after), tailFrom)
                    .let { if (it < 0 && tailFrom > 0) findBestOccurrence(projection.text, tail, "", normalize(query.after), 0) else it }
            } else -1
            if (hi >= 0 && ti >= 0 && ti + tail.length >= hi) {
                return rangeOf(projection, hi, ti + tail.length)
            }
            if (hi >= 0) return rangeOf(projection, hi, hi + head.length)
            if (ti >= 0) return rangeOf(projection, ti, ti + tail.length)
        }
        return null
    }

    private fun rangeOf(projection: Projection, startIndex: Int, endExclusive: Int): SourceRange {
        val safeStart = startIndex.coerceIn(0, projection.text.length - 1)
        val safeEnd = endExclusive.coerceIn(safeStart + 1, projection.text.length)
        return SourceRange(
            startOffset = projection.starts[safeStart],
            endOffset = projection.ends[safeEnd - 1],
        )
    }

    private fun normalize(value: String): String {
        val sb = StringBuilder(value.length)
        var pendingSpace = false
        for (raw in value) {
            if (raw.isWhitespace()) {
                if (sb.isNotEmpty()) pendingSpace = true
            } else {
                if (pendingSpace) {
                    sb.append(' ')
                    pendingSpace = false
                }
                sb.append(raw.lowercaseChar())
            }
        }
        return sb.toString()
    }

    private fun findBestOccurrence(
        haystack: String,
        needle: String,
        before: String,
        after: String,
        fromIndex: Int,
    ): Int {
        if (needle.isEmpty() || fromIndex >= haystack.length) return -1
        val prefix = before.takeLast(48)
        val suffix = after.take(48)
        var best = -1
        var bestScore = -1
        var pos = maxOf(0, fromIndex)
        while (pos <= haystack.length - needle.length) {
            val idx = haystack.indexOf(needle, pos)
            if (idx < 0) break
            var score = 0
            if (prefix.isNotEmpty()) {
                // 块级标签在投影里产生分隔空格，前后上下文在 DOM 侧被 trim 过，比较时跨过边界空格
                val boundary = if (idx > 0 && haystack[idx - 1] == ' ') idx - 1 else idx
                val upto = minOf(prefix.length, boundary)
                var k = 0
                while (k < upto && prefix[prefix.length - 1 - k] == haystack[boundary - 1 - k]) k++
                score += k * 2
            }
            if (suffix.isNotEmpty()) {
                var start = idx + needle.length
                if (start < haystack.length && haystack[start] == ' ') start++
                val max = minOf(suffix.length, haystack.length - start)
                var k = 0
                while (k < max && suffix[k] == haystack[start + k]) k++
                score += k * 2
            }
            if (score > bestScore) {
                bestScore = score
                best = idx
            }
            pos = idx + 1
        }
        return best
    }

    private fun project(source: String): Projection {
        val builder = Builder()
        val n = source.length
        var i = 0
        while (i < n) {
            if (source.startsWith("<!--", i)) {
                val close = source.indexOf("-->", i + 4)
                i = if (close < 0) n else close + 3
                continue
            }
            val ch = source[i]
            if (ch == '<') {
                if (i + 1 < n && (source[i + 1] == '!' || source[i + 1] == '?')) {
                    i = findTagEnd(source, i + 1)
                    continue
                }
                val tagStart = i
                var j = i + 1
                var closing = false
                if (j < n && source[j] == '/') {
                    closing = true
                    j++
                }
                val nameStart = j
                while (j < n && (source[j].isLetterOrDigit() || source[j] == '-' || source[j] == '_' || source[j] == ':')) j++
                val tagName = source.substring(nameStart, j).lowercase()
                if (tagName.isEmpty()) {
                    builder.appendText(ch.toString(), i, i + 1)
                    i++
                    continue
                }
                val tagEnd = findTagEnd(source, j)
                val selfClosing = source.substring(j, maxOf(j, tagEnd - 1)).trimEnd().endsWith("/")
                i = tagEnd
                if (!closing && !selfClosing && SKIP_CONTENT_TAGS.contains(tagName)) {
                    val closeStart = findClosingTagStart(source, i, tagName)
                    if (closeStart >= 0) {
                        i = findTagEnd(source, closeStart + 2 + tagName.length)
                    } else {
                        i = n
                    }
                    continue
                }
                if (BLOCK_TAGS.contains(tagName)) builder.appendSpace(tagStart, tagEnd)
                continue
            }
            if (ch == '&') {
                val decoded = decodeEntity(source, i)
                if (decoded != null) {
                    builder.appendText(decoded.first, i, decoded.second)
                    i = decoded.second
                    continue
                }
            }
            builder.appendText(ch.toString(), i, i + 1)
            i++
        }
        return builder.build()
    }

    private fun findTagEnd(source: String, from: Int): Int {
        var i = from
        var quote = 0.toChar()
        while (i < source.length) {
            val c = source[i]
            if (quote != 0.toChar()) {
                if (c == quote) quote = 0.toChar()
            } else if (c == '"' || c == '\'') {
                quote = c
            } else if (c == '>') {
                return i + 1
            }
            i++
        }
        return source.length
    }

    private fun findClosingTagStart(source: String, from: Int, tagName: String): Int {
        var i = from
        while (i < source.length) {
            val lt = source.indexOf('<', i)
            if (lt < 0) return -1
            val nameStart = lt + 2
            val nameEnd = nameStart + tagName.length
            if (lt + 1 < source.length && source[lt + 1] == '/' &&
                nameEnd <= source.length && source.regionMatches(nameStart, tagName, 0, tagName.length, ignoreCase = true) &&
                (nameEnd == source.length || source[nameEnd].isWhitespace() || source[nameEnd] == '>')
            ) {
                return lt
            }
            i = lt + 1
        }
        return -1
    }

    private fun decodeEntity(source: String, ampersandIndex: Int): Pair<String, Int>? {
        val semi = source.indexOf(';', ampersandIndex + 1)
        if (semi < 0 || semi - ampersandIndex > 12) return null
        val body = source.substring(ampersandIndex + 1, semi)
        if (body.isEmpty()) return null
        if (body[0] == '#') {
            val hex = body.length > 2 && (body[1] == 'x' || body[1] == 'X')
            val code = if (hex) body.substring(2).toIntOrNull(16) else body.substring(1).toIntOrNull()
            if (code == null || code <= 0 || code > 0x10FFFF) return null
            return String(Character.toChars(code)) to (semi + 1)
        }
        val value = NAMED_ENTITIES[body.lowercase()] ?: return null
        return value to (semi + 1)
    }
}