/**
 * 输入区（cc-gui ChatInputBox 风格）
 *
 * - contenteditable div，多行，自动高度（4 行 ~ 240px）
 * - IME 安全的 Enter 发送（useKeyboard hook）
 * - 对话进行中仍可输入：Enter 入队（store sendMessage 分流），回合结束自动发送
 * - @文件引用（内联 chip + 补全下拉，文件夹条目带 / 尾标）
 * - /斜杠命令技能选择（行首 / 触发，磁盘扫描 skill/command；下拉分组展示，命令组排在技能组前优先匹配）
 * - 输入历史导航（useInputHistory：空输入 ArrowUp 回溯、ArrowDown 前进）
 * - 历史前缀幽灵补全（findHistorySuggestion：输入匹配历史前缀显示灰色后缀，Tab 采纳/Esc 关闭）
 * - 发送/停止 28×28 互斥（isStreaming ? codicon-debug-stop : codicon-send）
 * - 排队消息列表（卡片顶部，MessageQueue 组件：序号+预览+立即发送+删除）
 * - 引用 chips 区（技能+文件，对齐 cc-gui：MessageQueue 之下、ContextBar 之上，不贴输入框）
 *
 * 文件引用的两种形态（utils/inlineFileTags）：
 *   顶部 chip 栏：附件按钮选中（picker）→ 引用与正文无位置关系
 *   内联 chip：@ 补全选中、右键菜单发送（menu）、OS 拖拽（drag）插到光标处；
 *   手打/粘贴完整绝对路径（后跟空白符）自动转 chip——引用与正文有上下文关系，
 *   发送时序列化回 @路径
 *
 * / 技能选中后加到 SkillRef chip 列表（笔图标+技能名，紫色调），
 * 发送时拼回 /技能名 前缀（由 ZCode CLI 解析）。
 */

import { Fragment, useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useKeyboard } from '@/hooks/useKeyboard'
import { useInputHistory, findHistorySuggestion } from '@/hooks/useInputHistory'
import { useStore } from '@/store/useStore'
import { FileRef, splitReference } from './FileRef'
import { CurrentFileChip } from './CurrentFileChip'
import { SkillRef } from './SkillRef'
import { ModelSelect } from './ModelSelect'
import { PlanBadge } from './PlanBadge'
import { ThoughtLevelSelect } from './ThoughtLevelSelect'
import { ModeSelect } from './ModeSelect'
import { ContextRing } from './ContextRing'
import { MessageQueue } from './MessageQueue'
import { ScheduledMessages, AllScheduledPanel } from './ScheduledMessages'
import type { ScheduledMessageItem } from '@/store/useStore'
import { AgentSelect, AgentColorDot } from './AgentSelect'
import { SmartActionPopover } from './SmartActionPopover'
import { PromptEnhancerDialog } from './PromptEnhancerDialog'
import { sendToJava, onMessage, isInJcef } from '@/ipc/bridge'
import type { JavaResponse, SlashCommand, AgentDef, ImageAttachmentInput, SendAttachmentInput, CurrentFileAttachmentInput } from '@/types/messages'
import { insertChipAtCursor, insertCommandChipAtCursor, insertSessionChipAtCursor, insertSkillChipAtCursor, insertPasteChipAtCursor, convertCompletedPaths, convertCompletedSessionRefs, convertCompletedSkillRefs, matchSessionRefTrigger, serializeEditor, hasAnyInlineChip, pinCaretAfterChip, type CmdChipKind } from '@/utils/inlineFileTags'
import { matchSkillRefTrigger } from '@/utils/skillRefPattern'
import { fuzzyRank } from '@/utils/fuzzyMatch'
import { relativeTime } from '@/utils/time'
import { parseGoalCommand } from '@/utils/goalCommand'
import { KV_HYDRATED_EVENT, KV_DISABLED_EVENT } from '@/utils/persist'
import { draftScope, isDraftStoreReady, readComposerDraft, persistComposerDraft, clearComposerDraft, sanitizeDraftHtml } from '@/utils/composerDraft'
import { readEnhanceConfig, ENHANCE_CONFIG_CHANGED_EVENT } from '@/utils/enhanceConfig'
import { CUA_SKILL_NAME, sessionReferencesCua } from '@/utils/cuaTools'
import {
  BROWSER_CLAIM_GUIDE_SKILL,
  claimGuideI18nKey,
  insertBrowserClaimGuideAtFront,
  isBrowserClaimGuideUsable,
  removeBrowserClaimGuide,
  updateBrowserClaimGuideText,
  type BrowserClaimGuideDomRef,
  type BrowserClaimGuideSignal,
} from '@/utils/browserClaimGuide'
import { PastedTextPreview, type PastedTextItem } from './PastedTextRef'
import { readImageFile, decodeBase64Size, type ImageAttachmentResult } from '@/utils/imageAttachment'
import { matchCopiedMessageImages } from '@/utils/copiedMessageClipboard'
import { ImagePreview } from './ImagePreview'
import { appendSelectionBlock } from '@/utils/conversationSelections'
import { SelectionRefChip } from './SelectionRefChip'
import { PetStage } from '@/pet/PetStage'
import { petDockClearance, usePetDockLevel, useReplyDividerAbove } from '@/pet/dock'
import { standbyBarVisible } from '@/utils/worktreeSource'
import '../styles/input-box.less'
import '../styles/agent-select.less'
import '../styles/cua-entry.less'
import '../styles/conversation-selection.less'

/** 内联 chip hover tooltip 的 DOM 节点 id（挂 document.body）*/
const INLINE_CHIP_TIP_ID = 'zcode-inline-chip-tip'

/**
 * 编辑器是否处于可见状态（用于判断 textToInput 能否安全 focus/execCommand）：
 * 优先用 checkVisibility；旧环境/测试环境回退逐级查 computed display。
 */
