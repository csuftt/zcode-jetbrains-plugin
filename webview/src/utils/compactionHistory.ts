/**
 * 压缩记录聚合（上下文明细「压缩记录」页）
 *
 * 服务端把一次压缩拆成三处 part（4.x 实测）：
 *   - marker 消息上的 timeline(context_compaction)：
 *       pre/post/truePost + trigger + boundaryId + time.start/end，字段全在顶层；
 *   - marker 消息上的 compaction：顶层只有 auto/reason/summaryMessageId，
 *       boundaryId/token 计数/trigger/phase/timelineStatus 在 `metadata` 里；
 *   - 摘要消息上的 compaction：同上（4.x 的 wire 不再带 compactBoundary）。
 * 三者用 boundaryId（缺省时 operationId）关联，这里归一成一条可展示记录。
 *
 * 旧 CLI 的形态（compaction part 顶层 boundaryId/token 字段 + compactBoundary
 * 完整对象）继续兼容读取——字段取第一个有效值，新旧两代都能落到同一条记录。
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

function firstNum(...values: Array<unknown>): number | null {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return null
}

function firstStr(...values: Array<unknown>): string | null {
  for (const v of values) {
    if (typeof v === 'string' && v.length > 0) return v
  }
  return null
}

function firstBool(...values: Array<unknown>): boolean | null {
  for (const v of values) {
    if (typeof v === 'boolean') return v
  }
  return null
}

/** 压缩进行中的 timeline 状态：记录页只收终态，避免半截记录出现在历史里 */
const IN_FLIGHT_STATUSES = new Set(['started', 'retrying'])

/** 一次压缩的终态时间：优先完成时刻（与摘要卡时间一致），其次开始/落库时间 */
function terminalTime(start: number | null, end: number | null, messageTime: number | null): number | null {
  return end ?? start ?? messageTime
}

