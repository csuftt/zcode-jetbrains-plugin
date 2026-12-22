package com.zcode.ideaplugin.htmlpreview

import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileEditor.FileEditor
import com.intellij.openapi.fileEditor.FileEditorPolicy
import com.intellij.openapi.fileEditor.FileEditorProvider
import com.intellij.openapi.fileEditor.FileEditorState
import com.intellij.openapi.fileEditor.TextEditor
import com.intellij.openapi.fileEditor.TextEditorWithPreview
import com.intellij.openapi.fileEditor.impl.text.TextEditorProvider
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VirtualFile
import org.jdom.Element
import com.zcode.ideaplugin.ZCodeBundle
import com.zcode.ideaplugin.ui.JcefGuard

/**
 * 本地 HTML/HTM 预览编辑器 Provider（233~263 通用 FileEditorProvider + TextEditorWithPreview）。
 *
 * - 只在全局开关打开且 JCEF 可用时接管本地 .html/.htm；关闭开关或无 JCEF 时返回 false，
 *   保留 IDE 源码入口（与原 HTML Render / Browser Preview 行为兼容）。
 * - accept 同时要求平台 TextEditorProvider 接受该文件（排除被当成 html 的二进制/超大文件）。
 * - 使用 TextEditorWithPreview 组合平台源码编辑器与自有 JCEF 预览，支持源码/分屏/预览三种布局，
 *   首次打开默认预览；HIDE_DEFAULT_EDITOR 避免再额外生成默认文本编辑器标签。
 * - 布局与源码编辑器状态（caret/滚动）经平台 MyFileEditorState 持久化并委托
 *   TextEditorProvider 读写，不吞源码 state。
 * - 类加载隔离：本类及方法签名不出现任何 JCEF 类型；只有通过 JcefGuard 后才在
 *   createEditor 内部实例化 HtmlPreviewFileEditor（JCEF 类型全部隔离在该类中）。
 * - 预览创建失败时可靠回退为平台源码编辑器，不让 HTML 文件打不开。
 */
class HtmlPreviewFileEditorProvider : FileEditorProvider, DumbAware {

    companion object {
        private val log = Logger.getInstance(HtmlPreviewFileEditorProvider::class.java)

        /** 独立 editorTypeId（知识库入口可按此选中预览编辑器）*/
        const val EDITOR_TYPE_ID = "zcode-html-preview"

        private const val STATE_LAYOUT_ATTR = "htmlPreviewLayout"
    }

    override fun accept(project: Project, file: VirtualFile): Boolean {
        if (!HtmlPreviewSupport.isPreviewableLocalHtml(file)) return false
        if (!HtmlPreviewFeature.isEnabled()) return false
        if (!JcefGuard.available()) return false
        // 纯扩展名误抢防护：平台文本编辑器接受（非二进制、非超大文件）才接管
        return runCatching { TextEditorProvider.getInstance().accept(project, file) }.getOrDefault(false)
    }

    override fun createEditor(project: Project, file: VirtualFile): FileEditor {
        val baseEditor: FileEditor = TextEditorProvider.getInstance().createEditor(project, file)
        val textEditor = baseEditor as? TextEditor ?: return baseEditor
        val preview: HtmlPreviewFileEditor = try {
            HtmlPreviewFileEditor(project, file)
        } catch (t: Throwable) {
            log.warn(
                "HTML Preview: create preview failed for ${file.path}, fallback to source editor: ${t.message}",
                t,
            )
            return baseEditor
        }
        return try {
            TextEditorWithPreview(
                textEditor,
                preview,
                ZCodeBundle.message("htmlPreview.editor.name"),
                TextEditorWithPreview.Layout.SHOW_PREVIEW,
            )
        } catch (t: Throwable) {
            log.warn(
                "HTML Preview: create TextEditorWithPreview failed for ${file.path}, fallback to source editor: ${t.message}",
                t,
            )
            runCatching { Disposer.dispose(preview) }
            baseEditor
        }
    }

    /**
     * 恢复布局与源码编辑器状态：布局缺省 SHOW_PREVIEW（首次打开默认预览），
     * 文本编辑器 state 委托平台 TextEditorProvider（caret/选区/滚动）。
     */
    override fun readState(element: Element, project: Project, file: VirtualFile): FileEditorState {
        val layoutName = element.getAttributeValue(STATE_LAYOUT_ATTR)
        val layout: TextEditorWithPreview.Layout = TextEditorWithPreview.Layout.values()
            .firstOrNull { it.name == layoutName }
            ?: TextEditorWithPreview.Layout.SHOW_PREVIEW
        val textState: FileEditorState = runCatching {
            TextEditorProvider.getInstance().readState(element, project, file)
        }.getOrNull() ?: FileEditorState.INSTANCE
        return TextEditorWithPreview.MyFileEditorState(layout, textState, FileEditorState.INSTANCE)
    }

    /** 写回布局与源码编辑器状态，保持平台重开文件时 caret/布局不丢失 */
    override fun writeState(state: FileEditorState, project: Project, element: Element) {
        if (state !is TextEditorWithPreview.MyFileEditorState) return
        element.setAttribute(
            STATE_LAYOUT_ATTR,
            state.splitLayout?.name ?: TextEditorWithPreview.Layout.SHOW_PREVIEW.name,
        )
        val firstState = state.firstState ?: return
        runCatching {
            TextEditorProvider.getInstance().writeState(firstState, project, element)
        }.onFailure {
            log.warn("HTML Preview: write source editor state failed: ${it.message}")
        }
    }

    override fun getEditorTypeId(): String = EDITOR_TYPE_ID

    override fun getPolicy(): FileEditorPolicy = FileEditorPolicy.HIDE_DEFAULT_EDITOR
}