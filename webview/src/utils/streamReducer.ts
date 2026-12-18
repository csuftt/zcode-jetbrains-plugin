/**
 * 流式事件 → 消息 parts 的归约器（纯函数）
 *
 * 把 session/event 转成对当前 assistant 消息的增量更新。
 * store 负责调用 applyStreamEvent 并 set 新 messages。
 *
 * 基于 2026-08-13 抓包确认的事件结构。
 */

import type { ZCodeMessage, MessagePart, StreamEvent, StreamEventPayload, ToolPart, SubagentActivity, ToolUpdatedPayload, TurnFailedPayload } from '@/types/messages'
import { isAgentNotification, parseNotificationText } from './parseNotification'

/**
 * 把一个流式事件应用到消息数组，返回新的消息数组（不可变更新）。
 *
 * @param messages 当前消息列表
 * @param event 流式事件
 * @param streamingMessageId 当前流式中的 assistant 消息 id（turn.started 时创建）
 * @returns { messages, streamingMessageId } 更新后的状态
 */
/** 归约结果附带的模式推断事件（缺陷E修复）：EnterPlanMode 成功 / ExitPlanMode 批准 */
export type ModeEvent = 'enter_plan' | 'exit_plan'

/** turn.failed 提取的展示用错误信息（message 为空 = 服务端未带详情，由 store 兜底文案） */
export interface TurnErrorInfo {
  message: string
  type?: string
  code?: string | number
}

/** turn.failed payload → 错误信息（payload.error 缺失时返回空 message） */
function extractTurnError(payload: StreamEventPayload): TurnErrorInfo {
  const p = (payload || {}) as Partial<TurnFailedPayload>
  const e = p.error
  return {
    message: typeof e?.message === 'string' ? e.message : '',
    ...(e?.type ? { type: e.type } : {}),
    ...(e?.code !== undefined ? { code: e.code } : {}),
  }
}

/** 是否配额类错误（token_quota_exceeded 等）：确定性失败，重试不会成功，配专门文案 */
export function looksLikeQuotaError(code?: string | number, message?: string): boolean {
  const c = code !== undefined ? String(code).toLowerCase() : ''
  const m = (message || '').toLowerCase()
  return c.includes('quota') || m.includes('quota_exceeded') || m.includes('token_quota')
}

export function applyStreamEvent(
  messages: ZCodeMessage[],
  event: StreamEvent,
  streamingMessageId: string | null,
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: boolean; modeEvent?: ModeEvent; turnError?: TurnErrorInfo } {
  const { type, payload } = event

  switch (type) {
    case 'turn.started':
      return handleTurnStarted(messages, event, payload)

    case 'turn.userInput': {
      // v4 快照回放的 user 消息（子会话 prompt）：live 流没有本地乐观添加路径，
      // 由快照映射层补发；幂等（messageId 命中即跳过，重订阅/重同步重放安全）
      const p = payload as { messageId?: string; text: string }
      const uid = p.messageId || `snapuser_${event.turnId || event.seq}`
      if (messages.some((m) => m.info.id === uid)) {
        return { messages, streamingMessageId, turnEnded: false }
      }
      return {
        messages: [...messages, {
          info: { role: 'user', time: { created: event.timestamp }, id: uid, sessionID: event.sessionId },
          parts: p.text ? [{ type: 'text', text: p.text }] : [],
        }],
        streamingMessageId,
        turnEnded: false,
      }
    }

    case 'model.streaming':
      return handleModelStreaming(messages, streamingMessageId, event, payload)

    case 'tool.updated':
      return handleToolUpdated(messages, streamingMessageId, event.timestamp, payload)

    case 'streamRecovery.updated':
      return handleStreamRecovery(messages, streamingMessageId, payload)

    case 'turn.completed':
    case 'turn.failed': {
      // turn.failed 读取 payload.error 供 UI 展示（此前错误信息被整体丢弃，
      // 失败只表现为"转圈停了"）；turn.completed 无错误
      const turnError = type === 'turn.failed' ? extractTurnError(payload) : undefined
      // 本地补完成时间：completed 的权威来源是轮末重拉快照，但自动续轮场景重拉响应
      // 会撞上下一轮的 streaming 守卫被拦（useStore case 'messages'），旧壳永远缺
      // completed、footer 恒亮"工作中"。终态帧时间戳（服务端 sentAt）就地落账
      const stamped = stampTurnCompleted(messages, event, streamingMessageId)
      // 兜底：turn 结束时把所有还在 pending/running 的工具标记为已完成。
      // 真实场景：ExitPlanMode/AskUserQuestion 等控制流工具不发 tool.updated(kind:result)，
      // 只发 batch（streamReducer 内处理）或 permission.resolved；若 batch 也丢失，
      // turn 结束时这些工具会永远停在 pending/running，表现为"工具卡住"。
      return {
        messages: finalizePendingTools(stamped, event.timestamp),
        streamingMessageId,
        turnEnded: true,
        ...(turnError ? { turnError } : {}),
      }
    }

    default:
      // session.updated / session.titleUpdated 等暂不处理
      return { messages, streamingMessageId, turnEnded: false }
  }
}

// ============ turn.started：创建新的 assistant 消息 ============

