/**
 * 压缩记录聚合测试：timeline + compaction 同一 boundaryId 合并、按时间排序、
 * truePost 口径、willRetrigger/摘要条数/触发方式透传。
 */
import { describe, it, expect } from 'vitest'
import { collectCompactions, compactionReduction } from '@/utils/compactionHistory'
import type { ZCodeMessage } from '@/types/messages'

function msg(id: string, created: number, parts: ZCodeMessage['parts']): ZCodeMessage {
  return { info: { id, role: 'assistant', time: { created } }, parts }
}

describe('collectCompactions', () => {
  it('同 boundaryId 的 timeline/compaction 合并为一条', () => {
    const messages: ZCodeMessage[] = [
      msg('m1', 1000, [
        {
          type: 'timeline',
          timelineType: 'context_compaction',
          boundaryId: 'b1',
          preCompactTokenCount: 1000,
          postCompactTokenCount: 900,
          truePostCompactTokenCount: 200,
          trigger: 'auto',
          time: { start: 1000 },
        } as never,
        {
          type: 'compaction',
          boundaryId: 'b1',
          auto: true,
          trigger: 'auto',
          phase: 'mid_turn',
          compactReason: 'context_limit',
          compactBoundary: {
            boundaryId: 'b1',
            summarizedMessageCount: 40,
            keptMessageCount: 2,
            autoCompactThreshold: 900,
            willRetriggerNextTurn: false,
          },
        } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs).toHaveLength(1)
    const r = recs[0]
    expect(r.preTokens).toBe(1000)
    expect(r.postTokens).toBe(200)
    expect(r.nominalPostTokens).toBe(900)
    expect(r.auto).toBe(true)
    expect(r.trigger).toBe('auto')
    expect(r.phase).toBe('mid_turn')
    expect(r.reason).toBe('context_limit')
    expect(r.summarized).toBe(40)
    expect(r.kept).toBe(2)
    expect(r.threshold).toBe(900)
    expect(r.willRetrigger).toBe(false)
    expect(compactionReduction(r)).toBeCloseTo(0.8, 5)
  })

  it('摘要消息上的 compaction part（boundary 无 timeline）也会生成记录', () => {
    const messages: ZCodeMessage[] = [
      msg('m2', 500, [
        {
          type: 'compaction',
          auto: false,
          trigger: 'manual',
          compactBoundary: {
            boundaryId: 'b2',
            preCompactTokenCount: 500,
            truePostCompactTokenCount: 50,
            summarizedMessageCount: 9,
          },
        } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs).toHaveLength(1)
    expect(recs[0].postTokens).toBe(50)
    expect(recs[0].auto).toBe(false)
    expect(compactionReduction(recs[0])).toBeCloseTo(0.9, 5)
  })

  it('按时间升序，多个记录独立', () => {
    const messages: ZCodeMessage[] = [
      msg('later', 2000, [
        { type: 'timeline', timelineType: 'context_compaction', boundaryId: 'b2', preCompactTokenCount: 800, truePostCompactTokenCount: 100 } as never,
      ]),
      msg('earlier', 1000, [
        { type: 'timeline', timelineType: 'context_compaction', boundaryId: 'b1', preCompactTokenCount: 900, truePostCompactTokenCount: 90 } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs.map((r) => r.time)).toEqual([1000, 2000])
    expect(recs.map((r) => r.key)).toEqual(['b1', 'b2'])
  })

  it('无压缩消息返回空', () => {
    expect(collectCompactions([])).toEqual([])
    expect(collectCompactions([msg('x', 1, [{ type: 'text', text: 'hi' }])])).toEqual([])
  })

  it('缩减率：pre 无效/未减少时返回 null/0', () => {
    expect(compactionReduction({ preTokens: 0, postTokens: 1 })).toBeNull()
    expect(compactionReduction({ preTokens: null, postTokens: 1 })).toBeNull()
    expect(compactionReduction({ preTokens: 100, postTokens: 120 })).toBe(0)
  })

  // 4.x wire 实测形态：compaction part 的元数据在 metadata 里（顶层无 boundaryId/
  // token 字段），摘要消息上的 compactBoundary 不再上传——三处 part 必须合并成一条，
  // 且自动压缩要显示为「自动」而不是被 timeline-only 误标成「手动」。
  it('4.x wire：timeline + marker/metadata + 摘要/metadata 三处合一', () => {
    const messages: ZCodeMessage[] = [
      msg('marker', 1000, [
        {
          type: 'timeline',
          timelineType: 'context_compaction',
          display: 'separator',
          status: 'completed',
          trigger: 'auto',
          phase: 'mid_turn',
          compactReason: 'context_limit',
          boundaryId: 'b9',
          summaryMessageId: 'summary',
          preCompactTokenCount: 382798,
          postCompactTokenCount: 461730,
          truePostCompactTokenCount: 31482,
          time: { start: 1000, end: 1266000 },
        } as never,
        {
          type: 'compaction',
          auto: true,
          reason: undefined,
          metadata: {
            boundaryId: 'b9',
            trigger: 'auto',
            phase: 'mid_turn',
            compactReason: 'context_limit',
            operationId: 'cmp_9',
            timelineStatus: 'completed',
            startedAt: 1000,
            endedAt: 1266000,
            preCompactTokenCount: 382798,
            postCompactTokenCount: 461730,
            truePostCompactTokenCount: 31482,
          },
        } as never,
      ]),
      msg('summary', 1266000, [
        {
          type: 'compaction',
          auto: true,
          operationId: 'cmp_9',
          metadata: {
            boundaryId: 'b9',
            operationId: 'cmp_9',
            trigger: 'auto',
            timelineStatus: 'completed',
            preCompactTokenCount: 382798,
            truePostCompactTokenCount: 31482,
          },
        } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs).toHaveLength(1)
    const r = recs[0]
    expect(r.key).toBe('b9')
    expect(r.preTokens).toBe(382798)
    expect(r.postTokens).toBe(31482)
    expect(r.auto).toBe(true)
    expect(r.trigger).toBe('auto')
    expect(r.phase).toBe('mid_turn')
    expect(r.reason).toBe('context_limit')
    // 终态时间取完成时刻（与摘要卡一致）
    expect(r.time).toBe(1266000)
    expect(compactionReduction(r)).toBeCloseTo((382798 - 31482) / 382798, 3)
  })

  // 真实 4.x wire（2026-12-08 实测）：摘要消息上的 compaction part 只剩 operationId
  // （boundaryId 在 compactBoundary 里被服务端剥掉），timeline/marker 侧是 boundaryId。
  // 两边键不一致时曾把同一次自动压缩拆成「有数据 + `- → -`」两条记录。
  it('摘要侧 part 只有 operationId 时也并进同一条记录', () => {
    const messages: ZCodeMessage[] = [
      msg('marker', 1000, [
        {
          type: 'timeline',
          timelineType: 'context_compaction',
          status: 'completed',
          trigger: 'auto',
          phase: 'pre_request',
          compactReason: 'context_limit',
          operationId: 'cmp_10',
          boundaryId: 'b10',
          summaryMessageId: 'summary2',
          preCompactTokenCount: 322624,
          postCompactTokenCount: 331340,
          truePostCompactTokenCount: 29395,
          time: { start: 1000, end: 1266000 },
        } as never,
        {
          type: 'compaction',
          auto: true,
          trigger: 'auto',
          metadata: {
            boundaryId: 'b10',
            operationId: 'cmp_10',
            summaryMessageId: 'summary2',
            trigger: 'auto',
            timelineStatus: 'completed',
            startedAt: 1000,
            endedAt: 1266000,
            preCompactTokenCount: 322624,
            truePostCompactTokenCount: 29395,
          },
        } as never,
      ]),
      msg('summary2', 1266000, [
        {
          type: 'compaction',
          auto: true,
          operationId: 'cmp_10',
          metadata: {
            operationId: 'cmp_10',
            trigger: 'auto',
            phase: 'pre_request',
            compactReason: 'context_limit',
          },
        } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs).toHaveLength(1)
    expect(recs[0].preTokens).toBe(322624)
    expect(recs[0].postTokens).toBe(29395)
    expect(recs[0].auto).toBe(true)
    expect(recs[0].time).toBe(1266000)
  })

  it('摘要侧 part 连 operationId 都没有时按 summaryMessageId 挂到摘要消息上合并', () => {
    const messages: ZCodeMessage[] = [
      msg('marker', 1000, [
        {
          type: 'timeline',
          timelineType: 'context_compaction',
          status: 'completed',
          trigger: 'auto',
          boundaryId: 'b11',
          summaryMessageId: 'summary3',
          preCompactTokenCount: 900,
          truePostCompactTokenCount: 90,
          time: { start: 1000, end: 2000 },
        } as never,
      ]),
      msg('summary3', 2000, [
        { type: 'compaction', auto: true, metadata: { trigger: 'auto' } } as never,
      ]),
    ]
    const recs = collectCompactions(messages)
    expect(recs).toHaveLength(1)
    expect(recs[0].preTokens).toBe(900)
    expect(recs[0].postTokens).toBe(90)
  })

  it('无 compaction part 的 timeline 记录按 trigger 归类自动压缩', () => {
    const messages: ZCodeMessage[] = [
      msg('m3', 1000, [
        { type: 'timeline', timelineType: 'context_compaction', boundaryId: 'b3', trigger: 'auto', preCompactTokenCount: 900, truePostCompactTokenCount: 90 } as never,
      ]),
    ]
    expect(collectCompactions(messages)[0].auto).toBe(true)
  })

  it('压缩进行中（status=started）的标记不进历史记录', () => {
    const messages: ZCodeMessage[] = [
      msg('m4', 1000, [
        { type: 'timeline', timelineType: 'context_compaction', boundaryId: 'b4', status: 'started', trigger: 'auto', preCompactTokenCount: 900, time: { start: 1000 } } as never,
        {
          type: 'compaction',
          auto: true,
          metadata: { boundaryId: 'b4', operationId: 'cmp_4', timelineStatus: 'started', startedAt: 1000, preCompactTokenCount: 900 },
        } as never,
      ]),
    ]
    expect(collectCompactions(messages)).toEqual([])
  })
})