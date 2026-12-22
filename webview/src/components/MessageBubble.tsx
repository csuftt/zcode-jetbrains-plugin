/**
 * 消息气泡
 *
 * 规划文档第四节：
 *   - user 消息：右对齐，蓝色气泡，纯文本（不走 markdown），时间戳在上方
 *   - assistant 消息：左对齐，无气泡背景，满宽 markdown 渲染
 *
 * part 渲染策略（基于抓包）：
 *   text     → MarkdownBlock（连续的 text part 合并）
 *   reasoning → ThinkingBlock（折叠）
 *   tool     → ToolCallCard（折叠）；连续同类聚组（见 utils/groupParts.ts）：
 *              Bash → BashCommandGroupCard（批量运行命令）
 *              Read/Edit/Write/Grep/Glob → FileToolGroupCard（批量读/编/搜）
 *   step-start / step-finish → 不渲染（边界标记）
 *
 * 规划文档第二节第 3 点（工具分组）：连续同类 tool part 合并成一个组（cc-gui 规则）。
 *
 * 完成轮折叠（对齐官方客户端）：非流式的完整轮默认只渲染最终结论（最后一个 text），
 * 执行过程不进 DOM；结论上方渲染「执行过程」折叠栏（概览：思考/工具计数 + 轮次耗时），
 * 点击展开/收起。搜索面板打开时强制展开全部过程（searchActive），
 * 保会话内搜索 TreeWalker 能扫到/定位到过程文本。
 */

import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ZCodeMessage, MessagePart, TextPart, ImagePart, FilePart, TurnFileChangeSummary, TurnFileChangeItem, JavaResponse } from '@/types/messages'
import { useStore } from '@/store/useStore'
import { messageModelId } from '@/utils/messageModel'
import { onMessage, sendToJava } from '@/ipc/bridge'

import { renderUserRefChips, hasUserRefChips, type CmdRefInfo } from '@/utils/userRefChips'
import { collectFileContextChips, type FileContextChip } from '@/utils/fileContextParts'
import { truncateMiddle } from './CurrentFileChip'
import { MarkdownBlock } from './MarkdownBlock'
import { AgentNotificationCard } from './AgentNotificationCard'
import { AssistantPreviewCards } from './AssistantPreviewCards'
import { FileIcon } from './FileIcon'
import { isAgentNotification, isCompactSummaryMessage, findTimelinePart, parseNotificationText, notificationTitle, resolveTaskSource } from '@/utils/parseNotification'
import { clockTime, formatDuration, compactTokens } from '@/utils/time'
import { readTurnCollapseConfig } from '@/utils/turnCollapseConfig'
import { isWakeNotificationBoundary } from '@/utils/turnChains'
import { readTurnTokensConfig } from '@/utils/turnTokensConfig'
import { countRunningSubagents, isAgentToolName } from '@/utils/subagentStatus'
import { countRunningBashTasks, extractBackgroundTaskIdFromContent } from '@/utils/backgroundTask'
import { KV_HYDRATED_EVENT } from '@/utils/persist'
import { useTick } from '@/hooks/useTick'
import { copyText, copyTextWithImages, useCopyFeedback } from '@/utils/clipboard'
import { stashCopiedMessage } from '@/utils/copiedMessageClipboard'
import { ScrollJumpButton } from './ScrollJumpButton'
import { CompactionSummaryCard } from './CompactionSummaryCard'
import { TimelineSeparator } from './TimelineSeparator'
import { ConfirmDialog } from './ConfirmDialog'
import {
  collectImageParts,
  imagePartSrc,
  imagePartTitle,
  MessageImage,
  renderPartUnits,
} from './PartUnits'
import { ImagePreview } from './ImagePreview'
import { groupParts } from '@/utils/groupParts'
import { splitSelectionBlock, selectionMark } from '@/utils/conversationSelections'
import { SelectionRefChip } from './SelectionRefChip'
import type { EditAttachmentInput } from '@/utils/editHistory'
import '../styles/message-bubble.less'

interface Props {
  message: ZCodeMessage
  /** 是否正在流式（用于打字机光标 + 思考自动展开）*/
  streaming?: boolean
  /** 合并轮组中正在流式的成员 id（分段推理自动展开只作用于该段）*/
  streamingId?: string
  /** 通知桥接的后续序列（缺陷EG）：与本 assistant 消息同属一次执行的通知卡与
   * wake 续条消息，按时间序跟在本消息后——合并为一个视觉轮组渲染*/
  absorbed?: ZCodeMessage[]
  /** user 消息的锚点 id（供 MessageAnchorRail 定位，assistant 不传）*/
  anchorAttr?: string
  /** 会话内搜索面板激活（长用户消息临时展开，保 TreeWalker 高亮/定位）*/
  searchActive?: boolean
  /** 该 user 消息是最后一轮可编辑消息（编辑按钮的显示条件；官方 Edit History 语义）*/
  editable?: boolean
  /** 无结论段是否允许默认展开（仅最新助手轮组为 true；ChatView 按消息序列计算）*/
  autoExpandNoConclusion?: boolean
}

export const MessageBubble = memo(function MessageBubble({ message, streaming, streamingId, absorbed, anchorAttr, searchActive, editable, autoExpandNoConclusion = true }: Props) {
  const { info, parts } = message
  const isUser = info.role === 'user'
  const time = clockTime(info.time?.created)
  // 已发定时记录：服务端读回的消息不带定时标记，按下匹配补「定时执行」徽标
  const firedHistory = useStore((s) => s.firedHistory)
  // 引导（steer）注入的用户消息：气泡带「⚡引导」徽标（kv 持久化，跨重拉/重启）
  const isSteered = useStore((s) => s.steeredMessageIds.includes(info.id))

  // 子 agent / 任务回调的合成通知（role 是 user 但 synthetic）：独立卡片渲染，不当用户消息
  if (isAgentNotification(info)) {
    return <AgentNotificationCard message={message} time={time} />
  }
  // 压缩摘要消息（role=user + info.summary）：折叠卡片，不当用户气泡
  // （消息级无 synthetic 标记，isHiddenSyntheticMessage 拦不住，必须在此分流）
  // anchorAttr 透传挂 data-anchor-msg：锚点轨道压缩徽章/历史弹窗点击跳转落点
  if (isCompactSummaryMessage(info)) {
    return <CompactionSummaryCard message={message} time={time} anchorAttr={anchorAttr} />
  }
  // 时间线分隔符消息（assistant + timeline part）：无气泡结构的横线分隔卡，
  // 此前 timeline part 不被识别渲染成"只有耗时行的空壳气泡"
  const timelinePart = findTimelinePart(parts)
  if (timelinePart) {
    return <TimelineSeparator part={timelinePart} />
  }
  // 非流式空壳 assistant（零内容零 token）：goal 记账/校验轮 turn.started 建
  // 立的乐观消息，真身（纯 timeline 消息）被增量合并滤掉时残留，渲染成
  // "已工作 0 秒 / 0 in 0 out" 的 footer 空壳（0.3.2 真机反馈）——无可读内容
  // 直接不渲染（流式中的空消息是"思考中"占位，保留）
  if (!isUser && !streaming && (parts ?? []).length === 0) {
    return null
  }
  if (isUser) {
    const userText = collectUserText(parts)
    // 乐观消息自带 scheduledFireAt（真发时本地构造）；服务端读回（历史重拉/后台直发打开标签）
    // 不带任何定时标记，按 sessionId+text 从 Java 已发记录匹配还原
    const firedAt =
      typeof info.scheduledFireAt === 'number'
        ? (info.scheduledFireAt as number)
        : firedHistory.find((f) => f.sessionId === info.sessionID && f.text === userText)?.fireAt
    return (
      <UserBubble
        text={userText}
        imageParts={collectImageParts(parts)}
        fileCtxChips={collectFileContextChips(parts)}
        time={time}
        anchorAttr={anchorAttr}
        searchActive={searchActive}
        scheduledFireAt={firedAt}
        steered={isSteered}
        messageId={info.id}
        editable={editable}
      />
    )
  }
  return (
    <AssistantBubble
      message={message}
      time={time}
      streaming={streaming}
      streamingId={streamingId}
      absorbed={absorbed}
      searchActive={searchActive}
      autoExpandNoConclusion={autoExpandNoConclusion}
    />
  )
})

/** 用户消息长文折叠阈值（对齐 InputBox 粘贴折叠 PASTE_* 常量：≥10 行或 ≥500 字符）*/
const USER_COLLAPSE_LINES = 10
const USER_COLLAPSE_CHARS = 500

/**
 * user 消息：纯文本，右对齐蓝色气泡。
 *
 * 长文折叠：全文仍完整渲染进 DOM（搜索 TreeWalker 依赖完整文本节点），
 * 仅用 max-height+渐隐做视觉折叠；点击按钮 portal 弹窗看全文。
 */