function handleTurnStarted(
  messages: ZCodeMessage[],
  event: StreamEvent,
  payload: StreamEvent['payload'],
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: boolean } {
  const p = payload as { messageId?: string; input?: string }
  const msgId = p.messageId || `stream_${event.turnId || event.seq}`

  // 乐观用户消息 id 对齐（回合中编辑的前置条件）：turn.started 的 messageId 是
  // 本轮 user 消息的服务端 id，而发送时插入的乐观气泡还是 local_u_ 命名空间——
  // 文本一致即视为真身，就地改名让「最后一轮用户消息」持有服务端 id。回合中
  // 编辑的 v4 editUserQuery target 和 rewind 截断都按服务端 id 定位，不改名就
  // 定位不到刚发出的消息。快照整包替换与该 id 天然对账（内容未动，重拉后同 id
  // 真身顶替）；改名后下方重复创建检查命中 user 消息分支，流式壳换独立命名空间
  if (p.messageId && !messages.some((m) => m.info.id === p.messageId)) {
    const last = messages[messages.length - 1]
    if (last && last.info.role === 'user' && last.info.id.startsWith('local_u_')) {
      const lastText = last.parts
        ?.filter((x) => x.type === 'text')
        .map((x) => (x as { text?: string }).text ?? '')
        .join('\n')
        .trim()
      if (typeof p.input === 'string' && p.input.trim() !== '' && p.input.trim() === lastText) {
        messages = messages.map((m, i) =>
          i === messages.length - 1 ? { ...m, info: { ...m.info, id: p.messageId! } } : m,
        )
      }
    }
  }

  // 同 turn 判重（双"工作中"行根治，必须先于 messageId 判重）：v4 行流每个 step
  // 边界的 turnHeader upsert 都会重投影 turn.started，且 messageId 指向本轮 user
  // 消息——重投影永远先命中下方的 user 分支再建一条 stream_ 壳（主通道）；另有
  // 迟到订阅自愈壳（v4-late-）、快照兜底壳（v4-snap-）与真实 entityId 不同族、
  // upsert 缺 entityId 退化 stream_<turnId> 等旁路。按壳记录的 turnId 对账：同一
  // 回合一律复用首壳，三条路径全收敛
  if (event.turnId) {
    const byTurn = messages.find((m) => m.info.role === 'assistant' && m.info.turnId === event.turnId)
    if (byTurn) {
      return { messages, streamingMessageId: byTurn.info.id, turnEnded: false }
    }
  }

  // 避免重复创建（turn.started 可能重发）；命中 user 消息不算重发——
  // 协议的 messageId 是触发 turn 的 user 消息 id，与重拉后的服务端 user 消息
  // 同 id，直接复用会让后续 delta 叠进用户气泡（排队消息过期重拉竞态），
  // 换独立命名空间 id 新建流式消息
  const hit = messages.find((m) => m.info.id === msgId)
  if (hit) {
    if (hit.info.role === 'assistant') {
      return { messages, streamingMessageId: msgId, turnEnded: false }
    }
    return {
      messages: [...messages, createAssistantMessage(event, `stream_${msgId}`)],
      streamingMessageId: `stream_${msgId}`,
      turnEnded: false,
    }
  }

  return {
    messages: [...messages, createAssistantMessage(event, msgId)],
    streamingMessageId: msgId,
    turnEnded: false,
  }
}

function createAssistantMessage(event: StreamEvent, id: string): ZCodeMessage {
  return {
    info: {
      role: 'assistant',
      time: { created: event.timestamp },
      id,
      sessionID: event.sessionId,
      ...(event.turnId ? { turnId: event.turnId } : {}),
    },
    parts: [],
  }
}

/**
 * turn 终态时给本 turn 的流式壳补 completed（找不到再退而求其次按 streamingMessageId，
 * 兜底只服务缺 turnId 的 legacy 流——legacy 无自动续轮，不会误写新壳）。
 * 已有终态的不覆盖（重放安全）
 */
function stampTurnCompleted(
  messages: ZCodeMessage[],
  event: StreamEvent,
  streamingMessageId: string | null,
): ZCodeMessage[] {
  const target =
    (event.turnId
      ? messages.find(
          (m) => m.info.role === 'assistant' && m.info.turnId === event.turnId && !m.info.time.completed,
        )
      : undefined) ??
    (streamingMessageId
      ? messages.find((m) => m.info.id === streamingMessageId && !m.info.time.completed)
      : undefined)
  if (!target) return messages
  return messages.map((m) =>
    m === target
      ? { ...m, info: { ...m.info, time: { ...m.info.time, completed: event.timestamp } } }
      : m,
  )
}

// ============ model.streaming：累加 text_delta / reasoning_delta / 工具输入流 ============

/**
 * 最近一次 model.streaming 事件到达时间（任意 kind 到达即刷新，含工具输入流）。
 * 状态行速率的「正在生成」判据：工具执行/构建等静默期超过约 3s 即隐藏速率——
 * rounds 只在请求完成时落账，构建/执行工具期间挂着的旧值会被误读成实时速度
 * （真机反馈）。模块级可变量：WaitingIndicator 自带 500ms 重渲染直接读，
 * 不入 zustand 避免每个 delta 都触发全局订阅。
 */
export const modelStreamActivity = { lastAt: 0 }

// ---- 生成节奏滑动窗口（估算兜底用）----
// 纯生成轮第一笔请求没有真值 TPS 可挂（rounds 只在请求完成时落账，完成即回合结束），
// 用户拍板用流式 delta 字符数做窄场景估算（仅真值缺位且正在生成时显示 ~ 前缀）。
// 模块级可变量不入 zustand：每个 delta 只推一个样本，WaitingIndicator 500ms 自刷读取。
const PACE_WINDOW_MS = 5000
const paceSamples: { t: number; chars: number }[] = []
// 单调累计计数器：自校准取"两次真值落账之间的字符增量"用
let charsTotal = 0

/** 记一笔流式 delta 的字符数（text/reasoning/tool_input 三类产出型 delta）*/
export function noteStreamChars(chars: number, now = Date.now()): void {
  if (chars <= 0) return
  charsTotal += chars
  paceSamples.push({ t: now, chars })
  // 硬上限防极端高频 delta 撑爆数组；过期样本读取时惰性剔除
  if (paceSamples.length > 120) paceSamples.splice(0, paceSamples.length - 120)
}

