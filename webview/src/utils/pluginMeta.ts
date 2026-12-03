/**
 * 插件展示元数据工具（MCP/技能设置页按插件分组）
 *
 * 插件目录的 i18n 字段用 zh-CN / en 等 key，而界面语言是 zh / zh-TW / en / ja / ko：
 * 取值按「精确 locale → 同语言前缀（zh-TW 命中 zh-CN）→ 原文」回退（与桌面端同规则）。
 */

import type {
  PluginAvailableSummary,
  PluginInstalledSummary,
  PluginMetaInfo,
  PluginStoreListing,
} from '@/types/messages'

export function resolveLocalizedText(
  locale: string,
  base: string | undefined,
  map?: Record<string, string>,
): string | undefined {
  if (map) {
    const exact = map[locale]
    if (exact) return exact
    const language = locale.split('-')[0]
    const match = Object.entries(map).find(([key]) => key.split('-')[0] === language)
    if (match?.[1]) return match[1]
  }
  return base
}

/** 插件显示名：listing.displayName（本地化）→ 插件名 */
export function pluginMetaDisplayName(
  meta: PluginMetaInfo | undefined,
  fallback: string,
  locale: string,
): string {
  if (!meta) return fallback
  const base = meta.displayName?.trim() || fallback
  return resolveLocalizedText(locale, base, meta.displayNameI18n) || fallback
}

/** 市场/已装条目的公共外形（卡片与详情页共用取值规则）*/
export type PluginSummary = PluginAvailableSummary | PluginInstalledSummary

/** 插件显示名：listing.displayName（本地化）→ 插件名 */
export function pluginDisplayName(
  p: { name: string; listing?: PluginStoreListing },
  locale: string,
): string {
  const base = p.listing?.displayName?.trim() || p.name
  return resolveLocalizedText(locale, base, p.listing?.displayNameI18n) || p.name
}

/** 插件描述：listing.descriptionI18n（本地化）→ manifest 描述 */
export function pluginDescription(
  p: { description?: string; listing?: PluginStoreListing },
  locale: string,
): string | undefined {
  return resolveLocalizedText(locale, p.description, p.listing?.descriptionI18n)
}

/** UI 专属插件：只有 ui/extension 组件，没有可在 JetBrains 会话里生效的内容 */
export function isDesktopOnly(plugin: Pick<PluginAvailableSummary, 'componentTypes'>): boolean {
  const types = plugin.componentTypes ?? []
  if (!types.includes('ui')) return false
  return !types.some((t) => ['skill', 'command', 'mcp', 'hook', 'agent'].includes(t))
}

/** 目录分类 → 设置页 i18n key（guides 归并 utilities，未知落 other）*/
export function pluginCategoryLabelKey(category?: string): string {
  const raw = category?.trim()
  const normalized = !raw ? 'other' : raw === 'guides' ? 'utilities' : raw
  const known: Record<string, string> = {
    'developer-tools': 'settings.plugins.categoryDeveloperTools',
    productivity: 'settings.plugins.categoryProductivity',
    utilities: 'settings.plugins.categoryUtilities',
    finance: 'settings.plugins.categoryFinance',
    legal: 'settings.plugins.categoryLegal',
    template: 'settings.plugins.categoryTemplate',
  }
  return known[normalized] ?? 'settings.plugins.categoryOther'
}
