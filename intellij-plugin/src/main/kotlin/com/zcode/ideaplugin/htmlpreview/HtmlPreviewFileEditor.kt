package com.zcode.ideaplugin.htmlpreview

import com.intellij.icons.AllIcons
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditor
import com.intellij.openapi.fileEditor.FileEditorState
import com.intellij.openapi.fileEditor.FileEditorStateLevel
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.SystemInfo
import com.intellij.openapi.util.UserDataHolderBase
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.vfs.newvfs.BulkFileListener
import com.intellij.openapi.vfs.newvfs.events.VFileContentChangeEvent
import com.intellij.openapi.vfs.newvfs.events.VFileEvent
import com.intellij.openapi.vfs.newvfs.events.VFileMoveEvent
import com.intellij.openapi.vfs.newvfs.events.VFilePropertyChangeEvent
import com.intellij.util.messages.MessageBusConnection
import com.intellij.ui.JBColor
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefBrowserBase
import com.intellij.ui.jcef.JBCefJSQuery
import com.intellij.util.IconUtil
import com.intellij.util.ui.JBUI
import com.intellij.ui.SearchTextField
import com.zcode.ideaplugin.ZCodeBundle
import com.zcode.ideaplugin.ZCodeIcons
import com.zcode.ideaplugin.action.buildLineReference
import com.zcode.ideaplugin.action.pushRefs
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefLoadHandler
import org.cef.handler.CefLoadHandlerAdapter
import org.cef.network.CefRequest
import java.awt.BorderLayout
import java.awt.Color
import java.awt.Component
import java.awt.Container
import java.awt.Cursor
import java.awt.Dimension
import java.awt.FlowLayout
import java.awt.Graphics
import java.awt.Graphics2D
import java.awt.GridLayout
import java.awt.LayoutManager
import java.awt.Toolkit
import java.awt.event.ActionEvent
import java.awt.event.InputEvent
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.beans.PropertyChangeListener
import java.beans.PropertyChangeSupport
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.function.Function
import javax.swing.AbstractAction
import javax.swing.BorderFactory
import javax.swing.Icon
import javax.swing.JButton
import javax.swing.JComboBox
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.JPanel
import javax.swing.KeyStroke
import javax.swing.SwingConstants
import javax.swing.Timer
import javax.swing.UIManager
import javax.swing.event.DocumentEvent
import javax.swing.event.DocumentListener
import kotlin.math.ln

/**
 * 本地 HTML 预览编辑器（一个实例 = 一个 JBCefBrowser，仅渲染自身文件 URI）。
 *
 * 页面占满整个预览区，右上角悬浮透明底的刷新按钮：
 * - 刷新：手动刷新期间图标变蓝，加载完成恢复灰色；
 * - 搜索：不再常驻按钮，Ctrl+F（页面内或预览区）唤起 IDEA 风格单行查找栏，单行内可切换
 *   文本/CSS/XPath，回车下一个、Shift+回车上一个、Esc 关闭；文本模式用 CSS Custom Highlight
 *   给命中关键词加黄色背景，原整元素框选保留；
 * - 划选引用：左键原生选择多行文字，右键出现与 Markdown 预览一致的菜单（发送选中内容到
 *   ZC GUI / 调整字体大小 / 查找）；发送时把选中文字映射回 HTML 源码行号，以
 *   `@文件#L起-止` 文件引用 chip 投递，动态内容无法映射时退化为仅文件引用。
 * 页面内搜索高亮/右键菜单由独立覆盖层 JS（resources/htmlpreview/zcode-html-preview.js）
 * 绘制，不修改页面元素样式与布局。
 *
 * 通信约束：
 * - JS→Kotlin 只走 JBCefJSQuery；Kotlin→JS 只走当前浏览器的 cefBrowser.executeJavaScript；
 *   不使用 CDP 端口，不跨编辑器。
 * - 页面回传携带页代（pageId）与体积上限：刷新/导航后的旧页面回传、过期异步结果一律丢弃。
 * - 对话投递只接受右键菜单点击回传的 selectionReference，按页代与实际本地文件校验后执行。
 *
 * 生命周期：VFS 内容变化（保存/外部修改）300ms 防抖后 reloadIgnoreCache；重命名/移动
 * 更新 URL 重载；手动刷新同样走 reloadIgnoreCache（URL 变了则 loadURL）。dispose 时停定时器、
 * 移除 VFS/加载监听、释放 JS 查询与 JCEF 浏览器，并在 finally 幂等调用
 * HtmlPreviewTargets.closed()（与 CDP 路由防护登记配对）。
 */