function isEditorVisible(el: HTMLElement): boolean {
  const check = (el as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility
  if (typeof check === 'function') return check.call(el)
  let node: HTMLElement | null = el
  while (node) {
    if (node.style?.display === 'none' || window.getComputedStyle(node).display === 'none') return false
    node = node.parentElement
  }
  return true
}

/** 草稿存储可用于恢复/追加判定：JCEF 内等 kv 水合完成；dev/测试本地存储即权威源 */
function isDraftReadyForInsert(): boolean {
  return isDraftStoreReady() || !isInJcef()
}

/** 输入框内的图片附件（压缩载荷 + 本地 id）*/
interface ImageAttachment extends ImageAttachmentResult {
  id: string
}

/** / 下拉条目：命令/技能（SlashCommand）+ 子智能体（kind='agent'，选择=设发送目标）*/
type SlashItem =
  | SlashCommand
  | { name: string; description: string; kind: 'agent'; agent: AgentDef }

/**
 * 内置命令元数据（goal 前端独有需前置条目；init/compact 由 Kotlin 扫描器内置
 * 清单提供——SlashCommandScanner BUILTIN_COMMANDS，注入专属图标与 i18n 描述后
 * 下拉即生效，扫描条目本身无 icon 字段曾致下拉图标不生效）。init 用户拍板用
 * 通用命令图标（无 icon，兜底终端绿）。i18n 描述见 chat.builtinCommands.*。
 */
const BUILTIN_COMMANDS: { name: string; icon?: string }[] = [
  { name: 'goal', icon: 'codicon-target' },
  { name: 'init' },
  { name: 'compact', icon: 'codicon-fold' },
]

/**
 * 粘贴折叠阈值：≥10 行或 ≥500 字符的粘贴文本折叠为光标处内联粘贴 chip
 * （点击预览全文，issue #22②），不进输入框正文（撑爆编辑区影响阅读），
 * 发送时在 chip 位置展开原文。正常短句/几行说明不受影响。
 * 量级参考 GitHub Copilot Chat 的 Pasted 折叠行为。
 */
const PASTE_COLLAPSE_LINES = 10
const PASTE_COLLAPSE_CHARS = 500

/**
 * chip 显示的 ref（`@path` / `@path#L10` / `@path#L10-20`）→ 当前文件上下文附件
 * 描述。行号区间解析自 ref 后缀（EditorContextTracker buildLineReference 产物）；
 * 无行号 = 整文件。纯函数放模块级：doSend 唯一拼点调用，spec 可直接断言产物。
 */
function parseCurrentFileAttachment(ref: string): CurrentFileAttachmentInput {
  const { file, lines } = splitReference(ref.replace(/^@/, ''))
  const m = lines?.match(/^L(\d+)(?:-(\d+))?$/)
  return {
    kind: 'currentFile',
    path: file,
    ...(m ? { lineStart: Number(m[1]), lineEnd: Number(m[2] ?? m[1]) } : {}),
  }
}

/** 电脑操作入口 chip 对应的技能名（权威定义在 utils/cuaTools，此处转发导出便于 spec 断言）*/
export { CUA_SKILL_NAME }

interface Props {
  /** 发送回调（文本 + 引用文件路径列表 + 附件：图片内联 / 当前文件上下文描述）*/
  onSend: (text: string, filePaths: string[], attachments: SendAttachmentInput[]) => void
  /** 是否正在生成（显示停止按钮）*/
  isStreaming?: boolean
  /** 停止生成回调 */
  onStop?: () => void
  /** 是否禁用（无会话等）*/
  disabled?: boolean
  /** placeholder */
  placeholder?: string
  /** 当前会话模型（null 时 ModelSelect 回退消息推断）*/
  currentModel?: { modelId: string; providerId: string } | null
  /** 切换模型回调 */
  onModelSelect?: (modelId: string, providerId: string) => void
  /** 打开设置页「子智能体」管理（AgentSelect 下拉「管理」入口）*/
  onOpenAgentSettings?: () => void
  /** 团队计费提醒条「去配置」：跳设置页模型管理（跳转意图经 store 传递） */
  onOpenModelSettings?: () => void
  /** 智能操作弹层「浏览器设置」：跳设置页「智能操作」分区 */
  onOpenAutomationSettings?: () => void
  /** 当前打开文件 ref（`@path` / `@path#L10` / `@path#L10-20`）；null = 无文件 */
  currentFileRef?: string | null
}

export function InputBox({ onSend, isStreaming = false, onStop, disabled = false, placeholder, currentModel, onModelSelect, onOpenAgentSettings, onOpenModelSettings, onOpenAutomationSettings, currentFileRef = null }: Props) {
  const { t } = useTranslation()
  const editorRef = useRef<HTMLDivElement>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  /** 输入卡片根元素：像素宠物舞台的 composer 地面线锚点 */
  const inputCardRef = useRef<HTMLDivElement>(null)
  /** 输入区根元素：量顶上分隔线的位置（宠物站在输入卡上时让位给回复的底部分隔线） */
  const areaRef = useRef<HTMLDivElement>(null)
  /** 当前 tooltip 宿主的内联 chip（删除 chip 后清理残留 tooltip 用）*/
  const tipChipRef = useRef<HTMLElement | null>(null)
  const [fileRefs, setFileRefs] = useState<string[]>([])
  const [skillRefs, setSkillRefs] = useState<SlashCommand[]>([])
  /** 粘贴 chip 原文映射（id→text，chip DOM 只带 data-paste-id——原文可能很大不进属性；
   *  发送序列化按位展开、clearEditor/发送后清空，Backspace 删 chip 的残留条目随之回收）*/
  const pasteTextsRef = useRef(new Map<string, string>())
  /** 粘贴的图片附件（压缩后的 base64 载荷），发送时随消息走 attachments 协议 */
  const [images, setImages] = useState<ImageAttachment[]>([])
  /** 正在大图预览的图片（输入框附件缩略图点击）*/
  // 大图预览的附件下标（null=关闭；预览 overlay 挡住输入区，打开期间 images 稳定）
  const [previewImageIdx, setPreviewImageIdx] = useState<number | null>(null)
  /** 正在预览的粘贴文本 id（null = 弹窗关闭）*/
  const [previewPasteId, setPreviewPasteId] = useState<string | null>(null)
  const [hasText, setHasText] = useState(false)
  /** 输入框高度（拖拽调整，null = 自适应）*/
  const [inputHeight, setInputHeight] = useState<number | null>(null)

  /**
   * 当前文件上下文 chip 勾选态（store 单源——2026-10-08 从本组件局部 state 抬入：
   * 「新建会话自动点亮」设置需要跨组件写入点，见 useStore currentFileEnabled；
   * CurrentFileChip 仍为 prop-driven 纯展示组件）。
   * 勾选只管下一条消息：doSend 发送成功即自动取消（发完即关，2026-10-08 拍板）——
   * 附件全文经 history 持久化留在会话里，后续轮次 AI 仍可见，无需每轮重发；
   * 切去别的文件查看也不会被下一轮误带。想让 AI 看新版/新选区时重新勾一下即可。
   * 勾选同时是发送闸门：勾选且 ref 非空时 doSend 把 ref 派生为当前文件上下文
   * 附件描述（与 chip 显示同一取值表达式，见 doSend 末尾）。
   */
  const currentFileEnabled = useStore((s) => s.currentFileEnabled)
  const setCurrentFileEnabled = useStore((s) => s.setCurrentFileEnabled)
  // 划词引用（调研 ⑩）：输入框引用条 pill（独立组件，popover 自持状态）+ 发送拼块 + 发送后清空
  const conversationSelections = useStore((s) => s.conversationSelections)
  const removeConversationSelection = useStore((s) => s.removeConversationSelection)
  const clearConversationSelections = useStore((s) => s.clearConversationSelections)
  /** 工作区路径（CurrentFileChip tooltip 显示相对路径用）*/
  const projectPath = useStore((s) => s.projectPath)
  // 多目录会话·变体A：目录标识已迁移至 ChatHeader 标题下方（用户定稿 2026-10-28），
  // 输入框底部不再展示

  // @ 补全状态
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionFiles, setMentionFiles] = useState<string[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)

  // # 会话引用补全状态（2026-09-10：# 触发近期会话列表，选中插内联 chip，
  // 序列化 [#标题](#sess_id) 随正文发送，模型侧 ReadSessionContext 工具拉取上下文）
  const [sessQuery, setSessQuery] = useState<string | null>(null)
  const [sessIndex, setSessIndex] = useState(0)

  // $ 技能提及补全状态（对齐官方 MentionPlugin 三 trigger：@文件/$技能/#会话；
  // ¥/￥ 归一为 $ 触发。选中插 cmd-ref--skill 内联 chip，序列化 [$名称](路径)）
  const [skillQuery, setSkillQuery] = useState<string | null>(null)
  const [skillIndex, setSkillIndex] = useState(0)

  // / 斜杠命令补全状态
  const [slashQuery, setSlashQuery] = useState<string | null>(null)
  const [slashItems, setSlashItems] = useState<SlashCommand[]>([])
  const [slashIndex, setSlashIndex] = useState(0)
  /** 首次加载缓存（会话切换不重复请求磁盘）*/
  const slashCacheRef = useRef<SlashCommand[] | null>(null)

  // 智能操作入口（当前文件 chip 左侧，设置页双开关都开才显示）：点击开快捷弹层
  // （第一项=插入 zcgui-computer-use 技能，后面=可认领的浏览器标签页）
  const cuaEnabled = useStore((s) => s.cuaEnabled)
  const cuaInputButton = useStore((s) => s.cuaInputButton)
  // 认领指引信号序号（仅取原始值，避免返回新对象触发无限重渲染）
  const claimGuideSeq = useStore((s) => s.browserClaimGuide?.seq ?? 0)
  const [smartOpen, setSmartOpen] = useState(false)
  const smartEntryRef = useRef<HTMLDivElement>(null)
  /** listCommands 在途补插标记：点击时技能清单可能还没拉过（懒加载），响应到达后补插*/
  const pendingCuaInsertRef = useRef(false)
  /** 认领指引技能清单懒加载挂起：只保留最新一次同步，commands 回包后按清单补插/裸名兜底 */
  const pendingClaimGuideSkillRef = useRef<{ guide: BrowserClaimGuideSignal; focus: boolean } | null>(null)
  /** 认领指引隐藏视图/草稿水合前暂存（独立 ref，不复用 textToInput 的 pendingTextInputRef） */
  const pendingClaimGuideHiddenRef = useRef<BrowserClaimGuideSignal | null>(null)
  /** 已插入认领指引的 DOM 引用（原地更新数量/浏览器名、全部交还移除用） */
  const claimGuideDomRef = useRef<BrowserClaimGuideDomRef | null>(null)
  /** 最新 applyClaimGuide 闭包（commands 监听 effect 声明早于函数定义，经 ref 取当次渲染闭包） */
  const applyClaimGuideLatestRef = useRef<
    (guide: BrowserClaimGuideSignal, focus: boolean, skillOverride?: SlashCommand | null) => void
  >(() => {})
  /** 前端未就绪/输入框不可见期间暂存的 textToInput 正文（就绪后按序追加，草稿不丢）*/
  const pendingTextInputRef = useRef<string[]>([])
  /** 水合兜底定时器：持久层极端失败无事件时，超时后仍允许追加（避免正文永挂队列）*/
  const pendingTextInputTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const forceFlushTextInputRef = useRef(false)
  // 入口常亮（会话已进电脑控制上下文的状态反馈）：输入框装了 CUA 技能 chip，
  // 或本会话引用过（用户发过技能 chip / AI 调过 Skill 或 CUA 工具）。selector
  // 返回原语布尔——流式期间 messages 引用虽每批变化，布尔不变不触发重渲染；
  // 回扫函数自带 ref 缓存，同一 messages 引用不重扫
  const [cuaChipLoaded, setCuaChipLoaded] = useState(false)
  const sessionCuaActive = useStore((s) => sessionReferencesCua(s.messages))
  const cuaActive = cuaChipLoaded || sessionCuaActive
  useEffect(() => {
    // 编辑器 DOM 不是 React 状态（chip 走 DOM 插入/删除/草稿回填多处变更），
    // 挂 MutationObserver 统一跟踪，免去逐插入点同步（漏点即状态漂移）
    const el = editorRef.current
    if (!el) return
    const sync = () =>
      setCuaChipLoaded(!!el.querySelector(`[data-skill="1"][data-cmd="${CUA_SKILL_NAME}"]`))
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(el, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [])

  // 弹层显隐约束：开关关闭时收起；打开期间点外部/Escape 关闭（点弹层与入口内部不关）
  useEffect(() => {
    if (cuaEnabled !== true || !cuaInputButton) setSmartOpen(false)
  }, [cuaEnabled, cuaInputButton])

  useEffect(() => {
    if (!smartOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (smartEntryRef.current?.contains(e.target as Node)) return
      setSmartOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSmartOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [smartOpen])

  /** 历史前缀幽灵补全后缀（cc-gui data-completion-suffix 同款，Tab 采纳）*/
  const [ghostSuffix, setGhostSuffix] = useState('')

  const { handleKeyDown, handleCompositionEnd } = useKeyboard({
    onSend: doSend,
    // streaming 中不禁用：Enter 走 sendMessage 入队（回合结束自动发送）
    disabled,
  })

  /**
   * 兜底清理 tooltip：chip 宿主已脱离 DOM 时直接移除挂 body 的悬浮层。
   * 程序改写编辑器 DOM（发送清空/历史回填/队列回填/切会话恢复）与 Backspace
   * 整体删 chip 都不触发 mouseout，tooltip 不会自清，各汇点主动调用。
   */
  const hideTipIfChipGone = useCallback(() => {
    const tip = document.getElementById(INLINE_CHIP_TIP_ID)
    if (tip && tipChipRef.current && !tipChipRef.current.isConnected) {
      tip.remove()
      tipChipRef.current = null
    }
  }, [])

  // ============ 输入历史导航（cc-gui useInputHistory）============
  const getText = useCallback(() => editorRef.current?.innerText ?? '', [])

  /** 历史回填：innerText 赋值（\n 自动转 <br>）+ 光标移末尾 + 关闭补全 */
  const setTextFromHistory = useCallback((text: string) => {
    const el = editorRef.current
    if (!el) return
    el.innerText = text
    // innerText 赋值整体替换旧内容（含内联 chip），不触发 mouseout → 悬停中的
    // tooltip 残留（↑↓ 导航时鼠标可同时悬在 chip 上，键盘鼠标并行）
    hideTipIfChipGone()
    setHasText(!!text.trim())
    // 回填不算输入行为，直接关闭 @ / / 补全与幽灵建议（程序赋值不触发 onInput）
    setMentionQuery(null)
    setMentionFiles([])
    setSlashQuery(null)
    setGhostSuffix('')
    // 历史文本里的 @绝对路径 / #sess_ 会话引用 / $技能提及 回显为内联 chip（includeTrailing：回填内容已完整）
    convertCompletedPaths(el, true)
    convertCompletedSessionRefs(el, (id) => sessionTitleResolverRef.current(id))
    convertCompletedSkillRefs(el, skillPathResolverRef.current)
    placeCursorEnd(el)
  }, [])

  const { record, resetNav, handleHistoryKeyDown } = useInputHistory({
    getTextContent: getText,
    setText: setTextFromHistory,
  })

  // 历史跨会话共享（persist 通道），切会话仅重置导航位置
  const sessionId = useStore((s) => s.currentSessionId)
  // worktree 待命条（0.4.6，spec #52）：仅待命（无会话）且 CLI 支持时渲染；
  // 开关（起点恒当前 HEAD，2026-11-14 简化定案），发送首条消息时 Java 拦截编排（进度/失败三键见 worktreeProgress）
  const worktreeStandby = useStore((s) => s.worktreeStandby)
  const worktreeEnabled = useStore((s) => s.worktreeEnabled)
  // 懒创建绑定（2026-11-15）：新建会话直推的既有副本绑定——待命条整条隐藏（header ⎇
  // chip 已表达绑定），防「⎇ 开关再建一个新副本」的歧义；Java 拦截以面板规格为准
  const worktreeVisible = useStore(standbyBarVisible)
  const worktreeCreating = useStore((s) => s.worktreeCreating)
  const worktreeErrorCode = useStore((s) => s.worktreeErrorCode)
  const setWorktreeEnabled = useStore((s) => s.setWorktreeEnabled)
  const retryWorktreeFailed = useStore((s) => s.retryWorktreeFailed)
  const sendWithoutWorktree = useStore((s) => s.sendWithoutWorktree)
  const cancelWorktreeFailed = useStore((s) => s.cancelWorktreeFailed)
  const discardPendingFirst = useStore((s) => s.discardPendingFirst)
  const pendingFirstMessage = useStore((s) => s.pendingFirstMessage)
  const pendingFirstAttachments = useStore((s) => s.pendingFirstAttachments)
  const loadWorktreeState = useStore((s) => s.loadWorktreeState)
  // 起点说明气泡钉住态（2026-11-13 反馈：悬浮之外点击也要能看到文字）
  const [worktreeNoteOpen, setWorktreeNoteOpen] = useState(false)
  // 探测作用域 = 待命落位目录（缺陷HQ 三轮真机：挂载瞬间 store 尚未 init，激活目录还是
  // 空串——空串探测只能回退项目根，副本作用域反解丢失；目录落定/chips 切换须重探）
  const worktreeProbeWs = useStore((s) => s.activeWorkspacePath || s.projectPath || '')
  useEffect(() => {
    // 待命态挂载即探测一次，落位目录变化重探（client 实例级缓存 supported，开销仅 git 检查）
    if (!worktreeProbeWs) return
    loadWorktreeState()
  }, [loadWorktreeState, worktreeProbeWs])
  // 待执行定时任务总数（全项目，Java 权威列表镜像）——日历按钮角标
  const scheduledCount = useStore((s) => s.scheduledMessages.length)
  // 引导中的插队消息（排队卡片「引导」按钮发起，事件驱动清除）——chip 展示
  const steerPending = useStore((s) => s.steerPending)
  // 撤回引导（chip ✕）：v4 deleteQueueItem 撤销在途注入/服务端队列条目
  const cancelSteer = useStore((s) => s.cancelSteer)
  // 底部状态栏折叠开关（工具条右侧按钮，收起/展开 StatusPanel 本体）
  const statusPanelCollapsed = useStore((s) => s.statusPanelCollapsed)
  const toggleStatusPanel = useStore((s) => s.toggleStatusPanel)
  // 像素宠物的站位：状态卡展开着时宠物停在卡顶、站位让在卡上方；折叠后宠物落回输入卡上沿，
  // 站位改在输入区让，两处等高——以折叠后为准（没停靠为 0）
  const petDockLvl = usePetDockLevel()
  const petOnCard = statusPanelCollapsed && petDockLvl > 0
  const petHandleClearance = petOnCard ? petDockClearance(petDockLvl) : 0
  // 宠物站在输入卡上时，最后一条回复的底部分隔线还露在上方，输入区自己的分隔线就让给它
  const replyDividerAbove = useReplyDividerAbove(areaRef, petOnCard)
  // 宠物站在状态卡上沿（展开）时，worktree 待命条挪进卡上方的站位，不再在卡下单占一行：
  // 渲染进状态卡根节点下。状态卡是 App 里的兄弟组件，挂载后才有节点，所以在布局副作用里找
  // （折叠/展开、待命条显隐、宠物开关都会重新触发）
  const standbyInBand = !statusPanelCollapsed && petDockLvl > 0 && worktreeVisible
  const [standbyHost, setStandbyHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const area = areaRef.current
    setStandbyHost(
      standbyInBand ? area?.parentElement?.querySelector<HTMLElement>('.status-panel') ?? null : null,
    )
  }, [standbyInBand, areaRef])
  // 手机远程 relay 状态——入口图标颜色联动（绿=手机已连接，黄=运行中等待扫描）
  const remoteState = useStore((s) => s.remoteState)
  useEffect(() => {
    resetNav()
    setGhostSuffix('')
  }, [sessionId, resetNav])

  // ============ 子智能体选择（发送时消息前置 @<name>）============
  const agents = useStore((s) => s.subagentDefs)
  const selectedAgent = useStore((s) => s.selectedAgent)
  const selectAgentAction = useStore((s) => s.selectAgent)
  // 目标模式（/goal 前缀拦截转控制意图）
  const goalManage = useStore((s) => s.goalManage)

  // ============ # 会话引用（近期会话补全数据源）============
  // 列表已双层过滤 side/subagent 会话（session/list 服务端滤 + sess_subagent 前缀滤），
  // 这里再排除当前会话自身；上限 20 条对齐桌面端每 workspace 配额
  const sessions = useStore((s) => s.sessions)
  const loadSessionsAction = useStore((s) => s.loadSessions)

  // ============ 模型图片能力（带图发送提示）============
  const models = useStore((s) => s.models)
  /** 当前模型是否支持图片输入（GLM 套餐 modalities.input 仅 text → false；
   *  服务端会把图片剥离成文字占位，模型看不到图——提示用户避免误以为已发出）*/
  const currentModelSupportsImages = useMemo(() => {
    if (!currentModel) return true // 未选模型不打扰（发送本身也会被拦）
    return models.some(
      (m) =>
        m.providerId === currentModel.providerId &&
        m.modelId === currentModel.modelId &&
        m.supportsImages === true,
    )
  }, [models, currentModel])

  // ============ 团队计费提醒（issue #8）============
  // 客户端选中团队套餐但未配覆盖：实际按个人套餐 key 计费（构造出口优先级可证），
  // 黄色提醒 + 直达模型管理配置团队 key；配好覆盖后 listModels 刷新自动消隐
  const teamPlanNoOverride = useStore((s) => s.teamPlanNoOverride)

  // ============ 提示词润色 ============
  const enhancing = useStore((s) => s.enhancing)
  const enhanceDialogOpen = useStore((s) => s.enhanceDialogOpen)
  const enhanceResult = useStore((s) => s.enhanceResult)
  const enhancePromptAction = useStore((s) => s.enhancePrompt)
  const closeEnhanceDialog = useStore((s) => s.closeEnhanceDialog)
  const cancelEnhanceAction = useStore((s) => s.cancelEnhance)
  const clearEnhanceResult = useStore((s) => s.clearEnhanceResult)

  // 功能开关（设置→行为，默认关闭）：按钮仅在开启时渲染。初始读 localStorage，
  // 三路重读保状态正确——KV_HYDRATED/KV_DISABLED（启动权威值写回后）、
  // 同标签设置页改动事件、跨标签 storage 同步
  const [enhanceEnabled, setEnhanceEnabled] = useState(() => readEnhanceConfig().enhanceEnabled)
  useEffect(() => {
    const reread = () => setEnhanceEnabled(readEnhanceConfig().enhanceEnabled)
    window.addEventListener(KV_HYDRATED_EVENT, reread)
    window.addEventListener(KV_DISABLED_EVENT, reread)
    window.addEventListener(ENHANCE_CONFIG_CHANGED_EVENT, reread)
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'zcode.enhance.config') reread()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, reread)
      window.removeEventListener(KV_DISABLED_EVENT, reread)
      window.removeEventListener(ENHANCE_CONFIG_CHANGED_EVENT, reread)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  // 悬浮提示：JCEF 不渲染原生 title（ModelSelect 悬停信息卡同款坑），走
  // createPortal + fixed 挂 body；有文本=功能说明、空输入=引导文案
  const [enhanceHovered, setEnhanceHovered] = useState(false)
  const [enhanceTipPos, setEnhanceTipPos] = useState<{ left: number; bottom: number } | null>(null)
  const enhanceBtnRef = useRef<HTMLButtonElement>(null)
  const enhanceTipRef = useRef<HTMLDivElement>(null)
  const enhanceTipText = hasText ? t('enhance.tooltip') : t('enhance.tooltipDisabled')

  // 渲染后量宽定位：左对齐按钮、越界右移，弹上方（按钮在底部栏）——ModelSelect 同款
  useLayoutEffect(() => {
    if (!enhanceHovered) {
      setEnhanceTipPos(null)
      return
    }
    const b = enhanceBtnRef.current?.getBoundingClientRect()
    const tip = enhanceTipRef.current
    if (!b || !tip) return
    const left = Math.max(8, Math.min(b.left, window.innerWidth - tip.offsetWidth - 8))
    const bottom = window.innerHeight - b.top + 6
    setEnhanceTipPos((prev) => (prev && prev.left === left && prev.bottom === bottom ? prev : { left, bottom }))
  }, [enhanceHovered])

  // 空/禁用态的引导提示依赖 hover 事件可达：React 对 disabled 表单元素屏蔽合成
  // onMouseEnter（shouldPreventMouseEvent），须挂原生监听；配合 less :disabled
  // { pointer-events: auto } 恢复命中后，JCEF/Chromium 才会对灰按钮派发 mouseenter。
  // 依赖 enhanceEnabled：默认关闭时按钮不在 DOM（ref 为 null），开启后重挂监听
  useEffect(() => {
    const btn = enhanceBtnRef.current
    if (!btn) return
    const enter = () => setEnhanceHovered(true)
    const leave = () => setEnhanceHovered(false)
    btn.addEventListener('mouseenter', enter)
    btn.addEventListener('mouseleave', leave)
    return () => {
      btn.removeEventListener('mouseenter', enter)
      btn.removeEventListener('mouseleave', leave)
    }
  }, [enhanceEnabled])

  /** 润色按钮：取编辑器正文（与 doSend 同源的序列化）。流式中不禁用（润色只作用于
   *  输入框正文，独立 generateText 通道与会话流互不干扰）；润色在途中再点=重新打开
   *  弹窗复用在途请求（store 内分流），不重发；空文本交 store 拦截 */
  function handleEnhanceClick() {
    const text = serializeEditor(editorRef.current ?? document.createElement('div'), {
      pasteText: pasteTextResolver,
    }).replace(/\s+$/, '')
    if (!text.trim()) return
    enhancePromptAction(text)
  }

  /** 使用润色结果：整体替换编辑器正文。清空后复用 insertPlainText（与粘贴同规则，
   *  issue #22：长结果折叠为内联粘贴 chip 防撑满输入框，原文存映射发送时按位展开；
   *  短结果纯文本落地并触发路径/会话引用转 chip），hasText 由其两分支各自维护 */
  function applyEnhanced(text: string) {
    const el = editorRef.current
    if (el) {
      el.innerHTML = ''
      // 光标先落编辑器（focus）：insertPasteChipAtCursor 的 range 兜底与
      // execCommand('insertText') 均依赖焦点/光标在编辑器内
      placeCursorEnd(el)
      insertPlainText(text)
      setMentionQuery(null)
      setMentionFiles([])
      setSlashQuery(null)
      setSessQuery(null)
      setSkillQuery(null)
      setGhostSuffix('')
    }
    clearEnhanceResult()
  }

  // ============ 定时消息（弹窗独立输入提示词，不与输入框内容绑定；纯客户端调度） ============
  const [scheduleOpen, setScheduleOpen] = useState(false)
  // 弹窗两态：form=定时表单（新建/改时间），list=全部定时任务（跨会话聚合可见）
  const [scheduleView, setScheduleView] = useState<'form' | 'list'>('form')
  const [rescheduleTarget, setRescheduleTarget] = useState<ScheduledMessageItem | null>(null)
  // 弹窗内的提示词输入（独立于编辑器；待命态/新标签同样可用）
  const [scheduleText, setScheduleText] = useState('')
  // 执行模型（providerId+modelId 精确对；null = 跟随会话当前模型，执行时清单里已下架则默认兜底）
  const [scheduleModel, setScheduleModel] = useState<{ providerId: string; modelId: string } | null>(null)
  const [modelOpen, setModelOpen] = useState(false)
  // datetime-local 值（预设点击后同步回填，用户可在其上微调）
  const [scheduleValue, setScheduleValue] = useState('')
  const [activePreset, setActivePreset] = useState<string | null>(null)
  // 「在新会话中执行」勾选（新建专用，改时间不改归属）：勾选=先建真实会话再挂任务（复用待命态路径）
  const [scheduleNewSession, setScheduleNewSession] = useState(false)
  // 执行模型下拉按供应商分组（行为设置润色模型同款结构）
  const scheduleModelGroups = useMemo(() => {
    const map = new Map<string, typeof models>()
    for (const m of models) {
      const arr = map.get(m.providerId) ?? []
      arr.push(m)
      map.set(m.providerId, arr)
    }
    return [...map.entries()]
  }, [models])

  /** 预设档位 → 绝对时间：常用相对间隔（1/5/30 分钟、1 小时；与日期选择同一行） */
  function resolvePreset(key: string): Date {
    const offsetsMs: Record<string, number> = {
      in1m: 60_000,
      in5m: 5 * 60_000,
      in30m: 30 * 60_000,
      in1h: 3_600_000,
    }
    return new Date(Date.now() + (offsetsMs[key] ?? 0))
  }

  function toDatetimeLocal(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  /** 打开新建表单（清空态）：list 视图「新建」按钮与日历无任务入口共用 */
  function openScheduleForm() {
    setRescheduleTarget(null)
    setScheduleView('form')
    setScheduleText('')
    setScheduleModel(null)
    setModelOpen(false)
    setScheduleValue('')
    setActivePreset(null)
    setScheduleNewSession(false)
  }

  function openSchedulePicker() {
    // 有待执行任务（角标亮起）→ 直达全部定时任务列表；没有 → 直接新建表单。
    // 打开即对账：广播丢帧时（后台唤起窗口）镜像可能滞后，重拉保证列表所见即权威
    useStore.getState().refreshScheduledList()
    openScheduleForm()
    if (scheduledCount > 0) setScheduleView('list')
    setScheduleOpen(true)
  }

  function openReschedulePicker(item: ScheduledMessageItem) {
    setRescheduleTarget(item)
    setScheduleText(item.text)
    setScheduleModel(item.providerId && item.modelId ? { providerId: item.providerId, modelId: item.modelId } : null)
    setModelOpen(false)
    setScheduleValue(toDatetimeLocal(new Date(item.fireAt)))
    setActivePreset(null)
    setScheduleView('form')
    setScheduleOpen(true)
  }

  function closeSchedulePicker() {
    setScheduleOpen(false)
    setRescheduleTarget(null)
    setScheduleView('form')
    setScheduleText('')
    setScheduleModel(null)
    setModelOpen(false)
    setScheduleValue('')
    setActivePreset(null)
    setScheduleNewSession(false)
  }

  function pickPreset(key: string) {
    setActivePreset(key)
    setScheduleValue(toDatetimeLocal(resolvePreset(key)))
  }

  /** 确认定时：新建=弹窗内独立输入的提示词（不动输入框）；改时间=可同时编辑提示词与执行模型 */
  function confirmSchedule() {
    const fireAt = scheduleValue ? new Date(scheduleValue).getTime() : 0
    if (!fireAt || Number.isNaN(fireAt)) return
    const text = scheduleText.trim()
    if (!text) return
    // 执行模型（null = 跟随会话）；清单里已失效（下架/订阅过期）提交时按跟随会话落库，
    // 与执行时默认兜底同语义；providerId+modelId 精确对（内置双套餐同 modelId 靠 providerId 区分）
    const picked =
      scheduleModel && models.some((m) => m.providerId === scheduleModel.providerId && m.modelId === scheduleModel.modelId)
        ? scheduleModel
        : null
    if (rescheduleTarget) {
      sendToJava({
        op: 'scheduledReschedule',
        id: rescheduleTarget.id,
        fireAt,
        text,
        providerId: picked?.providerId ?? '',
        modelId: picked?.modelId ?? '',
      })
      closeSchedulePicker()
      return
    }
    if (scheduleNewSession || !sessionId) {
      // 勾选「在新会话中执行」（或待命态无会话）：先建真实会话再落库（空串待命项无法区分归属
      // 也没有可跳转的会话）。当前标签已有会话时 keepCurrent 后台建会话、不切换视图（防覆盖
      // 正在看的会话），新会话由到点分派时 openSessionTab 开标签承载；待命态维持切为宿主
      useStore
        .getState()
        .createSessionForSchedule(text, fireAt, picked?.providerId, picked?.modelId, scheduleNewSession && !!sessionId)
    } else {
      sendToJava({
        op: 'scheduledCreate',
        sessionId,
        workspacePath: useStore.getState().currentWorkspacePath || useStore.getState().projectPath,
        text,
        fireAt,
        ...(picked ? { providerId: picked.providerId, modelId: picked.modelId } : {}),
      })
    }
    closeSchedulePicker()
  }

  // ============ 发送 ============
  /** serializeEditor 的粘贴原文 resolver（chip DOM 只带 id，发送时按位展开原文）*/
  function pasteTextResolver(id: string): string | undefined {
    return pasteTextsRef.current.get(id)
  }

  /**
   * 组装引用前缀文本：子智能体引用拼最前（@名称，主 Agent 据此调度该子智能体——
   * 2026-08-23 协议实测），技能引用次之（/技能名），顶部文件引用（@路径）再次，
   * 正文（含内联引用与内联粘贴原文，均按编辑器内位置展开）最后。
   * 发送与定时共用的文本终态（定时不支持图片，图片引导只在 doSend 里追加）。
   */
  function assembleRefsText(text: string): string {
    const parts: string[] = []
    if (selectedAgent) {
      parts.push(`@${selectedAgent.name}`)
    }
    if (skillRefs.length > 0) {
      parts.push(skillRefs.map((s) => `/${s.name}`).join(' '))
    }
    if (fileRefs.length > 0) {
      parts.push(fileRefs.map((f) => `@${f}`).join(' '))
    }
    if (text) parts.push(text)
    return parts.join('\n')
  }

  function doSend() {
    // 未选模型时不发送（引导用户先选择，避免 CLI 偷偷用默认模型）
    if (!currentModel) return
    // 序列化：内联 chip 按位展开（@路径 //命令 /会话引用/粘贴原文），位置关系保留在文本流中
    const text = serializeEditor(editorRef.current ?? document.createElement('div'), {
      pasteText: pasteTextResolver,
    }).replace(/\s+$/, '')
    // 纯引用无正文可发送（划词引用挂了但正文为空 = 只追问引用内容）
    if (!text.trim() && fileRefs.length === 0 && skillRefs.length === 0 && images.length === 0 && conversationSelections.length === 0) return

    const fullText = assembleRefsText(text)
    // 目标模式拦截（/goal）：goal 命令 chip（序列化成 /goal 前缀文本）或直接键入
    // /goal 均转 goalManage 控制意图，不进对话流；目标卡（GoalCard）悬浮在聊天区
    // 右上角展示状态。子命令：pause/resume/clear；无参 = 状态提示。
    // 匹配对象是拼装后的 fullText，长目标提示词内联在正文里同样命中（fileRefs/
    // skillRefs 拼在正文最前，@ 前缀自然匹配不上 ^\/goal，行为不变）；带图片/
    // 子智能体发送目标时不拦截（objective 是纯文本，图片无法随 goal 下发）。
    if (images.length === 0 && !selectedAgent) {
      const goalCmd = parseGoalCommand(fullText)
      if (goalCmd) {
        goalManage(goalCmd.action, goalCmd.objective)
        clearEditor()
        setSlashQuery(null)
        return
      }
    }
    // 纯图片消息：无正文时补占位文本（对齐 cc-gui 的 [Uploaded N image(s)]——
    // 服务端 content 恒有值、模型端占位语义无歧义）
    let finalText =
      !fullText.trim() && images.length > 0
        ? `[图片${images.length > 1 ? ` x${images.length}` : ''}]`
        : fullText
    // 模型不支持图像直输时的工具引导（2026-08-26 定性：GLM 套餐 supportsImages=false，
    // 图片被服务端剥离成占位但 image-cache 已落盘且占位带路径——AI 可用 Read 等工具
    // 读取看懂，用户实测验证此路径可行；不加引导时 AI 行为随机，可能直接答"没图"）。
    // 文案用条件+可能语气：能力位来自用户可编辑的模型配置，可能滞后于模型真实能力
    // （模型支持但用户未配置时 AI 直接看图即可，引导语不构成误导）。
    // 文案是发给 AI 的消息内容，不走 UI i18n（中英混合保证两类模型都能理解）
    if (images.length > 0 && !currentModelSupportsImages) {
      finalText += `\n\n[附图说明：本消息附带 ${images.length} 张图片。若你无法直接看到图片内容（当前模型配置可能未启用图像直输），图片已由服务端缓存（路径见消息附件标注），请用 Read 工具读取图片文件或调用识图工具查看图片内容后再回答。]`
    }
    // 划词引用拼块（调研 ⑩，官方 Ofe）：**最末**拼 # userselect: 围栏——展示剥离
    // 正则锚整条消息末尾（\s*$），必须排在图片占位引导之后（方案 §6.1 拼装顺序）；
    // 记录输入历史用不含块的干净文本（历史回填不把协议块带回编辑器）
    const cleanText = finalText
    const finalWithSelections = appendSelectionBlock(finalText, conversationSelections)
    // 当前文件上下文（《当前文件chip-发送链路实现.md》）：发送取值表达式 = chip
    // 显示表达式（enabled && currentFileRef，与 CurrentFileChip renderLabel 同一
    // 份 state 同一个式子）——任何时刻 chip 显示了什么，下一条消息就带什么。
    // 唯一拼点在此：派生为附件描述放 attachments 首位（"顺序靠前"在我方可控范围
    // 内——zcode.cjs 把附件块排在用户文本之后），Java 按 path+行号读文件切片
    // 内容转 zcode.cjs kind:'file' + textContent 附件——隐式通道：模型收到 Read
    // 工具结果形态的内容块，user bubble 不显示（ZCode-main 源码坐实，服务端从不
    // 展开文本里的 @路径）。拼在 goal 拦截之后：/goal 是控制意图不是模型
    // 消息，不携带上下文。
    const currentFileCtx = currentFileEnabled && currentFileRef ? currentFileRef : null
    onSend(
      finalWithSelections,
      fileRefs,
      [
        ...(currentFileCtx ? [parseCurrentFileAttachment(currentFileCtx)] : []),
        ...images.map((i) => ({
          kind: 'image' as const,
          filename: i.filename,
          mimeType: i.mediaType,
          sizeBytes: i.sizeBytes,
          dataBase64: i.base64,
        })),
      ],
    )
    record(cleanText)

    // 清空
    clearEditor()
    setFileRefs([])
    setSkillRefs([])
    setImages([])
    setSlashQuery(null)
    // 引用已随消息组装发出，清空（官方：发送组装后同样清）
    clearConversationSelections()
    // 发完即关：勾选只管下一条消息，发送成功即取消（勾选灭掉 = 附件已带走的
    // 回执）。goal 早退路径不经过这里——控制意图不算消息，勾选留给真正的下一条；
    // 排队消息入队时已把附件快照进参数，这里取消只影响后续发送
    setCurrentFileEnabled(false)
  }

  function clearEditor() {
    if (editorRef.current) {
      editorRef.current.textContent = ''
      setHasText(false)
    }
    // 清空整体移除内联 chip 且不触发 mouseout → 悬停中的 tooltip 残留
    // （发送用键盘触发，鼠标可同时悬在 chip 上）
    hideTipIfChipGone()
    // 编辑器 DOM 清空即含内联粘贴 chip，原文映射同步回收（含 Backspace 删 chip 的残留条目）
    pasteTextsRef.current.clear()
    // 内容已清（发送/goal 拦截/队列回填前重置），草稿 scope 一并清除——
    // 留着会在下次切回该会话时复活已发出的内容
    clearComposerDraft(draftScopeRef.current)
    setGhostSuffix('')
    // 文本已清空，@/#/$ 补全弹层一并关闭（弹层状态不随程序清空自动复位，缺陷BJ：
    // 带 # 的 URL 消息发送后空态面板残留）
    setMentionQuery(null)
    setMentionFiles([])
    setSessQuery(null)
    setSkillQuery(null)
  }

  /**
   * 队列消息回填输入框（编辑）：非空时换行追加，光标移到末尾并聚焦；
   * 图片附件一并回填附件栏（2026-09-08 修复：此前只回文本，带图排队消息编辑即丢图）。
   * width/height 压缩元数据不回填（0 占位），仅影响再压缩判定，不影响发送载荷。
   */
  function editQueuedToInput(text: string, attachments?: SendAttachmentInput[]) {
    const el = editorRef.current
    if (!el) return
    const existing = serializeEditor(el, { pasteText: pasteTextResolver }).replace(/\s+$/, '')
    el.textContent = existing ? `${existing}\n${text}` : text
    // 整体重写移除旧内联 chip 不触发 mouseout → 悬停中的 tooltip 残留
    hideTipIfChipGone()
    setHasText(!!el.textContent?.trim())
    // 附件只回填图片；currentFile 上下文描述不回填——重发时 doSend 按当时 chip
    // 显示值重新派生（队列里那份是入队时刻的快照，chip 可能已变）
    const queuedImages = (attachments ?? []).filter((a): a is ImageAttachmentInput => a.kind === 'image')
    if (queuedImages.length) {
      setImages((prev) => [
        ...prev,
        ...queuedImages.map((a, i) => ({
          id: `img_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          filename: a.filename,
          mediaType: a.mimeType,
          base64: a.dataBase64,
          sizeBytes: a.sizeBytes,
          width: 0,
          height: 0,
        })),
      ])
    }
    // 回填文本里的 @绝对路径 / #sess_ 会话引用 / $技能提及 回显为内联 chip
    convertCompletedPaths(el, true)
    convertCompletedSessionRefs(el, (id) => sessionTitleResolverRef.current(id))
    convertCompletedSkillRefs(el, skillPathResolverRef.current)
    el.focus()
    // 光标移到末尾（contenteditable 聚焦后默认在开头）
    const sel = window.getSelection()
    if (sel) {
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
    }
  }

  // ============ contenteditable 输入处理 ============
  const handleInput = useCallback((e: React.FormEvent) => {
    const el = editorRef.current
    if (!el) return
    setHasText(!!el.textContent?.trim())

    // Backspace 删除 chip 不触发 mouseout → 输入时兜底清理宿主已消失的 tooltip
    hideTipIfChipGone()

    // 输入空白符（空格/回车）= 刚结束一个词 → 把光标前已完成的完整路径转成内联 chip。
    // 打字中间不转换（路径未定型，转换会打断输入）
    const data = (e.nativeEvent as InputEvent).data
    if (data !== null && /\s/.test(data)) {
      if (convertCompletedPaths(el, false)) {
        setMentionQuery(null)
        setMentionFiles([])
      }
    }

    // 检测 / 斜杠命令（行首），命中时 @/# 不触发（互斥）
    const slashOpen = checkSlashTrigger(el)
    const mentionOpen = !slashOpen && checkMentionTrigger(el)
    // # 下拉开合取检测函数的实时返回（code-review Spec#4）：sessQuery 在本空 deps
    // useCallback 里是首渲染的陈旧值恒 null，幽灵建议的抑制会失效
    const sessOpen = !slashOpen && !mentionOpen && checkSessionRefTrigger(el)
    // $ 技能提及（第四环互斥；¥/￥ 归一触发）
    const skillOpen = !slashOpen && !mentionOpen && !sessOpen && checkSkillTrigger(el)
    // 历史前缀幽灵建议（@ / / / # / $ 补全打开时不显示，方向键归下拉）
    updateGhostSuggestion(el, slashOpen, mentionOpen || sessOpen || skillOpen)
    // 草稿防抖保存（切换/卸载另有立即存兜底）
    scheduleDraftPersist()
  }, [])

  /** 读入图片文件（剪贴板 image 项），压缩后加入附件列表 */
  const addImageFile = useCallback(async (file: File) => {
    try {
      const att = await readImageFile(file)
      setImages((prev) => [
        ...prev,
        { id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, ...att },
      ])
    } catch (err) {
      console.warn('粘贴图片处理失败', err)
    }
  }, [])

  /** Java AWT 剪贴板兜底响应（JCEF clipboardData 拿不到剪贴板图片时；无图返回空）*/
  useEffect(() => {
    const unsub = onMessage((msg: JavaResponse) => {
      const b64 = msg.op === 'clipboardImage' ? msg.base64 : undefined
      if (b64) {
        const mediaType = msg.op === 'clipboardImage' ? msg.mediaType || 'image/png' : 'image/png'
        setImages((prev) => [
          ...prev,
          {
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            filename: `pasted-image-${Date.now()}.png`,
            mediaType,
            base64: b64,
            sizeBytes: decodeBase64Size(b64),
            width: 0,
            height: 0,
          },
        ])
      }
    })
    return unsub
  }, [])

  /** 读入图片 src（带图消息备份还原：data URL / 内置 server 同源 http URL），压缩后入附件 */
  const addImageFromSrc = useCallback(
    async (src: string) => {
      try {
        const blob = await (await fetch(src)).blob()
        await addImageFile(new File([blob], '', { type: blob.type || 'image/png' }))
      } catch (err) {
        console.warn('备份图片还原失败', err)
      }
    },
    [addImageFile],
  )

  /**
   * 粘贴处理（一律以纯文本落地，杜绝富文本样式污染）：
   *   剪贴板图片（image/* 项）→ 阻止默认粘贴（contenteditable 会把图片当
   *   内联内容插入，破坏纯文本编辑语义），读入压缩后加入附件列表；带纯文本时
   *   文本一并插入正文（带图消息复制的还原：图进附件区、文进正文，同原形态；
   *   图片项按文本全等命中 copiedMessageClipboard 备份时以备份为准——多图完整
   *   还原，且绕开 JCEF 偶发不向 clipboardData 暴露系统剪贴板图片的问题）；
   *   无图片项但文本命中备份 → 同样还原（JCEF 剪贴板图片不可见的兜底）；
   *   超阈值（≥PASTE_COLLAPSE_LINES 行或 ≥PASTE_COLLAPSE_CHARS 字符）→ 阻止默认粘贴，
   *   折叠为顶部 chip（点击预览），避免长文本撑爆输入框；
   *   未超阈值 → 同样阻止默认粘贴（contenteditable 默认会解析剪贴板 text/html，
   *   网页/Word 复制的颜色、字号等内联样式会原样落进编辑器），改 execCommand
   *   以纯文本插入光标处（Chromium 把 \n 落地为 <br>，与 serializeEditor 对齐，
   *   且保留 undo 撤销栈），落地后扫描完整路径转内联 chip（末尾路径也算完成）
   */
  /**
   * 纯文本进输入框（粘贴与 IDE 推送共用）：
   *   超阈值（≥PASTE_COLLAPSE_LINES 行或 ≥PASTE_COLLAPSE_CHARS 字符）→ 光标处插
   *   内联粘贴 chip（issue #22②：粘贴跟随光标，正文上下文不再错位；原文存
   *   pasteTextsRef 映射，发送时按位展开；insertHTML 进 undo 栈，误粘贴可撤销），
   *   防长日志顶满输入框；
   *   短文本 → 光标处插入，落地后触发完整路径/会话引用转 chip。
   * 调用方须先确保编辑器聚焦（execCommand 依赖焦点，无焦点时静默失败）。
   */
  const insertPlainText = useCallback((pasted: string) => {
    const lines = pasted.split('\n').length
    if (lines >= PASTE_COLLAPSE_LINES || pasted.length >= PASTE_COLLAPSE_CHARS) {
      const el = editorRef.current
      if (!el) return
      const id = `paste_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      if (!insertPasteChipAtCursor(el, id, t('input.pasted.label', { count: pasted.length }), t('input.pasted.clickToPreview'))) {
        return
      }
      pasteTextsRef.current.set(id, pasted)
      // chip 的 DOM 插入不触发 onInput（execCommand 触发时机不定），手动同步
      setHasText(true)
      return
    }
    if (!document.execCommand('insertText', false, pasted)) {
      // 兜底：execCommand 失效（极罕见）时手动插纯文本节点，宁可绕过 undo 也不丢粘贴
      const el = editorRef.current
      const sel = window.getSelection()
      if (el && sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0)
        range.deleteContents()
        const frag = document.createDocumentFragment()
        pasted.split('\n').forEach((seg, i) => {
          if (i > 0) frag.appendChild(document.createElement('br'))
          if (seg) frag.appendChild(document.createTextNode(seg))
        })
        const last = frag.lastChild
        range.insertNode(frag)
        if (last) {
          range.setStartAfter(last)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
    }
    setTimeout(() => {
      const el = editorRef.current
      if (!el) return
      convertCompletedPaths(el, true)
      convertCompletedSessionRefs(el, (id) => sessionTitleResolverRef.current(id))
      convertCompletedSkillRefs(el, skillPathResolverRef.current)
      // 正文或任一类内联 chip 都是有效内容（chip 无 textContent，纯 chip 输入也要可发送）
      setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
    }, 0)
  }, [t])

  /**
   * 冲刷暂存的 textToInput 正文：必须等草稿水合恢复完成且输入框可见才落地，
   * 否则会抢在草稿恢复前占住编辑器导致旧草稿被跳过（水合后被非空判断拦掉）。
   */
  const flushPendingTextInputs = useCallback(() => {
    if (!isDraftReadyForInsert() && !forceFlushTextInputRef.current) return
    const el = editorRef.current
    if (!el || !isEditorVisible(el)) return
    forceFlushTextInputRef.current = false
    if (pendingTextInputTimerRef.current !== null) {
      clearTimeout(pendingTextInputTimerRef.current)
      pendingTextInputTimerRef.current = null
    }
    const queued = pendingTextInputRef.current.splice(0)
    if (queued.length === 0) return
    for (const text of queued) {
      el.focus()
      placeCursorEnd(el)
      insertPlainText(text)
    }
  }, [insertPlainText])

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      // 图片优先（对齐 cc-gui：截图/网页复制图片的主路径）；带纯文本时两者都收
      const imageItems = Array.from(e.clipboardData.items).filter((it) =>
        it.type.startsWith('image/'),
      )
      const pasted = e.clipboardData.getData('text/plain')
      if (imageItems.length > 0) {
        e.preventDefault()
        // 带图消息复制的还原：文本全等命中备份 → 以备份全量图片为准（多图完整还原）
        const stashed = matchCopiedMessageImages(pasted)
        if (stashed) {
          for (const src of stashed) void addImageFromSrc(src)
        } else {
          for (const item of imageItems) {
            const file = item.getAsFile()
            if (file) addImageFile(file)
          }
        }
        if (pasted) insertPlainText(pasted)
        return
      }
      // 无图片项但文本命中备份：JCEF 不向 clipboardData 暴露系统剪贴板图片的兜底
      const stashed = matchCopiedMessageImages(pasted)
      if (pasted && stashed) {
        e.preventDefault()
        for (const src of stashed) void addImageFromSrc(src)
        insertPlainText(pasted)
        return
      }
      if (!pasted) {
        // 无纯文本且无图片：JCEF 偶发不把剪贴板图片暴露给 clipboardData（IDE 场景），
        // 走 Java 侧 AWT 剪贴板兜底（无图时返回空、无副作用）
        sendToJava({ op: 'getClipboardImage' })
        return
      }
      e.preventDefault()
      insertPlainText(pasted)
    },
    [addImageFile, addImageFromSrc, insertPlainText],
  )

  /** 内联 chip 的 ✕ 删除与粘贴 chip 点击预览（编辑器内动态 DOM，事件委托；四类 chip 共用）*/
  const handleEditorClick = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const closeBtn = target.closest('.file-ref__remove, .cmd-ref__remove, .sess-ref__remove, .pasted-text-ref__remove')
    if (closeBtn) {
      e.preventDefault()
      e.stopPropagation()
      const chip = closeBtn.closest('.file-ref--inline, .cmd-ref--inline, .sess-ref--inline, .paste-ref--inline')
      // 粘贴 chip 同步回收原文映射；正在预览的就是它时一并关弹窗
      const pasteId = chip?.getAttribute('data-paste-id')
      if (pasteId) {
        pasteTextsRef.current.delete(pasteId)
        setPreviewPasteId((cur) => (cur === pasteId ? null : cur))
      }
      chip?.remove()
      // chip 被删后 mouseout 不再触发（元素已脱离 DOM），tooltip 须主动清掉
      document.getElementById(INLINE_CHIP_TIP_ID)?.remove()
      tipChipRef.current = null
      const el = editorRef.current
      setHasText(!!el?.textContent?.trim() || (el ? hasAnyInlineChip(el) : false))
      return
    }
    // 粘贴 chip 本体点击 → 弹全文预览（✕ 已在上面分支处理）
    const pasteChip = target.closest('.paste-ref--inline') as HTMLElement | null
    if (pasteChip?.dataset.pasteId) {
      e.preventDefault()
      e.stopPropagation()
      setPreviewPasteId(pasteChip.dataset.pasteId)
    }
  }, [])

  // ============ 内联 chip hover tooltip ============
  // 编辑区 wrapper 是 overflow:auto，CSS ::after tooltip 伸出即被裁剪；
  // 改为 JS 创建 fixed 定位 tooltip 挂 document.body（脱离裁剪，同 StatusPanel popover 方案）
  useEffect(() => {
    const el = editorRef.current
    if (!el) return
    const ensureTip = (): HTMLDivElement => {
      let node = document.getElementById(INLINE_CHIP_TIP_ID) as HTMLDivElement | null
      if (!node) {
        node = document.createElement('div')
        node.id = INLINE_CHIP_TIP_ID
        node.className = 'inline-chip-tip'
        document.body.appendChild(node)
      }
      return node
    }
    const showTip = (chip: HTMLElement) => {
      const tip = chip.getAttribute('data-tip')
      if (!tip) return
      const node = ensureTip()
      tipChipRef.current = chip
      node.textContent = tip
      const rect = chip.getBoundingClientRect()
      // 期望左对齐 chip；但 chip 靠行尾且路径长时右边缘会超出视口 →
      // 按实际渲染宽度回退左起点，保证整个 tooltip 留在视口内（留 8px 边距）
      const vw = window.innerWidth
      let left = Math.max(8, rect.left)
      const w = node.offsetWidth
      if (left + w > vw - 8) left = Math.max(8, vw - 8 - w)
      node.style.left = `${left}px`
      // 优先弹上方（chip 常在最后一行，下方是按钮区），顶部空间不够再弹下方
      if (rect.top - node.offsetHeight - 6 >= 8) {
        node.style.top = `${rect.top - 6}px`
        node.style.transform = 'translateY(-100%)'
      } else {
        node.style.top = `${rect.bottom + 6}px`
        node.style.transform = 'none'
      }
    }
    const hideTip = () => document.getElementById(INLINE_CHIP_TIP_ID)?.remove()
    const onOver = (e: MouseEvent) => {
      const chip = (e.target as HTMLElement)?.closest?.('.file-ref--inline, .cmd-ref--inline, .sess-ref--inline, .paste-ref--inline') as HTMLElement | null
      if (chip) showTip(chip)
    }
    const onOut = (e: MouseEvent) => {
      const from = (e.target as HTMLElement)?.closest?.('.file-ref--inline, .cmd-ref--inline, .sess-ref--inline, .paste-ref--inline')
      const to = (e.relatedTarget as HTMLElement)?.closest?.('.file-ref--inline, .cmd-ref--inline, .sess-ref--inline, .paste-ref--inline')
      if (from && !to) hideTip()
    }
    el.addEventListener('mouseover', onOver)
    el.addEventListener('mouseout', onOut)
    return () => {
      el.removeEventListener('mouseover', onOver)
      el.removeEventListener('mouseout', onOut)
      hideTip()
    }
  }, [])

  // 粘贴预览弹窗打开时 Escape 关闭（焦点不在弹窗上，须 window 级监听）
  useEffect(() => {
    if (!previewPasteId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewPasteId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [previewPasteId])

  /** 检测光标前是否有未完成的 @xxx，触发文件补全（textBeforeCaret 跳过内联 chip）；返回是否命中 */
  function checkMentionTrigger(el: HTMLDivElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
    const atMatch = beforeCursor.match(/@([^\s@]*)$/)
    if (atMatch) {
      const query = atMatch[1]
      setMentionQuery(query)
      setSessQuery(null) // 互斥：@ 命中时关 # 会话补全（防双下拉）
      requestFiles(query)
      return true
    }
    setMentionQuery(null)
    setMentionFiles([])
    return false
  }

  /**
   * 光标是否在编辑器内容末尾（幽灵建议只在末尾输入时显示，中间编辑不提示）。
   * 不能用 compareBoundaryPoints 与 selectNodeContents(el) 的末 range 比较：
   * 打字后光标在文本节点内 (text, len)，而容器末 range 是 (el, childNodes.length)，
   * DOM 边界点比较对这两个等价位置返回 -1 而非 0，导致恒判 false。
   * 改判：光标 offset 在其所在节点末尾，且该节点在 el 的 lastChild 链上（或就是 el）。
   */
  function isCaretAtEnd(el: HTMLDivElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const node = sel.focusNode
    if (!node || !el.contains(node)) return false
    const endOffset =
      node.nodeType === Node.TEXT_NODE ? (node.textContent ?? '').length : node.childNodes.length
    if (sel.focusOffset !== endOffset) return false
    let cur: Node | null = node
    while (cur && cur !== el) {
      const parent: Node | null = cur.parentNode
      if (!parent || parent.lastChild !== cur) return false
      cur = parent
    }
    return cur === el
  }

  /**
   * 历史前缀幽灵建议（cc-gui useInlineHistoryCompletion 简化版）：
   * 单行、≥2 字符、光标在末尾、@ / / 补全未打开时，从输入历史找前缀匹配，
   * 命中则把建议的剩余部分作为灰色后缀显示（data-completion-suffix，Tab 采纳）。
   * 内存数组 ≤200 条同步扫描，无需防抖。
   */
  function updateGhostSuggestion(el: HTMLDivElement, slashOpen: boolean, mentionOpen: boolean) {
    const text = el.innerText.replace(/\n$/, '')
    if (slashOpen || mentionOpen || text.length < 2 || text.includes('\n') || !isCaretAtEnd(el)) {
      setGhostSuffix('')
      return
    }
    const suggestion = findHistorySuggestion(text)
    // 后缀取建议文本去掉已输入前缀的剩余部分（保留用户实际输入的大小写）
    setGhostSuffix(suggestion ? suggestion.slice(text.length) : '')
  }

  /** 请求文件列表（防抖）*/
  const fileReqTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function requestFiles(query: string) {
    if (fileReqTimer.current) clearTimeout(fileReqTimer.current)
    fileReqTimer.current = setTimeout(() => {
      sendToJava({ op: 'listFiles', query })
    }, 200)
  }

  // ============ / 斜杠命令补全 ============

  /** 提取光标前的完整文本（<br> 折算为 \n；contenteditable 的 textContent 不含 <br> 换行）*/
  function textBeforeCaret(el: HTMLDivElement, range: Range): string {
    let result = ''
    let found = false
    const visit = (node: Node): void => {
      if (found) return
      if (node === range.startContainer) {
        result += (node.textContent ?? '').slice(0, range.startOffset)
        found = true
        return
      }
      if (node.nodeName === 'BR') {
        result += '\n'
        return
      }
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent ?? ''
        return
      }
      // 内联 chip 等装饰元素整体跳过（不参与补全文本）
      if ((node as HTMLElement).isContentEditable === false) return
      for (const child of Array.from(node.childNodes)) visit(child)
    }
    visit(el)
    return result
  }

  /** 检测光标前是否为行首 /xxx，命中返回 true（slash 与 @ 互斥）*/
  function checkSlashTrigger(el: HTMLDivElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const range = sel.getRangeAt(0)

    // 行首 /：光标前以 / 开头（前面是文本起点或换行）
    const beforeCursor = textBeforeCaret(el, range)
    const slashMatch = beforeCursor.match(/(?:^|\n)\/([^\s/]*)$/)
    if (slashMatch) {
      setSlashQuery(slashMatch[1])
      // 关闭 @ 补全（互斥）与 # 会话补全
      setMentionQuery(null)
      setMentionFiles([])
      setSessQuery(null)
      requestCommands()
    } else {
      setSlashQuery(null)
    }
    return !!slashMatch
  }

  /** 请求斜杠命令列表（防抖 + 首次缓存）*/
  const slashReqTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function requestCommands() {
    if (slashReqTimer.current) clearTimeout(slashReqTimer.current)
    slashReqTimer.current = setTimeout(() => {
      if (slashCacheRef.current) {
        setSlashItems(slashCacheRef.current)
        setSlashIndex(0)
        return
      }
      sendToJava({ op: 'listCommands' })
    }, 150)
  }

  // 监听斜杠命令列表响应（缓存复用）
  useEffect(() => {
    const unsub = onMessage((msg: JavaResponse) => {
      if (msg.op === 'commands') {
        slashCacheRef.current = msg.commands
        setSlashItems(msg.commands)
        setSlashIndex(0)
        // 电脑操作入口的补插路径：点击时清单未加载而现拉的，到达后兑现
        if (pendingCuaInsertRef.current) {
          pendingCuaInsertRef.current = false
          const skill = msg.commands.find((c) => c.kind === 'skill' && c.name === CUA_SKILL_NAME)
          const el = editorRef.current
          if (skill && el) {
            insertSkillChipAtCursor(el, skill.name, skill.path, skill.description)
            setHasText(true)
          }
        }
        // 认领指引的懒加载补插路径：按回包清单查找技能（无该技能仍插裸名 chip 兜底）；
        // 回包时视图又隐藏/草稿未就绪则退回暂存最新信号，等可见事件再落地
        if (pendingClaimGuideSkillRef.current) {
          const { guide, focus } = pendingClaimGuideSkillRef.current
          pendingClaimGuideSkillRef.current = null
          const skill = msg.commands.find(
            (c) => c.kind === 'skill' && c.name === BROWSER_CLAIM_GUIDE_SKILL,
          )
          const el = editorRef.current
          if (el && isDraftReadyForInsert() && isEditorVisible(el)) {
            applyClaimGuideLatestRef.current(guide, focus, skill ?? null)
          } else {
            pendingClaimGuideHiddenRef.current = guide
          }
        }
      }
    })
    return unsub
  }, [])

  // 监听 IDE 右键菜单推送（filesToInput：文件引用 / 选中代码行号引用）
  useEffect(() => {
    const unsub = onMessage((msg: JavaResponse) => {
      if (msg.op === 'filesToInput') {
        // refs 形如 "@C:\abs\path" / "@C:\abs\path#L10-20"，存入时去掉 @ 前缀
        const clean = msg.refs.map((r) => (r.startsWith('@') ? r.slice(1) : r))
        const el = editorRef.current
        // 仅附件按钮（picker）选中进顶部 chip 栏；其余来源（右键菜单 menu /
        // OS 拖拽 drag）一律内联到光标处——引用与正文的上下文顺序保留在文本
        // 流中，空输入框时 chip 插在首位，insertChipAtCursor 自动补空格并把
        // 光标移到 chip 后可继续打字（issue #14③ 补充：右键发送不再进附件栏）
        if (msg.source !== 'picker' && el && clean.length > 0) {
          for (const p of clean) insertChipAtCursor(el, p)
          setHasText(!!el.textContent?.trim())
          return
        }
        // 附件按钮（picker）选中：挂顶部 chip 栏，方便继续打字
        if (clean.length > 0) {
          setFileRefs((prev) => [...prev, ...clean.filter((r) => !prev.includes(r))])
        }
        // 聚焦输入框（空 refs 时仅聚焦，对应右键无选区场景）
        if (el) {
          el.focus()
          placeCursorEnd(el)
        }
      }
      // IDE 侧推送纯文本正文（控制台选中日志等，issue #14）：走粘贴同款逻辑——
      // 长文本折叠为光标处内联粘贴 chip（防顶满输入框，发送时按位展开），短文本光标处
      // 插入。用户此刻焦点在控制台，先聚焦编辑器把光标落到末尾（execCommand
      // 依赖焦点，无焦点时静默失败）
      if (msg.op === 'textToInput' && msg.text.trim()) {
        const el = editorRef.current
        // 冷启动草稿水合前或输入框处于隐藏视图（设置/历史页）：先暂存；隐藏时请
        // App 切回聊天视图，等草稿恢复且输入框可见后由 flushPendingTextInputs 追加
        if (!el || !isDraftReadyForInsert() || !isEditorVisible(el)) {
          pendingTextInputRef.current.push(msg.text)
          if (el && !isEditorVisible(el)) window.dispatchEvent(new Event('zcode:open-chat-view'))
          // 草稿水合兜底：持久层极端失败（注入与拉取均无响应、无水合事件）时
          // 4s 后仍允许追加，避免推迟现有 textToInput 语义到永不到达
          if (!isDraftReadyForInsert() && pendingTextInputTimerRef.current === null) {
            pendingTextInputTimerRef.current = setTimeout(() => {
              pendingTextInputTimerRef.current = null
              forceFlushTextInputRef.current = true
              flushPendingTextInputs()
            }, 4000)
          }
          return
        }
        el.focus()
        placeCursorEnd(el)
        insertPlainText(msg.text)
      }
    })
    return unsub
  }, [flushPendingTextInputs])

  /** / 下拉混合条目：命令 / 技能 / 子智能体（用户拍板：子智能体跟命令技能同下拉）*/
  const filteredSlashItems = useMemo<SlashItem[]>(() => {
    const q = slashQuery === null ? '' : slashQuery.toLowerCase()
    // 内置命令：goal 前置补全（扫描器不列）；init/compact 已由扫描器内置清单提供，
    // 注入专属图标与 i18n 描述（扫描条目无 icon、描述为英文硬编码）。
    // 只认 source==='builtin' 的扫描条目——用户/插件自定义同名命令先扫先得，不覆盖
    const builtinMeta = new Map(BUILTIN_COMMANDS.map((b) => [b.name, b]))
    const injected: SlashItem[] = slashItems.map((c) => {
      if (c.source !== 'builtin') return c
      const b = builtinMeta.get(c.name)
      if (!b) return c
      return {
        ...c,
        description: t(`chat.builtinCommands.${c.name}`),
        ...(b.icon ? { icon: b.icon } : {}),
      }
    })
    const builtin: SlashItem[] = BUILTIN_COMMANDS
      .filter((b) => !injected.some((c) => c.name === b.name))
      .map((b) => ({
        name: b.name,
        description: t(`chat.builtinCommands.${b.name}`),
        kind: 'command' as const,
        source: 'builtin' as const,
        ...(b.icon ? { icon: b.icon } : {}),
      }))
    // 模糊打分过滤（对齐 @ 文件补全的 FileMentionMatcher 算法，见 utils/fuzzyMatch）：
    // q 为空全收且不参与组内重排，保留原注入顺序
    const rankOf = (item: { name: string; description?: string }): number | null =>
      q ? fuzzyRank(q, item.name, item.description) : 0
    const base: SlashItem[] = [...builtin, ...injected].filter((c) => rankOf(c) !== null)
    const agentItems: SlashItem[] = (agents ?? [])
      .filter((a) => rankOf(a) !== null)
      .map((a) => ({ name: a.name, description: a.description, kind: 'agent' as const, agent: a }))
    // 用户拍板：子智能体组排最前，命令次之，技能最后；有查询时组内按档位升序（同档短名优先）
    const order: Record<string, number> = { agent: 0, command: 1, skill: 2 }
    return [...base, ...agentItems].sort((a, b) => {
      const byKind = (order[a.kind] ?? 9) - (order[b.kind] ?? 9)
      if (byKind !== 0 || !q) return byKind
      return (rankOf(a) ?? 0) - (rankOf(b) ?? 0) || a.name.localeCompare(b.name)
    })
  }, [slashItems, slashQuery, agents, t])

  // / 下拉打开时懒加载子智能体清单（首次；ZCode 客户端可能改过文件，每次打开刷新）
  const loadAgentsAction = useStore((s) => s.loadAgents)
  useEffect(() => {
    if (slashQuery !== null) loadAgentsAction()
  }, [slashQuery, loadAgentsAction])

  /** 从编辑器删除光标前的 /xxx 触发文本（Selection API 精确删除）*/
  function removeSlashTriggerText() {
    const el = editorRef.current
    if (!el) return
    try {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0) {
        const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
        const m = beforeCursor.match(/(?:^|\n)\/([^\s/]*)$/)
        const queryLen = m ? m[0].length : 0
        if (queryLen > 0) {
          const tmpRange = sel.getRangeAt(0).cloneRange()
          tmpRange.collapse(true)
          sel.removeAllRanges()
          sel.addRange(tmpRange)
          for (let i = 0; i < queryLen; i++) {
            sel.modify('extend', 'backward', 'character')
          }
          sel.getRangeAt(0).deleteContents()
        }
      }
    } catch {
      // DOM Selection API 异常时降级：直接清空（单个 / 时有效）
      el.textContent = el.textContent?.replace(/\/[^\s/]*$/, '') ?? ''
    }
    setHasText(!!el.textContent?.trim())
    el.focus()
  }

  /** 选中下拉项：命令/技能/goal = 内联命令 chip（插进输入框，序列化回 /name 前缀；
   * goal 的 /goal 前缀由 doSend 正则拦截转 goalManage）；子智能体 = 设为发送目标（发送时拼 @<name>）*/
  function selectSlash(item: SlashItem) {
    setSlashQuery(null)
    if (item.kind === 'agent') {
      selectAgentAction(item.agent)
      removeSlashTriggerText()
      return
    }
    // 先删 /xxx 触发文本（光标停在原位），再在光标处插内联 chip（0.3.2 真机反馈：
    // 不再挂顶部附件栏）。顺序不能反：先插 chip 再删会把光标推到 chip 后、定位错乱；
    // 且 remove 的降级分支（textContent 全量替换）发生在插 chip 前才不会抹掉 chip。
    // chip 的 DOM 插入不触发 onInput，手动同步 hasText
    removeSlashTriggerText()
    const el = editorRef.current
    if (el) {
      // 内置命令以命令名作 chip kind（goal/compact 专属图标；CMD_META 未配的
      // ——如 init，用户拍板用通用图标——兜底 terminal 绿），磁盘命令/技能走通用 kind
      const kind: CmdChipKind = item.kind === 'command' && item.source === 'builtin'
        ? (item.name as CmdChipKind)
        : item.kind
      insertCommandChipAtCursor(el, item.name, kind, item.description)
      setHasText(true)
    }
  }

  // ============ # 会话引用补全 ============

  /**
   * 检测光标前是否有未完成的 #xxx，触发会话补全。与 @ / 行首 / 互斥（调用方保证）。
   * 防误判规则（## 标题 / L行号 / URL 锚点等 # 粘连纯文本）收在 matchSessionRefTrigger。
   */
  function checkSessionRefTrigger(el: HTMLDivElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
    const query = matchSessionRefTrigger(beforeCursor)
    if (query !== null) {
      setSessQuery(query)
      return true
    }
    setSessQuery(null)
    return false
  }

  /** 面板打开时刷新会话列表（新会话/标题变更不滞后；/ 下拉 loadAgents 同款模式）*/
  useEffect(() => {
    if (sessQuery !== null) {
      loadSessionsAction()
      setSessIndex(0)
    }
  }, [sessQuery !== null, loadSessionsAction]) // eslint-disable-line react-hooks/exhaustive-deps

  /** sessionId → 标题反查（裸 token 回显成 chip 时补标题）。
   *  ref 持有：setTextFromHistory 等空 deps 的 useCallback 闭包捕获首次渲染绑定，
   *  直接传函数会冻结旧会话数据，ref 转发保证回填时用最新列表 */
  const sessionTitleResolverRef = useRef<(id: string) => string | undefined>(() => undefined)
  useEffect(() => {
    const map = new Map(sessions.map((s) => [s.sessionId, s.title]))
    sessionTitleResolverRef.current = (id) => map.get(id)
  }, [sessions])

  /** # 下拉候选：排除当前会话，标题/id 包含匹配，更新时间倒序，上限 20 */
  const filteredSessionItems = useMemo(() => {
    if (sessQuery === null) return []
    const q = sessQuery.toLowerCase()
    return sessions
      .filter((s) => s.sessionId !== sessionId)
      .filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          s.sessionId.toLowerCase().includes(q),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 20)
  }, [sessQuery, sessions, sessionId])

  /** 从编辑器删除光标前的 #xxx 触发文本（Selection API 精确删除，同 removeMentionTriggerText）*/
  function removeSessionRefTriggerText() {
    const el = editorRef.current
    if (!el) return
    try {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0) {
        const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
        const m = beforeCursor.match(/([^#]|^)#([^\s#]*)$/)
        if (m) {
          // 只删 #query（前置字符 m[1] 可能是多字节中文，不用 m[0].length）
          const delLen = m[2].length + 1
          const tmpRange = sel.getRangeAt(0).cloneRange()
          tmpRange.collapse(true)
          sel.removeAllRanges()
          sel.addRange(tmpRange)
          for (let i = 0; i < delLen; i++) {
            sel.modify('extend', 'backward', 'character')
          }
          sel.getRangeAt(0).deleteContents()
        }
      }
    } catch {
      el.textContent = el.textContent?.replace(/#([^\s#]*)$/, '') ?? ''
    }
    setHasText(!!el.textContent?.trim())
    el.focus()
  }

  /** 选中会话：删触发文本 → 光标处插内联会话 chip（序列化回 [#标题](#sess_id)）*/
  function selectSessionRef(s: { sessionId: string; title: string }) {
    setSessQuery(null)
    removeSessionRefTriggerText()
    const el = editorRef.current
    if (el) {
      insertSessionChipAtCursor(el, s.sessionId, s.title)
      setHasText(true)
    }
  }

  // ============ $ 技能提及补全（对齐官方 MentionPlugin 三 trigger 之 $）============

  /**
   * 检测光标前是否有未完成的 $xxx，触发技能补全。与 @ / 行首 / / # 互斥（调用方保证）。
   * ¥/￥ 归一触发（官方 promptInputTriggers 同款）；防误判（$ 前须行首/空白、
   * 纯数字金额不触发）收在 matchSkillRefTrigger。
   */
  function checkSkillTrigger(el: HTMLDivElement): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
    const query = matchSkillRefTrigger(beforeCursor)
    if (query !== null) {
      setSkillQuery(query)
      requestCommands() // 复用斜杠命令缓存（同一次磁盘扫描，命中缓存零请求）
      return true
    }
    setSkillQuery(null)
    return false
  }

  /**
   * $ 下拉候选：slashItems 的技能子集（kind='skill'），同名按 scope 折叠
   * （官方 skillsMentionProvider 同策：workspace > plugin > user，$ 面板是执行入口
   * 不是来源管理页），模糊打分匹配 name/description（utils/fuzzyMatch），
   * 档位升序、名称升序兜底；空 query 全收纯名称升序（与旧行为一致）。
   */
  const filteredSkillItems = useMemo<SlashCommand[]>(() => {
    if (skillQuery === null) return []
    const q = skillQuery
    const scopePriority: Record<string, number> = { workspace: 0, plugin: 1, user: 2 }
    const byName = new Map<string, SlashCommand>()
    for (const c of slashItems) {
      if (c.kind !== 'skill') continue
      const key = c.name.trim().toLowerCase()
      const current = byName.get(key)
      if (!current || (scopePriority[c.source ?? ''] ?? 9) < (scopePriority[current.source ?? ''] ?? 9)) {
        byName.set(key, c)
      }
    }
    return [...byName.values()]
      .flatMap((c) => {
        const rank = q ? fuzzyRank(q, c.name, c.description) : 0
        return rank === null ? [] : [{ c, rank }]
      })
      .sort((a, b) => a.rank - b.rank || a.c.name.localeCompare(b.c.name))
      .map((e) => e.c)
  }, [skillQuery, slashItems])

  /** 技能名 → 路径反查（裸 token 回显成 chip 时补路径；ref 转发同 sessionTitleResolverRef）*/
  const skillPathResolverRef = useRef<(name: string) => string | undefined>(() => undefined)
  useEffect(() => {
    const map = new Map(slashItems.filter((c) => c.kind === 'skill').map((c) => [c.name, c.path]))
    skillPathResolverRef.current = (name) => map.get(name)
  }, [slashItems])

  /** 从编辑器删除光标前的 $xxx 触发文本（Selection API 精确删除，同 removeSessionRefTriggerText）*/
  function removeSkillTriggerText() {
    const el = editorRef.current
    if (!el) return
    try {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0) {
        const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
        const m = beforeCursor.match(/(^|\s)([$¥￥])([^\s$¥￥/]*)$/)
        if (m) {
          // 只删 触发符+query（前置字符 m[1] 可能是多字节中文，不用 m[0].length）
          const delLen = (m[3]?.length ?? 0) + 1
          const tmpRange = sel.getRangeAt(0).cloneRange()
          tmpRange.collapse(true)
          sel.removeAllRanges()
          sel.addRange(tmpRange)
          for (let i = 0; i < delLen; i++) {
            sel.modify('extend', 'backward', 'character')
          }
          sel.getRangeAt(0).deleteContents()
        }
      }
    } catch {
      el.textContent = el.textContent?.replace(/[$¥￥]([^\s$¥￥/]*)$/, '') ?? ''
    }
    setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
    el.focus()
  }

  /** 选中技能：删触发文本 → 光标处插内联技能 chip（序列化回 [$名称](路径)）*/
  function selectSkillRef(c: SlashCommand) {
    setSkillQuery(null)
    removeSkillTriggerText()
    const el = editorRef.current
    if (el) {
      insertSkillChipAtCursor(el, c.name, c.path, c.description)
      setHasText(true)
    }
  }

  /** 电脑操作入口 chip 点击：把 CUA 技能提及插进输入框（行为同 $ 面板选中该技能）*/
  function insertCuaSkillRef() {
    const el = editorRef.current
    if (!el) return
    el.focus()
    // 编辑器里已有该技能 chip 不重复插（连点无害）
    if (el.querySelector(`[data-skill="1"][data-cmd="${CUA_SKILL_NAME}"]`)) return
    const skill = slashItems.find((c) => c.kind === 'skill' && c.name === CUA_SKILL_NAME)
    if (skill) {
      insertSkillChipAtCursor(el, skill.name, skill.path, skill.description)
      setHasText(true)
      return
    }
    // 技能清单还没拉过（$ / 斜杠面板都是懒加载）：直发 listCommands 拿实时清单，
    // 响应到达后在 commands 分支补插。不走 requestCommands——它有 150ms 防抖 +
    // 首载缓存短路，开关刚开时缓存可能是装技能前的旧列表，补插会落空
    pendingCuaInsertRef.current = true
    sendToJava({ op: 'listCommands' })
  }

  // ============ 草稿持久化（per-session scope，候选池 O8）============
  // scope=sessionId（待命态 "__draft__"），切换会话各归各；persist 通道跨重启保留。
  // 输入防抖 600ms、切换/卸载立即存；发送清 scope。恢复前净化 HTML（utils 内白名单）。

  const draftScopeRef = useRef(draftScope(sessionId))
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 顶栏引用镜像（防抖回调/卸载读最新值，避免 useCallback deps 陈旧闭包）
  const draftRefsRef = useRef<{ fileRefs: string[]; skillRefs: SlashCommand[] }>({ fileRefs: [], skillRefs: [] })
  draftRefsRef.current = { fileRefs, skillRefs }

  const persistDraftNow = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    // 空编辑器 persist 是 no-op（utils 内守卫）：StrictMode dev 双挂载 cleanup 不误清草稿
    persistComposerDraft(draftScopeRef.current, {
      html: el.innerHTML,
      fileRefs: draftRefsRef.current.fileRefs,
      skillRefs: draftRefsRef.current.skillRefs,
      pasteTexts: [...pasteTextsRef.current.entries()],
    })
  }, [])

  /** 输入防抖保存（600ms 静默窗口；切会话/卸载时立即存，防抖定时器随之作废）*/
  const scheduleDraftPersist = useCallback(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
    draftTimerRef.current = setTimeout(persistDraftNow, 600)
  }, [persistDraftNow])

  // ============ 浏览器标签页认领指引（认领/交还成功回执同步输入框）============

  /** 技能清单是否已加载过（本地 commands 响应缓存 / store 同名清单任一存在）*/
  function isClaimGuideSkillListLoaded(): boolean {
    return (
      slashCacheRef.current !== null ||
      slashItems.length > 0 ||
      useStore.getState().slashCommands !== null
    )
  }

  function findClaimGuideSkill(): SlashCommand | undefined {
    const match = (list: SlashCommand[] | null | undefined) =>
      list?.find((c) => c.kind === 'skill' && c.name === BROWSER_CLAIM_GUIDE_SKILL)
    return match(slashItems) ?? match(slashCacheRef.current) ?? match(useStore.getState().slashCommands)
  }

  function claimGuideTemplate(guide: BrowserClaimGuideSignal): string {
    return t(claimGuideI18nKey(guide.count), {
      browser: guide.browserLabel,
      count: guide.count,
    })
  }

  /**
   * 应用一次认领/交还成功信号：
   * - 已有有效指引：原地更新模板前缀（保留冒号后用户补写）或 count=0 时移除；
   * - 指引被删/改动：认领时在编辑器最前重新插入，交还不做处理；
   * - 技能清单未加载：挂起最新一次同步并直发 listCommands，回包后补插（无该技能裸名兜底）。
   * focus 仅由立即可见态认领传入（隐藏态暂存冲刷不抢焦点）。
   */
  function applyClaimGuide(
    guide: BrowserClaimGuideSignal,
    focus: boolean,
    skillOverride?: SlashCommand | null,
  ) {
    const el = editorRef.current
    if (!el) return
    const template = guide.count > 0 ? claimGuideTemplate(guide) : ''
    const domRef = claimGuideDomRef.current
    if (isBrowserClaimGuideUsable(el, domRef)) {
      if (guide.count <= 0) {
        removeBrowserClaimGuide(el, domRef)
        claimGuideDomRef.current = null
        pendingClaimGuideSkillRef.current = null
        hideTipIfChipGone()
        setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
        scheduleDraftPersist()
        return
      }
      if (updateBrowserClaimGuideText(domRef, template) !== null) {
        pendingClaimGuideSkillRef.current = null
        setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
        scheduleDraftPersist()
      }
      return
    }
    // 原指引已被用户删除/改动：不覆盖用户改动；交还不再处理
    if (domRef) claimGuideDomRef.current = null
    if (guide.count <= 0 || guide.action !== 'claim') {
      pendingClaimGuideSkillRef.current = null
      return
    }
    if (skillOverride === undefined && !isClaimGuideSkillListLoaded()) {
      const alreadyPending = pendingClaimGuideSkillRef.current !== null
      pendingClaimGuideSkillRef.current = { guide, focus }
      if (!alreadyPending) sendToJava({ op: 'listCommands' })
      return
    }
    const skill = skillOverride === null ? undefined : skillOverride ?? findClaimGuideSkill()
    const inserted = insertBrowserClaimGuideAtFront(el, template, skill, { focus })
    if (!inserted) return
    pendingClaimGuideSkillRef.current = null
    claimGuideDomRef.current = inserted
    setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
    scheduleDraftPersist()
  }
  // 每次渲染刷新最新闭包（t / slashItems 随渲染更新）；commands 回调经 ref 取用
  applyClaimGuideLatestRef.current = applyClaimGuide

  /** 隐藏视图/草稿未就绪期间暂存的认领指引信号冲刷（不强制 focus）*/
  const flushPendingClaimGuide = useCallback(() => {
    const guide = pendingClaimGuideHiddenRef.current
    if (!guide || !isDraftReadyForInsert()) return
    const el = editorRef.current
    if (!el || !isEditorVisible(el)) return
    pendingClaimGuideHiddenRef.current = null
    applyClaimGuideLatestRef.current(guide, false)
  }, [])

  /** 恢复指定 scope 草稿；无草稿清空编辑器（修正既有「切换会话输入残留」行为）*/
  const restoreDraftFor = useCallback((scope: string) => {
    const el = editorRef.current
    if (!el) return
    const d = readComposerDraft(scope)
    if (d && (d.html || d.fileRefs.length > 0 || d.skillRefs.length > 0)) {
      el.innerHTML = sanitizeDraftHtml(d.html)
      setHasText(!!el.textContent?.trim() || hasAnyInlineChip(el))
      setFileRefs(d.fileRefs)
      setSkillRefs(d.skillRefs)
      pasteTextsRef.current.clear()
      for (const [k, v] of d.pasteTexts) pasteTextsRef.current.set(k, v)
    } else {
      el.textContent = ''
      setHasText(false)
      setFileRefs([])
      setSkillRefs([])
      pasteTextsRef.current.clear()
    }
    // 两个分支都整体重写编辑器 DOM（innerHTML/textContent 赋值），旧内联 chip
    // 被移除且不触发 mouseout → 悬停中的 tooltip 残留
    hideTipIfChipGone()
    // 程序赋值不算输入：补全弹层/幽灵建议一并复位（setTextFromHistory 同款）
    setMentionQuery(null)
    setMentionFiles([])
    setSessQuery(null)
    setSlashQuery(null)
    setSkillQuery(null)
    setGhostSuffix('')
  }, [])

  // 切会话：先存旧 scope 当前内容，再恢复新 scope（ready 前跳过恢复——水合前草稿
  // 恒空，清空会误伤即将恢复的内容）
  useEffect(() => {
    const scope = draftScope(sessionId)
    if (draftScopeRef.current === scope) return
    persistDraftNow()
    draftScopeRef.current = scope
    if (isDraftStoreReady()) restoreDraftFor(scope)
  }, [sessionId, persistDraftNow, restoreDraftFor])

  // 水合完成再补恢复：编辑器空才填（ready 前切换过的场景）；非空=用户已输入，让位
  // 当前输入（其持久化由防抖保存承担）。ready 可能早于本 effect（kv 缓存已有值），
  // 首挂载直接补一次——两路幂等
  useEffect(() => {
    const reread = () => {
      const el = editorRef.current
      if (el && !el.textContent?.trim() && !hasAnyInlineChip(el)) {
        restoreDraftFor(draftScopeRef.current)
      }
    }
    reread()
    window.addEventListener(KV_HYDRATED_EVENT, reread)
    window.addEventListener(KV_DISABLED_EVENT, reread)
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, reread)
      window.removeEventListener(KV_DISABLED_EVENT, reread)
    }
  }, [restoreDraftFor])

  // textToInput 可靠追加：草稿水合信号到达（本 effect 声明在草稿 reread 之后，
  // 事件监听顺序保证先恢复旧草稿再追加推送文本）或聊天视图重新可见时冲刷暂存队列
  useEffect(() => {
    flushPendingTextInputs()
    window.addEventListener(KV_HYDRATED_EVENT, flushPendingTextInputs)
    window.addEventListener(KV_DISABLED_EVENT, flushPendingTextInputs)
    window.addEventListener('zcode:chat-view-shown', flushPendingTextInputs)
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, flushPendingTextInputs)
      window.removeEventListener(KV_DISABLED_EVENT, flushPendingTextInputs)
      window.removeEventListener('zcode:chat-view-shown', flushPendingTextInputs)
    }
  }, [flushPendingTextInputs])

  // 认领指引同步：仅认领/交还成功回执（store 单调 seq）触发；3s 轮询 sessionStatus 不触发。
  // 设置/历史隐藏视图或草稿水合前只暂存最新信号（不主动切回聊天视图），等可见事件冲刷。
  useEffect(() => {
    if (!claimGuideSeq) {
      // 会话复位（切会话/待命）：清掉暂存与旧 DOM 引用，防跨会话漂移
      pendingClaimGuideHiddenRef.current = null
      pendingClaimGuideSkillRef.current = null
      claimGuideDomRef.current = null
      return
    }
    const guide = useStore.getState().browserClaimGuide
    if (!guide || guide.seq !== claimGuideSeq) return
    const el = editorRef.current
    if (!el || !isDraftReadyForInsert() || !isEditorVisible(el)) {
      pendingClaimGuideSkillRef.current = null
      pendingClaimGuideHiddenRef.current = guide
      return
    }
    // 不清 pendingClaimGuideSkillRef：连续认领时由 applyClaimGuide 复用同一在途
    // listCommands 请求（只保留最新同步），避免重复直发
    pendingClaimGuideHiddenRef.current = null
    applyClaimGuideLatestRef.current(guide, true)
  }, [claimGuideSeq])

  // 隐藏态暂存指引的冲刷信号：与 flushPendingTextInputs 同款（草稿水合/聊天视图重新可见）
  useEffect(() => {
    window.addEventListener(KV_HYDRATED_EVENT, flushPendingClaimGuide)
    window.addEventListener(KV_DISABLED_EVENT, flushPendingClaimGuide)
    window.addEventListener('zcode:chat-view-shown', flushPendingClaimGuide)
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, flushPendingClaimGuide)
      window.removeEventListener(KV_DISABLED_EVENT, flushPendingClaimGuide)
      window.removeEventListener('zcode:chat-view-shown', flushPendingClaimGuide)
    }
  }, [flushPendingClaimGuide])

  // 卸载时清理 textToInput 水合兜底定时器
  useEffect(() => {
    return () => {
      if (pendingTextInputTimerRef.current !== null) {
        clearTimeout(pendingTextInputTimerRef.current)
        pendingTextInputTimerRef.current = null
      }
    }
  }, [])

  // 卸载前保存残余内容（关标签/dev 热更）；空编辑器 no-op（StrictMode 安全）
  useEffect(() => {
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      persistDraftNow()
    }
  }, [persistDraftNow])

  // 监听文件列表响应
  useEffect(() => {
    const unsub = onMessage((msg: JavaResponse) => {
      if (msg.op === 'files' && mentionQuery !== null) {
        setMentionFiles(msg.files)
        setMentionIndex(0)
      }
    })
    return unsub
  }, [mentionQuery])

  // ============ @ 补全选择（选中 → 光标处内联 chip；子智能体入口在 / 下拉与左下角 AgentSelect）============

  /** 从编辑器删除光标前的 @xxx 触发文本（Selection API 精确删除，
   * 不能 textContent 全量替换——会把已渲染的内联 chip 抹成纯文本）*/
  function removeMentionTriggerText() {
    const el = editorRef.current
    if (!el) return
    try {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0) {
        const beforeCursor = textBeforeCaret(el, sel.getRangeAt(0))
        const m = beforeCursor.match(/@([^\s@]*)$/)
        if (m) {
          const tmpRange = sel.getRangeAt(0).cloneRange()
          tmpRange.collapse(true)
          sel.removeAllRanges()
          sel.addRange(tmpRange)
          for (let i = 0; i < m[0].length; i++) {
            sel.modify('extend', 'backward', 'character')
          }
          sel.getRangeAt(0).deleteContents()
        }
      }
    } catch {
      // DOM Selection API 异常时降级：正则替换（无内联 chip 时等效）
      el.textContent = el.textContent?.replace(/@([^\s@]*)$/, '') ?? ''
    }
    setHasText(!!el.textContent?.trim())
    // 光标保持在删除点：后续 insertChipAtCursor 依赖光标位置就地插 chip
  }

  function selectMention(file: string) {
    removeMentionTriggerText()
    const el = editorRef.current
    if (el) {
      // @ 选中 → 光标处内联 chip（与手打完整路径同款形态）：引用与正文的位置关系
      // 保留在文本流中，方便对着引用继续写说明（issue #14）；发送时序列化回 @路径
      insertChipAtCursor(el, file)
      setHasText(true)
    }
    setMentionQuery(null)
    setMentionFiles([])
  }

  function placeCursorEnd(el: HTMLDivElement) {
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }

  // ============ 输入框拖拽调高 ============
  // 手柄在顶部，向上拖（deltaY < 0）增大高度，向下拖减小
  const MIN_HEIGHT = 56 // 约 3 行
  const MAX_HEIGHT = 400 // 约 16 行

  // ============ 点击卡片空白处聚焦编辑器（issue#45-2）============
  // contenteditable 只有点到文字区才命中焦点，点顶栏/footer 空白与卡片留白无响应。
  // 卡片容器级兜底：非交互目标一律转发焦点到编辑器并把光标钉到末尾；
  // preventDefault 防 mousedown 默认行为把焦点抢走（先 blur 再 focus 闪一次）
  function handleCardMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (target.closest('button, a, input, textarea, select, [contenteditable], [role="button"], .file-ref, .skill-ref, .input-box__resize-handle')) return
    const el = editorRef.current
    if (!el) return
    e.preventDefault()
    el.focus()
    // 光标钉到末尾；末尾恰好是 chip 时钉到 chip 后（EV：钉在 chip 前光标不可见）
    const last = el.lastElementChild
    if (last && last.matches('.file-ref, .file-ref--inline, .skill-ref')) {
      pinCaretAfterChip(last)
    } else {
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
  }

  function handleResizeStart(e: React.MouseEvent) {
    e.preventDefault()
    const wrapper = wrapperRef.current
    if (!wrapper) return
    const startY = e.clientY
    const startHeight = wrapper.offsetHeight

    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY // 向上为正
      const next = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, startHeight + delta))
      setInputHeight(next)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'
  }

  // ============ 补全键盘导航（@ 文件 + / 命令，互斥同时只开一个）============
  function handleEditorKeyDown(e: React.KeyboardEvent) {
    // / 斜杠命令补全打开时优先
    const slashOpen = slashQuery !== null && filteredSlashItems.length > 0
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashIndex((i) => (i + 1) % filteredSlashItems.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((i) => (i - 1 + filteredSlashItems.length) % filteredSlashItems.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashQuery(null)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        // 过滤列表变短时 index 可能超界（filter 变化不重置导航位），clamp 防越界
        selectSlash(filteredSlashItems[Math.min(slashIndex, filteredSlashItems.length - 1)])
        return
      }
    }
    // @ 文件补全打开时，方向键/Enter/Escape 由补全处理
    if (mentionQuery !== null && mentionFiles.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIndex((i) => (i + 1) % mentionFiles.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIndex((i) => (i - 1 + mentionFiles.length) % mentionFiles.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionQuery(null)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        selectMention(mentionFiles[mentionIndex])
        return
      }
    }
    // # 会话引用补全打开时，方向键/Enter/Escape 由补全处理（与 @ / / 互斥）。
    // 零候选面板不渲染，但触发态仍在：Esc 清 sessQuery，Enter/方向键放行给正常编辑
    if (sessQuery !== null) {
      const hasCandidates = filteredSessionItems.length > 0
      if (hasCandidates && e.key === 'ArrowDown') {
        e.preventDefault()
        setSessIndex((i) => (i + 1) % filteredSessionItems.length)
        return
      }
      if (hasCandidates && e.key === 'ArrowUp') {
        e.preventDefault()
        setSessIndex((i) => (i - 1 + filteredSessionItems.length) % filteredSessionItems.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSessQuery(null)
        return
      }
      if (hasCandidates && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        // 过滤列表变短时 index 可能超界（filter 变化不重置导航位），clamp 防越界
        selectSessionRef(
          filteredSessionItems[Math.min(sessIndex, filteredSessionItems.length - 1)],
        )
        return
      }
    }
    // $ 技能提及补全打开时，方向键/Enter/Escape 由补全处理（与 @ / / / # 互斥）。
    // 零候选面板不渲染，但触发态仍在：Esc 清 skillQuery，Enter/方向键放行给正常编辑
    if (skillQuery !== null) {
      const hasCandidates = filteredSkillItems.length > 0
      if (hasCandidates && e.key === 'ArrowDown') {
        e.preventDefault()
        setSkillIndex((i) => (i + 1) % filteredSkillItems.length)
        return
      }
      if (hasCandidates && e.key === 'ArrowUp') {
        e.preventDefault()
        setSkillIndex((i) => (i - 1 + filteredSkillItems.length) % filteredSkillItems.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSkillQuery(null)
        return
      }
      if (hasCandidates && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        // 过滤列表变短时 index 可能超界（filter 变化不重置导航位），clamp 防越界
        selectSkillRef(filteredSkillItems[Math.min(skillIndex, filteredSkillItems.length - 1)])
        return
      }
    }
    // 历史前缀幽灵建议：Tab 采纳 / Escape 关闭（IME 合成中按键留给输入法）
    if (!e.nativeEvent.isComposing && ghostSuffix) {
      if (e.key === 'Tab') {
        e.preventDefault()
        const el = editorRef.current
        if (el) setTextFromHistory(el.innerText.replace(/\n$/, '') + ghostSuffix)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setGhostSuffix('')
        return
      }
    }
    // 历史导航（补全关闭时）：空输入 ArrowUp 回溯 / 导航中 ArrowDown 前进
    if (handleHistoryKeyDown(e)) return
    // 正常的 IME 安全发送
    handleKeyDown(e)
  }

  // streaming 中 Enter = 入队（sendMessage 内部分流），按钮仍显示停止
  const canSend =
    !disabled &&
    !!currentModel &&
    (hasText ||
      (editorRef.current ? hasAnyInlineChip(editorRef.current) : false) ||
      fileRefs.length > 0 ||
      skillRefs.length > 0 ||
      images.length > 0)

  // worktree 待命条（0.4.6）：待命+CLI 支持时显示；发送首条消息时 Java 拦截编排。
  // 像素宠物停靠着时带修饰类，待命条挪进宠物那一行，不单占一行把站位撑高：折叠时宠物站在
  // 输入卡上，待命条留在输入区里贴着手柄上方（--pet-dock）；展开时宠物站在状态卡上，
  // 待命条 portal 进状态卡上方的站位（--pet-panel）。样式见 input-box.less
  const standbyBar = (
    <div
    className={`worktree-standby-bar${standbyHost ? ' worktree-standby-bar--pet-panel' : petOnCard ? ' worktree-standby-bar--pet-dock' : ''}`}
      role="group"
      aria-label={t('common.worktree.toggle')}
    >
      {worktreeCreating === 'failed' ? (
        <div className="worktree-bar__failed" role="alert">
          <span className="codicon codicon-error" />
          <span className="worktree-bar__failed-text">
            {t('common.worktree.failed')}
            {worktreeErrorCode ? `（${worktreeErrorCode}）` : ''}
          </span>
          {/* 失败三键（spec #52 Story 4）：重试=保草稿重走懒创建；直发=关开关按普通
              创建发出暂存草稿；取消=放弃 worktree 意图并把草稿回填输入框（文本回填
              为纯文本——@引用块不重解析成 chip，图片按 base64 复原）。此前重试仅重
              Arms 开关且草稿已被通用错误处理清空，两键都空转（评审缺陷HS 同批） */}
          <button type="button" className="worktree-bar__btn" onClick={retryWorktreeFailed}>
            {t('common.worktree.retry')}
          </button>
          <button type="button" className="worktree-bar__btn" onClick={sendWithoutWorktree}>
            {t('common.worktree.sendWithout')}
          </button>
          <button
            type="button"
            className="worktree-bar__btn"
            onClick={() => {
              if (pendingFirstMessage) setTextFromHistory(pendingFirstMessage)
              const failedImages = (pendingFirstAttachments ?? []).filter(
                (a): a is ImageAttachmentInput => a.kind === 'image',
              )
              if (failedImages.length) {
                setImages(failedImages.map((a, i) => ({
                  id: `img_wtfail_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
                  filename: a.filename,
                  mediaType: a.mimeType,
                  base64: a.dataBase64,
                  sizeBytes: a.sizeBytes,
                  width: 0,
                  height: 0,
                })))
              }
              cancelWorktreeFailed()
              discardPendingFirst()
            }}
          >
            {t('common.confirm.cancel')}
          </button>
        </div>
      ) : worktreeCreating === 'creating' ? (
        <span className="worktree-bar__status" role="status">
          <span className="codicon codicon-loading codicon-spin" aria-hidden />
          {t('common.worktree.creating')}
        </span>
      ) : (
        <>
          {/* 药丸开关（2026-11-13 反馈重做：checkbox+原生 select 太糙）：与底栏
              选择器同款交互粒度，激活态 accent 描边 */}
          <button
            type="button"
            className={`worktree-bar__pill${worktreeEnabled ? ' worktree-bar__pill--on' : ''}`}
            data-tooltip={worktreeStandby?.gitOk ? t('common.worktree.toggleTooltip') : t('common.worktree.notGit')}
            disabled={!worktreeStandby?.gitOk}
            onClick={() => setWorktreeEnabled(!worktreeEnabled)}
          >
            <span className="codicon codicon-git-branch" aria-hidden />
            {t('common.worktree.toggle')}
          </button>
          {!worktreeStandby?.gitOk && (
            <span className="worktree-bar__reason">{t('common.worktree.notGit')}</span>
          )}
          {worktreeEnabled && (
            <>
              <button
                type="button"
                className={`worktree-bar__note${worktreeNoteOpen ? ' worktree-bar__note--open' : ''}`}
                data-tooltip={t('common.worktree.startNote')}
                aria-label={t('common.worktree.startNote')}
                onClick={() => setWorktreeNoteOpen((v) => !v)}
              >
                <span className="codicon codicon-info" aria-hidden />
              </button>
            </>
          )}
        </>
      )}
    </div>
  )

  return (
    <div
      ref={areaRef}
      className={`input-area${petOnCard ? ' input-area--pet-stand' : ''}${petOnCard && replyDividerAbove ? ' input-area--pet-dock' : ''}`}
      style={petHandleClearance ? ({ '--pet-dock-clearance': `${petHandleClearance}px` } as CSSProperties) : undefined}
    >
      {worktreeVisible && (standbyHost ? createPortal(standbyBar, standbyHost) : standbyBar)}
      {/* 拖拽调高手柄（顶部细条，向上拖增大）*/}
      <div className="input-box__resize-handle" onMouseDown={handleResizeStart} title={t('input.resizeHandle')} />
      <div className="chat-input-box" ref={inputCardRef} onMouseDown={handleCardMouseDown}>
        {/* 定时消息（指定时间执行的提示词卡片，按时间升序；在排队消息上方）*/}
        <ScheduledMessages onReschedule={openReschedulePicker} />

        {/* 目标模式状态卡已移至 ChatView 右上角悬浮（ZCode 客户端同款位置）*/}

        {/* steer 引导中 chip：排队卡片「引导」按钮发起后，等待服务端注入落位
            （steerDrained 落气泡 / 回合结束未落位清 chip + 横幅提示）。
            ✕ 撤回（2026-09-08）：v4 deleteQueueItem 撤销在途条目，成功回插队列*/}
        {steerPending && (
          <div className="input-box__steer-row">
            <div className="input-box__steer-pending" role="status">
              <span className="codicon codicon-zap" />
              <span className="input-box__steer-pending__preview">{steerPending.text}</span>
              <span className="input-box__steer-pending__label">
                {steerPending.cancelling ? t('input.steer.cancelling') : t('input.steer.pending')}
              </span>
              {/* 三点常驻固定占位（交错闪烁），不用 content 动画——那会逐字改变宽度把卡片撑大放小 */}
              {!steerPending.cancelling && (
                <span className="input-box__steer-pending__dots"><i /><i /><i /></span>
              )}
              {steerPending.queueItemId && !steerPending.cancelling && (
                <button
                  className="input-box__steer-pending__cancel"
                  onClick={cancelSteer}
                  title={t('input.steer.cancel')}
                >
                  <span className="codicon codicon-close" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* 团队计费提醒（客户端选中团队套餐但未配覆盖，实际按个人 key 计费） */}
        {teamPlanNoOverride && (
          <div className="img-unsupported-tip billing-team-tip" role="alert">
            <span className="codicon codicon-warning" />
            <span className="billing-team-tip__text">{t('input.billing.teamNoOverride')}</span>
            <button
              type="button"
              className="billing-team-tip__btn"
              onClick={() => onOpenModelSettings?.()}
            >
              {t('input.billing.goConfig')}
            </button>
          </div>
        )}

        {/* 排队消息（streaming 中 Enter 入队的，回合结束自动发送）*/}
        <MessageQueue onEdit={editQueuedToInput} />

        {/* 选中子智能体 chip + 文件引用 chips（蓝色）+ 粘贴文本（灰色）+ 粘贴图片缩略图。
            技能/命令/goal chip 已内联进输入框（0.3.2 真机反馈）。对齐 cc-gui ChatInputBoxHeader：
            AttachmentList 在 ContextBar 之上，不贴输入框 */}
        {(selectedAgent || skillRefs.length > 0 || fileRefs.length > 0 || images.length > 0 || conversationSelections.length > 0) && (
          <div className="input-box__refs">
            {/* 划词引用条 pill（调研 ⑩）：N 条对话引用 + popover 逐条预览/移除 */}
            {conversationSelections.length > 0 && (
              <SelectionRefChip
                selections={conversationSelections}
                onRemove={removeConversationSelection}
                onClear={clearConversationSelections}
              />
            )}
            {/* 模型不支持图片提示（附件带图时）：图片会随消息保存，但发给模型前被服务端剥离 */}
            {images.length > 0 && !currentModelSupportsImages && (
              <div className="img-unsupported-tip" role="alert">
                <span className="codicon codicon-warning" />
                <span>{t('input.image.unsupported')}</span>
              </div>
            )}
            {selectedAgent && (
              <span
                className="agent-ref-chip"
                title={selectedAgent.description}
                onClick={() => selectAgentAction(null)}
              >
                <AgentColorDot color={selectedAgent.color} />
                <span className="agent-ref-chip__name">{selectedAgent.name}</span>
                <button
                  className="agent-ref-chip__remove"
                  onClick={(e) => {
                    e.stopPropagation()
                    selectAgentAction(null)
                  }}
                  title={t('input.agent.clear')}
                  type="button"
                >
                  ✕
                </button>
              </span>
            )}
            {skillRefs.map((s) => (
              <SkillRef
                key={`${s.kind}:${s.name}`}
                name={s.name}
                kind={s.kind}
                description={s.description}
                onRemove={() => setSkillRefs((prev) => prev.filter((x) => x.name !== s.name))}
              />
            ))}
            {fileRefs.map((f) => (
              <FileRef
                key={f}
                path={f}
                onRemove={() => setFileRefs((prev) => prev.filter((x) => x !== f))}
              />
            ))}
            {images.map((img, i) => {
              const src = `data:${img.mediaType};base64,${img.base64}`
              return (
                <span key={img.id} className="img-attachment">
                  <img
                    className="img-attachment__thumb"
                    src={src}
                    alt={img.filename}
                    title={img.filename}
                    onClick={() => setPreviewImageIdx(i)}
                  />
                  <button
                    type="button"
                    className="img-attachment__remove"
                    onClick={(e) => {
                      e.stopPropagation()
                      setImages((prev) => prev.filter((x) => x.id !== img.id))
                    }}
                    title={t('input.image.remove')}
                  >
                    ×
                  </button>
                </span>
              )
            })}
          </div>
        )}

        {/* 上方条（cc-gui ContextBar）：附件按钮 + 定时任务 + 上下文圆环 + 子智能体下拉（左侧依次排列）*/}
        <div className="input-box-topbar">
          {/* 左侧工具组（附件/远程配对/定时/用量环）：组内 2px 紧凑聚拢，与智能体
              按 topbar 4px 间隔分开——cc-gui ContextBar 分组节奏（chip 钉最右后
              顶栏左侧只剩这两组，发丝分隔线随之撤除） */}
          <div className="input-box-topbar__tools">
            <button
              className="context-tool-btn tip-align-left"
              onClick={() => sendToJava({ op: 'pickFiles' })}
              disabled={disabled}
              data-tip={t('input.attach')}
            >
              <span className="codicon codicon-attach" />
            </button>
            {/* 手机远程配对（QR 弹窗）：附件按钮右侧、定时任务之前。字形用 codicon-remote
                （扁平方形，device-mobile 瘦高与工具条不协调——用户两轮反馈后换字形）。
                颜色随 relay 状态联动：paired 绿、运行中（connecting/waiting）黄、
                停止/异常保持默认色 */}
            <button
              type="button"
              className="context-tool-btn"
              onClick={() => useStore.getState().openRemotePairing()}
              data-tip={t('chat.header.phoneRemote')}
            >
              <span
                className={`codicon codicon-remote phone-entry__icon${
                  remoteState === 'paired'
                    ? ' phone-entry__icon--paired'
                    : remoteState === 'connecting' || remoteState === 'waiting'
                      ? ' phone-entry__icon--waiting'
                      : ''
                }`}
              />
            </button>
            {/* 智能操作入口（设置页「在输入框显示智能操作入口」开且电脑控制已启用）：
                点击开快捷弹层：第一项插入 zcgui-computer-use 技能（原行为），随后列出
                可认领的浏览器标签页。常亮=会话已进电脑控制上下文，或弹层打开中 */}
            {cuaEnabled === true && cuaInputButton && (
              <div className="smart-action-entry" ref={smartEntryRef}>
                <button
                  type="button"
                  className={`context-tool-btn cua-entry tip-align-left${cuaActive || smartOpen ? ' cua-entry--active' : ''}`}
                  data-tip={t('browser.smartAction.entryTip')}
                  onClick={() => {
                    if (!smartOpen) closeSchedulePicker()
                    setSmartOpen((v) => !v)
                  }}
                >
                  <span className="codicon codicon-cursor" />
                </button>
                {smartOpen && (
                  <SmartActionPopover
                    cuaInserted={cuaChipLoaded}
                    onInsertCua={insertCuaSkillRef}
                    onClose={() => setSmartOpen(false)}
                    onOpenAutomationSettings={onOpenAutomationSettings}
                  />
                )}
              </div>
            )}
            {/* 引用会话（#）：不设附件栏入口（非高频），输入框 # 直接触发补全 */}
            {/* 定时任务（日历）：上下文圆环左侧排列；角标=待执行任务总数 */}
            <div className="schedule-entry">
              <button
                className="context-tool-btn"
                onClick={() => {
                  setSmartOpen(false)
                  if (scheduleOpen) closeSchedulePicker()
                  else openSchedulePicker()
                }}
                disabled={disabled}
                data-tip={t('input.schedule.button')}
                type="button"
              >
                <span className="codicon codicon-clockface" />
              </button>
              {scheduledCount > 0 && <span className="schedule-entry__badge">{scheduledCount}</span>}
            </div>
            <ContextRing />
          </div>
          <AgentSelect onManage={onOpenAgentSettings} disabled={disabled} />
          {/* 当前打开文件上下文（chip 显示 + 勾选持久化；勾选且 ref 非空时
              doSend 派生附件描述随消息隐式携带，同一取值表达式，见 doSend 末尾）。
              位置在最右（margin-left:auto 吸收富余空间，见 current-file-chip.less）：
              文件名长短变化只向左生长，不推动智能体按钮（用户反馈定稿） */}
          <CurrentFileChip
            ref={currentFileRef}
            enabled={currentFileEnabled}
            onEnabledChange={setCurrentFileEnabled}
            workspace={projectPath}
          />
          {/* 状态栏收起/展开：显示中显 chevron-down、隐藏中显 chevron-up（用户定稿）；
              推到工具条最右，气泡右对齐防溢出裁剪 */}
          <button
            type="button"
            className="context-tool-btn tip-align-right input-box-topbar__status-toggle"
            onClick={toggleStatusPanel}
            data-tip={statusPanelCollapsed ? t('input.statusPanel.show') : t('input.statusPanel.hide')}
          >
            <span className={`codicon codicon-chevron-${statusPanelCollapsed ? 'up' : 'down'}`} />
          </button>
          {/* 定时任务弹窗挂在附件栏（topbar）内：底部锚在附件栏顶部之上，不遮输入框编辑区；
              原生日历向下展开不会被 webview 顶部裁切 */}
          {scheduleOpen && (
            <div className="schedule-popover" onKeyDown={(e) => e.key === 'Escape' && closeSchedulePicker()}>
              {scheduleView === 'list' ? (
                <>
                  <div className="schedule-popover__title-row">
                    <span className="schedule-popover__title">{t('input.schedule.allTasks')}</span>
                    <button type="button" className="schedule-popover__link" onClick={openScheduleForm}>
                      <span className="codicon codicon-plus" />
                      {t('input.schedule.newSchedule')}
                    </button>
                  </div>
                  {/* 全部定时任务：点改时间切回表单态（openReschedulePicker 内已置 view=form）；
                      跳转会话由 Java 判定（已开标签直接激活，未开则本标签切换）后关弹窗 */}
                  <AllScheduledPanel onReschedule={openReschedulePicker} onGoto={closeSchedulePicker} />
                </>
              ) : (
                <>
                  <div className="schedule-popover__title-row">
                    <span className="schedule-popover__title">
                      {rescheduleTarget ? t('input.schedule.rescheduleTitle') : t('input.schedule.title')}
                    </span>
                    <button
                      type="button"
                      className="schedule-popover__link"
                      onClick={() => setScheduleView('list')}
                      title={t('input.schedule.allTasks')}
                    >
                      <span className="codicon codicon-list-unordered" />
                      {t('input.schedule.allTasks')}
                      {scheduledCount > 0 && (
                        <span className="schedule-popover__link-badge">{scheduledCount}</span>
                      )}
                    </button>
                  </div>
                  {/* 日期行放表单首行：原生日历向下展开时整个弹窗都在其下方，不再翻转溢出弹窗底部；
                      预设四档与日期并排，编辑改时间同样保留 */}
                  <div className="schedule-popover__row-inline">
                    <input
                      type="datetime-local"
                      className="schedule-popover__datetime"
                      value={scheduleValue}
                      onChange={(e) => {
                        setScheduleValue(e.target.value)
                        setActivePreset(null)
                      }}
                    />
                    <div className="schedule-popover__presets">
                      {(['in1m', 'in5m', 'in30m', 'in1h'] as const).map((key) => (
                        <button
                          key={key}
                          type="button"
                          className={`schedule-popover__preset${activePreset === key ? ' schedule-popover__preset--active' : ''}`}
                          onClick={() => pickPreset(key)}
                        >
                          {t(`input.schedule.preset_${key}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* 提示词输入：新建与改时间都显示（改时间可同时编辑） */}
                  <textarea
                    className="schedule-popover__textarea"
                    value={scheduleText}
                    onChange={(e) => setScheduleText(e.target.value)}
                    placeholder={t('input.schedule.promptPlaceholder')}
                    rows={4}
                    autoFocus
                  />
                  {/* 执行模型：null = 跟随会话当前模型；执行时已下架则默认兜底。
                      下拉复用行为设置润色模型的 selector 体系（供应商分组 + 模型名） */}
                  <div className="schedule-popover__row-inline">
                    <span className="schedule-popover__model-label">{t('input.schedule.modelLabel')}</span>
                    <div className="selector-button-wrap schedule-popover__model-select">
                      <button type="button" className="selector-button" onClick={() => setModelOpen((v) => !v)}>
                        {scheduleModel
                          ? models.find(
                              (m) => m.providerId === scheduleModel.providerId && m.modelId === scheduleModel.modelId,
                            )?.modelName || scheduleModel.modelId
                          : t('input.schedule.modelFollow')}
                        <span className="codicon codicon-chevron-down selector-button-chevron" />
                      </button>
                      {modelOpen && (
                        <div className="selector-dropdown schedule-popover__model-dropdown">
                          <div className="selector-dropdown-group">
                            <div
                              className={`selector-dropdown-item ${scheduleModel == null ? 'is-selected' : ''}`}
                              onClick={() => {
                                setScheduleModel(null)
                                setModelOpen(false)
                              }}
                            >
                              {t('input.schedule.modelFollow')}
                            </div>
                          </div>
                          {scheduleModelGroups.map(([pid, items]) => (
                            <div key={pid} className="selector-dropdown-group">
                              <div className="selector-dropdown-group-title">{items[0]?.providerName ?? pid}
                                <PlanBadge plan={items[0]?.plan} />
                              </div>
                              {items.map((m) => (
                                <div
                                  key={`${m.providerId}/${m.modelId}`}
                                  className={`selector-dropdown-item ${
                                    scheduleModel?.providerId === m.providerId && scheduleModel?.modelId === m.modelId
                                      ? 'is-selected'
                                      : ''
                                  }`}
                                  onClick={() => {
                                    setScheduleModel({ providerId: m.providerId, modelId: m.modelId })
                                    setModelOpen(false)
                                  }}
                                >
                                  {m.modelName}
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    {/* 在新会话中执行（新建可选；改时间不改任务归属，不显示）：勾选后先建真实
                        会话再挂定时（同新标签页待命态创建路径），不勾选挂在当前会话；与执行模型同行省空间 */}
                    {!rescheduleTarget && (
                      <label className="schedule-popover__check" title={t('input.schedule.newSessionHint')}>
                        <input
                          type="checkbox"
                          checked={scheduleNewSession}
                          onChange={(e) => setScheduleNewSession(e.target.checked)}
                        />
                        <span>{t('input.schedule.newSessionOption')}</span>
                      </label>
                    )}
                  </div>
                  {scheduleModel &&
                    !models.some((m) => m.providerId === scheduleModel.providerId && m.modelId === scheduleModel.modelId) && (
                      <small className="schedule-popover__model-invalid">
                        <span className="codicon codicon-warning" />
                        <span>{t('settings.behavior.lightTaskModel.invalidHint')}</span>
                      </small>
                    )}
                  {!rescheduleTarget && (
                    <div className="schedule-popover__hint">{t('input.schedule.hint')}</div>
                  )}
                  <div className="schedule-popover__actions">
                    <button type="button" className="schedule-popover__btn" onClick={closeSchedulePicker}>
                      {t('common.confirm.cancel')}
                    </button>
                    <button
                      type="button"
                      className="schedule-popover__btn schedule-popover__btn--primary"
                      onClick={confirmSchedule}
                      disabled={!scheduleValue || !scheduleText.trim()}
                    >
                      {t('input.schedule.confirm')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div
          ref={wrapperRef}
          className="input-editable-wrapper"
          style={inputHeight ? { height: inputHeight, maxHeight: inputHeight } : undefined}
          // 划词浮条黑名单标记（调研 ⑩）：输入坞内划选不出引用浮条
          data-composer-dock="1"
        >
          <div
            ref={editorRef}
            className={`input-editable ${hasText ? '' : 'input-editable--empty'}`}
            contentEditable={!disabled}
            suppressContentEditableWarning
            data-placeholder={
              isStreaming
                ? t('input.placeholderStreaming')
                : placeholder || t('input.placeholder')
            }
            data-completion-suffix={ghostSuffix || undefined}
            onInput={handleInput}
            onKeyDown={handleEditorKeyDown}
            onCompositionEnd={handleCompositionEnd}
            onPaste={handlePaste}
            onClick={handleEditorClick}
          />
        </div>

        <div className="button-area">
          {/* 底部左区顺序对齐 cc-gui ButtonArea：权限模式 → 模型 → 思考深度
              （子智能体下拉在上方附件栏右侧，见 input-box-topbar-right）*/}
          <div className="button-area-left">
            <ModeSelect />
            {onModelSelect && (
              <ModelSelect
                currentModel={currentModel ?? null}
                onSelect={onModelSelect}
                disabled={disabled}
                onManageModels={onOpenModelSettings}
              />
            )}
            <ThoughtLevelSelect />
          </div>
          <div className="button-area-right">
            <div className="button-divider" />
            {/* 提示词润色（cc-gui enhance-prompt-button：发送按钮左侧，设置→行为默认
                关闭；开启后走常驻 app-server 的 workspace/generateText，结果弹对比窗确认后回填）*/}
            {enhanceEnabled && (
              <>
                <button
                  className="enhance-prompt-button"
                  ref={enhanceBtnRef}
                  onClick={handleEnhanceClick}
                  // 润色在途不禁用：再点=重新打开弹窗复用在途请求（store 分流），不重发；
                  // 会话流式中也不禁用（润色只碰输入框正文，独立通道不扰会话）
                  disabled={disabled || !hasText}
                  type="button"
                >
                  <span
                    className={`codicon ${
                      enhancing ? 'codicon-loading codicon-modifier-spin' : 'codicon-sparkle'
                    }`}
                  />
                </button>
                {/* 润色按钮悬浮提示（先隐形渲染量宽，useLayoutEffect 定位后才可见）*/}
                {enhanceHovered &&
                  createPortal(
                    <div
                      ref={enhanceTipRef}
                      className="model-info-tip"
                      style={
                        enhanceTipPos
                          ? { position: 'fixed', left: enhanceTipPos.left, bottom: enhanceTipPos.bottom }
                          : { position: 'fixed', visibility: 'hidden', top: 0, left: 0 }
                      }
                    >
                      {enhanceTipText}
                    </div>,
                    document.body,
                  )}
              </>
            )}
            {isStreaming ? (
              <button
                className="submit-button stop-button"
                onClick={onStop}
                title={t('input.stop')}
                disabled={disabled}
              >
                <span className="codicon codicon-debug-stop" />
              </button>
            ) : (
              <button
                className="submit-button"
                onClick={doSend}
                disabled={!canSend}
                title={t('input.send')}
              >
                <span className="codicon codicon-send" />
              </button>
            )}
          </div>
        </div>

        {/* @ 文件补全下拉（子智能体入口在 / 下拉与左下角 AgentSelect，不混入 @）*/}
        {mentionQuery !== null && mentionFiles.length > 0 && (
          <div className="input-box__mention">
            {mentionFiles.map((f, i) => (
              <div
                key={f}
                className={`input-box__mention-item ${i === mentionIndex ? 'active' : ''}`}
                onMouseEnter={() => setMentionIndex(i)}
                onMouseDown={(e) => {
                  e.preventDefault() // 不让编辑器失焦
                  selectMention(f)
                }}
              >
                <span className={`codicon ${f.endsWith('/') ? 'codicon-folder' : 'codicon-file'} input-box__mention-icon`} />
                <span className="input-box__mention-path">{f}</span>
              </div>
            ))}
          </div>
        )}

        {/* # 会话引用补全下拉（# 触发近期会话；引用以 [#标题](#sess_id) 随正文发送，
            模型侧 ReadSessionContext 内置工具按需拉取目标会话上下文。
            零候选不渲染面板：# 可能是用户的其他用途（URL 锚点/纯文本），弹「没有匹配」反成骚扰）*/}
        {sessQuery !== null && filteredSessionItems.length > 0 && (
          <div className="input-box__mention input-box__sess">
            {filteredSessionItems.map((s, i) => (
                <div
                  key={s.sessionId}
                  className={`input-box__mention-item input-box__sess-item ${i === Math.min(sessIndex, filteredSessionItems.length - 1) ? 'active' : ''}`}
                  onMouseEnter={() => setSessIndex(i)}
                  onMouseDown={(e) => {
                    e.preventDefault() // 不让编辑器失焦
                    selectSessionRef(s)
                  }}
                >
                  <span className="codicon codicon-comment-discussion input-box__mention-icon input-box__sess-icon" />
                  <span className="input-box__sess-main">
                    <span className="input-box__sess-title">
                      {s.title?.trim() || s.sessionId}
                    </span>
                    <span className="input-box__sess-desc">
                      {relativeTime(s.updatedAt)}
                      {typeof s.messageCount === 'number' ? ` · ${s.messageCount} ${t('input.sessRef.messages')}` : ''}
                    </span>
                  </span>
                </div>
              ))}
          </div>
        )}

        {/* $ 技能提及补全下拉（$ 触发技能列表，同名跨来源折叠 workspace>plugin>user；
            选中以 [$名称](路径) 随正文发送——官方 MentionPlugin 技能提及协议，
            模型据此识别技能引用并读取 SKILL.md。
            零候选不渲染面板：$ 可能是用户的行文（金额/变量），弹「没有匹配」反成骚扰）*/}
        {skillQuery !== null && filteredSkillItems.length > 0 && (
          <div className="input-box__mention input-box__skill">
            {filteredSkillItems.map((c, i) => (
              <div
                key={c.name}
                className={`input-box__mention-item input-box__skill-item ${i === Math.min(skillIndex, filteredSkillItems.length - 1) ? 'active' : ''}`}
                onMouseEnter={() => setSkillIndex(i)}
                onMouseDown={(e) => {
                  e.preventDefault() // 不让编辑器失焦
                  selectSkillRef(c)
                }}
              >
                <span className="codicon codicon-wand input-box__mention-icon input-box__skill-icon" />
                  <span className="input-box__sess-main">
                    <span className="input-box__sess-title">${c.name}</span>
                    <span className="input-box__sess-desc">
                      {(() => {
                        const src = c.source && c.source !== 'builtin' ? t(`input.skillRef.source_${c.source}`) : ''
                        return src && c.description ? `${src} · ${c.description}` : src || c.description || ''
                      })()}
                    </span>
                  </span>
              </div>
            ))}
          </div>
        )}

        {/* / 斜杠命令补全下拉（子智能体 → 命令 → 技能三组，组切换处插入标题行；标题不占导航索引）*/}
        {slashQuery !== null && filteredSlashItems.length > 0 && (
          <div className="input-box__slash">
            {filteredSlashItems.map((c, i) => (
              <Fragment key={`${c.kind}:${c.name}`}>
                {(i === 0 || filteredSlashItems[i - 1].kind !== c.kind) && (
                  <div className="input-box__slash-group-title">
                    {c.kind === 'command'
                      ? t('input.slash.groupCommands')
                      : c.kind === 'skill'
                        ? t('input.slash.groupSkills')
                        : t('input.slash.groupAgents')}
                  </div>
                )}
                <div
                  className={`input-box__slash-item ${i === slashIndex ? 'active' : ''}`}
                  onMouseEnter={() => setSlashIndex(i)}
                  onMouseDown={(e) => {
                    e.preventDefault() // 不让编辑器失焦
                    selectSlash(c)
                  }}
                >
                  {c.kind === 'agent' ? (
                    <>
                      <span className="codicon codicon-robot input-box__slash-icon input-box__slash-icon--agent" />
                      <AgentColorDot color={c.agent.color} />
                    </>
                  ) : (
                    <span
                      className={`codicon ${
                        c.icon ?? (c.kind === 'skill' ? 'codicon-wand' : 'codicon-terminal')
                        // 有专属图标的内置命令按命令名取配色 modifier（goal/init/compact）
                      } input-box__slash-icon input-box__slash-icon--${c.icon ? c.name : c.kind}`}
                    />
                  )}
                  <span className="input-box__slash-main">
                    <span className="input-box__slash-name">/{c.name}</span>
                    {c.description && (
                      <span className="input-box__slash-desc">{c.description}</span>
                    )}
                  </span>
                </div>
              </Fragment>
            ))}
          </div>
        )}

      </div>

      {/* 粘贴文本预览弹窗（fixed 全屏遮罩，Escape/点遮罩关闭；原文从映射取）*/}
      {previewPasteId &&
        (() => {
          const text = pasteTextsRef.current.get(previewPasteId)
          return text !== undefined ? (
            <PastedTextPreview
              item={{ id: previewPasteId, text, chars: text.length } satisfies PastedTextItem}
              onClose={() => setPreviewPasteId(null)}
            />
          ) : null
        })()}

      {/* 图片大图预览（输入框附件缩略图点击，portal 挂 body；多附件可左右切换）*/}
      {previewImageIdx != null && images[previewImageIdx] && (
        <ImagePreview
          images={images.map((img) => ({
            src: `data:${img.mediaType};base64,${img.base64}`,
            title: img.filename,
          }))}
          initialIndex={previewImageIdx}
          onClose={() => setPreviewImageIdx(null)}
        />
      )}

      {/* 提示词润色对比弹窗（loading 转圈 / 错误态 / 结果确认回填）。
          可见性与结果数据解耦：润色中点别处关闭不弃请求，再点按钮复现 */}
      {enhanceDialogOpen && enhanceResult && (
        <PromptEnhancerDialog
          enhancing={enhancing}
          result={enhanceResult}
          onUse={applyEnhanced}
          onClose={closeEnhanceDialog}
          onCancel={cancelEnhanceAction}
        />
      )}

      {/* 像素宠物舞台（portal 到 body；composer 模式以状态卡上沿为地面线，状态卡折叠时以输入卡片上沿为地面线） */}
      <PetStage cardRef={inputCardRef} />
    </div>
  )
}
