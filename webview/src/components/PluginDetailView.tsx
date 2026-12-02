/**
 * 插件详情页（设置页「插件」tab 内，点卡片进入）
 *
 * 对齐 ZCode 桌面端商店详情：上一步返回 → 图标/名称/徽标/描述 → 组件分区
 * （MCP 服务器 / 技能 / 命令 / 子智能体 / Hooks）→ 信息（开发者/类别/版本）→
 * 高级信息（折叠，插件 id/市场/范围/路径等原始字段）。
 *
 * 数据：plugins/describe（已安装与市场候选都支持，候选从缓存清单解析）；
 * 老 CLI 无该能力时只展示 listing 信息（不报错）。只读，不含安装/启停/卸载等操作按钮。
 */

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PluginAvatar } from './PluginAvatar'
import { pluginCategoryLabelKey, pluginDescription, pluginDisplayName, isDesktopOnly } from '@/utils/pluginMeta'
import type { PluginSummary } from '@/utils/pluginMeta'
import type {
  PluginAvailableSummary,
  PluginComponentKind,
  PluginsDescribeData,
} from '@/types/messages'
import '../styles/plugin-detail-view.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** 分区顺序与桌面端一致：MCP 服务器 → 技能 → 命令 → 子智能体 → Hooks */
const SECTION_ORDER: PluginComponentKind[] = ['mcp', 'skill', 'command', 'agent', 'hook']

const SECTION_META: Record<PluginComponentKind, { labelKey: string; icon: string }> = {
  mcp: { labelKey: 'settings.plugins.sectionMcp', icon: 'codicon-plug' },
  skill: { labelKey: 'settings.plugins.sectionSkills', icon: 'codicon-lightbulb' },
  command: { labelKey: 'settings.plugins.sectionCommands', icon: 'codicon-terminal' },
  agent: { labelKey: 'settings.plugins.sectionAgents', icon: 'codicon-robot' },
  hook: { labelKey: 'settings.plugins.sectionHooks', icon: 'codicon-zap' },
}

function InfoRow({ label, value }: { label: string; value?: string }) {
  if (!value) return null
  return (
    <div className="plugin-detail__info-row">
      <span className="plugin-detail__info-label">{label}</span>
      <span className="plugin-detail__info-value">{value}</span>
    </div>
  )
}

