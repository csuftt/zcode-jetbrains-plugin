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
})