/** 流式字符单调累计值（自校准的增量取样锚点）*/
export function streamCharsTotal(): number {
  return charsTotal
}

/** 滑动窗口内字符速率（chars/s）；样本活跃跨度（首尾样本间隔）不足 1.5s 时返回
 *  null（防瞬时毛刺）。跨度按样本首尾计而非墙钟（缺陷FE）：流停顿期不再把停顿前
 *  的字符摊到整个 5s 上造成"数字线性衰减"，纯突发的短样本群也正确判 null */
export function streamCharsPerSec(now = Date.now()): number | null {
  const cutoff = now - PACE_WINDOW_MS
  while (paceSamples.length > 0 && paceSamples[0].t < cutoff) paceSamples.shift()
  if (paceSamples.length === 0) return null
  const span = paceSamples[paceSamples.length - 1].t - paceSamples[0].t
  if (span < 1500) return null
  let chars = 0
  for (const s of paceSamples) chars += s.chars
  return (chars * 1000) / span
}

/**
 * 思考耗时的收尾点：非思考内容（正文/工具输入/工具调度）出现时，
 * 最后一个未收尾的 reasoning part 在此结束——补上 time.end。
 * 只看末位 part：更早的 reasoning 早在它后续内容到达时就已收尾。
 */
function closeOpenReasoning(parts: MessagePart[], timestamp: number): void {
  const last = parts[parts.length - 1]
  if (last && last.type === 'reasoning' && last.time?.start && !last.time.end) {
    parts[parts.length - 1] = { ...last, time: { start: last.time.start, end: timestamp } }
  }
}

/**
 * 回合中途到达的通知 → 流式气泡内联边界 part（缺陷HI）。
 *
 * 不插独立消息的原因见 NotificationPart 类型注释：实时流整轮是一条持续增长的
 * 气泡，插在其后的独立消息会被后续内容一路顶到实时输出末尾。挂边界 part 让
 * 卡片钉在通知到达时刻的位置，后续 delta 在卡片之后继续追加。幂等：同一通知
 * 重复到达（多轮快照拉取）不重复挂。顺手收尾可能还开着的思考计时——卡片插在
 * 中间会让「最后一个 part」不再是 reasoning，不收尾会让思考耗时一直跳动。
 */
export function appendMidTurnNotification(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
  notification: ZCodeMessage,
  timestamp: number,
): ZCodeMessage[] {
  if (!streamingMessageId) return messages
  const idx = messages.findIndex((m) => m.info.id === streamingMessageId)
  if (idx < 0 || messages[idx].info.role !== 'assistant') return messages
  const msg = messages[idx]
  if (msg.parts.some((p) => p.type === 'notification' && p.message.info.id === notification.info.id)) {
    return messages
  }
  // 通知早于气泡创建 = 属于上一轮的注入（例如 steer 注入后回合已收、新回合已开，
  // 拉取才到达）——不能挂进新气泡，返回原数组让调用方走位置法插入
  const notifCreated = notification.info.time?.created
  const shellCreated = msg.info.time?.created
  if (typeof notifCreated === 'number' && typeof shellCreated === 'number' && notifCreated < shellCreated) {
    return messages
  }
  const parts = [...msg.parts]
  closeOpenReasoning(parts, timestamp)
  parts.push({ type: 'notification', message: notification })
  const out = [...messages]
  out[idx] = { ...msg, parts }
  return out
}

function handleModelStreaming(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
  event: StreamEvent,
  payload: StreamEvent['payload'],
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: boolean; modeEvent?: ModeEvent } {
  modelStreamActivity.lastAt = Date.now()
  const p = payload as { kind: string; delta?: string; assistantMessageId?: string }
  const kind = p.kind
  const delta = p.delta || ''
  // 产出型 delta 计入生成节奏窗口（估算兜底；tool_input 参数也是模型输出）
  if (kind === 'text_delta' || kind === 'reasoning_delta' || kind === 'tool_input_delta') {
    noteStreamChars(delta.length)
  }

  if (!streamingMessageId) {
    // turn.started 未建壳而产出型 delta 已到达 = 实际工作轮，就地补建流式壳
    // 恢复流式链（goal 续跑轮实测 turn.started 先于 run_started 到达，上一轮
    // run_finished 置的 verifying 未清，守卫吞壳防校验器空气泡——缺陷AW；
    // delta 全丢即整轮断头，轮末重拉才整段渲染）。壳 id 优先协议
    // assistantMessageId（与落库真身同 id，轮末对账天然去重），缺省回退
    // stream_ 命名空间；校验器回合零 delta 永不进此分支
    const productive =
      kind === 'text_delta' || kind === 'reasoning_delta' ||
      kind === 'tool_input_start' || kind === 'tool_input_delta' ||
      kind === 'tool_input_end' || kind === 'tool_call'
    if (!productive) return { messages, streamingMessageId, turnEnded: false }
    const shellId = p.assistantMessageId || `stream_${event.turnId || event.seq}`
    if (!messages.some((m) => m.info.id === shellId)) {
      messages = [...messages, createAssistantMessage(event, shellId)]
    }
    streamingMessageId = shellId
  }

  // 工具输入流式（zcode 协议：tool_input_start → tool_input_delta → tool_input_end / tool_call）：
  // 模型生成工具参数时实时下发，回合中即可展示"在运行什么命令/读写什么文件"（缺陷F）
  if (kind === 'tool_input_start' || kind === 'tool_input_delta' ||
      kind === 'tool_input_end' || kind === 'tool_call') {
    return handleToolInputStreaming(messages, streamingMessageId, event.timestamp, payload)
  }

  const idx = messages.findIndex((m) => m.info.id === streamingMessageId)
  // role 防护：流式目标必须是 assistant 消息（user 气泡把 text part 直接拼接显示，
  // 一旦叠入 AI delta 即"用户消息里长出 AI 回复"），异常定位宁可丢 delta 也不写错
  if (idx < 0 || messages[idx].info.role !== 'assistant') {
    return { messages, streamingMessageId, turnEnded: false }
  }

  const msg = messages[idx]
  const parts = [...msg.parts]
  const lastPart = parts[parts.length - 1]

  if (kind === 'text_delta') {
    if (lastPart && lastPart.type === 'text') {
      // 累加到最后一个 text part
      parts[parts.length - 1] = { ...lastPart, text: lastPart.text + delta }
    } else {
      // 新建 text part（正文出现 = 前一段思考结束，收尾思考计时）
      closeOpenReasoning(parts, event.timestamp)
      parts.push({ type: 'text', text: delta })
    }
  } else if (kind === 'reasoning_delta') {
    if (lastPart && lastPart.type === 'reasoning') {
      parts[parts.length - 1] = { ...lastPart, text: lastPart.text + delta }
    } else {
      // 新建 reasoning part，记下思考开始时刻（耗时统计用）
      parts.push({ type: 'reasoning', text: delta, time: { start: event.timestamp } })
    }
  } else {
    return { messages, streamingMessageId, turnEnded: false }
  }

  const newMessages = [...messages]
  newMessages[idx] = { ...msg, parts }
  return { messages: newMessages, streamingMessageId, turnEnded: false }
}