export function PluginDetailView({
  plugin,
  builtin,
  locale,
  describe,
  loading,
  error,
  onBack,
}: {
  plugin: PluginSummary
  /** 内置插件（plugins/list 非 cache 源）：名称行标「内置」 */
  builtin?: boolean
  locale: string
  describe: PluginsDescribeData | null
  loading: boolean
  /** 读取失败提示（空串=无错误；老 CLI unsupported 时也为空，只缺组件分区） */
  error: string
  onBack: () => void
}) {
  const { t } = useTranslation()
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const name = pluginDisplayName(plugin, locale)
  const description = pluginDescription(plugin, locale)
  const inst = 'enabled' in plugin ? plugin : null
  const listing = plugin.listing
  const metadata = describe?.metadata
  const requiresPaidPlan = listing?.requiresPaidPlan === true
  const desktopOnly = isDesktopOnly(plugin as PluginAvailableSummary)

  /** 组件分区（只保留有条目的，顺序固定） */
  const groups = SECTION_ORDER.map((kind) => {
    const group = describe?.components?.find((g) => g.kind === kind)
    const items = group?.items ?? []
    return { kind, items }
  }).filter((g) => g.items.length > 0)

  const author = listing?.author || metadata?.author
  const version = plugin.version || metadata?.version
  const categoryLabel = plugin.listing?.category
    ? t(pluginCategoryLabelKey(plugin.listing.category))
    : undefined
  const homepage = listing?.homepage || metadata?.homepage

  // 高级信息：原始字段（缺省不渲染行）
  const advancedRows: Array<{ label: string; value?: string }> = [
    { label: t('settings.plugins.advancedId'), value: plugin.id },
    { label: t('settings.plugins.advancedMarketplace'), value: plugin.marketplace || undefined },
    {
      label: t('settings.plugins.advancedSource'),
      value: builtin ? t('settings.plugins.builtin') : inst ? t('settings.plugins.installedTitle') : t('settings.plugins.marketTitle'),
    },
    {
      label: t('settings.plugins.advancedScope'),
      value: inst ? (inst.scope === 'workspace' ? t('settings.plugins.scopeWorkspace') : t('settings.plugins.scopeUser')) : undefined,
    },
    { label: t('settings.plugins.advancedInstallPath'), value: inst?.installPath },
    { label: t('settings.plugins.advancedInstalledAt'), value: inst?.installedAt },
    {
      label: t('settings.plugins.advancedUpdateStatus'),
      value: inst?.updateStatus && inst.updateStatus !== 'none' ? inst.updateStatus : undefined,
    },
    { label: t('settings.plugins.advancedLatestVersion'), value: inst?.latestVersion },
    {
      label: t('settings.plugins.advancedPublisher'),
      value: listing?.publisherType === 'community' ? t('settings.plugins.advancedPublisherCommunity') : listing?.publisherType ? t('settings.plugins.advancedPublisherOfficial') : undefined,
    },
    {
      label: t('settings.plugins.advancedRegions'),
      value: listing?.regions?.length ? listing.regions.join(' / ') : undefined,
    },
    {
      label: t('settings.plugins.advancedComponents'),
      value: plugin.componentTypes?.length ? plugin.componentTypes.join(' / ') : undefined,
    },
    { label: t('settings.plugins.advancedHomepage'), value: homepage },
  ]

  return (
    <div className="plugin-detail">
      <div className="plugin-detail__topbar">
        <button type="button" className="plugin-detail__back" onClick={onBack}>
          <span className="codicon codicon-arrow-left" />
          {t('settings.plugins.detailBack')}
        </button>
      </div>

      <div className="plugin-detail__scroll">
        <div className="plugin-detail__hero">
          <PluginAvatar icon={listing?.icon} label={name} className="plugin-detail__avatar" />
          <div className="plugin-detail__hero-body">
            <div className="plugin-detail__title-row">
              <h2 className="plugin-detail__name">{name}</h2>
              {requiresPaidPlan && (
                <span className="plugin-detail__paid">{t('settings.plugins.paidPlan')}</span>
              )}
              {builtin && <span className="plugin-detail__chip">{t('settings.plugins.builtin')}</span>}
              {desktopOnly && (
                <span className="plugin-detail__chip is-warn">{t('settings.plugins.desktopOnly')}</span>
              )}
            </div>
            {description && <p className="plugin-detail__desc">{description}</p>}
          </div>
        </div>

        {/* 组件分区（MCP/技能/命令/子智能体/Hooks） */}
        {loading ? (
          <div className="plugin-detail__hint">
            <span className="codicon codicon-loading spin" />
            {t('settings.plugins.detailLoading')}
          </div>
        ) : error ? (
          <div className="plugin-detail__hint is-error">{error}</div>
        ) : (
          groups.map((group) => {
            const meta = SECTION_META[group.kind]
            return (
              <section className="plugin-detail__section" key={group.kind}>
                <h3 className="plugin-detail__section-title">
                  {t(meta.labelKey)}
                  <span className="plugin-detail__count">{group.items.length}</span>
                </h3>
                <div className="plugin-detail__rows">
                  {group.items.map((item, i) => (
                    <div className="plugin-detail__row" key={`${item.name}-${i}`}>
                      <span className="plugin-detail__row-icon">
                        <span className={cx('codicon', meta.icon)} />
                      </span>
                      <div className="plugin-detail__row-body">
                        <div className="plugin-detail__row-name">{item.name}</div>
                        {item.description && (
                          <div className="plugin-detail__row-desc" title={item.description}>
                            {item.description}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )
          })
        )}

        {/* 信息（开发者/类别/版本） */}
        <section className="plugin-detail__section">
          <h3 className="plugin-detail__section-title">{t('settings.plugins.infoTitle')}</h3>
          <div className="plugin-detail__info">
            <InfoRow label={t('settings.plugins.infoDeveloper')} value={author} />
            <InfoRow label={t('settings.plugins.infoCategory')} value={categoryLabel} />
            <InfoRow label={t('settings.plugins.infoVersion')} value={version} />
          </div>
        </section>

        {/* 高级信息（折叠） */}
        <section className="plugin-detail__section">
          <button
            type="button"
            className="plugin-detail__advanced-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            <span className={cx('codicon', advancedOpen ? 'codicon-chevron-down' : 'codicon-chevron-right')} />
            {t('settings.plugins.advancedTitle')}
          </button>
          {advancedOpen && (
            <div className="plugin-detail__info plugin-detail__info--advanced">
              {advancedRows.map((row) => (
                <InfoRow key={row.label} label={row.label} value={row.value} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
