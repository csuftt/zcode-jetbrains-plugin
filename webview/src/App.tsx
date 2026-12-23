/**
 * 主布局（cc-gui 风格：无侧边栏，Header 视图切换）
 *
 * currentView: 'chat' | 'history' | 'settings'
 *   - chat：常驻挂载（切走时 display:none，保留滚动位置与输入草稿）
 *   - history：历史会话列表（条件渲染）
 *   - settings：设置视图（左侧导航 + 用量查询/记忆，条件渲染）
 *
 * Header 按钮：新会话/历史/设置已实现；新Tab→createTab op；搜索→会话内搜索面板
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore, peekSessionTitle } from '@/store/useStore'
import { useTheme } from '@/hooks/useTheme'
import { ChatHeader } from '@/components/ChatHeader'
import { ChatView } from '@/components/ChatView'
import { BrowserSessionBanner } from '@/components/BrowserSessionBanner'
import { StatusPanel } from '@/components/StatusPanel'
import { QuotaBanner } from '@/components/QuotaBanner'
import { HistoryView } from '@/components/HistoryView'
import { SettingsView } from '@/components/SettingsView'
import { InputBox } from '@/components/InputBox'
import { AskUserDialog } from '@/components/AskUserDialog'
import { WorkspaceHookAdmissionBanner } from '@/components/WorkspaceHookAdmissionBanner'
import { ToolInputStallBanner } from '@/components/ToolInputStallBanner'
import { PlanApprovalDialog } from '@/components/PlanApprovalDialog'
import { PermissionApprovalDialog } from '@/components/PermissionApprovalDialog'
import { SubagentDetailDialog } from '@/components/SubagentDetailDialog'
import { SubagentReportDialog } from '@/components/SubagentReportDialog'
import { MarkdownPreviewDialog } from '@/components/MarkdownPreviewDialog'
import { AskUserReviewDialog } from '@/components/AskUserReviewDialog'
import { TurnFileChangesDialog } from '@/components/TurnFileChangesDialog'
import { PairingDialog } from '@/components/PairingDialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ChangelogDialog, CHANGELOG_LAST_SEEN_KEY } from '@/components/ChangelogDialog'
import { EnvBanner } from '@/components/EnvBanner'
import { ZoomIndicator } from '@/components/ZoomIndicator'
import { sendToJava, isInJcef, onMessage } from '@/ipc/bridge'
import { getPersisted, setPersisted, isKvHydrated, KV_HYDRATED_EVENT, KV_DISABLED_EVENT } from '@/utils/persist'
import { firstCharUpper } from '@/utils/format'
import { resolveWsColorIndex } from '@/utils/wsColors'
import { readNewSessionConfig } from '@/utils/newSessionConfig'
import { extractTitleExcerpt } from '@/utils/titleExcerpt'
import { hasRunningSubagentsForSession } from '@/utils/subagentStatus'
import { resolveWorktreeSource } from '@/utils/worktreeSource'
import { cancelForceRepaint, scheduleForceRepaint, watchFullscreenOverlays } from '@/utils/forceRepaint'
import { APP_VERSION } from '@/version/version'
import './styles/global.less'
import './styles/buttons.less'
import './styles/settings-controls.less'

type View = 'chat' | 'history' | 'settings'

export default function App() {
  const { t } = useTranslation()
  // 逐字段 selector（勿合并成对象返回——useSyncExternalStore 对新建对象严格判等
  // 会死循环白屏）。整仓 useStore() 会让任意 store 字段变化（skillsLoading、
  // quotaPollTimer 等无关字段）都重渲染 App 根组件，流式期间放大整树 diff
  const sessions = useStore((s) => s.sessions)
  // 切目录加载态（多目录会话：清空旧列表 + 加载动画）
  const sessionsLoading = useStore((s) => s.sessionsLoading)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const messages = useStore((s) => s.messages)
  const loadingMessages = useStore((s) => s.loadingMessages)
  const streaming = useStore((s) => s.streaming)
  const streamingMessageId = useStore((s) => s.streamingMessageId)
  // 当前会话是否有运行中的子代理（含 backgroundWorks 投影的 subagent 条目）：
  // 推给 Java 侧保持标签 ●——主回合结束但后台子代理仍在跑时，标签不能提前熄 ●
  const tabSubagentRunning = useStore((s) => hasRunningSubagentsForSession(s))
  const waitingSince = useStore((s) => s.waitingSince)
  const lastError = useStore((s) => s.lastError)
  const lastNotice = useStore((s) => s.lastNotice)
  const coldBootNotice = useStore((s) => s.coldBootNotice)
  const compacting = useStore((s) => s.compacting)
  const askUser = useStore((s) => s.askUser)
  const exitPlanApproval = useStore((s) => s.exitPlanApproval)
  const permissionRequest = useStore((s) => s.permissionRequest)
  const currentModel = useStore((s) => s.currentModel)
  const archivedSessions = useStore((s) => s.archivedSessions)
  const archivedLoading = useStore((s) => s.archivedLoading)
  const currentFileRef = useStore((s) => s.currentFileRef)
  // action 引用稳定，单独取不触发重渲染
  const init = useStore((s) => s.init)
  const loadSessions = useStore((s) => s.loadSessions)
  // 多目录会话·变体A：关联目录 chips（历史页）
  const linkedWorkspaces = useStore((s) => s.linkedWorkspaces)
  const linkedActiveWorkspacePath = useStore((s) => s.activeWorkspacePath)
  const currentWorkspacePath = useStore((s) => s.currentWorkspacePath)
  // worktree 会话的归属目录（2026-11-14 真机反馈）：currentWorkspacePath 是执行根
  // （worktree 内 cwd，链接化/产物卡锚定用），归属轴=源工作区——徽标/标签色块推送
  // 都按归属目录，否则色块落「匿名目录」（worktree 路径不在目录列表）
  const wtMetaForCurrent = useStore((s) => (s.currentSessionId ? s.worktreeMetaBySession[s.currentSessionId] : undefined))
  // 待命落位归一（缺陷HQ）：探测目录是托管根副本时反解源工作区——待命徽标/标签推送/
// 新标签落位改用它，新会话忠于项目目录。解析两路：worktree meta 映射（同步，零延迟，
// 消除「先副本后项目」的 chip 翻转）→ worktreeState 反解（回显匹配键守卫，RPC 兜底）
  const standbySource = useStore((s) => resolveWorktreeSource(s))
  const projectPath = useStore((s) => s.projectPath)
  const switchWorkspace = useStore((s) => s.setActiveWorkspace)
  const addLinkedWorkspace = useStore((s) => s.addLinkedWorkspace)
  const removeLinkedWorkspace = useStore((s) => s.removeLinkedWorkspace)
  const reorderLinkedWorkspaces = useStore((s) => s.reorderLinkedWorkspaces)
  const selectSession = useStore((s) => s.selectSession)
  const resetToNewSession = useStore((s) => s.resetToNewSession)
  const stopStreaming = useStore((s) => s.stopStreaming)
  const sendMessage = useStore((s) => s.sendMessage)
  const clearError = useStore((s) => s.clearError)
  const clearNotice = useStore((s) => s.clearNotice)
  const clearColdBootNotice = useStore((s) => s.clearColdBootNotice)
  const renameSession = useStore((s) => s.renameSession)
  const titleRegeneratingSessionId = useStore((s) => s.titleRegeneratingSessionId)
  const sessionTitleRegenError = useStore((s) => s.sessionTitleRegenError)
  const regenerateSessionTitle = useStore((s) => s.regenerateSessionTitle)
  const clearSessionTitleRegenError = useStore((s) => s.clearSessionTitleRegenError)
  const setModel = useStore((s) => s.setModel)
  const loadArchivedSessions = useStore((s) => s.loadArchivedSessions)
  const archiveSession = useStore((s) => s.archiveSession)
  const toggleSessionPin = useStore((s) => s.toggleSessionPin)
  const pinnedSessionIds = useStore((s) => s.pinnedSessionIds)
  const unreadSessionIds = useStore((s) => s.unreadSessionIds)
  const restoreSession = useStore((s) => s.restoreSession)
  const deleteArchivedSession = useStore((s) => s.deleteArchivedSession)
  const locateSessionTab = useStore((s) => s.locateSessionTab)
  const listOpenTabs = useStore((s) => s.listOpenTabs)
  const openSessionNewTab = useStore((s) => s.openSessionNewTab)
  const setPendingSettingsSection = useStore((s) => s.setPendingSettingsSection)
  const changelogOpen = useStore((s) => s.changelogOpen)
  const openChangelog = useStore((s) => s.openChangelog)
  const closeChangelog = useStore((s) => s.closeChangelog)

  // IDE 主题同步
  useTheme()

  // 视图切换（dev 辅助：浏览器 mock 验收可带 #settings/#basic/#other/#skills/#mcp/#usage 直达，
  // 前缀需与 SettingsView 的页签 hash 白名单一致；#mcp/<服务器名> 直达并自动展开该卡片；
  // JCEF 内 hash 恒空不影响生产）
  const settingsHashes = ['#settings', '#basic', '#models', '#other', '#skills', '#agents', '#mcp', '#usage', '#memory', '#hooks', '#automation', '#processes', '#kb', '#pet']
  const isSettingsHash = settingsHashes.some(
    (h) => window.location.hash === h || window.location.hash.startsWith(h + '/'),
  )
  const [currentView, setCurrentView] = useState<View>(
    !isInJcef() && isSettingsHash ? 'settings' : 'chat',
  )

  // 会话内搜索面板（仅 chat 视图）
  const [searchOpen, setSearchOpen] = useState(false)

  // 离开 chat 视图自动关闭搜索（清理由面板卸载 effect 兜底）
  useEffect(() => {
    if (currentView !== 'chat') setSearchOpen(false)
  }, [currentView])

  // 插件侧推来的「打开设置页」跳转意图（工具条「同步知识库」没配远端时直达知识库设置）：
  // 切到设置视图并置位分区意图，分区页挂载后自己消费
  useEffect(
    () =>
      onMessage((msg) => {
        if (msg.op !== 'openSettings' || !msg.section) return
        setPendingSettingsSection(msg.section)
        setCurrentView('settings')
      }),
    [setPendingSettingsSection],
  )

  // 页面内快捷入口（宠物右键菜单「宠物设置」）：与 Java 推送同一条跳转意图通道
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail !== 'pet') return
      setPendingSettingsSection('pet')
      setCurrentView('settings')
    }
    window.addEventListener('zcode:open-settings', onOpen)
    return () => window.removeEventListener('zcode:open-settings', onOpen)
  }, [setPendingSettingsSection])

  // 外部推送 textToInput 时若停留在设置/历史页：切回聊天视图，由 InputBox 暂存后消费
  useEffect(() => {
    const onOpenChat = () => setCurrentView('chat')
    window.addEventListener('zcode:open-chat-view', onOpenChat)
    return () => window.removeEventListener('zcode:open-chat-view', onOpenChat)
  }, [])

  // 聊天视图重新可见时通知 InputBox 冲刷暂存的 textToInput（草稿保留在既有输入前）
  useEffect(() => {
    if (currentView === 'chat') window.dispatchEvent(new Event('zcode:chat-view-shown'))
  }, [currentView])

  // 手机远程状态初始拉取：入口图标颜色随 relay 状态联动，面板打开时要先取到
  // 当前态（重启自动恢复连接发生在面板打开之前，Kotlin 广播无人接收，须主动拉）；
  // 后续状态翻转由 Kotlin 侧 broadcastState 推送
  useEffect(() => {
    useStore.getState().refreshRemoteState()
  }, [])

  // Ctrl+F / Cmd+F 打开会话内搜索（capture 阶段拦截；跳过 IME 组合态）
  useEffect(() => {
    if (currentView !== 'chat') return
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const isMac = navigator.platform.toLowerCase().includes('mac')
      const key = e.key.toLowerCase()
      if ((isMac ? e.metaKey : e.ctrlKey) && key === 'f') {
        e.preventDefault()
        setSearchOpen(true)
      }
    }
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [currentView])

  // 全局拦 OS 文件拖入：避免 Chromium 默认行为把文件当 navigation 加载导致 webview 跳走
  // IDE 侧 AWT DropTarget（ZCodeToolWindowPanel.registerFileDropTarget）已消费 OS 事件，
  // 此处只补 webview 端"拖到非 InputBox 区域"的兜底
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
    }
    document.addEventListener('dragover', block)
    document.addEventListener('drop', block)
    return () => {
      document.removeEventListener('dragover', block)
      document.removeEventListener('drop', block)
    }
  }, [])

  // 轻量 toast（暂未支持提示）
  const [toast, setToast] = useState<string | null>(null)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 2000)
    return () => clearTimeout(timer)
  }, [toast])

  // 驻留水位提醒（缺陷BA）：停留久一些让用户读到引导文案，14s 自动消失
  const residentPoolNotice = useStore((s) => s.residentPoolNotice)
  const clearResidentPoolNotice = useStore((s) => s.clearResidentPoolNotice)
  useEffect(() => {
    if (!residentPoolNotice) return
    const timer = setTimeout(clearResidentPoolNotice, 14000)
    return () => clearTimeout(timer)
  }, [residentPoolNotice, clearResidentPoolNotice])

  useEffect(() => {
    init()
    // 电脑控制主开关启动加载：入口 chip（InputBox）显示条件含 cuaEnabled===true，
    // 但此前只有进设置页（ComputerSettingsView mount）才拉——启动后 store 停在 null，
    // 开关明明开着入口却不出现，直到用户逛过一次设置页（2026-10-10 真机反馈）。
    // 幂等轻请求（Java 读 PropertiesComponent 同步回包），随 init 一起全局跑一次
    useStore.getState().loadCuaEnabled()
  }, [init])

  // 定时任务镜像自愈：Java→JS 广播无端到端确认，后台唤起窗口丢一条 remove 快照，
  // 卡片就永久残留「待执行（即将补发）」、fired 历史缺记录（2026-08-30 实测）。
  // 回到前台的瞬间重拉全量快照对账（节流 5s，防 focus 抖动高频请求）
  useEffect(() => {
    let last = 0
    const refresh = () => {
      const now = Date.now()
      if (now - last < 5000) return
      last = now
      useStore.getState().refreshScheduledList()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // 升级后首次打开自动弹「版本更新」：已读标记走 persist kv 通道（IDE 侧持久——
  // 内置 server 随机端口致 localStorage 跨重启失效）。JCEF 内等权威 kv 水合完成再比对
  // （注入兜底失败时 persist 停用，本会话宁可不弹不误弹）。桥注入时序不稳（可能晚于
  // React 挂载到达），启动判定不得按「未见桥 = dev/mock」直读 localStorage——生产空
  // origin 下会读到空值，每次重启误弹。统一等 persist 的终止信号：水合完成事件（权威
  // kv 已写回）或放弃事件（dev/mock，localStorage 即权威源）
  useEffect(() => {
    const check = () => {
      if (getPersisted(CHANGELOG_LAST_SEEN_KEY) !== APP_VERSION) openChangelog()
    }
    if (isKvHydrated()) {
      check()
      return
    }
    window.addEventListener(KV_HYDRATED_EVENT, check, { once: true })
    window.addEventListener(KV_DISABLED_EVENT, check, { once: true })
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, check)
      window.removeEventListener(KV_DISABLED_EVENT, check)
    }
  }, [openChangelog])

  const currentSession = sessions.find((s) => s.sessionId === currentSessionId)

  // 当前是否处于"空会话"（无消息可丢）：无会话（懒创建待命态，发首条消息即建会话）
  // 或已绑定会话但无对话历史。空会话时置灰 + 拦截「新会话」——再建只会堆积无意义的空会话
  const currentSessionEmpty = !loadingMessages && messages.length === 0

  // 新建会话二次确认（避免误触切走正在进行的对话）
  const [confirmNewSession, setConfirmNewSession] = useState(false)

  const handleNewSession = () => {
    if (currentSessionEmpty) return // 按钮已置灰，此处兜底（无会话待命态 = 隐式新会话，无需再建）
    // 行为设置「直接覆盖当前标签页」开启时免确认（utils/newSessionConfig.ts，默认关）。
    // 只影响本按钮；历史列表的「覆盖 / 新标签页」选择弹窗（HistoryView）不走这里
    if (readNewSessionConfig().directOverwrite) {
      resetToNewSession() // = 确认弹窗 onConfirm 路径：重置待命态，首条消息懒创建
      return
    }
    setConfirmNewSession(true)
  }

  // 新标签页落位（忠于激活标签）：预期目录两态与 wsBadge/色块同口径——有会话=会话
  // 归属目录，待命=落位目录（chips 演进）。显式携带给 createTab（Kotlin 缺省本项目
  // 语义保留作兜底）。「非本项目弹窗二选」曾上真机（2026-11-10），用户拍板去掉，
  // 直接按激活标签目录开
  const handleNewTab = () => {
    const expected = currentSessionId
      ? currentWorkspacePath || projectPath
      : standbySource || linkedActiveWorkspacePath || projectPath
    sendToJava({ op: 'createTab', workspacePath: expected })
  }

  // 标题 fallback 链：列表内标题 > 手动改名持久化 > 最后已知标题缓存（跨目录浏览，
  // 多目录会话切目录后当前会话不在列表里）> 「新会话」占位 > sessionId 前缀。
  // 「新会话」占位（缺陷HQ 四轮真机：发消息后 header 变 sess_ 前缀）：新会话落目录
  // 合法但列表 scope 尚未切到落点时 currentSession 缺失，此前直接掉到 sess 前缀——
  // 空标题一律走 i18n 「新会话」占位，与 Java 标签 tooltip 同语义
  const rawSessionTitle =
    currentSession?.title ??
    (currentSessionId ? getPersisted(`zcode.sessionTitle.${currentSessionId}`) : null) ??
    (currentSessionId ? peekSessionTitle(currentSessionId) : null) ??
    ''
  const sessionTitle =
    rawSessionTitle || (currentSessionId ? t('chat.header.untitled') : '')

  // 目录徽标（多目录会话·变体A·方案A）：语义两态——有会话=会话归属目录（不随 chips
  // 漂移），待命=落位目录（随 chips 切换；取值链同 createSession/listSessions 的
  // activeWorkspacePath || projectPath——落位空串=本项目，新标签默认落本项目徽标同样
  // 显示，2026-11-02 真机）。本项目在存在关联目录时也显示（isProject 供金黄区分，
  // 2026-11-02 用户优化，金黄专属语义 2026-11-06 终审保留）；唯一目录（无关联）时
  // 本项目徽标无信息量，隐藏。
  // colorIndex=统一配色色板序号（Java 轮询分配，2026-11-02）：非本项目目录取映射，
  // 未命中（应答未达/旧包）null 回落默认主题色；与标签色块/历史页 chips 三处同源
  const wsColors = useStore((s) => s.wsColors)
  // 会话归属目录：worktree 会话=源工作区（meta 缺失时回落执行根，等列表刷新补 meta）
  const ownershipWs = wtMetaForCurrent?.sourceWorkspace || currentWorkspacePath
  const wsBadge = useMemo<{ dir: string; isProject: boolean; colorIndex: number | null } | null>(() => {
    // 待命落位归一（缺陷HQ）：托管根副本待命显示源工作区（反解未达短暂回退激活目录）
    const dir = currentSessionId ? ownershipWs : standbySource || linkedActiveWorkspacePath || projectPath
    if (!dir) return null
    const isProject =
      dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() ===
      projectPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (isProject && linkedWorkspaces.length === 0) return null
    return { dir, isProject, colorIndex: isProject ? null : resolveWsColorIndex(dir, wsColors) }
  }, [currentSessionId, ownershipWs, standbySource, linkedActiveWorkspacePath, projectPath, linkedWorkspaces, wsColors])

  // AI 重新生成标题：有真实用户消息才可生成；失败提示 6s 自动消失
  const canRegenerateTitle = useMemo(() => extractTitleExcerpt(messages) !== null, [messages])
  useEffect(() => {
    if (!sessionTitleRegenError) return
    const timer = setTimeout(clearSessionTitleRegenError, 6000)
    return () => clearTimeout(timer)
  }, [sessionTitleRegenError, clearSessionTitleRegenError])

  // JCEF OSR 残帧兜底（平台缺陷，PyCharm 2026.2 / JCEF 144 真机双向复现）：整页
  // 视图切换、全屏遮罩弹窗开合这类整屏内容变更后，Swing 侧会留着上一帧的局部像素，
  // 由宿主 forceRepaint 整帧重画并整帧拷贝（handleForceRepaint）。发的时机与合并见
  // utils/forceRepaint。首次挂载不发——页面新载入无残帧，且此时桥可能尚未注入。
  const prevViewRef = useRef(currentView)
  useEffect(() => {
    if (prevViewRef.current === currentView) return
    prevViewRef.current = currentView
    // 视图又切走时撤掉还没发出的请求，由下一个视图的 effect 重新排
    scheduleForceRepaint()
    return cancelForceRepaint
  }, [currentView])

  // 全屏遮罩弹窗开合同样触发（压缩摘要、子代理详情、大图预览等，见 FULLSCREEN_OVERLAY_SELECTOR）
  useEffect(() => watchFullscreenOverlays(), [])

  // 会话标题推给 Java 作标签 tooltip（标签本身保持「会话N」编号）。
  // workspacePath 同推驱动标签色块（统一配色 2026-11-02）：有会话=会话归属目录；
  // 待命=落位目录（**空标题推送**，Java 只挂图标不动 tooltip——新标签即有块）。
  // 标题发裸文本不拼【目录名】前缀：多工作区的目录 chip 色块由 Java 侧组 HTML tooltip
  // （用户定稿 2026-11-03：chip 样式对齐会话名下徽标，【】文字前缀废弃）。
  // 变化时防抖 500ms；只在本 webview 连接 Java 时发送（mock 丢弃）
  const lastPushedKeyRef = useRef('')
  // 推送目录轴：会话=归属目录（worktree 会话=源工作区，Java 据此算色块/tooltip chip）；
  // 待命=落位（托管根副本归一源目录，缺陷HQ；与 wsBadge/createSession 同源）
  const pushWsPath = currentSessionId
    ? ownershipWs || projectPath
    : standbySource || linkedActiveWorkspacePath || projectPath
  useEffect(() => {
    const effective = sessionTitle || (currentSessionId ? currentSessionId.slice(0, 12) : '')
    if (!effective && !pushWsPath) {
      lastPushedKeyRef.current = ''
      return
    }
    // 去重键=目录+全文：跨目录切同标题会话、待命落位切换都要重推
    const key = `${pushWsPath}\u0001${effective}`
    if (key === lastPushedKeyRef.current) return
    const timer = setTimeout(() => {
      lastPushedKeyRef.current = key
      sendToJava({
        op: 'setTabTitle',
        title: effective.slice(0, 50),
        sessionId: currentSessionId ?? undefined,
        // 目录：Java 据此算标签色块颜色与 tooltip 目录 chip（与徽标/chips 同一色板）
        workspacePath: pushWsPath || undefined,
        // 会话名首字符：无条件推送，采纳与否由 Java 判据决定（2026-11-06 扩展：
        // 「单工作区」从无关联目录扩为打开标签落目录唯一——该视图只有 Java 有，
        // webview 无法自知；判据不成立时 Java 侧仍用目录首字符）
        letter: effective ? firstCharUpper(effective) : undefined,
      })
    }, 500)
    return () => clearTimeout(timer)
  }, [sessionTitle, currentSessionId, pushWsPath])

  // 子代理运行态推给 Java：标签 ● 在主回合结束后仍随运行中的子代理保持点亮，
  // 子代理收尾才熄（否则标签看着像任务已结束）。sessionId 供 Java 配对防跨会话残留
  useEffect(() => {
    sendToJava({
      op: 'setTabSubagentRunning',
      running: tabSubagentRunning,
      sessionId: currentSessionId ?? undefined,
    })
  }, [tabSubagentRunning, currentSessionId])

  return (
    <div className="app">
      <ChatHeader
        currentView={currentView}
        sessionTitle={sessionTitle}
        wsBadge={wsBadge}
        onBack={() => setCurrentView('chat')}
        newSessionDisabled={currentSessionEmpty}
        onNewSession={handleNewSession}
        onNewTab={handleNewTab}
        onOpenBrowser={() => sendToJava({ op: 'toggleBrowserPane' })}
        onSearch={() => setSearchOpen(true)}
        onHistory={() => setCurrentView('history')}
        onSettings={() => setCurrentView('settings')}
        onTitleChange={(t) => {
          if (currentSessionId) renameSession(currentSessionId, t)
        }}
        onRegenerateTitle={() => {
          if (currentSessionId) regenerateSessionTitle(currentSessionId)
        }}
        canRegenerateTitle={canRegenerateTitle}
        regeneratingTitle={!!currentSessionId && titleRegeneratingSessionId === currentSessionId}
      />
      {/* 环境提醒条：仅 node/zcode.cjs 阻断异常时显示；browserHost 降级不上横幅
          （用户反馈扰民），收敛到 设置→浏览器 控制卡常驻提示 + 左栏图标置灰 */}
      <EnvBanner
        onGoSettings={() => {
          setPendingSettingsSection('env')
          setCurrentView('settings')
        }}
      />
      <div className="app__body">
        {/* chat 视图常驻挂载（切历史/设置时 display:none，保留消息滚动位置与输入草稿——
            InputBox 正文存于 contenteditable DOM，卸载即丢）*/}
        <div
          style={
            currentView === 'chat'
              ? { display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column', overflow: 'hidden' }
              : { display: 'none' }
          }
        >
          <BrowserSessionBanner
            onOpenSettings={() => {
              setPendingSettingsSection('automation')
              setCurrentView('settings')
            }}
          />
          <ChatView
            messages={messages}
            // 待命态（无会话）不渲染加载圈（缺陷FH 兜底）：loadingMessages 只应由
            // selectSession 在有会话时置位，若再漏清也只冻结欢迎页不冻结整标签
            loading={loadingMessages && !!currentSessionId}
            waiting={streaming}
            waitingSince={waitingSince ?? undefined}
            streamingMessageId={streamingMessageId}
            compacting={compacting}
            searchOpen={searchOpen}
            onSearchClose={() => setSearchOpen(false)}
          />
          <StatusPanel />
          {/* 会话额度横幅（耗尽/并发/服务商边界/限频/低额提醒）：错误触发 + 60s 额度轮询派生，
              窗口恢复或用户关闭后消失；只占 chat 列，错误详情仍在底部 lastError 条 */}
          <QuotaBanner />
          {/* 工具参数流停不下来的提示条：模型生成工具参数时陷入循环，普通工具满 120 秒、
              写入类按增长停滞满 120 秒出现并带停止入口，参数流结束或回合停止即消失
              （判定见 utils/toolInputStall）*/}
          <ToolInputStallBanner onStop={stopStreaming} />
          <InputBox
            onSend={(text, _filePaths, attachments) => sendMessage(text, attachments)}
            isStreaming={streaming}
            onStop={stopStreaming}
            currentModel={currentModel}
            onModelSelect={(modelId, providerId) => setModel(modelId, providerId)}
            onOpenAgentSettings={() => {
              setPendingSettingsSection('agents')
              setCurrentView('settings')
            }}
            onOpenModelSettings={() => {
              setPendingSettingsSection('models')
              setCurrentView('settings')
            }}
            onOpenAutomationSettings={() => {
              setPendingSettingsSection('automation')
              setCurrentView('settings')
            }}
            currentFileRef={currentFileRef}
          />
        </div>

        {currentView === 'history' && (
          <HistoryView
            sessions={sessions}
            sessionsLoading={sessionsLoading}
            archivedSessions={archivedSessions}
            archivedLoading={archivedLoading}
            currentSessionId={currentSessionId}
            // 打开会话弹窗主按钮随本标签运行态切换：回合运行中（含压缩中）默认新标签打开
            currentSessionRunning={streaming || compacting}
            onLocate={locateSessionTab}
            onLoadOpenTabs={listOpenTabs}
            onOpenNewTab={openSessionNewTab}
            onSelect={selectSession}
            onBack={() => setCurrentView('chat')}
            onArchive={archiveSession}
            onRestore={restoreSession}
            onDeleteArchived={deleteArchivedSession}
            onTogglePin={toggleSessionPin}
            pinnedSessionIds={pinnedSessionIds}
            unreadSessionIds={unreadSessionIds}
            onRefresh={loadSessions}
            onLoadArchived={loadArchivedSessions}
            linkedWorkspaces={linkedWorkspaces}
            wsColors={wsColors}
            activeWorkspacePath={linkedActiveWorkspacePath}
            projectWorkspacePath={projectPath}
            onSwitchWorkspace={switchWorkspace}
            onAddWorkspace={addLinkedWorkspace}
            onRemoveWorkspace={removeLinkedWorkspace}
            onReorderWorkspaces={reorderLinkedWorkspaces}
            onNewSession={() => {
              if (currentSessionId) {
                // 当前标签有会话：开新标签落位到浏览目录，不覆盖现有会话
                sendToJava({ op: 'createTab', workspacePath: linkedActiveWorkspacePath || projectPath })
              } else {
                // 当前标签已在待命态：就地进待命（落位=浏览目录），首条消息懒创建
                resetToNewSession()
                setCurrentView('chat')
              }
            }}
          />
        )}

        {currentView === 'settings' && <SettingsView onBack={() => setCurrentView('chat')} />}
      </div>

      {/* 冷启动载入提示（issue#57）："载入中、完成后自动恢复"不是错误，走黄色信息条
          而非红色错误条；就绪回执/历史落地/切会话时收起。与 lastNotice 各占一条，互不顶替 */}
      {coldBootNotice && (
        <div className="app__notice-bar" data-testid="cold-boot-notice">
          <span>⏳ {coldBootNotice}</span>
          <button className="app__error-close" onClick={clearColdBootNotice} aria-label={t('app.errorCloseAria')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}

      {lastNotice && (
        <div className="app__notice-bar">
          <span>⏳ {lastNotice}</span>
          <button className="app__error-close" onClick={clearNotice} aria-label={t('app.errorCloseAria')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}

      {lastError && (
        <div className="app__error-bar">
          <span>⚠️ {lastError}</span>
          <button className="app__error-close" onClick={clearError} title={t('app.errorClose')} aria-label={t('app.errorCloseAria')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}

      {/* 轻量 toast */}
      {toast && <div className="app__toast">{toast}</div>}

      {/* 浏览器缩放指示器（Ctrl+滚轮缩放时的百分比胶囊，点击/Ctrl+0 重置） */}
      <ZoomIndicator />

      {/* 驻留水位提醒（缺陷BA）：通栏信息条（与 notice-bar 同构）——悬浮 toast 在窄
          面板下被挤成窄卡多行且关闭钮悬空（六轮用户反馈），通栏能用满面板宽度；
          停留 14s 自动消失（上方 useEffect）*/}
      {residentPoolNotice && (
        <div className="app__notice-bar">
          <span>⚠️ {residentPoolNotice}</span>
          <button className="app__error-close" onClick={clearResidentPoolNotice} aria-label={t('app.errorCloseAria')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}

      {/* AI 标题重生成失败提示：6s 自动消失（上方 useEffect），可手动关闭 */}
      {sessionTitleRegenError && (
        <div className="app__notice-bar">
          <span>⚠️ {sessionTitleRegenError}</span>
          <button className="app__error-close" onClick={clearSessionTitleRegenError} aria-label={t('app.errorCloseAria')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}

      {/* 新建会话确认（issue #21，2026-11-10 收口为二选）：当前标签已有会话时确认覆盖。
          原第三选「新标签页打开」与 Header 新标签按钮重复，移除；落位忠于覆盖前会话目录
          （resetToNewSession 内同步）*/}
      {confirmNewSession && (
        <ConfirmDialog
          topAligned
          title={t('app.newSession.title')}
          message={t('app.newSession.message')}
          confirmText={t('app.newSession.confirm')}
          onConfirm={() => {
            setConfirmNewSession(false)
            resetToNewSession() // 延迟创建：先重置为待命态，首条消息触发建会话
          }}
          onCancel={() => setConfirmNewSession(false)}
        />
      )}

      {/* AskUserQuestion 弹窗 */}
      {askUser && (
        <AskUserDialog
          requestId={askUser.requestId}
          toolName={askUser.toolName}
          questions={askUser.questions}
          deadlineMs={askUser.deadlineMs}
          askedAt={askUser.askedAt}
          onClose={() => useStore.setState({ askUser: null })}
        />
      )}

      {/* 工作区钩子准入横幅（官方同款，v4 workspaceHookAdmission 投影；仅 chat 视图渲染） */}
      <WorkspaceHookAdmissionBanner
        visible={currentView === 'chat'}
        onGoReview={() => {
          setPendingSettingsSection('hooks')
          setCurrentView('settings')
        }}
      />

      {/* ExitPlanMode 计划审批面板（底部停靠，无超时等待） */}
      {exitPlanApproval && (
        <PlanApprovalDialog
          requestId={exitPlanApproval.requestId}
          plan={exitPlanApproval.plan}
          deadlineMs={exitPlanApproval.deadlineMs}
          askedAt={exitPlanApproval.askedAt}
          onClose={() => useStore.setState({ exitPlanApproval: null })}
        />
      )}

      {/* 工具权限审批弹窗（「变更前询问」模式，interaction/requestPermission）*/}
      {permissionRequest && (
        <PermissionApprovalDialog
          requestId={permissionRequest.requestId}
          toolName={permissionRequest.toolName}
          reason={permissionRequest.reason}
          options={permissionRequest.options}
          input={permissionRequest.input}
          riskLevel={permissionRequest.riskLevel}
          deadlineMs={permissionRequest.deadlineMs}
          onClose={() => useStore.setState({ permissionRequest: null })}
        />
      )}

      {/* 子代理详情弹窗（底部子代理栏 / Agent 工具卡点击打开，store 自管理开关）*/}
      <SubagentDetailDialog />
      {/* 子代理报告弹窗（与详情弹窗互斥切换：过程↔结论 来回切）*/}
      <SubagentReportDialog />
      {/* 通用 Markdown 预览弹窗（工具卡输出全文阅读，如 Skill 文档/网页工具结果；
          叠在详情弹窗之上的阅读层，关闭后详情仍在）*/}
      <MarkdownPreviewDialog />
      {/* AskUserQuestion 回看弹窗（消息流「询问用户」工具卡点击，只读回看问题与已选答案）*/}
      <AskUserReviewDialog />
      {/* 逐轮文件更改弹窗（B2 回合产物：更改条点击打开，含撤销该轮文件改动）*/}
      <TurnFileChangesDialog />
      {/* 手机远程配对弹窗（Header 手机图标打开，store 自管理开关）*/}
      <PairingDialog />
      {/* 版本更新弹窗（条件渲染：每次打开从最新版页开始；关闭即记已读当前版本）*/}
      {changelogOpen && (
        <ChangelogDialog
          onClose={() => {
            closeChangelog()
            setPersisted(CHANGELOG_LAST_SEEN_KEY, APP_VERSION)
          }}
        />
      )}
    </div>
  )
}