// ============ model.streaming 的工具输入流：tool_input_start/delta/end + tool_call ============
// zcode 协议（zcode.cjs qto schema）：模型生成工具参数时按 kind 流式下发，
// 主会话工具的 scheduled 事件省略 input（inputOmitted/inputRef:"model_stream"），
// 这里的流才是回合中工具输入的唯一实时来源（缺陷F）。

function handleToolInputStreaming(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
  timestamp: number,
  payload: StreamEvent['payload'],
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: false } {
  const p = payload as {
    kind: string
    toolCallId?: string
    toolName?: string
    delta?: string
    input?: unknown
    toolCall?: { id?: string; name?: string; input?: unknown }
  }
  // 兼容嵌套 toolCall 形状（内部流结构转 session 事件可能保留嵌套）
  const callId = p.toolCallId || p.toolCall?.id
  if (!callId) return { messages, streamingMessageId, turnEnded: false }

  const idx = messages.findIndex((m) => m.info.id === streamingMessageId)
  // role 防护：同 handleModelStreaming，流式目标必须是 assistant 消息
  if (idx < 0 || messages[idx].info.role !== 'assistant') {
    return { messages, streamingMessageId, turnEnded: false }
  }

  const msg = messages[idx]
  const parts = [...msg.parts]
  const tIdx = parts.findIndex(
    (part): part is ToolPart => part.type === 'tool' && part.callID === callId,
  )
  if (p.kind === 'tool_input_start') {
    if (tIdx >= 0) return { messages, streamingMessageId, turnEnded: false } // 已存在（scheduled 先到）
    // 工具输入出现 = 前一段思考结束，收尾思考计时
    closeOpenReasoning(parts, timestamp)
    parts.push({
      type: 'tool',
      callID: callId,
      tool: p.toolName || 'unknown',
      // start 先用事件到达时刻兜底：started 事件的 startedAt（服务端权威）到场即覆盖
      state: { status: 'pending', title: p.toolName, inputRaw: '', time: { start: timestamp } },
    })
  } else if (p.kind === 'tool_input_delta') {
    if (tIdx < 0) return { messages, streamingMessageId, turnEnded: false }
    const tool = parts[tIdx] as ToolPart
    parts[tIdx] = {
      ...tool,
      state: {
        ...tool.state,
        inputRaw: (tool.state.inputRaw || '') + (p.delta || ''),
        // 写入类工具按「增长停滞」判定卡住（见 utils/toolInputStall）：增量的到达时刻
        lastInputAt: timestamp,
      },
    }
  } else if (p.kind === 'tool_call') {
    // 完整工具调用：input 已齐，转正为解析后的对象，清掉原始累积
    const rawInput = p.input ?? p.toolCall?.input
    const input = rawInput && typeof rawInput === 'object'
      ? (rawInput as Record<string, unknown>)
      : undefined
    if (tIdx >= 0) {
      const tool = parts[tIdx] as ToolPart
      parts[tIdx] = {
        ...tool,
        state: { ...tool.state, ...(input ? { input } : {}), inputRaw: undefined },
      }
    } else {
      closeOpenReasoning(parts, timestamp)
      parts.push({
        type: 'tool',
        callID: callId,
        tool: p.toolName || p.toolCall?.name || 'unknown',
        // start 兜底同 tool_input_start（started 的 startedAt 到场即覆盖）
        state: { status: 'pending', ...(input ? { input } : {}), time: { start: timestamp } },
      })
    }
  }
  // tool_input_end：无内容，忽略

  const newMessages = [...messages]
  newMessages[idx] = { ...msg, parts }
  return { messages: newMessages, streamingMessageId, turnEnded: false }
}

// ============ tool.updated：更新工具调用状态 ============