class HtmlPreviewFileEditor(
    private val project: Project,
    private val file: VirtualFile,
) : UserDataHolderBase(), FileEditor {

    companion object {
        private val log = Logger.getInstance(HtmlPreviewFileEditor::class.java)

        private const val RELOAD_DEBOUNCE_MS = 300
        private const val SEARCH_DEBOUNCE_MS = 150
        private const val REFRESH_FEEDBACK_RESET_MS = 12_000

        private const val DOM_SCRIPT_RESOURCE = "/htmlpreview/zcode-html-preview.js"
        private const val MENU_ICON_RESOURCE = "/icons/zcgui.svg"

        /** 注入到页面的 JS API 全局名（内部实现见 zcode-html-preview.js）*/
        private const val JS_GLOBAL = "__ZCODE_HTML_PREVIEW__"

        /** executeJavaScript 的 context 名（仅用于引擎标识，不影响页内作用域）*/
        private const val JS_CONTEXT = "zcode-html-preview"

        private const val BRIDGE_SEND = "__ZCP_SEND__"
        private const val BRIDGE_QUERY = "__ZCP_QUERY__"
        private const val BRIDGE_PAGE_ID = "__ZCP_PAGE_ID__"
        private const val BRIDGE_MENU_LABEL = "__ZCP_MENU_LABEL__"
        private const val BRIDGE_MENU_ICON = "__ZCP_MENU_ICON__"
        private const val BRIDGE_MENU_FONT_LABEL = "__ZCP_MENU_FONT_LABEL__"
        private const val BRIDGE_MENU_FIND_LABEL = "__ZCP_MENU_FIND_LABEL__"
        private const val BRIDGE_SEARCH_SHORTCUT = "__ZCP_SEARCH_SHORTCUT__"

        /** 悬浮按钮的空闲灰 / 激活蓝（与平台图标同色系，深浅主题各一套）。 */
        private val ICON_IDLE_COLOR = JBColor(Color(0x6C, 0x70, 0x7E), Color(0xCE, 0xD0, 0xD6))
        private val ICON_ACTIVE_COLOR = JBColor(Color(0x35, 0x74, 0xF0), Color(0x54, 0x8A, 0xF7))
    }

    /** 搜索模式（wire 值与 JS 侧一致）*/
    private enum class SearchMode(val wire: String, val labelKey: String) {
        TEXT("text", "htmlPreview.mode.text"),
        CSS("css", "htmlPreview.mode.css"),
        XPATH("xpath", "htmlPreview.mode.xpath"),
    }

    private inner class ModeItem(val mode: SearchMode) {
        override fun toString(): String = ZCodeBundle.message(mode.labelKey)
    }

    private val propertySupport = PropertyChangeSupport(this)
    private val disposed = AtomicBoolean(false)

    /** 是否已向 HtmlPreviewTargets 登记 opened（用于 closed 幂等配对）*/
    private val targetsOpened = AtomicBoolean(false)

    /** 页代：每次主文档 loadStart 递增，旧页面回传按 pageId 丢弃 */
    private val currentPageId = AtomicLong(0)

    private val localScript: String = loadDomScript()
    private val menuIconDataUri: String by lazy { loadMenuIconDataUri() }

    // ───────────── 悬浮工具与查找栏组件 ─────────────

    private val refreshButton = PreviewIconButton(
        ZCodeIcons.HtmlPreviewRefresh, ICON_IDLE_COLOR, ICON_ACTIVE_COLOR,
    )
    private val modeCombo = JComboBox(
        arrayOf(
            ModeItem(SearchMode.TEXT),
            ModeItem(SearchMode.CSS),
            ModeItem(SearchMode.XPATH),
        ),
    )
    private val queryField = object : SearchTextField(false) {
        // 禁用内置 Esc 清空文本：Esc 统一由预览的键盘处理关闭查找栏
        override fun toClearTextOnEscape(): Boolean = false
    }.apply {
        textEditor.columns = 24
        textEditor.emptyText.text = ZCodeBundle.message("htmlPreview.toolbar.search")
        textEditor.toolTipText = ZCodeBundle.message("htmlPreview.toolbar.search")
    }
    private val countLabel = JLabel("")
    private val prevButton = PreviewIconButton(
        AllIcons.Actions.FindAndShowPrevMatches, ICON_IDLE_COLOR, ICON_IDLE_COLOR,
    )
    private val nextButton = PreviewIconButton(
        AllIcons.Actions.FindAndShowNextMatches, ICON_IDLE_COLOR, ICON_IDLE_COLOR,
    )
    private val closeButton = PreviewIconButton(
        AllIcons.Actions.Close, ICON_IDLE_COLOR, ICON_IDLE_COLOR,
    )
    private val searchActions = JPanel(FlowLayout(FlowLayout.RIGHT, 2, 0)).apply { isOpaque = false }
    private val searchPanel = JPanel(BorderLayout(4, 0))
    private val floatingToolbar = JPanel(GridLayout(1, 1, 0, 0))
    private val rootPanel = JPanel(null)

    // ───────────── 定时器 ─────────────

    private val searchDebounceTimer = Timer(SEARCH_DEBOUNCE_MS) {
        if (!disposed.get()) performSearchNow()
    }.apply { isRepeats = false }

    private val refreshDebounceTimer = Timer(RELOAD_DEBOUNCE_MS) {
        if (disposed.get()) return@Timer
        val forceLoad = pendingForceLoad
        pendingForceLoad = false
        if (forceLoad) loadCurrentFile() else reloadFromDisk()
    }.apply { isRepeats = false }

    private val refreshFeedbackResetTimer = Timer(REFRESH_FEEDBACK_RESET_MS) {
        if (!disposed.get()) setRefreshActive(false)
    }.apply { isRepeats = false }

    private var initialLoadRetryTimer: Timer? = null

    // ───────────── JCEF（类加载隔离：仅本类持有 JCEF 类型）─────────────

    private lateinit var browser: JBCefBrowser
    private lateinit var jsQuery: JBCefJSQuery
    private lateinit var jsQueryHandler: Function<String, JBCefJSQuery.Response>
    private var loadHandler: CefLoadHandlerAdapter? = null
    private var vfsConnection: MessageBusConnection? = null

    // ───────────── 状态（除 @Volatile 字段外均限 EDT 访问）─────────────

    private var loadedUri: String? = null

    /** 主框架实际加载的 URL（onLoadEnd 记录，用于判定当前是否仍为本地原文件）*/
    @Volatile
    private var lastMainFrameUrl: String? = null

    private var pendingForceLoad = false
    private var activeQuery: String = ""
    private var zoomPercent: Int = 100
    private val cleanupDone = AtomicBoolean(false)

    init {
        var createdBrowser: JBCefBrowser? = null
        var createdQuery: JBCefJSQuery? = null
        var createdHandler: Function<String, JBCefJSQuery.Response>? = null
        var createdLoadHandler: CefLoadHandlerAdapter? = null
        try {
            val b = JBCefBrowser()
            createdBrowser = b
            browser = b
            val q = JBCefJSQuery.create(b as JBCefBrowserBase)
            createdQuery = q
            jsQuery = q
            val handler = Function<String, JBCefJSQuery.Response> { raw -> handleRawMessage(raw) }
            createdHandler = handler
            jsQueryHandler = handler
            q.addHandler(handler)
            val lh = createLoadHandler()
            createdLoadHandler = lh
            loadHandler = lh
            b.jbCefClient.addLoadHandler(lh, b.cefBrowser)
            buildUi()
            installVfsListener()
            if (localScript.isEmpty()) {
                log.warn("HTML Preview: DOM script resource missing $DOM_SCRIPT_RESOURCE")
            }
            loadCurrentFile()
            scheduleInitialLoadRetry()
            // 纳入编辑器 Disposable 资源树：即便平台直接按树释放，也会级联清理 JCEF 浏览器与 JS 查询
            Disposer.register(this, b)
            Disposer.register(this, q)
            // 浏览器实际创建成功并开始加载后才登记活跃预览（CDP 路由防护据此判别目标）
            HtmlPreviewTargets.opened()
            targetsOpened.set(true)
        } catch (t: Throwable) {
            log.warn("HTML Preview: initialize preview failed for ${file.path}: ${t.message}", t)
            stopAllTimers()
            runCatching { vfsConnection?.dispose() }
            vfsConnection = null
            createdBrowser?.let { b ->
                runCatching { createdLoadHandler?.let { lh -> b.jbCefClient.removeLoadHandler(lh, b.cefBrowser) } }
                runCatching { createdHandler?.let { h -> createdQuery?.removeHandler(h) } }
                runCatching { createdQuery?.dispose() }
                runCatching { b.dispose() }
            }
            if (targetsOpened.compareAndSet(true, false)) {
                runCatching { HtmlPreviewTargets.closed() }
            }
            throw t
        }
    }

    // ───────────────────────── UI 构建 ─────────────────────────

    private fun buildUi() {
        fun configureButton(button: JButton, tooltipKey: String) {
            button.isFocusable = false
            val tip = ZCodeBundle.message(tooltipKey)
            button.toolTipText = tip
            runCatching { button.accessibleContext.accessibleName = tip }
        }

        configureButton(refreshButton, "htmlPreview.toolbar.refresh")
        configureButton(prevButton, "htmlPreview.toolbar.prev")
        configureButton(nextButton, "htmlPreview.toolbar.next")
        configureButton(closeButton, "htmlPreview.toolbar.close")
        modeCombo.toolTipText = ZCodeBundle.message("htmlPreview.toolbar.search")
        modeCombo.isFocusable = false
        modeCombo.maximumRowCount = 3

        // 右上角透明悬浮工具条：仅刷新，无整行底色、不占布局高度（页面铺满预览区）
        floatingToolbar.isOpaque = false
        floatingToolbar.border = JBUI.Borders.empty()
        floatingToolbar.add(refreshButton)

        // Ctrl+F 唤起的顶部查找栏（仿 IDEA 原生查找条：SearchTextField 自带搜索图标/清除按钮/聚焦蓝框）
        searchActions.add(countLabel)
        searchActions.add(prevButton)
        searchActions.add(nextButton)
        searchActions.add(closeButton)
        searchPanel.isOpaque = true
        searchPanel.background = UIManager.getColor("Editor.background") ?: JBColor.background()
        searchPanel.border = BorderFactory.createCompoundBorder(
            BorderFactory.createMatteBorder(0, 0, 1, 0, JBColor.border()),
            JBUI.Borders.empty(4, 8),
        )
        searchPanel.add(modeCombo, BorderLayout.WEST)
        searchPanel.add(queryField, BorderLayout.CENTER)
        searchPanel.add(searchActions, BorderLayout.EAST)
        searchPanel.isVisible = false

        rootPanel.add(browser.component)
        rootPanel.add(floatingToolbar)
        rootPanel.add(searchPanel)
        rootPanel.setComponentZOrder(floatingToolbar, 0)
        rootPanel.setComponentZOrder(searchPanel, 0)
        rootPanel.layout = object : LayoutManager {
            override fun addLayoutComponent(name: String?, comp: Component?) {}
            override fun removeLayoutComponent(comp: Component?) {}
            override fun preferredLayoutSize(parent: Container?): Dimension =
                browser.component.preferredSize
            override fun minimumLayoutSize(parent: Container?): Dimension = Dimension(0, 0)
            override fun layoutContainer(parent: Container?) {
                if (parent == null) return
                val w = parent.width
                val h = parent.height
                browser.component.setBounds(0, 0, w, h)
                if (searchPanel.isVisible) {
                    // 查找栏铺满顶部整行（与 IDEA 原生查找条一致）：覆盖右上角刷新按钮原位置，
                    // 刷新按钮移入查找栏关闭按钮之后，颜色与背景统一，无右侧缝隙
                    val searchHeight = searchPanel.preferredSize.height.coerceAtLeast(JBUI.scale(34))
                    searchPanel.setBounds(0, 0, w, searchHeight)
                } else if (floatingToolbar.isVisible) {
                    val margin = JBUI.scale(6)
                    val toolbarSize = floatingToolbar.preferredSize
                    floatingToolbar.setBounds(
                        maxOf(0, w - toolbarSize.width - margin),
                        margin,
                        toolbarSize.width,
                        toolbarSize.height,
                    )
                }
            }
        }

        refreshButton.addActionListener { manualRefresh() }
        prevButton.addActionListener { navigateSearch(previous = true) }
        nextButton.addActionListener { navigateSearch(previous = false) }
        closeButton.addActionListener { closeSearch() }
        modeCombo.addActionListener {
            if (searchPanel.isVisible) performSearchNow()
        }

        queryField.addDocumentListener(object : DocumentListener {
            override fun insertUpdate(e: DocumentEvent) = onQueryEdited()
            override fun removeUpdate(e: DocumentEvent) = onQueryEdited()
            override fun changedUpdate(e: DocumentEvent) = onQueryEdited()
        })
        queryField.addKeyboardListener(object : KeyAdapter() {
            override fun keyPressed(e: KeyEvent) {
                when (e.keyCode) {
                    KeyEvent.VK_ENTER -> {
                        e.consume()
                        searchDebounceTimer.stop()
                        val query = queryField.text.trim()
                        if (query != activeQuery) {
                            // 当前输入尚未派发：先搜索并定位首个匹配
                            performSearchNow()
                        } else {
                            navigateSearch(previous = e.isShiftDown)
                        }
                    }
                    KeyEvent.VK_ESCAPE -> {
                        e.consume()
                        closeSearch()
                    }
                    KeyEvent.VK_F -> {
                        if (e.isControlDown || e.isMetaDown) {
                            e.consume()
                            openSearch()
                        }
                    }
                }
            }
        })

        // Ctrl+F（mac 用 Cmd+F）：JCEF 聚焦时由页面脚本捕获并回传 openSearch，这里兜底 Swing 焦点路径
        val menuMask = runCatching { Toolkit.getDefaultToolkit().menuShortcutKeyMaskEx }
            .getOrDefault(InputEvent.CTRL_DOWN_MASK)
        fun bindOpenSearch(mask: Int) {
            val stroke = KeyStroke.getKeyStroke(KeyEvent.VK_F, mask)
            rootPanel.getInputMap(JComponent.WHEN_ANCESTOR_OF_FOCUSED_COMPONENT).put(stroke, "htmlPreviewOpenSearch")
            rootPanel.actionMap.put("htmlPreviewOpenSearch", object : AbstractAction() {
                override fun actionPerformed(e: ActionEvent?) {
                    openSearch()
                }
            })
        }
        bindOpenSearch(menuMask)
        if (menuMask != InputEvent.CTRL_DOWN_MASK) bindOpenSearch(InputEvent.CTRL_DOWN_MASK)

        // Esc 收起查找栏（Swing 焦点路径兜底；JCEF 聚焦路径由页面脚本回传 closeSearch）
        rootPanel.getInputMap(JComponent.WHEN_ANCESTOR_OF_FOCUSED_COMPONENT).put(
            KeyStroke.getKeyStroke(KeyEvent.VK_ESCAPE, 0),
            "htmlPreviewCloseSearch",
        )
        rootPanel.actionMap.put("htmlPreviewCloseSearch", object : AbstractAction() {
            override fun actionPerformed(e: ActionEvent?) {
                if (searchPanel.isVisible) closeSearch()
            }
        })
    }

    // ───────────────────────── JCEF 桥与页面生命周期 ─────────────────────────

    private fun createLoadHandler(): CefLoadHandlerAdapter = object : CefLoadHandlerAdapter() {
        override fun onLoadStart(
            browser: CefBrowser?,
            frame: CefFrame?,
            transitionType: CefRequest.TransitionType?,
        ) {
            if (frame?.isMain != true) return
            // 页面导航开始：递增页代（旧页面回传立即失效）；捕获页代到 EDT 再核对，避免刷新竞态
            val pageId = currentPageId.incrementAndGet()
            ApplicationManager.getApplication().invokeLater {
                if (!disposed.get() && currentPageId.get() == pageId) onPageTransitionStarted()
            }
        }

        override fun onLoadEnd(browser: CefBrowser?, frame: CefFrame?, httpStatusCode: Int) {
            if (frame?.isMain != true) return
            val pageId = currentPageId.get()
            val loadedUrl = frame.url
            ApplicationManager.getApplication().invokeLater {
                if (!disposed.get() && currentPageId.get() == pageId) {
                    lastMainFrameUrl = loadedUrl
                    onPageLoaded(pageId)
                }
            }
        }

        override fun onLoadError(
            browser: CefBrowser?,
            frame: CefFrame?,
            errorCode: CefLoadHandler.ErrorCode?,
            errorText: String?,
            failedUrl: String?,
        ) {
            if (frame?.isMain != true) return
            if (errorCode == CefLoadHandler.ErrorCode.ERR_ABORTED) return
            ApplicationManager.getApplication().invokeLater {
                if (!disposed.get()) setRefreshActive(false)
            }
            log.warn(
                "HTML Preview: load error code=$errorCode text=${errorText?.take(200)} url=${failedUrl?.take(200)}",
            )
        }
    }

    private fun onPageTransitionStarted() {
        initialLoadRetryTimer?.stop()
        initialLoadRetryTimer = null
        lastMainFrameUrl = null
    }

    /**
     * 页面主文档加载完成（EDT）：注入桥 + 预览脚本，并恢复搜索条件。
     * 脚本注入幂等（页面内部 guard）；页代随桥写入页面，回传时用于丢弃过期消息。
     */
    private fun onPageLoaded(pageId: Long) {
        if (disposed.get()) return
        initialLoadRetryTimer?.stop()
        initialLoadRetryTimer = null
        refreshFeedbackResetTimer.stop()
        setRefreshActive(false)
        val sb = StringBuilder()
        sb.append(buildBridgeJs(pageId))
        sb.append('\n')
        sb.append(localScript)
        sb.append('\n')
        val query = activeQuery.trim()
        if (query.isNotEmpty() && searchPanel.isVisible) {
            val mode = selectedMode().wire
            sb.append("if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.setSearch === 'function') {")
            sb.append("window.$JS_GLOBAL.setSearch(")
            sb.append(HtmlPreviewBridge.jsString(mode))
            sb.append(", ")
            sb.append(HtmlPreviewBridge.jsString(query))
            sb.append("); }")
        } else {
            sb.append("if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.sendState === 'function') {")
            sb.append("window.$JS_GLOBAL.sendState(); }")
        }
        // 刷新/恢复后页面脚本是新实例：同步查找栏开合状态，保证 Esc 行为一致
        sb.append("if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.setSearchBarOpen === 'function') {")
        sb.append("window.$JS_GLOBAL.setSearchBarOpen(")
        sb.append(if (searchPanel.isVisible) "true" else "false")
        sb.append("); }")
        executeJs(sb.toString())
    }

    private fun buildBridgeJs(pageId: Long): String {
        val funcNameLiteral = HtmlPreviewBridge.jsString(jsQuery.funcName)
        val maxLen = HtmlPreviewBridge.MAX_MESSAGE_CHARS
        val menuLabel = HtmlPreviewBridge.jsString(
            ZCodeBundle.message("htmlPreview.contextMenu.sendToZcGui"),
        )
        val menuIcon = HtmlPreviewBridge.jsString(menuIconDataUri)
        val fontLabel = HtmlPreviewBridge.jsString(
            ZCodeBundle.message("htmlPreview.contextMenu.adjustFontSize"),
        )
        val findLabel = HtmlPreviewBridge.jsString(
            ZCodeBundle.message("htmlPreview.contextMenu.find"),
        )
        val searchShortcut = HtmlPreviewBridge.jsString(if (SystemInfo.isMac) "\u2318F" else "Ctrl+F")
        return """
            window.$BRIDGE_PAGE_ID = $pageId;
            window.$BRIDGE_MENU_LABEL = $menuLabel;
            window.$BRIDGE_MENU_ICON = $menuIcon;
            window.$BRIDGE_MENU_FONT_LABEL = $fontLabel;
            window.$BRIDGE_MENU_FIND_LABEL = $findLabel;
            window.$BRIDGE_SEARCH_SHORTCUT = $searchShortcut;
            window.$BRIDGE_QUERY = window[$funcNameLiteral];
            window.$BRIDGE_SEND = function(payload) {
              try {
                var p = String(payload);
                if (p.length > $maxLen) return;
                var fn = window.$BRIDGE_QUERY;
                if (typeof fn === 'function') fn({ request: p, onSuccess: function(response) {}, onFailure: function(code, msg) {} });
              } catch (e) {}
            };
        """.trimIndent()
    }

    /**
     * 执行 JS（EDT）：当前编辑器自己的浏览器，不做跨实例广播。
     * 页面可能尚未加载完，调用方用 typeof 守卫；异常只落日志不影响编辑器。
     */
    private fun executeJs(script: String) {
        if (disposed.get()) return
        val app = ApplicationManager.getApplication()
        if (!app.isDispatchThread) {
            app.invokeLater { executeJs(script) }
            return
        }
        if (disposed.get()) return
        try {
            browser.cefBrowser.executeJavaScript(script, JS_CONTEXT, 0)
        } catch (t: Throwable) {
            log.warn("HTML Preview: executeJavaScript failed: ${t.message}")
        }
    }

    private fun invokeJsFunction(functionName: String) {
        executeJs(
            "if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.$functionName === 'function') " +
                "window.$JS_GLOBAL.$functionName();",
        )
    }

    /**
     * JBCefJSQuery 回传入口（可能不在 EDT）：只做轻量解析与页代校验，
     * 所有 Swing/对话投递动作切回 EDT。
     */
    private fun handleRawMessage(raw: String?): JBCefJSQuery.Response {
        if (disposed.get()) return JBCefJSQuery.Response("disposed")
        if (raw == null || raw.length > HtmlPreviewBridge.MAX_MESSAGE_CHARS) {
            return JBCefJSQuery.Response("too-large")
        }
        val msg = HtmlPreviewBridge.parseObject(raw) ?: return JBCefJSQuery.Response("invalid")
        val pageId = HtmlPreviewBridge.intField(msg, "pageId")?.toLong()
        if (pageId == null || pageId != currentPageId.get()) {
            // 刷新/导航前旧页面回传（过期异步结果），丢弃
            return JBCefJSQuery.Response("stale")
        }
        return when (HtmlPreviewBridge.stringField(msg, "type")) {
            "state" -> {
                val state = HtmlPreviewBridge.parseState(msg) ?: return JBCefJSQuery.Response("invalid")
                ApplicationManager.getApplication().invokeLater {
                    // EDT 二次核对页代：排队期间可能已开始刷新/导航
                    if (!disposed.get() && currentPageId.get() == pageId) applyState(state)
                }
                JBCefJSQuery.Response("ok")
            }
            "openSearch" -> {
                ApplicationManager.getApplication().invokeLater {
                    if (!disposed.get() && currentPageId.get() == pageId) openSearch()
                }
                JBCefJSQuery.Response("ok")
            }
            "closeSearch" -> {
                ApplicationManager.getApplication().invokeLater {
                    if (!disposed.get() && currentPageId.get() == pageId) closeSearch()
                }
                JBCefJSQuery.Response("ok")
            }
            "selectionReference" -> {
                val selection = HtmlPreviewBridge.parseSelectionReference(msg)
                    ?: return JBCefJSQuery.Response("invalid")
                ApplicationManager.getApplication().invokeLater {
                    // EDT 二次核对页代：页面用户手势回传选区后，仅当预览仍在本文件时投递
                    if (!disposed.get() && currentPageId.get() == pageId) deliverSelectionReference(selection)
                }
                JBCefJSQuery.Response("ok")
            }
            "adjustFontSize" -> {
                ApplicationManager.getApplication().invokeLater {
                    if (!disposed.get() && currentPageId.get() == pageId) showAdjustFontSizeDialog()
                }
                JBCefJSQuery.Response("ok")
            }
            else -> JBCefJSQuery.Response("ignored")
        }
    }

    // ───────────────────────── 搜索 ─────────────────────────

    private fun selectedMode(): SearchMode =
        (modeCombo.selectedItem as? ModeItem)?.mode ?: SearchMode.TEXT

    private fun onQueryEdited() {
        if (disposed.get() || !searchPanel.isVisible) return
        searchDebounceTimer.restart()
    }

    private fun openSearch() {
        if (disposed.get()) return
        invokeJsFunction("hideContextMenu")
        attachRefreshToSearchBar()
        searchPanel.isVisible = true
        notifySearchBarOpen(true)
        rootPanel.revalidate()
        rootPanel.repaint()
        ApplicationManager.getApplication().invokeLater {
            if (disposed.get() || !searchPanel.isVisible) return@invokeLater
            queryField.selectText()
            queryField.textEditor.requestFocusInWindow()
        }
        val query = queryField.text.trim()
        if (query.isNotEmpty()) {
            performSearchNow()
        } else {
            activeQuery = ""
            countLabel.text = ""
            resetCountLabelColor()
        }
    }

    private fun closeSearch() {
        if (disposed.get()) return
        searchDebounceTimer.stop()
        activeQuery = ""
        searchPanel.isVisible = false
        attachRefreshToToolbar()
        notifySearchBarOpen(false)
        countLabel.text = ""
        countLabel.toolTipText = null
        resetCountLabelColor()
        invokeJsFunction("clearSearch")
        invokeJsFunction("hideContextMenu")
        rootPanel.revalidate()
        rootPanel.repaint()
        ApplicationManager.getApplication().invokeLater {
            if (!disposed.get()) browser.component.requestFocusInWindow()
        }
    }

    /** 通知页面脚本查找栏当前开合状态（JCEF 聚焦时 Esc 据此关闭查找栏）。 */
    private fun notifySearchBarOpen(open: Boolean) {
        executeJs(
            "if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.setSearchBarOpen === 'function') " +
                "window.$JS_GLOBAL.setSearchBarOpen(${if (open) "true" else "false"});",
        )
    }

    /** 查找栏打开时把刷新按钮并入搜索栏（关闭按钮之后），隐藏独立悬浮工具条。 */
    private fun attachRefreshToSearchBar() {
        if (refreshButton.parent === searchActions) return
        refreshButton.parent?.remove(refreshButton)
        searchActions.add(refreshButton)
        floatingToolbar.isVisible = false
        searchActions.revalidate()
    }

    /** 查找栏关闭后刷新按钮回到右上角独立悬浮位置。 */
    private fun attachRefreshToToolbar() {
        if (refreshButton.parent !== floatingToolbar) {
            refreshButton.parent?.remove(refreshButton)
            floatingToolbar.add(refreshButton)
        }
        floatingToolbar.isVisible = true
        floatingToolbar.revalidate()
    }

    private fun performSearchNow() {
        if (disposed.get() || !searchPanel.isVisible) return
        searchDebounceTimer.stop()
        val query = queryField.text.trim()
        activeQuery = query
        if (query.isEmpty()) {
            countLabel.text = ""
            countLabel.toolTipText = null
            resetCountLabelColor()
            invokeJsFunction("clearSearch")
            return
        }
        val mode = selectedMode().wire
        executeJs(
            "if (window.$JS_GLOBAL && typeof window.$JS_GLOBAL.setSearch === 'function') " +
                "window.$JS_GLOBAL.setSearch(${HtmlPreviewBridge.jsString(mode)}, ${HtmlPreviewBridge.jsString(query)});",
        )
    }

    private fun navigateSearch(previous: Boolean) {
        if (disposed.get() || !searchPanel.isVisible) return
        invokeJsFunction(if (previous) "prev" else "next")
    }

    private fun applyState(state: HtmlPreviewBridge.State) {
        val queryActive = searchPanel.isVisible && queryField.text.isNotBlank()
        val status = HtmlPreviewBridge.statusText(state, queryActive)
        countLabel.text = if (status.length > 32) status.take(31) + "\u2026" else status
        countLabel.toolTipText = if (status.isEmpty()) null else status
        countLabel.foreground = if (queryActive && state.errorCode.isNotEmpty()) {
            JBColor.RED
        } else {
            UIManager.getColor("Label.foreground") ?: countLabel.foreground
        }
    }

    private fun resetCountLabelColor() {
        countLabel.foreground = UIManager.getColor("Label.foreground") ?: countLabel.foreground
    }

    // ───────────────────────── 划选引用与字体缩放 ─────────────────────────

    /** 当前主框架是否仍为原本地文件（允许 hash/query，如 #section）*/
    private fun isShowingOriginalFile(): Boolean {
        val expected = loadedUri
            ?: runCatching { HtmlPreviewSupport.fileUri(file) }.getOrNull()
            ?: return false
        val current = lastMainFrameUrl
            ?: runCatching { browser.cefBrowser.url }.getOrNull()
            ?: return false
        return HtmlPreviewSupport.sameLocalFileUrl(expected, current)
    }

    private fun notifyNavigateAway() {
        runCatching {
            NotificationGroupManager.getInstance().getNotificationGroup("ZCode")
                .createNotification(
                    ZCodeBundle.message("htmlPreview.notify.navigateAwayTitle"),
                    ZCodeBundle.message("htmlPreview.notify.navigateAwayBody"),
                    NotificationType.WARNING,
                )
                .notify(project)
        }.onFailure {
            log.warn("HTML Preview: navigate-away notification failed: ${it.message}")
        }
    }

    /**
     * 右键菜单「发送选中内容到 ZC GUI」触发（已在 handleRawMessage 校验页代与文件）。
     * 选中文字映射回 HTML 源码行号后以 `@文件#L起-止` 投递；动态渲染文字不在源码中时
     * 退化为仅 `@文件路径`，绝不编造行号。
     */
    private fun deliverSelectionReference(query: HtmlPreviewSourceMap.SelectionQuery) {
        if (disposed.get() || project.isDisposed) return
        if (!isShowingOriginalFile()) {
            notifyNavigateAway()
            return
        }
        val fileRef = runCatching { "@${HtmlPreviewSupport.filePath(file)}" }
            .getOrElse { "@${file.url}" }
        val document = FileDocumentManager.getInstance().getDocument(file)
        val source = document?.text
            ?: runCatching { VfsUtilCore.loadText(file) }.getOrNull()
        val ref = if (source != null) {
            val range = HtmlPreviewSourceMap.findSelection(source, query)
            if (range == null) {
                fileRef
            } else if (document != null) {
                buildLineReference(file, document, range.startOffset, range.endOffset)
            } else {
                lineReferenceFromOffsets(file, source, range.startOffset, range.endOffset)
            }
        } else {
            fileRef
        }
        runCatching { pushRefs(project, listOf(ref)) }.onFailure {
            log.warn("HTML Preview: push selection reference to input failed: ${it.message}")
        }
    }

    /** 无 Document 时的兜底行号换算（与 buildLineReference 同格式，1-based）。 */
    private fun lineReferenceFromOffsets(
        file: VirtualFile,
        source: String,
        startOffset: Int,
        endOffset: Int,
    ): String {
        fun lineOf(offset: Int): Int {
            var line = 1
            val limit = offset.coerceIn(0, source.length)
            for (i in 0 until limit) if (source[i] == '\n') line++
            return line
        }
        val startLine = lineOf(startOffset)
        val endLine = lineOf(endOffset.coerceAtLeast(startOffset))
        return if (startLine == endLine) {
            "@${file.path}#L$startLine"
        } else {
            "@${file.path}#L$startLine-$endLine"
        }
    }

    /** 右键菜单「调整字体大小...」：输入 50–200 缩放百分比，换算 CEF zoom level。 */
    private fun showAdjustFontSizeDialog() {
        if (disposed.get() || project.isDisposed) return
        val title = ZCodeBundle.message("htmlPreview.fontSize.title")
        while (!disposed.get() && !project.isDisposed) {
            val input = Messages.showInputDialog(
                project,
                ZCodeBundle.message("htmlPreview.fontSize.prompt"),
                title,
                Messages.getQuestionIcon(),
                zoomPercent.toString(),
                null,
            ) ?: return
            val percent = input.trim().toIntOrNull()
            if (percent != null && percent in 50..200) {
                applyZoomPercent(percent)
                return
            }
            Messages.showErrorDialog(
                project,
                ZCodeBundle.message("htmlPreview.fontSize.invalid"),
                title,
            )
        }
    }

    private fun applyZoomPercent(percent: Int) {
        zoomPercent = percent
        // CEF zoom level：0 = 100%，每级约 1.2 倍
        val level = ln(percent / 100.0) / ln(1.2)
        runCatching { browser.cefBrowser.zoomLevel = level }.onFailure {
            log.warn("HTML Preview: apply zoom ${percent}% failed: ${it.message}")
        }
    }

    // ───────────────────────── 刷新与 VFS 监听 ─────────────────────────

    private fun installVfsListener() {
        // VFS_CHANGES 应用级消息总线：覆盖文档保存与外部修改触发的 VFS 事件
        val connection = ApplicationManager.getApplication().messageBus.connect(this)
        connection.subscribe(VirtualFileManager.VFS_CHANGES, object : BulkFileListener {
            override fun after(events: List<VFileEvent>) {
                var contentChanged = false
                var identityChanged = false
                for (event in events) {
                    if (event is VFileContentChangeEvent && event.file == file) {
                        contentChanged = true
                    } else if (event is VFilePropertyChangeEvent &&
                        event.file == file &&
                        event.propertyName == VirtualFile.PROP_NAME
                    ) {
                        identityChanged = true
                    } else if (event is VFileMoveEvent && event.file == file) {
                        identityChanged = true
                    }
                }
                // 重命名/移动需要更新 URL（比内容刷新优先），其余保存/外部修改防抖 reloadIgnoreCache
                if (identityChanged) {
                    scheduleReload(forceLoad = true)
                } else if (contentChanged) {
                    scheduleReload(forceLoad = false)
                }
            }
        })
        vfsConnection = connection
    }

    /** 保存/外部修改/重命名防抖（300ms）入口；可从任意线程调用 */
    private fun scheduleReload(forceLoad: Boolean) {
        if (disposed.get()) return
        val app = ApplicationManager.getApplication()
        if (!app.isDispatchThread) {
            app.invokeLater { scheduleReload(forceLoad) }
            return
        }
        if (disposed.get()) return
        if (forceLoad) pendingForceLoad = true
        refreshDebounceTimer.restart()
    }

    private fun loadCurrentFile(): Boolean {
        if (disposed.get()) return false
        val uri = try {
            HtmlPreviewSupport.fileUri(file)
        } catch (t: Throwable) {
            log.warn("HTML Preview: resolve file URI failed: ${t.message}")
            return false
        }
        val isInitial = loadedUri == null
        loadedUri = uri
        val result = if (isInitial) {
            // 初次加载走 JBCefBrowser 包装（等 create/addNotify 的延迟队列，避免首个 load 被吞）
            runCatching { browser.loadURL(uri) }
        } else {
            // 重命名/移动/导航返回：直走原生 loadURL，绕开 wrapper 同 URL 去重
            runCatching { browser.cefBrowser.loadURL(uri) }
        }
        result.exceptionOrNull()?.let {
            log.warn(
                "HTML Preview: ${if (isInitial) "initial loadURL" else "loadURL"} failed uri=$uri: ${it.message}",
            )
            return false
        }
        return true
    }

    /** 初始加载单次有限重试：若 1s 内主框架尚无任何 loadStart/loadEnd 反馈，再补发一次 */
    private fun scheduleInitialLoadRetry() {
        if (disposed.get()) return
        val timer = Timer(1000) {
            if (disposed.get()) return@Timer
            if (lastMainFrameUrl == null) {
                val uri = loadedUri ?: return@Timer
                runCatching { browser.loadURL(uri) }.onFailure {
                    log.warn("HTML Preview: initial load retry failed uri=$uri: ${it.message}")
                }
            }
        }.apply { isRepeats = false }
        initialLoadRetryTimer = timer
        timer.start()
    }

    private fun reloadFromDisk(): Boolean {
        if (disposed.get()) return false
        val uri = try {
            HtmlPreviewSupport.fileUri(file)
        } catch (t: Throwable) {
            log.warn("HTML Preview: resolve file URI failed: ${t.message}")
            return false
        }
        val currentUrl = lastMainFrameUrl ?: runCatching { browser.cefBrowser.url }.getOrNull()
        val stillSameFile = HtmlPreviewSupport.sameLocalFileUrl(uri, currentUrl) &&
            HtmlPreviewSupport.sameLocalFileUrl(uri, loadedUri)
        if (!stillSameFile) {
            // 文件被重命名/移动，或页面已通过链接导航到别处：重新 load 自身文件 URI
            return loadCurrentFile()
        }
        val result = runCatching { browser.cefBrowser.reloadIgnoreCache() }
        result.exceptionOrNull()?.let {
            log.warn("HTML Preview: reloadIgnoreCache failed, fallback loadURL: ${it.message}")
            return loadCurrentFile()
        }
        return true
    }

    /** 刷新按钮视觉反馈：手动刷新进行中蓝色，加载完成（或失败）恢复灰色 */
    private fun setRefreshActive(active: Boolean) {
        if (refreshButton.activeState == active) return
        refreshButton.activeState = active
    }

    private fun manualRefresh() {
        if (disposed.get()) return
        refreshDebounceTimer.stop()
        pendingForceLoad = false
        invokeJsFunction("hideContextMenu")
        setRefreshActive(true)
        refreshFeedbackResetTimer.restart()
        if (!reloadFromDisk()) {
            refreshFeedbackResetTimer.stop()
            setRefreshActive(false)
        }
    }

    // ───────────────────────── FileEditor 接口 ─────────────────────────

    override fun getComponent(): JComponent = rootPanel

    override fun getPreferredFocusedComponent(): JComponent = browser.component

    override fun getName(): String = ZCodeBundle.message("htmlPreview.editor.name")

    override fun getState(level: FileEditorStateLevel): FileEditorState = FileEditorState.INSTANCE

    override fun setState(state: FileEditorState) = Unit

    override fun isModified(): Boolean = false

    override fun isValid(): Boolean = !disposed.get() && file.isValid

    override fun getFile(): VirtualFile = file

    override fun addPropertyChangeListener(listener: PropertyChangeListener) {
        propertySupport.addPropertyChangeListener(listener)
    }

    override fun removePropertyChangeListener(listener: PropertyChangeListener) {
        propertySupport.removePropertyChangeListener(listener)
    }

    override fun dispose() {
        if (!disposed.compareAndSet(false, true)) return
        scheduleCleanup()
    }

    /** 幂等资源清理（本 dispose 与 Disposer 子资源树两路调用都收敛到一次）*/
    private fun scheduleCleanup() {
        if (!cleanupDone.compareAndSet(false, true)) return
        val app = ApplicationManager.getApplication()
        if (app.isDispatchThread) {
            disposeOnEdt()
        } else {
            app.invokeLater { disposeOnEdt() }
        }
    }

    private fun stopAllTimers() {
        runCatching { searchDebounceTimer.stop() }
        runCatching { refreshDebounceTimer.stop() }
        runCatching { refreshFeedbackResetTimer.stop() }
        runCatching { initialLoadRetryTimer?.stop() }
        initialLoadRetryTimer = null
    }

    private fun disposeOnEdt() {
        try {
            stopAllTimers()
            runCatching { vfsConnection?.dispose() }
            vfsConnection = null
            refreshButton.activeState = false
            loadHandler?.let { lh ->
                runCatching { browser.jbCefClient.removeLoadHandler(lh, browser.cefBrowser) }
            }
            loadHandler = null
            runCatching { jsQuery.removeHandler(jsQueryHandler) }
            if (!jsQuery.isDisposed) runCatching { jsQuery.dispose() }
            if (!browser.isDisposed) runCatching { browser.dispose() }
        } finally {
            // 浏览器销毁后（异常也保证执行）幂等注销活跃预览计数
            if (targetsOpened.compareAndSet(true, false)) {
                runCatching { HtmlPreviewTargets.closed() }
            }
        }
    }

    private fun loadDomScript(): String {
        return try {
            javaClass.getResourceAsStream(DOM_SCRIPT_RESOURCE)
                ?.bufferedReader(Charsets.UTF_8)
                ?.use { it.readText() }
                ?: ""
        } catch (t: Throwable) {
            log.warn("HTML Preview: read DOM script failed: ${t.message}")
            ""
        }
    }

    /** 右键菜单嵌入 ZC-GUI 插件标识（官方 /icons/zcgui.svg 转 data URI，页面内 <img> 直接显示） */
    private fun loadMenuIconDataUri(): String {
        return try {
            val bytes = javaClass.getResourceAsStream(MENU_ICON_RESOURCE)?.use { it.readBytes() }
                ?: return ""
            if (bytes.isEmpty()) return ""
            "data:image/svg+xml;base64," + java.util.Base64.getEncoder().encodeToString(bytes)
        } catch (t: Throwable) {
            log.warn("HTML Preview: read menu icon failed: ${t.message}")
            ""
        }
    }
}

