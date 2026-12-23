package com.zcode.ideaplugin

import com.intellij.openapi.project.Project
import com.zcode.ideaplugin.protocol.ZCodeProtocolClient
import com.zcode.ideaplugin.ui.ZCodeToolWindowPanel
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * ZCode 项目级服务
 *
 * 管理该项目对应的 ZCodeProtocolClient 实例与多个 ToolWindow 面板（多标签页）。
 * 通过 Service Manager 获取：`project.service<ZCodeService>()`
 *
 * 多标签页架构（对齐 cc-gui）：
 *   - 每个标签 = 一个 Content = 一个 ZCodeToolWindowPanel（独立 JCEF + React 实例）
 *   - 协议客户端全局一个（app-server 单进程），按 sessionId 路由，多会话并发
 *   - askUser/ExitPlanMode 反向请求在 Service 层统一协调（协议客户端 handler 是单例，
 *     不能让多个 panel 互相覆盖），弹窗按 sessionId 路由到对应 panel，无 sessionId 时
 *     fallback 推给当前激活的 panel（应答按 requestId 全局匹配，不会丢）
 */
interface ZCodeService {
    /** 获取协议客户端（懒启动） */
    fun getClient(): ZCodeProtocolClient

    /**
     * 润色/标题等轻任务的专用协议客户端（懒启动，独立 app-server 进程）。
     *
     * app-server 串行处理请求（2026-09-28 diag 实证：generateText 在途 31s 期间
     * session/list 排队 30.2s，完成后 0s）——润色这类可达 10~30s 的裸生成若与
     * 会话流量同进程，历史列表/发消息全部被拖住。独立实例只跑 generateText，
     * 慢请求在专用进程内排队；随项目 dispose 一并关闭。
     */
    fun getEnhanceClient(): ZCodeProtocolClient

    /**
     * 轻任务请求超时自愈（传 catch 到的异常，非超时不动作）：判定为请求超时
     * （reason=requestTimeout）时销毁专用 app-server 进程，下次 [getEnhanceClient]
     * 懒重建即全新串行队列。背景：额度类 429 被服务端按 Retry-After≈5 分钟、
     * maxAttempts=11 一路重试（2026-12-11 实测占住专用进程串行队列 26 分 44 秒，
     * 后续轻任务全部排在其后超时），workspace/cancelGenerateText 实测打断不了运行
     * 版 CLI 的重试等待——唯一可靠的复原就是换进程。进程无会话状态，重建代价仅
     * 冷启动 1~3s；被换掉的进程里即使还有在途生成，其结果客户端也已超时放弃。
     */
    fun recycleEnhanceClientOnTimeout(e: Throwable?)

    /**
     * 服务端会话驻留水位账本（缺陷BA 缓解）：app-server 驻留会话 16 上限，超限
     * 淘汰且有"踢刚载入会话自己"的排序缺陷（打开历史会话报 -32004 的根因）。
     * 面板 resume 成功后记账、打开新会话前查水位，越过阈值提醒用户。
     */
    val residentLedger: com.zcode.ideaplugin.ui.ResidentLedger

    /** 客户端是否已启动 */
    fun isStarted(): Boolean

    /**
     * 代理保存后尚未重启过 app-server（issue #12 设置页「重启生效」提示判据）。
     * 保存代理时置 true；新 client 拉起时清 false。实现见 ZCodeServiceImpl。
     */
    var proxyRestartPending: Boolean

    /** 关闭客户端 */
    fun shutdown()

    /** 注册面板实例（ToolWindowFactory 创建标签时调用） */
    fun registerPanel(panel: ZCodeToolWindowPanel)

    /** 注销面板实例（标签关闭时调用） */
    fun unregisterPanel(panel: ZCodeToolWindowPanel)

    /** 设置当前激活的面板（标签切换时调用，外部推送与弹窗 fallback 的目标） */
    fun setActivePanel(panel: ZCodeToolWindowPanel)

    /** 查找订阅了指定会话的面板（askUser 弹窗精确路由用） */
    fun findPanelForSession(sessionId: String): ZCodeToolWindowPanel?

    /**
     * 会话标题缓存（sessionId → 标题，缺陷DZ）：轮末系统通知带「会话名」前缀，
     * 多会话先后完成时气泡可分辨。填充源=历史列表加载批量刷新 + session.titleUpdated
     * 实时事件；未命中回退纯正文，只增不减（会话删除残留条目无害）
     */
    val sessionTitleCache: java.util.concurrent.ConcurrentHashMap<String, String>

    /**
     * 从 IDE 外部（右键菜单等）推送消息到当前激活标签的 webview。
     * 无面板时丢弃（调用方应先 show ToolWindow）。
     */
    fun pushToWebview(msg: JsonObject)