function handleToolUpdated(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
  timestamp: number,
  payload: StreamEvent['payload'],
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: boolean; modeEvent?: ModeEvent } {
  // 子代理转发事件不进主聊天（归属 subagentActivities，见文件末尾分流区）
  if (isSubagentToolEvent(payload)) {
    return { messages, streamingMessageId, turnEnded: false }
  }
  const p = payload as {
    kind: string
    toolCallId?: string
    toolCallIds?: string[]
    toolName?: string
    result?: { success?: boolean; content?: string; error?: string; display?: { media?: { mimeType: string; data: string }[] } }
    startedAt?: number
    endedAt?: number
    successCount?: number
    errorCount?: number
    input?: Record<string, unknown>
  }

  // batch：批量结果汇总，payload 用 toolCallIds（复数）且没有单数 toolCallId，
  // 必须在下面 callId 早退之前处理，否则永远到不了。
  // ExitPlanMode/AskUserQuestion 等控制流工具不发 kind:result，只发 batch 收尾。
  if (p.kind === 'batch') {
    const toolCallIds = p.toolCallIds || []
    if (toolCallIds.length === 0) return { messages, streamingMessageId, turnEnded: false }
    const idx = streamingMessageId
      ? messages.findIndex((m) => m.info.id === streamingMessageId)
      : findLastAssistantIdx(messages)
    // role 防护：同上，streamingMessageId 定位到的必须是 assistant 消息
    if (idx < 0 || messages[idx].info.role !== 'assistant') {
      return { messages, streamingMessageId, turnEnded: false }
    }

    const msg = messages[idx]
    const parts = [...msg.parts]
    const errorCount = p.errorCount ?? 0
    // 后 errorCount 个标记为 error，其余 completed
    const errorIds = new Set(toolCallIds.slice(Math.max(0, toolCallIds.length - errorCount)))
    // 缺陷E推断：ExitPlanMode 成功收尾 = 计划已批准，模式离开 plan（服务端此时刻不推 mode）
    let modeEvent: ModeEvent | undefined
    for (const tcid of toolCallIds) {
      const tIdx = parts.findIndex(
        (part): part is ToolPart => part.type === 'tool' && part.callID === tcid,
      )
      if (tIdx < 0) continue
      const tool = parts[tIdx] as ToolPart
      // 已经有终态（completed/error）的不覆盖
      if (tool.state.status === 'completed' || tool.state.status === 'error') continue
      const isError = errorIds.has(tcid)
      const prevTime = tool.state.time
      parts[tIdx] = {
        ...tool,
        state: {
          ...tool.state,
          status: isError ? 'error' : 'completed',
          time: { start: prevTime?.start ?? Date.now(), end: Date.now() },
        },
      }
      if (!isError && tool.tool === 'ExitPlanMode') modeEvent = 'exit_plan'
    }
    const newMessages = [...messages]
    newMessages[idx] = { ...msg, parts }
    return { messages: newMessages, streamingMessageId, turnEnded: false, modeEvent }
  }

  const callId = p.toolCallId
  if (!callId) return { messages, streamingMessageId, turnEnded: false }

  // 找当前流式消息（或最后一个 assistant 消息）
  const targetId = streamingMessageId
  const idx = targetId
    ? messages.findIndex((m) => m.info.id === targetId)
    : findLastAssistantIdx(messages)
  // role 防护：streamingMessageId 定位到的必须是 assistant 消息（同 handleModelStreaming）
  if (idx < 0 || messages[idx].info.role !== 'assistant') {
    return { messages, streamingMessageId, turnEnded: false }
  }

  const msg = messages[idx]
  const parts = [...msg.parts]
  const existingToolIdx = parts.findIndex(
    (part): part is ToolPart => part.type === 'tool' && part.callID === callId,
  )

  if (p.kind === 'scheduled' || p.kind === 'started') {
    // 新工具调用或状态更新
    const status = p.kind === 'started' ? 'running' : 'pending'
    if (existingToolIdx >= 0) {
      const existing = parts[existingToolIdx] as ToolPart
      parts[existingToolIdx] = {
        ...existing,
        // input 流期间可能只有 toolCallId（tool_input_start 无 toolName），补齐名字
        tool: (existing.tool === 'unknown' && p.toolName) ? p.toolName : existing.tool,
        state: {
          ...existing.state,
          status,
          // 子代理工具的 scheduled 内联携带完整 input（主会话工具 inputOmitted 走 model 流）。
          // 参数已解析成对象 = 参数流结束：inputRaw 不再需要（工具卡有 input 后本就不用它），
          // 留着会让"参数流在途"的判定误命中（v4 流没有 tool_call 收尾，缺陷见 toolInputStall）
          ...(p.input ? { input: p.input, inputRaw: undefined } : {}),
          // part 常先由 tool_input_start 建立（无 time）——startedAt 在场即覆盖起点
          // （服务端权威，工具重跑时会更新；本地 timestamp 只是兜底），否则 result
          // 收尾双兜底成同一瞬间，实时耗时恒 0.0 秒（缺陷AN）
          ...(p.startedAt
            ? { time: { ...existing.state.time, start: p.startedAt } }
            : {}),
        },
      }
    } else {
      // 工具调度出现 = 前一段思考结束，收尾思考计时
      closeOpenReasoning(parts, timestamp)
      const newTool: ToolPart = {
        type: 'tool',
        callID: callId,
        tool: p.toolName || 'unknown',
        state: {
          status,
          title: p.toolName,
          ...(p.input ? { input: p.input } : {}),
          ...(p.startedAt ? { time: { start: p.startedAt } } : {}),
        },
      }
      parts.push(newTool)
    }
  } else if (p.kind === 'result') {
    // 工具完成，带输出
    if (existingToolIdx >= 0) {
      const tool = parts[existingToolIdx] as ToolPart
      const output = p.result?.content || ''
      const isError = p.result?.success === false
      const media = p.result?.display?.media
      const prevTime = tool.state.time
      parts[existingToolIdx] = {
        ...tool,
        state: {
          ...tool.state,
          status: isError ? 'error' : 'completed',
          output,
          // 没走到 started 就出结果的调用（入参不合 schema 被拒）：参数只随结果事件来，补上；
          // 已有参数（started 带来过）则不覆盖。两种情况都清 inputRaw——结果到了，
          // 参数流必然早已结束，残留会让"参数流在途"的判定误命中
          ...(p.input ? { ...(tool.state.input ? {} : { input: p.input }), inputRaw: undefined } : {}),
          ...(media && media.length > 0 ? { media } : {}),
          ...(p.result?.error ? { error: { message: p.result.error } } : {}),
          // 服务端时间戳权威（v4 行自带 startedAt/endedAt，毫秒）：实时流里 prevTime
          // 可能只是 input_start 的本地兜底，?? 链会把它错当真值短路掉 startedAt；
          // 且订阅快照回放已完成工具时 end=Date.now() 距真实完成可能几小时——本地
          // 时钟只在服务端字段缺失时兜底（缺陷AN）
          time: {
            start: p.startedAt ?? prevTime?.start ?? Date.now(),
            end: p.endedAt ?? Date.now(),
          },
        },
      }
      // 缺陷E推断：EnterPlanMode 成功 = 会话已进入 plan 模式（服务端此时刻不推 mode）
      if (!isError && tool.tool === 'EnterPlanMode') {
        const newMessages = [...messages]
        newMessages[idx] = { ...msg, parts }
        return { messages: newMessages, streamingMessageId, turnEnded: false, modeEvent: 'enter_plan' }
      }
    }
  }
  // progress / error kind 暂不细处理

  const newMessages = [...messages]
  newMessages[idx] = { ...msg, parts }
  return { messages: newMessages, streamingMessageId, turnEnded: false }
}