function UserBubble({
  text,
  imageParts,
  fileCtxChips,
  time,
  anchorAttr,
  searchActive,
  scheduledFireAt,
  steered,
  messageId,
  editable,
}: {
  text: string
  imageParts: Array<ImagePart | FilePart>
  /** 当前文件上下文附件 chip（隐式通道的气泡回显；两来源见 utils/fileContextParts）*/
  fileCtxChips: FileContextChip[]
  time: string
  anchorAttr?: string
  searchActive?: boolean
  /** 定时消息标记（fireAt）：发出后气泡上带「定时执行」徽标（历史重拉不带，预期）*/
  scheduledFireAt?: number
  /** 引导（steer）注入标记：气泡带「⚡引导」徽标（kv 持久化，历史重拉仍在）*/
  steered?: boolean
  /** 服务端消息 id（编辑目标锚定 + 编辑态判定）；乐观消息为 local_u_ 前缀 */
  messageId?: string
  /** 最后一轮可编辑消息（官方 Edit History：仅最后一轮用户消息可编辑）*/
  editable?: boolean
}) {
  const { t } = useTranslation()
  const [showFull, setShowFull] = useState(false)
  // 多图预览：点击任一张在整个图片组内打开（overlay 内左右切换），null=关闭
  const [previewIdx, setPreviewIdx] = useState<number | null>(null)
  // 引用 chip 化显示（@路径 / #会话引用 与输入框同视觉）：默认开，「显示原文」切回纯文本。
  // 判据与解析同源（utils/userRefChips），无引用的普通消息零差异
  const [showRaw, setShowRaw] = useState(false)
  // 重发确认弹窗（截断重发有破坏性：当前回复会被裁掉重新生成）
  const [confirmResend, setConfirmResend] = useState(false)
  const sessions = useStore((s) => s.sessions)
  const slashCommands = useStore((s) => s.slashCommands)
  // 划词引用剥块（官方 kfe，fail-open）：引用块拼在消息末尾，展示/复制/编辑一律用
  // 块前正文；原文完整落库完整发模型，模型直接读围栏 JSON（方案 §5）。
  // references 回读成引用 pill 渲染在气泡下方（点击弹 popover 看原文，官方同款）
  const { visibleContent: displayText, references: selectionRefs } = useMemo(
    () => splitSelectionBlock(text),
    [text],
  )
  const lines = useMemo(() => displayText.split('\n').length, [displayText])
  // 折叠阈值统一用剥块后正文（引用块是协议噪声，不该计入折叠判定）
  const collapsible = lines >= USER_COLLAPSE_LINES || displayText.length >= USER_COLLAPSE_CHARS
  // 搜索面板激活时强制展开：高亮 mark 与 scrollIntoView 定位需要全文可见
  const collapsed = collapsible && !searchActive
  const hasImages = imageParts.length > 0
  // 会话 chip 标题反查（裸 token 场景）；selector 返回原数组引用（zustand 纪律）
  const titleResolver = useMemo(() => {
    const map = new Map(sessions.map((s) => [s.sessionId, s.title]))
    return (id: string) => map.get(id)
  }, [sessions])
  // /命令·技能引用识别清单：slashCommands（含 kind）+ 内置 goal（扫描器不列，下拉注入同款）。
  // 内置命令以命令名作 kind（与输入框内联 chip 同规则：compact→fold 专属图标；
  // 未配的名如 init 兜底 terminal），磁盘命令/技能走通用 kind
  const cmdNames = useMemo(() => {
    const map = new Map<string, CmdRefInfo>()
    slashCommands?.forEach((c) =>
      map.set(c.name, {
        kind: c.kind === 'command' && c.source === 'builtin' ? (c.name as CmdRefInfo['kind']) : c.kind,
        icon: c.icon,
        path: c.path,
      }),
    )
    if (!map.has('goal')) map.set('goal', { kind: 'goal' })
    return map
  }, [slashCommands])
  const refChips = useMemo(
    () => (showRaw ? null : renderUserRefChips(displayText, titleResolver, cmdNames)),
    [displayText, titleResolver, cmdNames, showRaw],
  )
  const hasRefChips = useMemo(() => hasUserRefChips(displayText, cmdNames), [displayText, cmdNames])
  const images = useMemo(
    () =>
      imageParts
        .map((img, i) => ({
          src: imagePartSrc(img),
          key: img.id ?? `${img.type}-${i}`,
          title: imagePartTitle(img),
        }))
        .filter((x): x is { src: string; key: string; title: string | undefined } => !!x.src),
    [imageParts],
  )
  // 编辑态锚定本消息（store 级状态：提交/取消在 EditComposer 内完成）
  const editing = useStore((s) => !!messageId && s.editingMessageId === messageId)
  const { state: copyState, showResult } = useCopyFeedback(1200)
  const imageSrcs = useMemo(() => images.map((img) => img.src), [images])
  const onCopy = () => {
    void showResult(() => {
      if (imageSrcs.length === 0) return copyText(displayText)
      // 带图消息：系统剪贴板写 文本+首图（外部应用粘贴可用）；webview 内同步备份
      // 全量图片（多图完整还原 + 绕开 JCEF 剪贴板图片可见性），粘贴侧按文本命中
      stashCopiedMessage(displayText, imageSrcs)
      return copyTextWithImages(displayText, imageSrcs)
    })
  }

  if (editing) {
    return (
      <EditComposer
        initialText={displayText}
        lines={lines}
        initialImages={imageParts.filter(
          (p): p is FilePart | ImagePart =>
            // file 分支仅收图片附件（mime image/*）：当前文件上下文的 file part
            // url 是磁盘路径，误收会渲染成加载不出内容的伪图片 chip
            (p.type === 'file' && !!p.url && (p.mime ?? '').startsWith('image/')) ||
            (p.type === 'image' && !!p.dataBase64),
        )}
      />
    )
  }

  return (
    <div className="msg msg--user" data-anchor-msg={anchorAttr}>
      <div className="msg__time">
        {time}
        {scheduledFireAt != null && (
          <span className="msg__schedule-badge" title={t('input.schedule.firedBadge')}>
            <span className="codicon codicon-clockface" />
            {t('input.schedule.firedBadge')}
          </span>
        )}
        {steered && (
          <span className="msg__steer-badge" title={t('input.steer.badgeTitle')}>
            <span className="codicon codicon-zap" />
            {t('input.steer.badge')}
          </span>
        )}
      </div>
      <div
        className={`msg__bubble${collapsed ? ' msg__bubble--collapsed' : ''}`}
        // 划词引用行标记（调研 ⑩）：整条用户消息 = 一行（type=user）；无 id 的
        // 极端壳消息不打标。按钮（显示原文/展开全文等）在黑名单内不触发浮条
        {...(messageId ? selectionMark(`${messageId}-0`, 'user') : {})}
      >
        {hasImages && (
          <div className="msg__images">
            {images.map((img, i) => (
              <MessageImage key={img.key} src={img.src} title={img.title} onOpen={() => setPreviewIdx(i)} />
            ))}
          </div>
        )}
        {displayText ? (refChips ?? displayText) : hasImages ? null : t('chat.message.emptyText')}
        {collapsed && (
          <button type="button" className="msg__expand" onClick={() => setShowFull(true)}>
            <span className="codicon codicon-unfold" />
            {t('chat.message.viewFull', { lines, count: displayText.length })}
          </button>
        )}
      </div>
      {/* 划词引用 pill（块回读渲染）：气泡外右对齐——引用常伴随长正文，放气泡内会被
          长文折叠渐隐遮盖（fileCtxChips 同款取舍）。只出「N 条对话引用」pill（与输入
          框引用条同款组件），点击弹 popover 逐条看原文；序列化只保留 {text}，只读态
          无来源脚注/移除钮。fail-open 下 references=[] 零渲染 */}
      {selectionRefs.length > 0 && (
        <div className="msg__selrefs">
          <SelectionRefChip
            selections={selectionRefs.map((r, i) => ({ id: `selref-${i}`, text: r.text }))}
          />
        </div>
      )}
      {/* 当前文件上下文注脚（隐式通道回显）：气泡外右对齐，不占正文、不被长文
          折叠渐隐遮盖——长消息恰是常带上下文的场景，折叠态也要看到带了什么 */}
      {fileCtxChips.length > 0 && (
        <div className="msg__filectx">
          {fileCtxChips.map((c, i) => (
            <span
              key={`${c.path}#${c.lineStart ?? ''}-${i}`}
              className="user-filectx-chip tip-align-right"
              // 悬浮全路径走全局 [data-tip] CSS 气泡（JCEF 不渲染原生 title，
              // CurrentFileChip 同款约束）；气泡贴 chip 内缘右对齐（消息区右侧
              // 居中气泡会伸出 webview 右缘被裁，tip-align-right 向左展开）；
              // nowrap 单行，超长调用侧中段省略（保盘符头与文件名尾）
              data-tip={truncateMiddle(c.path, 60)}
            >
              <span className="codicon codicon-paperclip user-filectx-chip__attach" />
              <FileIcon path={c.path} mono className="file-ref__icon file-type-icon" />
              <span className="file-ref__name">{c.filename}</span>
              {c.lineStart != null && (
                <span className="file-ref__lines">#{c.lineStart === c.lineEnd ? `L${c.lineStart}` : `L${c.lineStart}-${c.lineEnd}`}</span>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="msg__actions">
        {/* 引用 chip 化的消息才显示「显示原文」切换（普通消息零噪音）*/}
        {hasRefChips && (
          <button
            type="button"
            className={`msg__action-btn${showRaw ? ' msg__action-btn--active' : ''}`}
            onClick={() => setShowRaw((v) => !v)}
            title={showRaw ? t('chat.message.showRefs') : t('chat.message.showRaw')}
            aria-label={showRaw ? t('chat.message.showRefs') : t('chat.message.showRaw')}
          >
            <span className="codicon codicon-code" />
          </button>
        )}
        <button
          type="button"
          className="msg__action-btn"
          onClick={onCopy}
          disabled={!displayText && imageSrcs.length === 0}
          title={copyState === 'ok' ? t('chat.message.copyCopied') : t('chat.message.copy')}
          aria-label={t('chat.message.copy')}
        >
          <span className={`codicon ${copyState === 'ok' ? 'codicon-check msg__action-btn--ok' : 'codicon-copy'}`} />
          <span className="msg__action-label">{t('chat.message.copy')}</span>
        </button>
        {editable && (
          <button
            type="button"
            className="msg__action-btn"
            onClick={() => useStore.getState().startEdit()}
            title={t('chat.message.edit')}
            aria-label={t('chat.message.edit')}
          >
            <span className="codicon codicon-edit" />
            <span className="msg__action-label">{t('chat.message.edit')}</span>
          </button>
        )}
        {/* 重发（文本不变的编辑：复用 editUserQuery 链路原样重新生成回复）。
            截断重发有破坏性（当前回复会被裁掉），二次确认防误触 */}
        {editable && (
          <button
            type="button"
            className="msg__action-btn"
            onClick={() => setConfirmResend(true)}
            title={t('chat.message.resend')}
            aria-label={t('chat.message.resend')}
          >
            <span className="codicon codicon-debug-restart" />
            <span className="msg__action-label">{t('chat.message.resend')}</span>
          </button>
        )}
      </div>
      {confirmResend && (
        <ConfirmDialog
          title={t('chat.resend.confirmTitle')}
          message={t('chat.resend.confirmMessage')}
          confirmText={t('chat.resend.confirmOk')}
          onConfirm={() => {
            setConfirmResend(false)
            useStore.getState().resendLastUserMessage()
          }}
          onCancel={() => setConfirmResend(false)}
        />
      )}
      {showFull && (
        <UserTextPreviewDialog
          text={text}
          lines={lines}
          images={images}
          onClose={() => setShowFull(false)}
        />
      )}
      {previewIdx != null && images[previewIdx] && (
        <ImagePreview
          images={images}
          initialIndex={previewIdx}
          onClose={() => setPreviewIdx(null)}
        />
      )}
    </div>
  )
}

/** 编辑器图片附件条目：cache=原消息图片（FilePart，url 即 image-cache 映射），inline=编辑时新粘贴 */
interface EditImageChip {
  key: string
  kind: 'cache' | 'inline'
  url?: string
  dataBase64?: string
  dataUrl?: string
  mime: string
  fileName: string
}

/**
 * 用户消息行内编辑器（官方 Edit History 形态：原消息展开为可编辑输入框）。
 * 图片附件以 chip 形态随编辑（可移除、可粘贴新增，对齐官方编辑器的附件保留语义）；
 * chip 双形态：cache=历史消息 file part（保留时引用 image-cache 磁盘文件），
 * inline=刚发出消息的本地 dataUrl（乐观未重拉，回合中编辑；保留时 dataBase64
 * 走临时文件 ref）。提交走 store.submitEdit（v4 editUserQuery / rewind + 重发
 * 编排）；Enter 提交、Shift+Enter 换行、Esc 取消（对齐 InputBox 键位）；IME
 * 组合中的 Enter 不当提交。
 */
function EditComposer({
  initialText,
  initialImages,
  lines,
}: {
  initialText: string
  initialImages: Array<FilePart | ImagePart>
  lines: number
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState(initialText)
  const [chips, setChips] = useState<EditImageChip[]>(() =>
    initialImages.map((p, i) =>
      p.type === 'file'
        ? {
            key: p.id ?? `img-${i}`,
            kind: 'cache' as const,
            url: p.url!,
            mime: p.mime ?? 'image/png',
            fileName: p.filename ?? 'image.png',
          }
        : {
            key: p.id ?? `img-${i}`,
            kind: 'inline' as const,
            dataBase64: p.dataBase64!,
            dataUrl: p.dataUrl ?? `data:${p.mediaType ?? 'image/png'};base64,${p.dataBase64}`,
            mime: p.mediaType ?? 'image/png',
            fileName: 'image.png',
          },
    ),
  )
  const ref = useRef<HTMLTextAreaElement>(null)
  const submitEdit = useStore((s) => s.submitEdit)
  const cancelEdit = useStore((s) => s.cancelEdit)
  // chip 点击放大（复用消息态的 ImagePreview；Esc 逐层让位见 onKeyDown）
  const [previewIdx, setPreviewIdx] = useState<number | null>(null)

  // 挂载即聚焦：光标置于末尾（保留全选改写的可能——用户直接输入即整体替换的
  // 常见编辑动线由「全选」自行触发，不做预设）
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])

  const submit = () => {
    const hasText = !!value.trim()
    if (!hasText && chips.length === 0) return
    // 全量清单语义：原消息带图而 chips 已清空 → 显式传 []（编辑时删光图片）；
    // 原消息无图也未新增 → undefined（Java 不带 attachments 字段）
    const images: EditAttachmentInput[] | undefined = chips.length
      ? chips.map((c) =>
          c.kind === 'cache'
            ? { source: 'cache' as const, url: c.url!, mime: c.mime, fileName: c.fileName }
            : { source: 'inline' as const, dataBase64: c.dataBase64!, mime: c.mime, fileName: c.fileName },
        )
      : initialImages.length > 0
        ? []
        : undefined
    submitEdit(value, images)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      // 预览打开时 Esc 先关预览（ImagePreview 的 document 级监听负责），不连带取消编辑
      if (previewIdx != null) return
      e.preventDefault()
      cancelEdit()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  // 粘贴图片 → 新增 chip（与 InputBox 粘贴图同动线；非图片粘贴放行默认行为）
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (files.length === 0) return
    e.preventDefault()
    void Promise.all(
      files.map(
        (f) =>
          new Promise<EditImageChip | null>((resolve) => {
            const reader = new FileReader()
            reader.onload = () => {
              const dataUrl = typeof reader.result === 'string' ? reader.result : ''
              const dataBase64 = dataUrl.split(',')[1] ?? ''
              if (!dataBase64) return resolve(null)
              resolve({
                key: `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                kind: 'inline',
                dataUrl,
                dataBase64,
                mime: f.type,
                fileName: f.name || 'image.png',
              })
            }
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(f)
          }),
      ),
    ).then((added) => {
      const ok = added.filter((x): x is EditImageChip => !!x)
      if (ok.length) setChips((cur) => [...cur, ...ok])
    })
  }

  const rows = Math.min(Math.max(lines + 1, 3), 14)
  return (
    <div className="msg msg--user msg--editing">
      {chips.length > 0 && (
        <div className="msg__edit-images">
          {chips.map((c, i) => (
            <span
              key={c.key}
              className="msg__edit-image msg__edit-image--zoomable"
              title={c.fileName}
              onClick={() => setPreviewIdx(i)}
            >
              <img src={c.kind === 'cache' ? c.url : c.dataUrl} alt={c.fileName} />
              <button
                type="button"
                className="msg__edit-image-remove"
                title={t('chat.edit.removeImage')}
                aria-label={t('chat.edit.removeImage')}
                onClick={(e) => {
                  e.stopPropagation()
                  setChips((cur) => cur.filter((x) => x.key !== c.key))
                }}
              >
                <span className="codicon codicon-close" />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        className="msg__edit-textarea"
        value={value}
        rows={rows}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        aria-label={t('chat.message.edit')}
      />
      <div className="msg__edit-actions">
        <button type="button" className="msg__edit-btn msg__edit-btn--ghost" onClick={cancelEdit}>
          {t('chat.message.editCancel')}
        </button>
        <button
          type="button"
          className="msg__edit-btn msg__edit-btn--primary"
          onClick={submit}
          disabled={!value.trim() && chips.length === 0}
        >
          <span className="codicon codicon-send" />
          {t('chat.message.editRegenerate')}
        </button>
      </div>
      {previewIdx != null && chips[previewIdx] && (
        <ImagePreview
          images={chips.map((c) => ({
            src: c.kind === 'cache' ? c.url! : c.dataUrl!,
            key: c.key,
            title: c.fileName,
          }))}
          initialIndex={previewIdx}
          onClose={() => setPreviewIdx(null)}
        />
      )}
    </div>
  )
}

/**
 * 用户消息全文弹窗。portal 挂 body（脱离 messages-container），
 * 避免全文 pre/文本进入会话内搜索的 TreeWalker 与代码块匹配范围。
 */
/**
 * 用户消息全文弹窗（长文折叠「查看全文」入口）。骨架复用上下文压缩摘要弹窗的
 * subagent-detail 系类名（760px 宽弹窗，2026-09-12 用户反馈替换旧 text-preview-dialog
 * 形态）：带图消息在正文顶部渲染图片网格（点击 ImagePreview 放大，Esc 逐层让位），
 * 文本保持 pre 原文形态。portal 挂 body（脱离 messages-container），避免全文进入
 * 会话内搜索的 TreeWalker 与代码块匹配范围。
 */
function UserTextPreviewDialog({
  text,
  lines,
  images,
  onClose,
}: {
  text: string
  lines: number
  images: { src: string; key: string; title: string | undefined }[]
  onClose: () => void
}) {
  const { t } = useTranslation()
  const bodyRef = useRef<HTMLDivElement>(null)
  const [previewIdx, setPreviewIdx] = useState<number | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 图片预览打开时 Esc 先关预览（其 document 级监听负责），不连带关弹窗
      if (e.key === 'Escape' && previewIdx == null) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, previewIdx])

  return createPortal(
    <div className="subagent-detail-overlay" role="presentation" onClick={onClose}>
      <div
        className="subagent-detail-dialog msg-fulltext"
        role="dialog"
        aria-label={t('chat.message.fullTextAria')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="subagent-detail-header">
          <span className="codicon codicon-comment-discussion subagent-detail-header__icon" />
          <div className="subagent-detail-header__main">
            <span className="subagent-detail-header__title">
              {t('chat.message.fullTextTitle', { lines, count: text.length })}
            </span>
          </div>
          <button
            className="subagent-detail-icon-btn"
            onClick={onClose}
            title={t('chat.message.closeFull')}
            aria-label={t('chat.message.closeFull')}
            type="button"
          >
            <span className="codicon codicon-chrome-close" />
          </button>
        </div>
        <div ref={bodyRef} className="subagent-detail-body msg-fulltext__body">
          {images.length > 0 && (
            <div className="msg__images msg-fulltext__images">
              {images.map((img, i) => (
                <MessageImage
                  key={img.key}
                  src={img.src}
                  title={img.title}
                  onOpen={() => setPreviewIdx(i)}
                />
              ))}
            </div>
          )}
          <pre className="msg-fulltext__text">{text}</pre>
        </div>
        <ScrollJumpButton containerRef={bodyRef} />
        {previewIdx != null && images[previewIdx] && (
          <ImagePreview
            images={images}
            initialIndex={previewIdx}
            onClose={() => setPreviewIdx(null)}
          />
        )}
      </div>
    </div>,
    document.body,
  )
}

/**
 * 完成轮折叠判定（对齐官方客户端：已完成轮默认只展示最终结论，点「已工作 X」展开过程）。
 *
 * 「最终结论」= 最后一个 text part；结论之前存在可见过程（reasoning/tool/中间 text/图）
 * 即可折叠。结论之后可能挂收尾动作（模型总结后又做的工具调用/思考，如收纳浏览器面板）——
 * 不阻断折叠，保留在结论之后渲染（折的是结论之前的过程）。
 * 折叠态只渲染结论+尾部，过程不进 DOM（性能收益 + 老会话减负）；
 * 会话内搜索靠 searchActive 强制展开兜底（与 UserBubble 长文折叠同策略）。
 *
 * 无结论态（lastTextIdx=-1 且 collapsible=true）：
 *   - 纯思考/工具段（没有任何 text）：last text 不存在但过程可见，同样可整体折叠，折叠栏
 *     统计全部过程；是否默认展开由「是否最新助手轮组」决定（旧轮折叠、最新轮保留上下文）。
 *   - last text 之后还挂着成片过程件（工具/思考 > CONCLUSION_TAIL_EPSILON 个）：说明它是
 *     过程性插播而非结论——典型形态：回合开头的进度说明 + 大段工具执行，真结论在被排队
 *     消息隔开的下一段合并 run 里（2026-12-02 用户反馈「只有一个思考过程就折叠了，后面
 *     全是展开的」）。此时可整体折叠：折叠栏收全部过程（含该 text），折叠态不出「结论」。
 */
const PROCESS_TYPES: ReadonlySet<string> = new Set(['text', 'reasoning', 'tool', 'image', 'file'])

/** 结论之后残留的过程件容忍数：1~2 个算收尾动作（收纳面板等），更多即判定为过程插播 */
const CONCLUSION_TAIL_EPSILON = 2

function turnCollapseInfo(parts: MessagePart[]): { lastTextIdx: number; collapsible: boolean } {
  let lastTextIdx = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].type === 'text') {
      lastTextIdx = i
      break
    }
  }
  if (lastTextIdx < 0) {
    // 纯思考/工具段（无 text）同样可折叠；仅图片/文件不作过程折叠，避免隐藏唯一内容
    return {
      lastTextIdx,
      collapsible: parts.some((p) => p.type === 'reasoning' || p.type === 'tool'),
    }
  }
  const tailProcess = parts
    .slice(lastTextIdx + 1)
    .filter((p) => p.type !== 'text' && PROCESS_TYPES.has(p.type)).length
  if (tailProcess > CONCLUSION_TAIL_EPSILON) return { lastTextIdx: -1, collapsible: true }
  return { lastTextIdx, collapsible: parts.slice(0, lastTextIdx).some((p) => PROCESS_TYPES.has(p.type)) }
}

/**
 * 「自动折叠执行过程」配置读取。挂载即读（设置视图切换重挂 ChatView 已覆盖
 * 改设置后的回显）；KV 水合事件兜底启动竞态（水合前读到默认值），storage
 * 事件兜底多标签同步。
 */
function useAutoCollapseConfig(): boolean {
  const [auto, setAuto] = useState(() => readTurnCollapseConfig().autoCollapse)
  useEffect(() => {
    const refresh = () => setAuto(readTurnCollapseConfig().autoCollapse)
    window.addEventListener(KV_HYDRATED_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(KV_HYDRATED_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])
  return auto
}

/** 按 wake 通知分界后的回合段：复用 turnCollapseInfo 对段内虚拟 parts 判定 */
interface WakeTurnSegment {
  parts: MessagePart[]
  /** 段内容所属 assistant 消息 id（划词行标记用）*/
  selectionId: string
  /** 触发本段的 wake 通知（首段为空；折叠态在其结论前显示来源分隔线）*/
  triggers: ZCodeMessage[]
}

/** 单个回合段的折叠方案（沿用普通回合的结论/尾部规则）*/
interface WakeSegmentPlan {
  segment: WakeTurnSegment
  /** 本段无可折叠过程（如纯文本/仅尾部收尾）：折叠态整段按原单元渲染，不压成单个结论 */
  renderFull: boolean
  /** 折叠态结论文本（null=不单独出结论）*/
  conclusionText: string | null
  /** 结论在 segment.parts 中的下标（-1=无结论）*/
  conclusionPartIdx: number
  /** 收进执行过程栏的 parts（不含可见结论与尾部收尾动作）*/
  processParts: MessagePart[]
}

function findAssistantBefore(raw: ZCodeMessage[], index: number): ZCodeMessage['info'] | undefined {
  for (let j = index - 1; j >= 0; j--) {
    const info = raw[j].info
    if (info.role === 'assistant' && !isAgentNotification(info)) return info
  }
  return undefined
}

function findAssistantAfter(raw: ZCodeMessage[], index: number): ZCodeMessage['info'] | undefined {
  for (let j = index + 1; j < raw.length; j++) {
    const info = raw[j].info
    if (info.role === 'assistant' && !isAgentNotification(info)) return info
  }
  return undefined
}

/**
 * 按 wake 结论边界把通知桥接轮组切成有序虚拟 parts 段（缺陷JB）。
 *
 * 两种通知表示统一处理：
 *   - absorbed 独立通知消息（历史重拉/实时独立插入）
 *   - assistant parts 内的内联 NotificationPart（流式边界 part）
 * 只有 task_notification（或缺失标记时的可靠 turn/parent 证据）才切分回合段；
 * task_notification_steer 与证据不足的通知保持同轮连续语义。这里只生成折叠
 * 判定用的有序 parts，不改动数据层/展开态渲染顺序。
 */
function buildWakeTurnSegments(
  message: ZCodeMessage,
  absorbed?: ZCodeMessage[],
): { hasWake: boolean; segments: WakeTurnSegment[] } {
  // 普通单消息（非桥接、无内联通知）：早返回，避免流式每次重渲染扫描/复制 parts
  if (!absorbed?.length && !(message.parts ?? []).some((p) => p.type === 'notification')) {
    return { hasWake: false, segments: [] }
  }
  const raw = [message, ...(absorbed ?? [])]
  const segments: WakeTurnSegment[] = []
  let curParts: MessagePart[] = []
  let curSelectionId = message.info.id
  let hasWake = false
  // 尚未归属到段内容的 wake 通知：连续多条通知后再出内容时一并挂到下一段
  const pendingTriggers: ZCodeMessage[] = []
  const flush = () => {
    if (!curParts.length) return
    segments.push({
      parts: curParts,
      selectionId: curSelectionId,
      triggers: pendingTriggers.splice(0),
    })
    curParts = []
  }

  raw.forEach((m, idx) => {
    if (isAgentNotification(m.info)) {
      if (
        isWakeNotificationBoundary(m.info, {
          prevAssistant: findAssistantBefore(raw, idx),
          nextAssistant: findAssistantAfter(raw, idx),
        })
      ) {
        hasWake = true
        flush()
        pendingTriggers.push(m)
      }
      return
    }
    for (const part of m.parts ?? []) {
      if (part.type === 'notification') {
        // 内联通知缺标记时不借外部前驱 assistant 推断：prev=当前壳，只认通知自身/
        // 当前壳的可靠关联证据，避免把同轮内联通知误判成新回合
        if (
          isWakeNotificationBoundary(part.message.info, {
            prevAssistant: m.info,
            nextAssistant: m.info,
          })
        ) {
          hasWake = true
          flush()
          pendingTriggers.push(part.message)
          continue
        }
      }
      if (!curParts.length) curSelectionId = m.info.id
      curParts.push(part)
      curSelectionId = m.info.id
    }
  })
  flush()
  return { hasWake, segments: hasWake ? segments : [] }
}

function planWakeSegment(segment: WakeTurnSegment): WakeSegmentPlan {
  // 复用普通回合判定：collapsible 覆盖「有过程可折」，lastTextIdx=-1 覆盖
  // 「无文本」与「尾部过程 >2 整折」
  const { lastTextIdx, collapsible } = turnCollapseInfo(segment.parts)
  if (collapsible) {
    if (lastTextIdx < 0) {
      return {
        segment,
        renderFull: false,
        conclusionText: null,
        conclusionPartIdx: -1,
        processParts: segment.parts,
      }
    }
    return {
      segment,
      renderFull: false,
      conclusionText: (segment.parts[lastTextIdx] as TextPart).text,
      conclusionPartIdx: lastTextIdx,
      processParts: segment.parts.slice(0, lastTextIdx),
    }
  }
  if (lastTextIdx >= 0) {
    // 无可折叠过程（例：纯文本/仅尾部收尾）：折叠态保留整段原始渲染单元
    return {
      segment,
      renderFull: true,
      conclusionText: null,
      conclusionPartIdx: -1,
      processParts: [],
    }
  }
  // 无文本纯过程段（工具/思考）：整段收进单一执行过程栏
  return {
    segment,
    renderFull: false,
    conclusionText: null,
    conclusionPartIdx: -1,
    processParts: segment.parts,
  }
}

/** 折叠态 wake 结论前的来源分隔线：灰细线 + 小字说明触发后续结论的子代理/后台任务 */
function WakeTriggerDivider({ message }: { message: ZCodeMessage }) {
  const { t } = useTranslation()
  const textPart = message.parts.find((p): p is TextPart => p.type === 'text')
  const text = textPart?.text ?? ''
  const parsed = useMemo(() => parseNotificationText(text), [text])
  const title = notificationTitle(message.info, parsed)
  const src = resolveTaskSource(message.info, parsed)
  const label = src === 'subagent' ? t('app.notification.subagent')
    : src === 'bash' ? t('app.notification.bashTask') : t('app.notification.backgroundTask')
  return (
    <div className="msg__wake-trigger" role="separator" title={`${label} · ${title}`}>
      <span className="msg__wake-trigger-line" />
      <span className="msg__wake-trigger-text">{label} · {title}</span>
      <span className="msg__wake-trigger-line" />
    </div>
  )
}

/** assistant 消息：左对齐，满宽 markdown + 工具卡片 + 思考 */
function AssistantBubble({
  message,
  time,
  streaming,
  streamingId,
  absorbed,
  searchActive,
  autoExpandNoConclusion,
}: {
  message: ZCodeMessage
  time: string
  streaming?: boolean
  streamingId?: string
  absorbed?: ZCodeMessage[]
  searchActive?: boolean
  autoExpandNoConclusion: boolean
}) {
  const { info, parts } = message

  // 通知桥接合并轮组（缺陷EG）：absorbed = 按时间序跟在本消息后的通知卡与 wake
  // 续条 assistant 消息。渲染为一个视觉轮组——一条折叠栏（统计/耗时跨段聚合）、
  // 结论=最后一段的尾文本、通知卡内联在组的时序位置；不合并时保持原单消息路径
  const segments = useMemo(() => {
    if (!absorbed?.length) return null
    const segs: { notifs: ZCodeMessage[]; msg: ZCodeMessage }[] = []
    let cur = { notifs: [] as ZCodeMessage[], msg: message }
    for (const m of absorbed) {
      if (isAgentNotification(m.info)) cur.notifs.push(m)
      else {
        segs.push(cur)
        cur = { notifs: [], msg: m }
      }
    }
    segs.push(cur)
    return segs
  }, [message, absorbed])
  const lastSeg = segments ? segments[segments.length - 1] : null
  // wake 分界段（缺陷JB）：通知桥接组可能跨多个独立 turn（task_notification
  // 唤醒新 turn），折叠时按 wake 边界保留各段有效结论；steer/无证据通知不切分
  const wakeSegmentsInfo = useMemo(
    () => buildWakeTurnSegments(message, absorbed),
    [message, absorbed],
  )
  const wakeMode = wakeSegmentsInfo.hasWake
  // 合并虚拟 parts：折叠判定/结论定位/统计在跨段序列上做（通知卡不进 parts 管线）
  const allParts = useMemo(
    () => (segments ? segments.flatMap((s) => s.msg.parts) : parts),
    [segments, parts],
  )
  // 合并轮组 footer：耗时跨段（lead.created → 末段 completed）；tokens 已由
  // mergeTurnMessages.sumTokens 汇总在 lead.info.tokens，footer 直接读该值
  const footerInfo = useMemo(() => {
    if (!segments) return info
    const lastInfo = segments[segments.length - 1].msg.info
    return { ...info, time: { ...info.time, completed: lastInfo.time?.completed } }
  }, [segments, info])

  // 分叉（B2 一期）：入口在 footer「已工作」行——fork 锚点是已完成的回复（保留到该回复含，
  // 从这条回复之后岔出去试另一方案），未获回答的用户消息没有分叉价值；
  // 本条消息流式中/本地乐观消息不显示（分叉中间态无意义；其余历史轮回合中照常可分叉，
  // diag-fork29 实测服务端受理且快照完整）；
  // 老 CLI 无 v4 面（forkSupported=false）隐藏。通道=v4 forkAssistant（官方同款，零文件操作）
  // 合并轮组（缺陷EG）：锚点=末段消息 id——对最终回复分叉，保住整组尾部
  const [confirmFork, setConfirmFork] = useState(false)
  // 分叉菜单（0.4.6，对齐桌面端两选项）：点按钮弹菜单而非直接确认框——
  // here=在当前目录/worktree 中分叉（继承父落位），new=在新 worktree 中分叉
  // （Java 编排：建托管副本 + forkAssistant 带 targetCwd；不带 carry，0.4.7 deferred）
  const [forkMenuOpen, setForkMenuOpen] = useState(false)
  const [forkIntent, setForkIntent] = useState<'here' | 'new'>('here')
  const forkBusy = useStore((s) => s.forkBusy)
  const forkSupported = useStore((s) => s.forkSupported)
  // worktree 会话判定（⎇ 徽标登记）与「新 worktree」门控（CLI worktreeCwd 能力，
  // 与待命条同源缓存；Java 侧 handleForkToWorktree 还有 isRepository 兜底）
  const wtMeta = useStore((s) => s.worktreeMetaBySession[info.sessionID])
  const wtStandby = useStore((s) => s.worktreeStandby)
  const forkToWorktreeAvailable = !!wtStandby?.supported && wtStandby.gitOk !== false
  // 逐轮文件更改条（B2 回合产物）：key = 消息 id = turnHeader entityId（mapper 构造
  // UI 轮身份的同源约定）；无数据（纯对话轮/老 CLI/历史窗口外）不渲染
  const turnFileChanges = useStore((s) => s.turnFileChanges[info.id])
  const forkMsgId = lastSeg ? lastSeg.msg.info.id : info.id
  const forkable =
    forkSupported &&
    !streaming &&
    !!info.sessionID &&
    !!forkMsgId &&
    !forkMsgId.startsWith('stream_local_') &&
    !forkMsgId.startsWith('local_')
  const { t } = useTranslation()
  // 菜单选中 → 关菜单 → 进确认框（intent 留给确认后分发）
  const pickFork = (intent: 'here' | 'new') => {
    setForkMenuOpen(false)
    setForkIntent(intent)
    setConfirmFork(true)
  }

  // 连续 Bash 命令聚组（cc-gui groupBlocks 规则）：压缩批量命令的消息区长度。
  // 分组保留原始 part 下标，reasoning 自动展开/流式判定的 index 语义不变
  const units = useMemo(() => groupParts(parts), [parts])
  // 单元渲染走共享管线（与子代理弹窗共用，含组卡/单卡/reasoning 自动展开推导）；
  // 折叠态只渲染尾部单元（结论后的收尾动作），推导仍基于完整 parts。
  // selectionCtx：划词引用行标记（调研 ⑩）随管线双路径下发
  const renderedUnits = useMemo(
    () => renderPartUnits(units, parts, streaming, undefined, { messageId: info.id }),
    [units, parts, streaming, info.id],
  )

  // 完成轮折叠（流式期间全渲染，有可见结论时才自动折叠）；
  // 「自动折叠执行过程」设置控制默认态，手动点折叠栏的意图优先于设置；
  // 搜索面板激活时强制展开，保 TreeWalker 能扫到过程文本。
  // 折的是结论之前的过程；结论之后挂的收尾动作（工具/思考）不折，保留在结论后面
  // 合并轮组（缺陷EG）：判定/统计/结论定位全部在跨段虚拟序列（allParts）上做
  const { lastTextIdx, collapsible: legacyCollapsible } = useMemo(
    () => turnCollapseInfo(allParts),
    [allParts],
  )
  const wakePlans = useMemo(
    () => (wakeMode ? wakeSegmentsInfo.segments.map(planWakeSegment) : []),
    [wakeMode, wakeSegmentsInfo],
  )
  // wake 分界轮组：仍是一个视觉轮组/一个执行过程栏；折叠时按段保留各自有效结论
  // 与尾部收尾动作（原序），各段思考/工具/通知收进过程栏，展开还原原始时序
  const collapsible = wakeMode ? true : legacyCollapsible
  // 无结论态（lastTextIdx=-1 且可折叠）：手动整体折叠时只出折叠栏
  const foldAll = !wakeMode && legacyCollapsible && lastTextIdx < 0
  const hasVisibleConclusion = wakeMode
    ? wakePlans.some((plan) => plan.renderFull || plan.conclusionText != null)
    : !foldAll
  const autoCollapse = useAutoCollapseConfig()
  const [manualExpand, setManualExpand] = useState<boolean | null>(null)
  // 无结论段仅最新助手轮组默认展开；出现后续轮次后旧段直接折叠，仍尊重手动意图
  const expanded = manualExpand ?? (!autoCollapse || (autoExpandNoConclusion && !hasVisibleConclusion))
  const collapsed = collapsible && !streaming && !expanded && !searchActive
  // 用户主动中断提示：以末段（视觉轮组最后助手消息）为准；持久化 id 兜底冷读取
  const interruptSeg = lastSeg ? lastSeg.msg : message
  const persistedInterrupted = useStore((s) => s.userInterruptedMessageIds.includes(interruptSeg.info.id))
  const userInterrupted = !!(interruptSeg.info.userInterrupted || persistedInterrupted)
  // 折叠栏概览只统计结论之前的过程（尾部收尾动作不折，不计数）；无结论态统计全部
  const processParts = useMemo(
    () => {
      if (wakeMode) return wakePlans.flatMap((p) => p.processParts)
      return legacyCollapsible ? (foldAll ? allParts : allParts.slice(0, lastTextIdx)) : allParts
    },
    [wakeMode, wakePlans, legacyCollapsible, foldAll, lastTextIdx, allParts],
  )
  // 折叠态下保留的尾部单元：整组/单个 part 全部落在结论之后（工具组是连续同类
  // tool 的极大游程，text 不在其中，不会出现跨越结论的组）；无结论态无尾部（全折）。
  // 合并轮组只看末段的收尾动作（索引相对其自身 parts，跨界组合并无意义）
  const renderedTailUnits = useMemo(() => {
    if (wakeMode || !legacyCollapsible || foldAll) return []
    if (segments && lastSeg) {
      const lp = lastSeg.msg.parts
      const lUnits = groupParts(lp)
      // 末段无文本时 lLastTextIdx=-1：过滤条件恒真 = 末段整段算收尾（既有语义，保留）
      const lLastTextIdx = turnCollapseInfo(lp).lastTextIdx
      return renderPartUnits(
        lUnits.filter((u) => (u.kind === 'toolGroup' ? u.startIndex : u.index) > lLastTextIdx),
        lp,
        streaming && streamingId === lastSeg.msg.info.id,
        undefined,
        { messageId: lastSeg.msg.info.id },
      )
    }
    return renderPartUnits(
      units.filter((u) => (u.kind === 'toolGroup' ? u.startIndex : u.index) > lastTextIdx),
      parts,
      streaming,
      undefined,
      { messageId: info.id },
    )
  }, [wakeMode, legacyCollapsible, foldAll, segments, lastSeg, streamingId, units, parts, streaming, lastTextIdx, info.id])
  // wake 分界轮组的折叠态内容：逐段渲染有效结论 + 尾部收尾动作（保持原序；
  // 每段内部沿用普通回合 turnCollapseInfo 判定，无结论/整折段不出结论；
  // 无可折叠过程的段（纯文本等）保留整段渲染单元）
  const wakeCollapsedNodes = useMemo(() => {
    if (!wakeMode) return []
    const nodes: ReactNode[] = []
    wakePlans.forEach((plan, segIdx) => {
      const segParts = plan.segment.parts
      const selectionMsgId = `${plan.segment.selectionId}#w${segIdx}`
      // 有可见结论/正文的段才标来源（整折的过程段不单独出分隔线，避免孤立标签）
      const hasVisibleConclusion = plan.renderFull || plan.conclusionText != null
      if (hasVisibleConclusion) {
        plan.segment.triggers.forEach((trig, trigIdx) => {
          nodes.push(
            <WakeTriggerDivider
              key={`wake-trig-${segIdx}-${trigIdx}`}
              message={trig}
            />,
          )
        })
      }
      if (plan.renderFull) {
        const allUnits = groupParts(segParts)
        nodes.push(
          <Fragment key={`wake-full-${segIdx}`}>
            {renderPartUnits(allUnits, segParts, false, undefined, {
              messageId: selectionMsgId,
            })}
          </Fragment>,
        )
        return
      }
      if (plan.conclusionText != null) {
        nodes.push(
          <div
            key={`wake-concl-${segIdx}`}
            style={{ display: 'contents' }}
            {...selectionMark(`${info.id}-w${segIdx}-c${plan.conclusionPartIdx}`, 'assistant')}
          >
            <MarkdownBlock markdown={plan.conclusionText} />
          </div>,
        )
      }
      if (plan.conclusionPartIdx < 0) return
      const tailUnits = groupParts(segParts).filter(
        (u) => (u.kind === 'toolGroup' ? u.startIndex : u.index) > plan.conclusionPartIdx,
      )
      if (!tailUnits.length) return
      nodes.push(
        <Fragment key={`wake-tail-${segIdx}`}>
          {renderPartUnits(tailUnits, segParts, false, undefined, {
            messageId: selectionMsgId,
          })}
        </Fragment>,
      )
    })
    return nodes
  }, [wakeMode, wakePlans, info.id])
  // 折叠栏概览的轮次耗时：服务端权威值（completed - created）；重拉窗口缺 completed 就不显示
  const processMs =
    collapsible && info.time?.created && info.time.completed
      ? info.time.completed - info.time.created
      : null
  // 产物预览卡数据源：整组 assistant 文本（合并轮组含续段），与「复制 Markdown」同源拼接
  const turnText = useMemo(() => collectAssistantMarkdown(allParts), [allParts])
  // 折叠栏子代理徽标（issue #59）：主回合已结束、执行过程自动折叠时，子代理卡片
  // 整个被折进去——模型派完后台子代理就收尾，外层看着像任务停了。本轮派出的
  // 子代理里仍在运行的数量挂到折叠栏上（状态判定与子代理卡片同源，含防降级）
  const agentCallIds = useMemo(
    () => allParts.flatMap((p) => (p.type === 'tool' && isAgentToolName(p.tool) ? [p.callID] : [])),
    [allParts],
  )
  const runningSubagents = useStore((s) => countRunningSubagents(s, agentCallIds))
  // 折叠栏后台命令徽标：同理——后台 Bash 卡片也被折进去。本轮发起的后台命令（Bash 工具行
  // 输出里的官方后台化确认带 workId）里仍在运行的个数，状态与状态面板「任务」tab 同源
  const bashWorkIds = useMemo(
    () =>
      [
        ...new Set(
          allParts.flatMap((p) => {
            if (p.type !== 'tool' || p.tool !== 'Bash') return []
            const out = p.state?.output
            return [typeof out === 'string' ? extractBackgroundTaskIdFromContent(out) : null]
          }),
        ),
      ].filter((id): id is string => !!id),
    [allParts],
  )
  const runningBashTasks = useStore((s) => countRunningBashTasks(s, bashWorkIds))

  return (
    <div className="msg msg--assistant">
      <div className="msg__content">
        {collapsible && !streaming && (
          <TurnProcessBar
            parts={processParts}
            collapsed={collapsed}
            durationMs={processMs}
            runningSubagents={runningSubagents}
            runningBashTasks={runningBashTasks}
            onToggle={() => setManualExpand(!expanded)}
          />
        )}
        {collapsed ? (
          wakeMode ? (
            // wake 分界轮组：逐段结论 + 尾部收尾，保持原序；通知卡收进过程栏
            <>{wakeCollapsedNodes}</>
          ) : (
            <>
              {/* 折叠态只留最终结论（无结论态整折，只出上方折叠栏）：同样打划词行标记
                  （c 前缀区分于展开态的单元序号，rowId 只做归属/去重锚点，不要求与展开态一致） */}
              {!foldAll && (
                <div style={{ display: 'contents' }} {...selectionMark(`${info.id}-c${lastTextIdx}`, 'assistant')}>
                  <MarkdownBlock markdown={(allParts[lastTextIdx] as TextPart).text} />
                </div>
              )}
              {renderedTailUnits}
            </>
          )
        ) : segments ? (
          segments.map((seg, i) => (
            <Fragment key={seg.msg.info.id || i}>
              <SegmentUnits
                parts={seg.msg.parts}
                streaming={streaming && seg.msg.info.id === streamingId}
                messageId={seg.msg.info.id}
              />
              {/* 通知卡在本段消息内容之后（时序位）：通知发生在该段完成之后、
                  下一段开始之前——渲染在前会顶到组首（历史轮时序倒挂，2026-09-30） */}
              {seg.notifs.map((n) => (
                <AgentNotificationCard
                  key={n.info.id}
                  message={n}
                  time={clockTime(n.info.time?.created)}
                />
              ))}
            </Fragment>
          ))
        ) : (
          renderedUnits
        )}
      </div>
      {userInterrupted && (
        <div className="msg__user-interrupted" role="status">
          <span className="codicon codicon-circle-slash" aria-hidden="true" />
          <span>{t('chat.message.userInterrupted')}</span>
        </div>
      )}
      {/* 逐轮更改条：轮末才出（CLI 4.1+ 回合中增量投影 fileChanges，Java 侧已按
          state=running 过滤；此处再挡流式壳/乐观壳 id——轮末事件可能先于权威重拉
          到达，壳 id 查询必 targetGone，与产物卡同款守卫） */}
      {!streaming && !/^(stream_|local_)/.test(info.id) && turnFileChanges && turnFileChanges.files > 0 && (
        <TurnFileChangesBar fc={turnFileChanges} messageId={info.id} />
      )}
      {/* 产物预览卡（B2 二期）：轮末文档/网站卡——轮文本五源提取，md/html 需命中
          本轮 fileChanges，stat 校验后出卡；流式中不出（轮未定型）；流式壳 id
          （stream_msg_* 聚合壳/local_* 乐观壳）不出——轮末重拉后真身 id 重挂载，
          壳 id 查询注定失败（服务端行流无此 id）只添失败日志 */}
      {!streaming && turnText.trim() && !/^(stream_|local_)/.test(info.id) && (
        <AssistantPreviewCards messageId={info.id} text={turnText} />
      )}
      <MessageFooter
        info={footerInfo}
        time={time}
        streaming={streaming}
        copy={!streaming ? collectAssistantMarkdown(allParts) : undefined}
        fork={
          forkable
              ? {
                  busy: forkBusy,
                  onClick: () => {
                    setForkMenuOpen((v) => !v)
                    // 刷新「新 worktree」门控缓存（worktreeState 应答按落位目录算 gitOk；
                    // 待命页之外切目录后缓存可能陈旧，Java 侧另有 isRepository 兜底）
                    useStore.getState().loadWorktreeState()
                  },
                  onCloseMenu: () => setForkMenuOpen(false),
                menu: forkMenuOpen ? (
                  <div className="fork-menu" role="menu" aria-label={t('chat.message.fork')}>
                    <button
                      type="button"
                      role="menuitem"
                      className="fork-menu__item"
                      disabled={forkBusy}
                      onClick={() => pickFork('here')}
                    >
                      <span className="codicon codicon-git-branch" />
                      <span className="fork-menu__label">
                        {wtMeta ? t('chat.fork.hereWorktree') : t('chat.fork.here')}
                      </span>
                    </button>
                    {forkToWorktreeAvailable && (
                      <button
                        type="button"
                        role="menuitem"
                        className="fork-menu__item"
                        disabled={forkBusy}
                        onClick={() => pickFork('new')}
                      >
                        <span className="codicon codicon-multiple-windows" />
                        <span className="fork-menu__label">{t('chat.fork.toWorktree')}</span>
                      </button>
                    )}
                  </div>
                ) : undefined,
              }
            : undefined
        }
      />
      {confirmFork && (
        <ConfirmDialog
          title={t('chat.fork.confirmTitle')}
          message={forkIntent === 'new' ? t('chat.fork.confirmWorktreeMessage') : t('chat.fork.confirmMessage')}
          confirmText={t('chat.fork.confirmOk')}
          onConfirm={() => {
            setConfirmFork(false)
            useStore.getState().forkFromMessage(info.sessionID, forkMsgId, forkIntent)
          }}
          onCancel={() => setConfirmFork(false)}
        />
      )}
    </div>
  )
}

/**
 * 逐轮文件更改卡片（B2 回合产物，UI 对齐官方客户端）：
 * 头部行（chevron + 「N 个文件已更改 +x −y」+ 撤销按钮）点击展开逐文件行——
 * 文件名 + 目录（灰）+ 行数统计 + 「审查」（IDEA 侧内嵌对比弹窗：本轮 hunk 着色渲染
 * unified patch，数据即服务端直出、不读磁盘永不失真；异常时降级内置 diff 弹窗定位）/
 * 「打开」（IDE 编辑器打开原文件）。明细懒加载（首次展开发 turnFileChanges 查询，
 * 响应与弹窗各自消费互不干扰）。
 * reverted（该轮已撤销）时头部弱化 + 徽标，无撤销按钮。
 */
/** 导出仅供测试（卡片交互：展开懒加载/审查/打开按钮） */
export function TurnFileChangesBar({ fc, messageId }: { fc: TurnFileChangeSummary; messageId: string }) {
  const { t } = useTranslation()
  const sessionId = useStore((s) => s.currentSessionId)
  // 相对路径锚当前会话 workspace（多目录会话下 projectPath 是项目根，可能不同）
  const workspacePath = useStore((s) => s.currentWorkspacePath || s.projectPath)
  const openDialog = useStore((s) => s.openTurnFileChanges)
  const [expanded, setExpanded] = useState(false)
  const [items, setItems] = useState<TurnFileChangeItem[] | null>(null)
  const [loading, setLoading] = useState(false)
  // 查询失败态：失败后停止自动重试（真机实锤 2026-10-06：revisionUnknown 类持续性
  // 失败时 error→复位→effect 重跑构成 3.2s 无限重发风暴）。收起再展开=用户重试
  const [failed, setFailed] = useState(false)

  // 展开：懒加载明细
  useEffect(() => {
    if (!expanded || !sessionId || items || loading || failed) return
    setLoading(true)
    sendToJava({ op: 'turnFileChanges', sessionId, messageId })
  }, [expanded, sessionId, items, loading, failed, messageId])

  // 响应监听（按 messageId 匹配本卡片；弹窗的监听各自独立互不干扰）
  useEffect(() => {
    const off = onMessage((msg: JavaResponse) => {
      if (msg.op === 'turnFileChangesResult' && msg.messageId === messageId) {
        setItems(msg.data.items)
        setLoading(false)
      } else if (msg.op === 'turnFileChangesError') {
        setLoading(false)
        setFailed(true)
      } else if (msg.op === 'turnFileDiffError') {
        // IDEA 侧内嵌对比弹窗异常（正常链路不会出现，兜底）：降级内置 diff 弹窗定位该文件
        if (msg.path) openDialog(messageId, { path: msg.path })
      }
    })
    return off
  }, [messageId, openDialog])

  // v4 协议 items[].path 相对 workspace；容忍服务端给绝对路径的形态
  const toAbsPath = (path: string) => {
    const norm = path.replace(/\\/g, '/')
    const base = (workspacePath || '').replace(/\\/g, '/').replace(/\/$/, '')
    const full =
      base && !norm.startsWith(base) && !/^[a-zA-Z]:\//.test(norm)
        ? `${base}/${norm.replace(/^\//, '')}`
        : norm
    return full
  }

  const openInEditor = (path: string) => {
    sendToJava({ op: 'openFile', filePath: toAbsPath(path) })
  }

  const reverted = fc.state === 'reverted'

  // 审查 → IDEA 侧内嵌对比弹窗（op:turnFileDiff）：本轮 hunk 由服务端直出（与 +N−N
  // 徽标同源），Java Swing 渲染 unified patch（+/−着色、无左右分栏）；不读磁盘——
  // 历史轮审查时磁盘已是后续状态，任何「当前磁盘 vs 本轮」的构造都必错。工具流 edits
  // 片段级拼不出文件级 diff（真机实证）。无 hunk 直接降级内置弹窗；Java 端异常回
  // turnFileDiffError 由监听处降级。
  const reviewInIde = (it: TurnFileChangeItem) => {
    const key = it.path.replace(/\\/g, '/')
    if (it.patches.length > 0) {
      const name = key.split('/').pop() || key
      sendToJava({
        op: 'turnFileDiff',
        filePath: toAbsPath(key),
        path: it.path,
        patches: it.patches,
        title: t('chat.fileChanges.reviewDiffTitle', { name }),
      })
    } else {
      openDialog(messageId, { path: it.path })
    }
  }
  return (
    <div className={`msg__fccard${reverted ? ' msg__fccard--reverted' : ''}`}>
      <div
        className="msg__fccard-head"
        role="button"
        tabIndex={0}
        onClick={() => {
          // 收起时清失败态：再次展开即用户主动重试
          if (expanded) setFailed(false)
          setExpanded((v) => !v)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            if (expanded) setFailed(false)
            setExpanded((v) => !v)
          }
        }}
      >
        <span className={`codicon codicon-chevron-${expanded ? 'down' : 'right'}`} aria-hidden="true" />
        <span className="msg__fccard-title">
          {t('chat.fileChanges.summary', { count: fc.files, additions: fc.additions, deletions: fc.deletions })}
        </span>
        {reverted && <span className="msg__fcbar-tag">{t('chat.fileChanges.reverted')}</span>}
        {fc.canRewind && !reverted && (
          <span
            className="msg__fccard-undo"
            role="button"
            tabIndex={0}
            title={t('chat.fileChanges.rewindTitle')}
            onClick={(e) => {
              e.stopPropagation()
              openDialog(messageId, { rewind: true })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation()
                openDialog(messageId, { rewind: true })
              }
            }}
          >
            <span className="codicon codicon-discard" />
            {t('chat.fileChanges.rewindShort')}
          </span>
        )}
      </div>
      {expanded && (
        <div className="msg__fccard-list">
          {loading && !items ? (
            <div className="msg__fccard-loading">
              <span className="codicon codicon-loading spin" /> {t('common.actions.loading')}
            </div>
          ) : failed && !items ? (
            <div className="msg__fccard-loading msg__fccard-loading--failed">
              <span className="codicon codicon-error" /> {t('chat.fileChanges.detailFailed')}
            </div>
          ) : items && items.length > 0 ? (
            items.map((it) => {
              const norm = it.path.replace(/\\/g, '/')
              const seg = norm.split('/')
              const name = seg.pop() || norm
              const dir = seg.join('/')
              return (
                <div key={it.path} className="msg__fccard-file">
                  <FileIcon path={it.path} className="file-type-icon msg__fccard-file-icon" />
                  <div className="msg__fccard-file-main">
                    <span className="msg__fccard-file-name" title={it.path}>{name}</span>
                    {dir && <span className="msg__fccard-file-dir" title={it.path}>{dir}/</span>}
                    <span className="msg__fccard-file-stat">
                      <span className="tfc-add">+{it.additions}</span>
                      <span className="tfc-del">−{it.deletions}</span>
                    </span>
                  </div>
                  <div className="msg__fccard-file-actions">
                    <button
                      type="button"
                      className="msg__fccard-btn"
                      onClick={() => reviewInIde(it)}
                    >
                      {t('chat.fileChanges.review')}
                    </button>
                    <button type="button" className="msg__fccard-btn" onClick={() => openInEditor(it.path)}>
                      {t('chat.fileChanges.openBtn')}
                    </button>
                  </div>
                </div>
              )
            })
          ) : (
            <div className="msg__fccard-loading">{t('chat.fileChanges.empty')}</div>
          )}
        </div>
      )}
    </div>
  )
}

/** 合并轮组的分段过程渲染：独立组件化（groupParts/renderPartUnits 内部有 useMemo）*/
function SegmentUnits({ parts, streaming, messageId }: { parts: MessagePart[]; streaming?: boolean; messageId?: string }) {
  const units = useMemo(() => groupParts(parts), [parts])
  return (
    <>
      {renderPartUnits(units, parts, streaming, undefined, messageId ? { messageId } : undefined)}
    </>
  )
}

/**
 * 完成轮折叠栏（对齐官方客户端位置：用户消息之后、最终结论之前）：
 * 「▸ 执行过程 · 思考 N 次 · N 个工具 · X 分 Y 秒」概览条，点击展开/收起执行过程。
 * 展开后条仍在过程顶部，随时可收起——不需要滚到消息底部找按钮。
 * 本轮子代理仍在后台运行时条尾挂「N 个子代理运行中」转圈徽标（折叠态子代理卡片
 * 不可见，靠它看出还有活在跑；展开态保留，作整轮状态概览）。
 */
function TurnProcessBar({
  parts,
  collapsed,
  durationMs,
  runningSubagents = 0,
  runningBashTasks = 0,
  onToggle,
}: {
  parts: MessagePart[]
  collapsed: boolean
  durationMs: number | null
  /** 本轮仍在运行的子代理数量（0=不显示这一段）*/
  runningSubagents?: number
  /** 本轮仍在运行的后台命令数量（0=不显示这一段）*/
  runningBashTasks?: number
  onToggle: () => void
}) {
  const { t } = useTranslation()
  const tools = parts.reduce((n, p) => (p.type === 'tool' ? n + 1 : n), 0)
  const thoughts = parts.reduce((n, p) => (p.type === 'reasoning' ? n + 1 : n), 0)
  const items: string[] = []
  if (thoughts > 0) items.push(t('chat.message.processThoughts', { count: thoughts }))
  if (tools > 0) items.push(t('chat.message.processTools', { count: tools }))
  if (durationMs != null) items.push(formatDuration(durationMs))
  // 条尾「后台还有活」：子代理与后台命令各按自己的个数显示，同时有用「·」连起来
  const live: string[] = []
  if (runningSubagents > 0) live.push(t('chat.message.processSubagentsRunning', { count: runningSubagents }))
  if (runningBashTasks > 0) live.push(t('chat.message.processBashTasksRunning', { count: runningBashTasks }))
  return (
    <button type="button" className="msg__process-bar" onClick={onToggle}>
      <span className={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} aria-hidden="true" />
      <span className="msg__process-bar-label">{t('chat.message.processLabel')}</span>
      {items.length > 0 && <span className="msg__process-bar-meta">{items.join(' · ')}</span>}
      {live.length > 0 && (
        <span className="msg__process-bar-subagents">
          <span className="codicon codicon-loading" aria-hidden="true" />
          {live.join(' · ')}
        </span>
      )}
    </button>
  )
}

/** user 消息的文本收集：把所有 text part 合并 */
function collectUserText(parts: MessagePart[]): string {
  return parts
    .filter((p): p is TextPart => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

/**
 * assistant 回复的 markdown 源文收集（「复制 Markdown」用）：
 * 各 text part 是独立段落，双换行连接防止相邻段落粘连；
 * 只汇总正文文本，工具调用过程不混入
 */
function collectAssistantMarkdown(parts: MessagePart[]): string {
  return parts
    .filter((p): p is TextPart => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')
}

/**
 * assistant 消息底部：时间 + 轮次耗时 + token 信息
 *
 * 轮次耗时（对齐 cc-gui）：
 *   - 流式中：⏱ 工作中 X 秒（每秒跳动，起点 = 消息 created 即 turn.started）
 *   - 已完成：⏱ 已工作 X 分 Y 秒（completed - created，服务端权威值）
 *   - turn 结束 → 重拉消息之间有短暂窗口缺 completed，用最后一次跳动值冻结过渡
 */
function MessageFooter({
  info,
  time,
  streaming,
  copy,
  fork,
}: {
  info: ZCodeMessage['info']
  time: string
  streaming?: boolean
  /** 复制 Markdown 按钮（整条回复 markdown 源文；undefined=不渲染——流式中/无文本）*/
  copy?: string
  /** 分叉按钮（footer 行右侧，hover 显示；undefined=不渲染——流式中/乐观消息）；
   * menu/onCloseMenu（0.4.6 分叉菜单）：按钮向上弹的两选项菜单（here/toWorktree），
   * backdrop 点击关闭 */
  fork?: { busy: boolean; onClick: () => void; menu?: ReactNode; onCloseMenu?: () => void }
}) {
  const { t } = useTranslation()
  const turnTokensEnabled = readTurnTokensConfig().enabled
  const { state: copyState, showResult: showCopyResult } = useCopyFeedback(1200)
  // 分叉菜单 portal（0.4.6）：footer 整行 opacity:0.8（淡显），复合透明不可被子级
  // 抵消——菜单挂 footer 子树会透出底下消息内容（真机 2026-11-14 反馈）。portal 到
  // body 按 按钮 rect 锚定（向上弹），fixed 定位脱离 opacity 复合
  const forkAnchorRef = useRef<HTMLSpanElement>(null)
  const [forkMenuPos, setForkMenuPos] = useState<{ right: number; bottom: number } | null>(null)
  useEffect(() => {
    if (fork?.menu && forkAnchorRef.current) {
      const r = forkAnchorRef.current.getBoundingClientRect()
      setForkMenuPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top + 6 })
    } else {
      setForkMenuPos(null)
    }
  }, [fork?.menu])
  const onCopyMarkdown = () => {
    if (copy) void showCopyResult(() => copyText(copy))
  }
  // v1 大写 D（modelID）；v2 服务端改小写驼峰（modelId，db 实测字段重命名）；RPC
  // 投影嵌套 model{}（冷恢复重拉）——三形态统一走 messageModelId（2026-12-11 实测
  // 重开会话后标签消失的根因）
  const model = messageModelId(info)

  const now = useTick(!!streaming)
  const lastElapsedRef = useRef<number | null>(null)
  let durationMs: number | null = null
  let working = false
  const created = info.time?.created
  if (created) {
    if (info.time.completed) {
      durationMs = info.time.completed - created
    } else if (streaming) {
      working = true
      durationMs = now - created
      lastElapsedRef.current = durationMs
    } else {
      durationMs = lastElapsedRef.current
    }
  }

  return (
    <div className="msg__footer">
      <span className="msg__footer-time">{time}</span>
      {model && <span className="msg__footer-model">{model}</span>}
      {durationMs != null && (
        <span className={`msg__footer-duration${working ? ' msg__footer-duration--working' : ''}`}>
          ⏱ {working ? t('chat.message.working') : t('chat.message.worked')} {formatDuration(durationMs)}
        </span>
      )}
      {info.cost ? <span className="msg__footer-cost">${info.cost.toFixed(4)}</span> : null}
      {info.role === 'assistant' && turnTokensEnabled && info.tokens && info.tokens.total > 0 ? (
        <span
          className="msg__footer-tokens"
          title={t('chat.message.tokensTitle', {
            input: (info.tokens.input ?? 0).toLocaleString(),
            output: (info.tokens.output ?? 0).toLocaleString(),
            cache: (info.tokens.cache?.read ?? 0).toLocaleString(),
            reasoning: (info.tokens.reasoning ?? 0).toLocaleString(),
          })}
        >
          {t('chat.message.tokensInOut', {
            input: compactTokens(info.tokens.input ?? 0),
            output: compactTokens(info.tokens.output ?? 0),
          })}
        </span>
      ) : null}
      {(copy || fork) && (
        // 操作按钮组容器：推尾（margin-left:auto）只挂容器一处——挂在两个按钮上会
        // 均分剩余空间，复制/分叉被撑开到中间和最右（窄屏换行后同样松散）
        <span className="msg__footer-actions">
          {copy && (
            <button
              type="button"
              className="msg__action-btn msg__footer-copy"
              onClick={onCopyMarkdown}
              title={copyState === 'ok' ? t('chat.message.copyCopied') : t('chat.message.copyMarkdown')}
              aria-label={t('chat.message.copyMarkdown')}
            >
              <span className={`codicon ${copyState === 'ok' ? 'codicon-check msg__action-btn--ok' : 'codicon-copy'}`} />
              <span className="msg__action-label">{t('chat.message.copy')}</span>
            </button>
          )}
          {fork && (
            <span className="msg__fork-anchor" ref={forkAnchorRef}>
              <button
                type="button"
                className="msg__action-btn msg__footer-fork"
                onClick={fork.onClick}
                disabled={fork.busy}
                title={t('chat.message.fork')}
                aria-label={t('chat.message.fork')}
              >
                <span className="codicon codicon-git-branch" />
                <span className="msg__action-label">{t('chat.message.fork')}</span>
              </button>
              {fork.menu &&
                forkMenuPos &&
                createPortal(
                  <>
                    {/* 全屏透明 backdrop：点击外部关闭菜单（footer 无失焦语义，最省事） */}
                    <div
                      className="fork-menu-backdrop"
                      onClick={fork.onCloseMenu}
                      aria-hidden="true"
                    />
                    <div className="fork-menu-portal" style={{ right: forkMenuPos.right, bottom: forkMenuPos.bottom }}>
                      {fork.menu}
                    </div>
                  </>,
                  document.body,
                )}
            </span>
          )}
        </span>
      )}
    </div>
  )
}
