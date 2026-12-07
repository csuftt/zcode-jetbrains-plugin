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

import type { ContextBreakdownItem, ContextCompositionV4Category, ContextCompositionV4Item, ContextSource } from '@/types/messages'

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

// ============ v4/conversation/contextComposition（11 细类 + 条目） ============

/**
 * 细类展示元数据：颜色对齐 statusbar Context 视图；coarse=投影回圆环 7 粗类
 * （与协议 contextCompositionUsageSource 同规则：页面工具算内置、提醒算规则记忆、
 * 压缩摘要算消息；延迟加载工具线格式不带 toolOrigin，按内置归类）。
 */
export const CONTEXT_COMPOSITION_V4_META: {
  id: string
  labelKey: string
  color: string
  coarse: ContextSource
}[] = [
  { id: 'messages', labelKey: 'usage.contextDetails.compositionV4.categories.messages', color: '#3b82f6', coarse: 'messages' },
  { id: 'system_tool_schemas', labelKey: 'usage.contextDetails.compositionV4.categories.systemToolSchemas', color: '#10b981', coarse: 'system_tool_schemas' },
  { id: 'mcp_tool_schemas', labelKey: 'usage.contextDetails.compositionV4.categories.mcpToolSchemas', color: '#06b6d4', coarse: 'mcp_tool_schemas' },
  { id: 'skills', labelKey: 'usage.contextDetails.compositionV4.categories.skills', color: '#ec4899', coarse: 'skills' },
  { id: 'meta_user_context', labelKey: 'usage.contextDetails.compositionV4.categories.metaUserContext', color: '#8b5cf6', coarse: 'meta_user_context' },
  { id: 'compact_summary', labelKey: 'usage.contextDetails.compositionV4.categories.compactSummary', color: '#a78bfa', coarse: 'messages' },
  { id: 'reminders', labelKey: 'usage.contextDetails.compositionV4.categories.reminders', color: '#f97316', coarse: 'meta_user_context' },
  { id: 'tool_prompt', labelKey: 'usage.contextDetails.compositionV4.categories.toolPrompt', color: '#f59e0b', coarse: 'tool_prompt' },
  { id: 'system_prompt', labelKey: 'usage.contextDetails.compositionV4.categories.systemPrompt', color: '#6366f1', coarse: 'system_prompt' },
  { id: 'app_tool_schemas', labelKey: 'usage.contextDetails.compositionV4.categories.appToolSchemas', color: '#22c55e', coarse: 'system_tool_schemas' },
  { id: 'deferred_tool_schemas', labelKey: 'usage.contextDetails.compositionV4.categories.deferredToolSchemas', color: '#14b8a6', coarse: 'system_tool_schemas' },
]

const V4_META_BY_ID = new Map(CONTEXT_COMPOSITION_V4_META.map((m) => [m.id, m]))

export interface CompositionV4Row {
  id: string
  labelKey: string
  color: string
  tokens: number
  chars: number
  pct: number
  items: ContextCompositionV4Item[]
}

export interface CompositionV4CoarseRow {
  source: ContextSource
  labelKey: string
  color: string
  tokens: number
  pct: number
}

/** v4 细类 → 展示行（按 token 降序）+ 投影回 7 粗类（堆叠条/图例）*/
export function aggregateCompositionV4(categories: ContextCompositionV4Category[] | null | undefined): {
  total: number
  fine: CompositionV4Row[]
  coarse: CompositionV4CoarseRow[]
} {
  const valid = (categories ?? []).filter((c) => c && c.tokens > 0)
  const total = valid.reduce((sum, c) => sum + c.tokens, 0)
  const denom = total > 0 ? total : 1
  const fine: CompositionV4Row[] = valid
    .map((c) => {
      const meta = V4_META_BY_ID.get(c.id)
      return {
        id: c.id,
        labelKey: meta?.labelKey ?? c.id,
        color: meta?.color ?? '#888888',
        tokens: c.tokens,
        chars: c.chars ?? 0,
        pct: (c.tokens / denom) * 100,
        items: c.items ?? [],
      }
    })
    .sort((a, b) => b.tokens - a.tokens)

  const byCoarse = new Map<ContextSource, number>()
  for (const c of valid) {
    const coarse = V4_META_BY_ID.get(c.id)?.coarse ?? 'meta_user_context'
    byCoarse.set(coarse, (byCoarse.get(coarse) ?? 0) + c.tokens)
  }
  const coarse: CompositionV4CoarseRow[] = CONTEXT_CATEGORY_META
    .map((meta) => ({
      source: meta.source,
      labelKey: meta.labelKey,
      color: meta.color,
      tokens: byCoarse.get(meta.source) ?? 0,
      pct: ((byCoarse.get(meta.source) ?? 0) / denom) * 100,
    }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)

  return { total, fine, coarse }
}