// ============ streamRecovery.updated：模型流中断重试的尾部丢弃 ============

/**
 * 模型流中途断网/超时后 CLI 自动重试（zcode.cjs recoverFromModelFailure）：失败尝试
 * 已吐出的尾部输出被丢弃，事件流发 streamRecovery.updated —— TailDiscarded 那条的
 * payload 带 discardedReasoningBytes/discardedTextBytes/discardedToolCallIds（其余子类
 * 如 Started/RetryStarted 无这些字段）。官方桌面端据此把流式文本/思考行关成
 * interrupted、把 inputStreaming 工具行关成 cancelled。
 *
 * 我们这里必须把失败尝试留在尾部的段摘掉（2026-12-18 真机：断网 1 秒后恢复重试）：
 *   - 失败尝试已发的 tool_input_start/delta 建立的 pending 工具 part（只有 inputRaw）
 *     永远不会等到 started/result（toolCallId 属于被丢弃的尝试），不清理会一直挂在
 *     消息里，且让 utils/toolInputStall 的「参数流在途」判定命中 → 黄色横幅消不掉
 *     （横幅秒数一路涨到 405 秒）；
 *   - 失败尝试的 reasoning/text 段若不摘，重试的新输出会接着拼进同一段，显示成两段
 *     思考/正文粘连（持久化转录里被丢弃的尝试本来就不存在）。
 *
 * 只从尾部剥「未提交的产出段」（reasoning/text/参数流占位工具 part），遇到已提交的
 * 工具 part 等就停；注入的 notification 段保留。
 */
function handleStreamRecovery(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
  payload: StreamEventPayload,
): { messages: ZCodeMessage[]; streamingMessageId: string | null; turnEnded: boolean } {
  const unchanged = { messages, streamingMessageId, turnEnded: false }
  const p = payload as {
    discardedReasoningBytes?: unknown
    discardedTextBytes?: unknown
    discardedToolCallIds?: unknown
  }
  const tailDiscarded = typeof p.discardedReasoningBytes === 'number'
    || typeof p.discardedTextBytes === 'number'
    || Array.isArray(p.discardedToolCallIds)
  if (!tailDiscarded || !streamingMessageId) return unchanged
  const idx = messages.findIndex((m) => m.info.id === streamingMessageId)
  if (idx < 0 || messages[idx].info.role !== 'assistant') return unchanged
  const msg = messages[idx]
  const kept: MessagePart[] = []
  let i = msg.parts.length - 1
  for (; i >= 0; i--) {
    const part = msg.parts[i]
    if (part.type === 'notification') {
      kept.push(part)
      continue
    }
    if (part.type === 'reasoning' || part.type === 'text') continue
    if (part.type === 'tool' && isPendingToolInput(part)) continue
    break
  }
  if (i === msg.parts.length - 1 && kept.length === 0) return unchanged
  const trimmed = [...msg.parts.slice(0, i + 1), ...kept.reverse()]
  if (trimmed.length === msg.parts.length && trimmed.every((x, k) => x === msg.parts[k])) return unchanged
  const newMessages = [...messages]
  newMessages[idx] = { ...msg, parts: trimmed }
  return { messages: newMessages, streamingMessageId, turnEnded: false }
}

/** 参数流占位工具 part：pending 且 input 未解析、只有（可能为空的）inputRaw。 */
function isPendingToolInput(part: ToolPart): boolean {
  return part.state.input === undefined
    && part.state.status === 'pending'
    && part.state.inputRaw !== undefined
}

function findLastAssistantIdx(messages: ZCodeMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].info.role === 'assistant') return i
  }
  return -1
}

// ============ 子代理工具事件分流（刷屏修复核心）============
// zcode.cjs ETn：子代理内部工具事件用父会话 sessionId 转发（进度透传），
// payload 带 source:"subagent" + parentToolCallId/childSessionId 等归属字段。
// 这些事件不进主聊天消息 parts（否则每个 Read/Bash 都变工具卡刷屏，
// turn 结束重拉后又消失——持久化归属子会话），改为按 parentToolCallId
// 聚合到独立的 subagentActivities，供底部子代理栏与详情弹窗使用。

/** 判断 tool.updated payload 是否子代理转发事件（source 标记，childSessionId 兜底）*/
export function isSubagentToolEvent(payload: StreamEventPayload): boolean {
  const p = payload as ToolUpdatedPayload
  return p.source === 'subagent' || !!p.childSessionId
}

