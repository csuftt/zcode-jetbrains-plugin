/**
 * 上下文构成分类聚合测试：合并「其他」/拆分 7 类、估算 token 分摊、空数据。
 */
import { describe, it, expect } from 'vitest'
import { aggregateContextBreakdown } from '@/utils/contextCategories'
import type { ContextBreakdownItem } from '@/types/messages'

const ITEMS: ContextBreakdownItem[] = [
  { source: 'messages', chars: 600 },
  { source: 'system_tool_schemas', chars: 200 },
  { source: 'mcp_tool_schemas', chars: 100 },
  { source: 'tool_prompt', chars: 50 },
  { source: 'meta_user_context', chars: 50 },
]

describe('aggregateContextBreakdown', () => {
  it('弹层视图：meta/toolPrompt 合并为「其他」', () => {
    const rows = aggregateContextBreakdown(ITEMS, { usedTokens: 1000, splitOther: false })
    expect(rows.map((r) => r.source)).toEqual([
      'messages',
      'system_tool_schemas',
      'mcp_tool_schemas',
      'other',
    ])
    const other = rows[3]
    expect(other.chars).toBe(100)
    expect(other.pct).toBeCloseTo(10, 5)
    expect(other.tokens).toBe(100)
  })

  it('明细视图：7 类分开', () => {
    const rows = aggregateContextBreakdown(ITEMS, { usedTokens: 1000, splitOther: true })
    expect(rows.map((r) => r.source)).toEqual([
      'messages',
      'system_tool_schemas',
      'mcp_tool_schemas',
      'tool_prompt',
      'meta_user_context',
    ])
    expect(rows.find((r) => r.source === 'tool_prompt')?.tokens).toBe(50)
    expect(rows.find((r) => r.source === 'meta_user_context')?.tokens).toBe(50)
  })

  it('估算 token 按字符占比分摊，合计等于 used', () => {
    const rows = aggregateContextBreakdown(ITEMS, { usedTokens: 333, splitOther: false })
    expect(rows.reduce((sum, r) => sum + (r.tokens ?? 0), 0)).toBe(333)
  })

  it('无 usedTokens 时 tokens 为 null', () => {
    const rows = aggregateContextBreakdown(ITEMS)
    expect(rows.every((r) => r.tokens == null)).toBe(true)
  })

  it('空输入返回空数组', () => {
    expect(aggregateContextBreakdown(null)).toEqual([])
    expect(aggregateContextBreakdown([])).toEqual([])
  })
})