/**
 * 压缩记录聚合（上下文明细「压缩记录」页）
 *
 * 服务端把一次压缩拆成两处 part：
 *   - marker 消息上的 timeline(context_compaction)：pre/post/truePost + 触发方式 + 边界 id；
 *   - marker/摘要消息上的 compaction：auto/trigger/compactReason + compactBoundary
 *     （summarizedMessageCount / keptMessageCount / autoCompactThreshold / willRetriggerNextTurn）。
 * 两处用 boundaryId 关联（缺省时同一消息内合并），这里归一成一条可展示记录。
 *
 * truePost = 模型真实上下文（压缩后真正进入下一轮的 token）；post 是名义值，
 * 两者可能差很多（实测 371.5K → 名义 368.3K / 真实 23.4K），展示与缩减率一律用 truePost。
 */

import type { CompactionPart, TimelinePart, ZCodeMessage } from '@/types/messages'

export interface CompactionRecord {
  key: string
  time: number | null
  preTokens: number | null
  /** 压缩后模型真实上下文 */
  postTokens: number | null
  /** 服务端名义 post（与真实值可能不同，仅作补充信息）*/
  nominalPostTokens: number | null
  trigger: string | null
  auto: boolean | null
  phase: string | null
  reason: string | null
  summarized: number | null
  kept: number | null
  willRetrigger: boolean | null
  threshold: number | null
}

function firstNum(...values: Array<number | undefined | null>): number | null {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return null
}

function firstStr(...values: Array<string | undefined | null>): string | null {
  for (const v of values) {
    if (typeof v === 'string' && v.length > 0) return v
  }
  return null
}

/** compaction part 的 time 在 [key:string]: unknown 里，安全取 start */
function compactionPartTime(part: CompactionPart): number | null {
  const time = (part as { time?: { start?: unknown } }).time
  return typeof time?.start === 'number' && Number.isFinite(time.start) ? time.start : null
}

/** 从消息流里收集压缩记录（按时间升序；同一次压缩的 timeline/compaction 合并）*/
export function collectCompactions(messages: ZCodeMessage[] | null | undefined): CompactionRecord[] {
  if (!messages || messages.length === 0) return []
  const byKey = new Map<string, CompactionRecord>()

  const ensure = (key: string, time: number | null): CompactionRecord => {
    const hit = byKey.get(key)
    if (hit) {
      if (hit.time == null && time != null) hit.time = time
      return hit
    }
    const rec: CompactionRecord = {
      key,
      time,
      preTokens: null,
      postTokens: null,
      nominalPostTokens: null,
      trigger: null,
      auto: null,
      phase: null,
      reason: null,
      summarized: null,
      kept: null,
      willRetrigger: null,
      threshold: null,
    }
    byKey.set(key, rec)
    return rec
  }

  for (const message of messages) {
    const messageId = message.info.id
    const messageTime = message.info.time?.created ?? null
    const timelines = message.parts.filter((p): p is TimelinePart => p.type === 'timeline' && p.timelineType === 'context_compaction')
    const compactions = message.parts.filter((p): p is CompactionPart => p.type === 'compaction')

    for (let i = 0; i < timelines.length; i++) {
      const part = timelines[i]
      const boundaryId = firstStr(part.boundaryId)
      const key = boundaryId ?? `msg:${messageId}:${i}`
      const rec = ensure(key, firstNum(part.time?.start, messageTime))
      rec.preTokens = firstNum(rec.preTokens, part.preCompactTokenCount)
      rec.postTokens = firstNum(rec.postTokens, part.truePostCompactTokenCount, part.postCompactTokenCount)
      rec.nominalPostTokens = firstNum(rec.nominalPostTokens, part.postCompactTokenCount)
      rec.trigger = firstStr(rec.trigger, part.trigger)
      rec.phase = firstStr(rec.phase, part.phase)
      rec.reason = firstStr(rec.reason, part.compactReason)
    }

    for (let i = 0; i < compactions.length; i++) {
      const part = compactions[i]
      const boundary = part.compactBoundary
      const boundaryId = firstStr(boundary?.boundaryId, part.boundaryId)
      // 没有 boundaryId 时：同一消息内已有 timeline 记录就并进去，否则按消息 id 建记录
      const fallbackKey = timelines.length === 1 ? `msg:${messageId}:0` : `msg:${messageId}:compaction:${i}`
      const key = boundaryId ?? fallbackKey
      const rec = ensure(key, firstNum(compactionPartTime(part), messageTime))
      rec.preTokens = firstNum(rec.preTokens, boundary?.preCompactTokenCount)
      rec.postTokens = firstNum(rec.postTokens, boundary?.truePostCompactTokenCount, boundary?.postCompactTokenCount)
      rec.nominalPostTokens = firstNum(rec.nominalPostTokens, boundary?.postCompactTokenCount)
      rec.trigger = firstStr(rec.trigger, boundary?.trigger, part.trigger)
      rec.auto = typeof part.auto === 'boolean' ? part.auto : (rec.trigger === 'auto' ? true : rec.trigger ? false : rec.auto)
      rec.phase = firstStr(rec.phase, boundary?.phase, part.phase)
      rec.reason = firstStr(rec.reason, boundary?.compactReason, part.compactReason)
      rec.summarized = firstNum(rec.summarized, boundary?.summarizedMessageCount)
      rec.kept = firstNum(rec.kept, boundary?.keptMessageCount)
      rec.willRetrigger = typeof boundary?.willRetriggerNextTurn === 'boolean'
        ? boundary.willRetriggerNextTurn
        : rec.willRetrigger
      rec.threshold = firstNum(rec.threshold, boundary?.autoCompactThreshold)
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.time == null && b.time == null) return 0
    if (a.time == null) return 1
    if (b.time == null) return -1
    return a.time - b.time
  })
}

/** 压缩缩减比例（pre → 真实 post）；pre 无效时返回 null */
export function compactionReduction(rec: Pick<CompactionRecord, 'preTokens' | 'postTokens'>): number | null {
  if (rec.preTokens == null || rec.postTokens == null || rec.preTokens <= 0) return null
  if (rec.postTokens >= rec.preTokens) return 0
  return (rec.preTokens - rec.postTokens) / rec.preTokens
}