/**
 * session.updated(subagent.lifecycle)：子代理 spawn/stop 时推给父会话的通知
 * （zcode.cjs 事件类型映射 default → "session.updated"）。spawned 在子会话
 * 第一个事件前到达且携带 childSessionId —— 前端据此注册子会话，后续其原生
 * 事件流（含 AI 文本增量）即可实时归约成完整对话，无需 resume。
 */
export interface SubagentLifecyclePayload {
  kind: 'subagent.lifecycle'
  phase: 'spawned' | 'stopped'
  agentId: string
  agentType?: string
  childSessionId: string
  parentToolCallId?: string
  background?: boolean
  status?: string
}

/** 是 subagent.lifecycle 则返回结构化 payload，否则 null */
export function asSubagentLifecycle(payload: StreamEventPayload): SubagentLifecyclePayload | null {
  const p = payload as Partial<SubagentLifecyclePayload>
  if (p && p.kind === 'subagent.lifecycle'
    && typeof p.childSessionId === 'string' && typeof p.agentId === 'string') {
    return p as SubagentLifecyclePayload
  }
  return null
}

/**
 * session.updated 的目标模式 payload（2026-09 diag-goal.py 实测）：
 * target 变化（set/status_updated/cleared/usage_accounted/run_started/
 * run_finished/summary_updated）经 legacy 事件流以 session.updated 类型推送，
 * payload = {action, source: command|tool|runtime, target, previousTarget?}。
 * 目标清除时 target 为 null（action=cleared）。
 */
export interface GoalTargetPayload {
  action: 'set' | 'status_updated' | 'cleared' | 'usage_accounted' | 'run_started' | 'run_finished' | 'summary_updated' | string
  source?: string
  target: {
    targetID?: string
    sessionId?: string
    objective?: string
    summaryTitle?: string | null
    status?: 'active' | 'paused' | 'budget_limited' | 'complete' | string
    tokenBudget?: number | null
    tokensUsed?: number
    timeUsedSeconds?: number
    [key: string]: unknown
  } | null
  previousTarget?: GoalTargetPayload['target']
}

/** 是目标模式 payload（有 action+target 键）则返回结构化 payload，否则 null */
export function asGoalTargetPayload(payload: StreamEventPayload): GoalTargetPayload | null {
  const p = payload as Partial<GoalTargetPayload>
  if (p && typeof p.action === 'string' && 'target' in p
    && (p.target === null || typeof p.target === 'object')) {
    return p as GoalTargetPayload
  }
  return null
}

/**
 * 把一个子代理 tool.updated 事件累积到 activities（纯函数，不可变更新）。
 * scheduled/started → 建/更新 ToolPart（子代理事件内联完整 input，无 inputOmitted）；
 * result/error → 收尾；任何 kind 都顺带补齐归属元信息与聚合状态。
 */
export function applySubagentToolEvent(
  activities: SubagentActivity[],
  payload: StreamEventPayload,
  timestamp: number,
): SubagentActivity[] {
  // input 显式收窄（索引签名兜底会把 p.input 收成 {}，无法赋给 ToolState.input）
  const p = payload as ToolUpdatedPayload & { input?: Record<string, unknown> }
  const key = p.parentToolCallId || p.agentId || ''
  const callId = p.toolCallId
  if (!key || !callId) return activities

  const idx = activities.findIndex((a) => a.key === key)
  const cur: SubagentActivity = idx >= 0
    ? activities[idx]
    : { key, status: 'running', tools: [], lastUpdate: timestamp, startedAt: timestamp }

  // 补齐归属元信息（任意事件都可能首次携带）
  const merged: SubagentActivity = {
    ...cur,
    ...(p.agentId && !cur.agentId ? { agentId: p.agentId } : {}),
    ...(p.agentType && !cur.agentType ? { agentType: p.agentType } : {}),
    ...(p.description && !cur.description ? { description: p.description } : {}),
    ...(p.childSessionId && !cur.childSessionId ? { childSessionId: p.childSessionId } : {}),
    ...(p.background && !cur.background ? { background: true } : {}),
    lastUpdate: timestamp,
  }

  const tools = [...merged.tools]
  const tIdx = tools.findIndex((t) => t.callID === callId)

  if (p.kind === 'scheduled' || p.kind === 'started') {
    const status = p.kind === 'started' ? 'running' : 'pending'
    if (tIdx >= 0) {
      tools[tIdx] = {
        ...tools[tIdx],
        state: { ...tools[tIdx].state, status, ...(p.input ? { input: p.input } : {}) },
      }
    } else {
      tools.push({
        type: 'tool',
        callID: callId,
        tool: p.toolName || 'unknown',
        state: {
          status,
          title: p.toolName,
          ...(p.input ? { input: p.input } : {}),
          ...(p.startedAt ? { time: { start: p.startedAt } } : {}),
        },
      })
    }
  } else if (p.kind === 'result' || p.kind === 'error') {
    const isError = p.kind === 'error' || p.result?.success === false
    if (tIdx >= 0) {
      const prevTime = tools[tIdx].state.time
      tools[tIdx] = {
        ...tools[tIdx],
        state: {
          ...tools[tIdx].state,
          status: isError ? 'error' : 'completed',
          ...(p.result?.content ? { output: p.result.content } : {}),
          ...(p.result?.error ? { error: { message: p.result.error } } : {}),
          time: { start: prevTime?.start ?? timestamp, end: timestamp },
        },
      }
    }
  }
  // progress：无新信息，忽略

  const next: SubagentActivity = { ...merged, tools }
  if (idx >= 0) {
    const copy = [...activities]
    copy[idx] = next
    return copy
  }
  return [...activities, next]
}

/**
 * 父会话 Agent 工具本身的 result 事件（非 source=subagent）到达时，
 * 对应子代理活动即时收尾——比 session/subagents RPC 刷新更早反映完成状态。
 */