/**
 * 预览悬浮图标按钮：透明背景、仅图标，无默认按钮方框；悬停/激活时绘制轻量圆角底色。
 * 图标经 IconUtil.colorize 按状态着色（空闲灰 / 激活蓝），文字提示由调用方设置。
 */
private class PreviewIconButton(
    private val baseIcon: Icon,
    private val idleColor: Color,
    private val activeColor: Color,
) : JButton() {

    var activeState: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            updateIcon()
            repaint()
        }

    init {
        updateIcon()
        isFocusable = false
        isBorderPainted = false
        isContentAreaFilled = false
        isOpaque = false
        isFocusPainted = false
        isRolloverEnabled = true
        cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
        margin = java.awt.Insets(0, 0, 0, 0)
        val size = Dimension(JBUI.scale(28), JBUI.scale(28))
        preferredSize = size
        minimumSize = size
        maximumSize = size
        horizontalAlignment = SwingConstants.CENTER
        verticalAlignment = SwingConstants.CENTER
        horizontalTextPosition = SwingConstants.CENTER
        verticalTextPosition = SwingConstants.CENTER
        iconTextGap = 0
    }

    private fun updateIcon() {
        // 显式传 keepGray：233 的 Kotlin 默认参数桥在 262 增加参数后已移除，三参 JVM 重载仍兼容。
        icon = IconUtil.colorize(baseIcon, if (activeState) activeColor else idleColor, false)
    }

    override fun paintComponent(g: Graphics) {
        val g2 = g.create() as Graphics2D
        try {
            if (isEnabled && (model.isRollover || model.isPressed || activeState)) {
                g2.color = if (activeState) {
                    Color(0x35, 0x74, 0xF0, 40)
                } else {
                    Color(0x80, 0x80, 0x80, 32)
                }
                val arc = JBUI.scale(6)
                g2.fillRoundRect(JBUI.scale(1), JBUI.scale(1),
                    width - JBUI.scale(2), height - JBUI.scale(2), arc, arc)
            }
        } finally {
            g2.dispose()
        }
        super.paintComponent(g)
    }
}