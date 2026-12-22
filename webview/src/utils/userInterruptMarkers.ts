/**
 * 用户主动中断标记：助手消息一旦被用户点停止中断，气泡底部显示暗红提示。
 *
 * 实时：stopStreaming 立即标记当前助手段，并由服务端 interrupt_marker 或快照回填
 * 落到最终消息 id；本地 KV 记住最终 id，服务端冷读过滤隐藏标记时仍可跨重启显示。
 * 自动压缩/编辑重放的停止直接发 op=stop，不走本标记。
 */
import type { ZCodeMessage } from '@/types/messages'
import { getPersisted, setPersisted } from './persist'
import {
  isAgentNotification,
  isCompactSummaryMessage,
  isHiddenSyntheticMessage,
  isInterruptMarkerMessage,
} from './parseNotification'

const KEY = 'zcode.userInterrupt.markers'
const MAX_MARKERS = 500

export interface PendingManualStop {
  /** stopStreaming 点击时刻（与快照助手行 created 比较兜底映射最终 id）*/
  at: number
  /** 当前流式壳的 turnId（若已知，优先按回合归属匹配）*/
  turnId?: string
}

export function readUserInterruptMarkers(): string[] {
  const raw = getPersisted(KEY)
  if (!raw) return []
  try {
    const arr: unknown = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function addUserInterruptMarkers(ids: string[]): string[] {
  const cur = readUserInterruptMarkers()
  const next = [...cur]
  for (const id of ids) if (id && !next.includes(id)) next.push(id)
  const trimmed = next.length > MAX_MARKERS ? next.slice(-MAX_MARKERS) : next
  if (trimmed.length !== cur.length || trimmed.some((id, i) => id !== cur[i])) {
    setPersisted(KEY, JSON.stringify(trimmed))
  }
  return trimmed
}

/** 点击停止时定位当前回合的助手气泡：流式壳优先，steer 后无新壳时回到 steer 前的段 */
export function pickActiveAssistantForStop(
  messages: readonly ZCodeMessage[],
  streamingMessageId: string | null,
  steeredIds: readonly string[],
): number {
  if (streamingMessageId) {
    const idx = messages.findIndex((m) => m.info.id === streamingMessageId && m.info.role === 'assistant')
    if (idx >= 0) return idx
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].info.role !== 'assistant') continue
    for (let j = i + 1; j < messages.length; j++) {
      const info = messages[j].info
      if (
        info.role === 'user'
        && info.synthetic !== true
        && !isAgentNotification(info)
        && !isCompactSummaryMessage(info)
        && !steeredIds.includes(info.id)
      ) {
        return -1 // 新用户轮已开始、助手尚未输出：不把上一轮助手误标为中断
      }
    }
    return i
  }
  return -1
}

/** 快照里从 interrupt_marker 向前找归属的助手行；真实 user / 压缩摘要为轮界 */
function assistantBeforeMarker(
  raw: readonly ZCodeMessage[],
  markerIdx: number,
  steeredIds: readonly string[],
): number {
  for (let i = markerIdx - 1; i >= 0; i--) {
    const info = raw[i].info
    if (isHiddenSyntheticMessage(info) || isAgentNotification(info)) continue
    if (info.role === 'assistant') return i
    if (info.role === 'user') {
      if (steeredIds.includes(info.id)) continue
      return -1
    }
  }
  return -1
}

function pendingStopTarget(
  raw: readonly ZCodeMessage[],
  pending: PendingManualStop,
): number {
  if (pending.turnId) {
    for (let i = raw.length - 1; i >= 0; i--) {
      const info = raw[i].info
      if (info.role !== 'assistant') continue
      const anchorTurn = (info.anchor as { turnId?: unknown } | undefined)?.turnId
      if (anchorTurn === pending.turnId || info.turnId === pending.turnId) return i
    }
  }
  // RPC 可能不返回 anchor：取点击停止前已创建的最后一条助手行（快照刚到达时即当前中断段）
  for (let i = raw.length - 1; i >= 0; i--) {
    const info = raw[i].info
    if (info.role !== 'assistant') continue
    if ((info.time?.created ?? 0) <= pending.at + 2000) return i
  }
  return -1
}

/**
 * 标记快照中的用户中断助手行。返回新数组（命中的行 info.userInterrupted=true），
 * 后续 mergeTurnMessages 合并 step 行时会把标记并到整轮消息。
 */
export function markSnapshotUserInterruptions(
  raw: readonly ZCodeMessage[],
  options: { steeredIds: readonly string[]; pendingStop?: PendingManualStop | null; systemStoppedAt?: number | null },
): ZCodeMessage[] {
  const marked = new Set<number>()
  let sawMarker = false
  for (let i = 0; i < raw.length; i++) {
    if (!isInterruptMarkerMessage(raw[i].info)) continue
    sawMarker = true
    // 自动压缩/编辑重放等系统发起的 stop 也会产生同一中断标记：接近系统发令时刻的标记
    // 不冒充用户中断（只有本会话没有手动停止 pending 时才允许抑制）
    const markerAt = raw[i].info.time?.created
    if (
      options.systemStoppedAt != null
      && markerAt != null
      && Math.abs(markerAt - options.systemStoppedAt) < 15_000
    ) {
      continue
    }
    const target = assistantBeforeMarker(raw, i, options.steeredIds)
    if (target >= 0) marked.add(target)
  }
  // 老版本 CLI 或服务端冷读过滤了隐藏标记：用本地点停止记录兜底
  if (!sawMarker && options.pendingStop) {
    const target = pendingStopTarget(raw, options.pendingStop)
    if (target >= 0) marked.add(target)
  }
  if (marked.size === 0) return raw.slice()
  return raw.map((m, i) =>
    marked.has(i) ? { ...m, info: { ...m.info, userInterrupted: true } } : m,
  )
}

/** 快照落地后的站内持久集合：新标出的最终助手 id 并入 KV，返回合并后的完整列表 */
export function persistSnapshotInterruptions(
  visibleMessages: readonly ZCodeMessage[],
  currentIds: string[],
): { ids: string[]; changed: boolean } {
  const finalIds = visibleMessages
    .filter((m) => m.info.role === 'assistant' && m.info.userInterrupted)
    .map((m) => m.info.id)
  if (finalIds.length === 0) return { ids: currentIds, changed: false }
  const next = addUserInterruptMarkers(finalIds)
  return { ids: next, changed: next.length !== currentIds.length || next.some((id, i) => id !== currentIds[i]) }
}