export function markActivityOutcome(
  activities: SubagentActivity[],
  key: string,
  failed: boolean,
  timestamp: number,
): SubagentActivity[] {
  return activities.map((a) => a.key === key && a.status === 'running'
    ? { ...a, status: failed ? 'failed' : 'completed', lastUpdate: timestamp, endedAt: timestamp }
    : a)
}

/**
 * 合成 task-notification 消息 → 收尾对应子代理活动（幂等，仅 running 可翻转）。
 * session/subscribe 事件流实测不带 subagent.lifecycle（2026-08-20 idea.log/zcode.cjs
 * 取证），后台子代理完成在转录里的唯一痕迹是这条通知消息（tool-use-id = 父会话
 * Agent 工具 callID = 活动 key）；子会话流与生命周期钩子都错过的场合（如重启
 * 恢复出 running 活动），消息重拉时在此自愈。后台 Bash 任务的 tool-use-id 不在
 * activities 里，markActivityOutcome 天然不命中，无副作用。
 */
export function finalizeActivitiesFromNotifications(
  activities: SubagentActivity[],
  messages: ZCodeMessage[],
  timestamp: number,
): SubagentActivity[] {
  if (!activities.some((a) => a.status === 'running')) return activities
  let next = activities
  for (const msg of messages) {
    if (msg.info?.role !== 'user' || !isAgentNotification(msg.info)) continue
    const textPart = msg.parts.find((p) => p.type === 'text') as { text?: string } | undefined
    const text = typeof textPart?.text === 'string' ? textPart.text : ''
    if (!text) continue
    const parsed = parseNotificationText(text)
    if (parsed.kind !== 'task' || !parsed.toolUseId) continue
    const failed = parsed.status !== undefined
      && !['completed', 'succeeded', 'success'].includes(parsed.status)
    next = markActivityOutcome(next, parsed.toolUseId, failed, timestamp)
  }
  return next
}

/**
 * turn 结束兜底：把所有还在 pending/running 的 tool part 标记为 completed。
 *
 * 某些控制流工具（ExitPlanMode、AskUserQuestion 等）在异常路径下可能既不发
 * tool.updated(kind:result) 也不发 kind:batch，导致工具永远停在 pending/running。
 * turn 结束是确定性的收尾点——此时未完成的工具必然已经结束（只是事件丢了）。
 */
function finalizePendingTools(messages: ZCodeMessage[], timestamp: number): ZCodeMessage[] {
  let changed = false
  const newMessages = messages.map((msg) => {
    if (msg.info.role !== 'assistant') return msg
    let partsChanged = false
    const parts = msg.parts.map((part) => {
      if (part.type === 'tool') {
        const st = part.state.status
        if (st !== 'pending' && st !== 'running') return part
        partsChanged = true
        const prevTime = part.state.time
        return {
          ...part,
          state: {
            ...part.state,
            status: 'completed' as const,
            time: { start: prevTime?.start ?? Date.now(), end: timestamp },
          },
        }
      }
      // turn 结束 = 思考必然已结束（即使收尾事件丢失），补上思考计时终点
      if (part.type === 'reasoning' && part.time?.start && !part.time.end) {
        partsChanged = true
        return { ...part, time: { start: part.time.start, end: timestamp } }
      }
      return part
    })
    if (!partsChanged) return msg
    changed = true
    return { ...msg, parts }
  })
  return changed ? newMessages : messages
}

// ============ steer 引导式插队（2026-09-07 diag-steer 探针定案）============
// turn.steerQueued 载荷（pendingInputId/input/inputPreview/inputSize/commandKind?/
// delivery/targetTurnId/queueLength/intent?）不解析——queueLength 无 UI 消费，
// 事件走 store 默认忽略；降级检测若将来需要，载荷形状以探针文档为准。

/**
 * turn.steerDrained payload.drainedInputs → 注入消息列表。
 * payload = {pendingInputIds, targetTurnId, injectedMessageIds, drainedInputs?:
 *            [{pendingInputId, messageId, text, delivery?, ...}]}；drainedInputs
 * 是可选字段，缺失时回退 pending 文本由 store 层兜底。
 */
export interface SteerDrainedInput {
  messageId: string
  text: string
}

export function asSteerDrainedInputs(payload: StreamEventPayload): SteerDrainedInput[] {
  const p = payload as Partial<{ drainedInputs: unknown }> | null
  if (!p || !Array.isArray(p.drainedInputs)) return []
  const out: SteerDrainedInput[] = []
  for (const d of p.drainedInputs as Array<Record<string, unknown>>) {
    if (d && typeof d.messageId === 'string' && typeof d.text === 'string') {
      out.push({ messageId: d.messageId, text: d.text })
    }
  }
  return out
}

/**
 * 注入 user 气泡（纯函数，不可变更新）。幂等：id 命中即跳过——steerDrained 与
 * 回合结束的全量重拉可能先后到达，重拉是权威替换，这里只保证流式期间不重复。
 *
 * 位置语义：追加尾部。服务端权威序（diag-steer3 取证）为 [.., u1, assistant(前段),
 * u2注入, assistant(后段)]——调用时机在流式壳封口之后，尾部即 u2 的正确槽位。
 */
export function appendSteerUserMessages(
  messages: ZCodeMessage[],
  entries: SteerDrainedInput[],
  sessionId?: string,
  timestamp?: number,
): ZCodeMessage[] {
  if (entries.length === 0) return messages
  const known = new Set(messages.map((m) => m.info.id))
  const add = entries
    .filter((e) => !known.has(e.messageId))
    .map((e): ZCodeMessage => ({
      info: { role: 'user', time: { created: timestamp ?? Date.now() }, id: e.messageId, sessionID: sessionId ?? '' },
      parts: e.text ? [{ type: 'text', text: e.text }] : [],
    }))
  return add.length > 0 ? [...messages, ...add] : messages
}
