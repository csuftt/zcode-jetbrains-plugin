package com.zcode.ideaplugin.htmlpreview

import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import java.net.URI
import java.nio.file.Path

/**
 * HTML 预览通用纯函数（无 JCEF / Swing 依赖，便于单元测试与类加载隔离）。
 */
internal object HtmlPreviewSupport {

    /** 只接受本地文件系统中的 .html / .htm（大小写不敏感）*/
    fun isHtmlFileName(name: String): Boolean {
        val dot = name.lastIndexOf('.')
        if (dot < 0 || dot == name.length - 1) return false
        val ext = name.substring(dot + 1).lowercase()
        return ext == "html" || ext == "htm"
    }

    /** Provider 判定：本地、有效、非目录、html/htm */
    fun isPreviewableLocalHtml(file: VirtualFile): Boolean {
        if (!file.isValid) return false
        if (file.isDirectory) return false
        if (!file.isInLocalFileSystem) return false
        return isHtmlFileName(file.name)
    }

    /**
     * 本地文件 URI：走 Path.toUri().toASCIIString() 产出 `file:///C:/...` 规范形态，
     * 正确处理 Windows 盘符、空格与中文路径（Chromium 会把 file:/ 正规化为 file:///）。
     */
    fun fileUri(file: VirtualFile): String =
        VfsUtilCore.virtualToIoFile(file).toPath().toUri().toASCIIString()

    /** 原文件系统路径（引用文本用）*/
    fun filePath(file: VirtualFile): String =
        VfsUtilCore.virtualToIoFile(file).absolutePath

    /**
     * 把 file URI 解析为规范化本地路径（忽略 query/fragment 与 percent 编码差异），
     * 非 file URI 或解析失败返回 null。
     */
    fun normalizedLocalPath(url: String): Path? {
        return runCatching {
            val uri = URI(url)
            if (!"file".equals(uri.scheme, true)) return@runCatching null
            val rawNoQuery = buildString {
                append("file:")
                if (uri.rawAuthority != null) {
                    append("//").append(uri.rawAuthority)
                }
                append(uri.rawPath ?: "")
            }
            Path.of(URI(rawNoQuery)).normalize()
        }.getOrNull()
    }

    /**
     * 判断两个 URL 是否指向同一个本地文件（允许 query/fragment 差异，如 #section）。
     * 用于「加入对话」时确认当前主框架仍是原本地文件、以及刷新时判定是否需要重载。
     */
    fun sameLocalFileUrl(a: String?, b: String?): Boolean {
        if (a == null || b == null) return false
        if (a == b) return true
        val pa = normalizedLocalPath(a)
        val pb = normalizedLocalPath(b)
        return pa != null && pb != null && pa == pb
    }
}