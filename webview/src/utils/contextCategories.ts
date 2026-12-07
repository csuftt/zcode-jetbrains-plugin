/**
 * 上下文构成分类：展示元数据 + 聚合/估算（ContextRing 弹层与上下文明细共用）
 *
 * 数据源：`contextUsageBreakdown`（协议给出的 7 类 source + chars）。协议只给字符数，
 * 这里按「本回合已用 token × 类别字符占比」分摊出估算 token，供弹层显示
 * 「24.3万 · 74.7%」。数值口径与 ContextRing 注释一致，仅用于相对比较，不当作精确值。
 *
 * 两类视图：
 *   - 弹层（compact）：把占比很小的 meta_user_context/tool_prompt 合并为「其他」，
 *     保持既有 320px 弹层不长高；
 *   - 明细弹窗（splitOther）：7 类分开显示，配合说明/建议更像一个诊断面板。
 */

import type { ContextBreakdownItem, ContextSource } from '@/types/messages'

export interface ContextCategoryMeta {
  source: ContextSource
  labelKey: string
  color: string
}

/** 展示顺序沿用 ContextRing 既有顺序，避免弹层视觉回归 */
export const CONTEXT_CATEGORY_META: ContextCategoryMeta[] = [
  { source: 'messages', labelKey: 'usage.context.categories.messages', color: '#4a9eff' },
  { source: 'system_tool_schemas', labelKey: 'usage.context.categories.systemTools', color: '#b478f0' },
  { source: 'skills', labelKey: 'usage.context.categories.skills', color: '#2bb3a3' },
  { source: 'system_prompt', labelKey: 'usage.context.categories.systemPrompt', color: '#e09850' },
  { source: 'mcp_tool_schemas', labelKey: 'usage.context.categories.mcpTools', color: '#4caf50' },
  { source: 'tool_prompt', labelKey: 'usage.context.categories.toolPrompt', color: '#f59e0b' },
  { source: 'meta_user_context', labelKey: 'usage.context.categories.metaUserContext', color: '#8b5cf6' },
]

/** 弹层合并「其他」的成员（明细弹窗不合并）*/
const OTHER_SOURCES: ContextSource[] = ['meta_user_context', 'tool_prompt']
export const OTHER_META = {
  source: 'other' as const,
  labelKey: 'usage.context.categories.other',
  color: '#888888',
}

export interface ContextCategoryRow {
  source: ContextSource | 'other'
  labelKey: string
  color: string
  chars: number
  pct: number
  /** 估算 token；无上下文总量时为 null */
  tokens: number | null
}

/**
 * 聚合 breakdown 为展示行。
 * @param usedTokens 当前上下文已用 token（用于按字符占比分摊估算值）
 * @param splitOther true=7 类分开（明细弹窗）；false=合并 meta/toolPrompt 为「其他」（弹层）
 */
export function aggregateContextBreakdown(
  items: ContextBreakdownItem[] | null | undefined,
  opts: { usedTokens?: number | null; splitOther?: boolean } = {},
): ContextCategoryRow[] {
  if (!items || items.length === 0) return []
  const total = items.reduce((sum, it) => sum + (it.chars > 0 ? it.chars : 0), 0) || 1
  const bySource = new Map<ContextSource, number>()
  for (const it of items) {
    if (!(it.chars > 0)) continue
    bySource.set(it.source, (bySource.get(it.source) ?? 0) + it.chars)
  }

  const rows: ContextCategoryRow[] = []
  const push = (source: ContextSource | 'other', labelKey: string, color: string, chars: number) => {
    if (!(chars > 0)) return
    rows.push({
      source,
      labelKey,
      color,
      chars,
      pct: (chars / total) * 100,
      tokens: typeof opts.usedTokens === 'number' && opts.usedTokens > 0
        ? Math.round((opts.usedTokens * chars) / total)
        : null,
    })
  }

  for (const meta of CONTEXT_CATEGORY_META) {
    if (!opts.splitOther && OTHER_SOURCES.includes(meta.source)) continue
    push(meta.source, meta.labelKey, meta.color, bySource.get(meta.source) ?? 0)
  }
  if (!opts.splitOther) {
    const otherChars = OTHER_SOURCES.reduce((sum, source) => sum + (bySource.get(source) ?? 0), 0)
    push(OTHER_META.source, OTHER_META.labelKey, OTHER_META.color, otherChars)
  }
  return rows
}

/** 分类说明/建议的 i18n key（明细弹窗与弹层共用）*/
export function contextCategoryInfoKeys(source: ContextSource | 'other'): { desc: string; advice: string } {
  const id = source === 'other' ? 'other' : source
  return {
    desc: `usage.context.catInfo.${id}.desc`,
    advice: `usage.context.catInfo.${id}.advice`,
  }
}