    /**
     * 从 IDE 外部推送纯文本到当前对话输入框（op=textToInput，草稿末尾追加）：
     * 激活面板未就绪时面板内排队、冷启动尚无面板时服务级排队，激活面板注册/切换
     * 并等前端就绪后补投——工具窗隐藏/冷启动/activePanel 未就绪时消息不丢。
     */
    fun offerTextToInput(text: String)

    /** 广播消息到全部标签的 webview（多标签全局状态同步，如定时消息列表） */
    fun broadcastToWebviews(msg: JsonObject)

    /** 当前激活会话面板（browser-use 内嵌浏览器宿主定位用）*/
    fun getActivePanel(): ZCodeToolWindowPanel?

    /**
     * 全局共享内嵌浏览器面板（跨会话标签，对应协议单一 idea-iab 实例；未创建为 null）。
     * 实例常驻（收起也保留页面），项目关闭时统一释放。
     */
    fun getSharedBrowserPanel(): com.zcode.ideaplugin.ui.ZCodeBrowserPanel?

    /** 创建共享浏览器面板（幂等）*/
    fun getOrCreateSharedBrowserPanel(): com.zcode.ideaplugin.ui.ZCodeBrowserPanel?

    /** 浏览器当前挂载（分栏展开）的会话面板；收起或未挂载为 null */
    fun getEmbeddedBrowserOwner(): ZCodeToolWindowPanel?

    fun setEmbeddedBrowserOwner(panel: ZCodeToolWindowPanel?)

    /** 浏览器是否已弹出到独立窗口（弹出期间侧栏分栏收起，页面与 CDP target 原样保留）*/
    fun isBrowserDetached(): Boolean

    /** 把共享浏览器面板弹出到独立窗口（幂等；返回是否处于弹出态）*/
    fun detachBrowserToWindow(): Boolean

    /** 把弹出的浏览器收回侧栏（幂等；优先挂当前激活面板，无激活面板保持收起态）*/
    fun restoreBrowserFromWindow()

    /**
     * 注册 interaction/requestUserInput 协调器（幂等，多面板共享一个协议 handler）。
     * 第一个 panel 初始化时调用。
     */
    fun ensureUserInputHandler()

    /**
     * 注册 browser-use 宿主反向请求 handler（幂等）：interaction/browserList +
     * interaction/browserExecute → ZCodeBrowserExecutor（AI 的浏览器工具落到 JCEF 面板）。
     * 第一个 panel 初始化时调用。
     */
    fun ensureBrowserExecutor()

    /** browser-use 执行器（UI 层复用其 CDP 通道，如自由尺寸 viewport；未初始化为 null）*/
    fun getBrowserExecutor(): com.zcode.ideaplugin.ui.ZCodeBrowserExecutor?

    /**
     * 前端 askUserResponse 应答：complete 对应 future 并清理重试 id，
     * 返回 {op:"askUserAck"} 响应。
     *
     * 同一通道也承载 interaction/requestPermission（工具权限审批）弹窗的应答：
     * action="accept" + answer=<optionId>（如 allow_once / allow_project / deny），
     * action="decline" 一律拒绝；宿主按 optionId 回填服务端给定的选项 response。
     *
     * @param answer 单问题答案（原始值：字符串或数组；ExitPlanMode 为 "approve"/意见文本；
     *   权限审批为 optionId）
     * @param answers 多问题答案（问题文本 → 值），与 answer 二选一
     */
    fun completeUserInput(
        requestId: String,
        action: String,
        answer: JsonElement?,
        answers: JsonObject?,
    ): JsonObject

    /**
     * 回合被外力打断（-32010 自愈的 session/stop、回合终止事件）时废弃待应答弹窗：
     * 移除 pendingUserInputs 并 complete 废弃哨兵（协议层改发 JSON-RPC error，
     * 请求失败语义——杜绝向已死请求发迟到 decline 污染服务端权限状态机，
     * 2026-08-20 实测缺陷P2/P3），并推 askUserAck 让前端立即关窗。
     *
     * @param sessionId 只废弃该会话的挂起请求（双会话并发互不误伤）；null = 全部
     * @param turnId 只废弃该回合的挂起请求（同会话旧回合终止事件晚到时不误杀
     * 新回合刚弹出的弹窗）；null = 该会话全部（手动 stop 语义）
     */
    fun abortPendingUserInputs(sessionId: String? = null, turnId: String? = null)

    /**
     * 向指定面板同步反向请求挂起状态（webview init 时拉取）：存在挂起请求则推
     * {op:"askUserPending", active:true}——新开标签/页面重载错过广播的看门狗豁免兜底。
     */
    fun pushAskUserPendingState(panel: ZCodeToolWindowPanel)

    /**
     * 标记某会话被用户手动 stop（对话结束提醒据此跳过：手动打断不提醒，
     * 对齐 cc-gui isManuallyInterrupted 语义）。handleStop 成功后调用。
     */
    fun markManualStop(sessionId: String)
}
