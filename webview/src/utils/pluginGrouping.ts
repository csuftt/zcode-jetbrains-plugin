/**
 * 插件贡献条目的分组（MCP 设置页与技能页共用）
 *
 * 两个页面都把「用户/项目自建」条目与「插件贡献」条目分开：插件条目按 pluginName
 * 分组，组标题取 listing 显示名（本地化回退见 pluginMetaDisplayName），组图标取
 * listing.icon。分组规则只此一份，避免两页各自维护一份走样。
 */
import type { PluginMetaInfo } from '@/types/messages'
import { pluginMetaDisplayName } from './pluginMeta'

export interface PluginGroup<T> {
  /** 插件 manifest name（与条目 pluginName 对齐）*/
  name: string
  /** 组标题（插件显示名，缺失回退 name）*/
  label: string
  /** 组图标（listing.icon，可空）*/
  icon?: string
  items: T[]
}

/**
 * 把条目分成「用户/项目」与「插件分组」两部分。
 * @param items 已过滤/排序的条目（函数不改动顺序）
 * @param meta 插件展示元数据（可空：未加载/读取失败时组标题回退插件名）
 * @param locale 界面语言（插件 displayNameI18n 回退用）
 */
export function groupByPlugin<T extends { pluginName?: string }>(
  items: T[],
  meta: PluginMetaInfo[] | null,
  locale: string,
): { userItems: T[]; pluginGroups: PluginGroup<T>[] } {
  const metaByName = new Map((meta ?? []).map((m) => [m.name, m]))
  const userItems: T[] = []
  const groups = new Map<string, T[]>()
  for (const item of items) {
    if (item.pluginName) {
      const arr = groups.get(item.pluginName) ?? []
      arr.push(item)
      groups.set(item.pluginName, arr)
    } else {
      userItems.push(item)
    }
  }
  return {
    userItems,
    pluginGroups: [...groups.entries()].map(([name, groupItems]) => ({
      name,
      label: pluginMetaDisplayName(metaByName.get(name), name, locale),
      icon: metaByName.get(name)?.icon,
      items: groupItems,
    })),
  }
}