/** 从消息流里收集压缩记录（按时间升序；同一次压缩的多 part 合并）*/
export function collectCompactions(messages: ZCodeMessage[] | null | undefined): CompactionRecord[] {
  if (!messages || messages.length === 0) return []
  const byKey = new Map<string, CompactionRecord>()
  // 同一次压缩的三个 part 在 wire 上带的关联键并不一致：
  //   timeline / marker 侧有 boundaryId（marker 的 compaction part 还有 operationId），
  //   摘要消息上的 compaction part 只有 operationId —— boundaryId 藏在服务端被剥掉的
  //   compactBoundary 里，wire 上不存在。
  // 只按 boundaryId ?? operationId 建键会把摘要侧 part 拆成第二条空记录（自动压缩
  // 记录重复、`- → -`），所以三种关联键各建一张索引，任意一个命中就并入同一条。
  const byBoundary = new Map<string, CompactionRecord>()
  const byOperation = new Map<string, CompactionRecord>()
  const bySummaryMsg = new Map<string, CompactionRecord>()

  const linkIds = (
    rec: CompactionRecord,
    ids: { boundaryId: string | null; operationId: string | null; summaryMessageId: string | null },
  ): void => {
    if (ids.boundaryId != null) byBoundary.set(ids.boundaryId, rec)
    if (ids.operationId != null) byOperation.set(ids.operationId, rec)
    if (ids.summaryMessageId != null) bySummaryMsg.set(ids.summaryMessageId, rec)
  }

  const findLinked = (
    ids: { boundaryId: string | null; operationId: string | null },
    messageId: string,
  ): CompactionRecord | undefined =>
    (ids.boundaryId != null ? byBoundary.get(ids.boundaryId) : undefined) ??
    (ids.operationId != null ? byOperation.get(ids.operationId) : undefined) ??
    // 摘要侧 part 挂在摘要消息上，而 marker 侧 part 记了 summaryMessageId 指向它
    bySummaryMsg.get(messageId)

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
      const status = firstStr(part.status)
      if (status != null && IN_FLIGHT_STATUSES.has(status)) continue
      const boundaryId = firstStr(part.boundaryId)
      const operationId = firstStr(part.operationId)
      const ids = { boundaryId, operationId, summaryMessageId: firstStr(part.summaryMessageId) }
      const key = boundaryId ?? operationId ?? `msg:${messageId}:${i}`
      const start = firstNum(part.time?.start)
      const time = terminalTime(start, firstNum(part.time?.end), messageTime)
      const rec = findLinked(ids, messageId) ?? ensure(key, time)
      if (rec.time == null && time != null) rec.time = time
      linkIds(rec, ids)
      rec.preTokens = firstNum(rec.preTokens, part.preCompactTokenCount)
      rec.postTokens = firstNum(rec.postTokens, part.truePostCompactTokenCount, part.postCompactTokenCount)
      rec.nominalPostTokens = firstNum(rec.nominalPostTokens, part.postCompactTokenCount)
      rec.trigger = firstStr(rec.trigger, part.trigger)
      rec.phase = firstStr(rec.phase, part.phase)
      rec.reason = firstStr(rec.reason, part.compactReason)
    }

    for (let i = 0; i < compactions.length; i++) {
      const part = compactions[i]
      // 新旧两代 wire：4.x 的元数据在 metadata 里，旧 CLI 在顶层 + compactBoundary
      const meta = part.metadata
      const boundary = part.compactBoundary
      const status = firstStr(meta?.timelineStatus, part.timelineStatus)
      if (status != null && IN_FLIGHT_STATUSES.has(status)) continue
      const boundaryId = firstStr(boundary?.boundaryId, meta?.boundaryId, part.boundaryId)
      const operationId = firstStr(meta?.operationId, part.operationId)
      const ids = {
        boundaryId,
        operationId,
        summaryMessageId: firstStr(meta?.summaryMessageId, part.summaryMessageId),
      }
      // 没有 boundaryId/operationId 时：同一消息内已有 timeline 记录就并进去，否则按消息 id 建记录
      const fallbackKey = timelines.length === 1 ? `msg:${messageId}:0` : `msg:${messageId}:compaction:${i}`
      const start = firstNum(meta?.startedAt, part.time?.start)
      const end = firstNum(meta?.endedAt, part.time?.end)
      const time = terminalTime(start, end, messageTime)
      const rec = findLinked(ids, messageId) ?? ensure(boundaryId ?? operationId ?? fallbackKey, time)
      if (rec.time == null && time != null) rec.time = time
      linkIds(rec, ids)
      rec.preTokens = firstNum(rec.preTokens, boundary?.preCompactTokenCount, meta?.preCompactTokenCount, part.preCompactTokenCount)
      rec.postTokens = firstNum(
        rec.postTokens,
        boundary?.truePostCompactTokenCount,
        meta?.truePostCompactTokenCount,
        part.truePostCompactTokenCount,
        boundary?.postCompactTokenCount,
        meta?.postCompactTokenCount,
        part.postCompactTokenCount,
      )
      rec.nominalPostTokens = firstNum(
        rec.nominalPostTokens,
        boundary?.postCompactTokenCount,
        meta?.postCompactTokenCount,
        part.postCompactTokenCount,
      )
      rec.trigger = firstStr(rec.trigger, boundary?.trigger, meta?.trigger, part.trigger)
      rec.auto = firstBool(part.auto, meta?.auto) ?? rec.auto
      rec.phase = firstStr(rec.phase, boundary?.phase, meta?.phase, part.phase)
      rec.reason = firstStr(rec.reason, boundary?.compactReason, meta?.compactReason, part.compactReason)
      rec.summarized = firstNum(rec.summarized, boundary?.summarizedMessageCount, meta?.summarizedMessageCount)
      rec.kept = firstNum(rec.kept, boundary?.keptMessageCount, meta?.keptMessageCount)
      rec.willRetrigger = firstBool(boundary?.willRetriggerNextTurn, meta?.willRetriggerNextTurn) ?? rec.willRetrigger
      rec.threshold = firstNum(rec.threshold, boundary?.autoCompactThreshold, meta?.autoCompactThreshold)
    }
  }

  // 只有 timeline（没有 compaction part）的记录也按 trigger 归类自动/手动——
  // 旧实现留 null 会被 UI 渲染成「手动」，自动压缩的标记行被误读成手动
  for (const rec of byKey.values()) {
    if (rec.auto == null && rec.trigger != null) {
      rec.auto = rec.trigger === 'auto' ? true : rec.trigger === 'manual' ? false : null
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