/**
 * 插件市场（设置页「插件」tab，官方 app-server plugins/* RPC）
 *
 * 数据：plugins/overview → { marketplaces, availablePlugins, installedPlugins,
 *       restorableBuiltins, diagnostics, capability }；写操作走 plugins/install /
 *       setEnabled / uninstall / update / restoreBuiltin，回执后全量重拉。
 *
 * 边界：
 * - UI 插件（componentTypes 含 ui 且无 skill/command/mcp/hook/agent）标记“仅桌面端”：
 *   插件 webview 不是官方 MCP UI 宿主，装了也渲染不了，MVP 直接禁用安装。
 * - 安装/启停后新会话生效（技能/命令/MCP 在会话启动时装载）。
 * - 老 CLI 无插件市场能力时显示 unsupported，不把 -32601 当故障。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { onMessage, sendToJava } from '@/ipc/bridge'
import { useStore } from '@/store/useStore'
import type {
  JavaResponse,
  PluginAvailableSummary,
  PluginDiagnostic,
  PluginInstalledSummary,
  PluginsOverviewData,
} from '@/types/messages'
import { ConfirmDialog } from './ConfirmDialog'
import '../styles/plugin-market-view.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** 每个市场首屏上限（官方市场 390+ 条，按市场分组后各限 30 条，避免设置页一次挂数百卡片）*/
const MARKET_GROUP_PAGE_SIZE = 30

/** UI 专属插件：只有 ui/extension 组件，没有可在 JetBrains 会话里生效的内容 */
function isDesktopOnly(plugin: Pick<PluginAvailableSummary, 'componentTypes'>): boolean {
  const types = plugin.componentTypes ?? []
  if (!types.includes('ui')) return false
  return !types.some((t) => ['skill', 'command', 'mcp', 'hook', 'agent'].includes(t))
}

/** 市场展示名：listing.displayName 优先，其次 name */
function displayName(p: { name: string; listing?: { displayName?: string } }): string {
  return p.listing?.displayName?.trim() || p.name
}

/** 搜索匹配：展示名或插件名包含关键词（空关键词恒真）*/
function matchesQuery(p: { name: string; listing?: { displayName?: string } }, q: string): boolean {
  return !q || displayName(p).toLowerCase().includes(q) || p.name.toLowerCase().includes(q)
}

function PluginCard({
  plugin,
  busy,
  onInstall,
  onToggle,
  onUninstall,
  onUpdate,
  onRestore,
}: {
  plugin: PluginAvailableSummary | PluginInstalledSummary
  busy: boolean
  onInstall?: () => void
  onToggle?: (enabled: boolean) => void
  onUninstall?: () => void
  onUpdate?: () => void
  onRestore?: () => void
}) {
  const { t, i18n } = useTranslation()
  const isInstalled = 'enabled' in plugin
  const inst = isInstalled ? (plugin as PluginInstalledSummary) : null
  const avail = !isInstalled ? (plugin as PluginAvailableSummary) : null
  const desktopOnly = avail ? isDesktopOnly(avail) : false
  const description =
    plugin.listing?.descriptionI18n?.[i18n.resolvedLanguage ?? ''] ||
    plugin.description
  const updateAvailable =
    inst?.updateStatus === 'update-available' || inst?.updateStatus === 'version-changed'

  return (
    <div className={cx('plugin-card', isInstalled && !inst!.enabled && 'is-disabled', desktopOnly && 'is-desktop-only')}>
      <div className="plugin-card__head">
        <span className="plugin-card__name" title={plugin.id}>{displayName(plugin)}</span>
        <span className="plugin-card__market">{plugin.marketplace}</span>
        {plugin.version && <span className="plugin-card__version">{t('settings.plugins.version', { version: plugin.version })}</span>}
        {inst && <span className={cx('plugin-card__badge', inst.enabled ? 'is-on' : 'is-off')}>{inst.enabled ? t('settings.plugins.enabled') : t('settings.plugins.disabled')}</span>}
        {inst && <span className="plugin-card__scope">{inst.scope === 'workspace' ? t('settings.plugins.scopeWorkspace') : t('settings.plugins.scopeUser')}</span>}
        {desktopOnly && <span className="plugin-card__badge is-warn" title={t('settings.plugins.desktopOnlyHint')}>{t('settings.plugins.desktopOnly')}</span>}
        {updateAvailable && <span className="plugin-card__badge is-warn">{t('settings.plugins.update')}</span>}
      </div>
      {description && <div className="plugin-card__desc">{description}</div>}
      <div className="plugin-card__actions">
        {inst && onToggle && (
          <button className="plugin-market__btn" disabled={busy} onClick={() => onToggle(!inst.enabled)}>
            <span className={cx('codicon', inst.enabled ? 'codicon-circle-slash' : 'codicon-check')} />
            {inst.enabled ? t('settings.plugins.disable') : t('settings.plugins.enable')}
          </button>
        )}
        {inst && updateAvailable && onUpdate && (
          <button className="plugin-market__btn plugin-market__btn--primary" disabled={busy} onClick={onUpdate}>
            <span className="codicon codicon-sync" />
            {t('settings.plugins.update')}
          </button>
        )}
        {inst && onUninstall && (
          <button className="plugin-market__btn plugin-market__btn--danger" disabled={busy} onClick={onUninstall}>
            <span className="codicon codicon-trash" />
            {t('settings.plugins.uninstall')}
          </button>
        )}
        {!inst && avail && !avail.installed && onInstall && (
          <button
            className="plugin-market__btn plugin-market__btn--primary"
            disabled={busy || desktopOnly}
            title={desktopOnly ? t('settings.plugins.desktopOnlyHint') : undefined}
            onClick={onInstall}
          >
            <span className={cx('codicon', busy ? 'codicon-loading spin' : 'codicon-cloud-download')} />
            {busy ? t('settings.plugins.installing') : t('settings.plugins.install')}
          </button>
        )}
        {!inst && avail?.installed && (
          <span className="plugin-card__installed">
            <span className="codicon codicon-check" />
            {t('settings.plugins.installed')}
          </span>
        )}
        {!inst && avail && onRestore && (
          <button className="plugin-market__btn" disabled={busy} onClick={onRestore}>
            <span className="codicon codicon-history" />
            {t('settings.plugins.restore')}
          </button>
        )}
      </div>
    </div>
  )
}

export function PluginMarketView() {
  const { t } = useTranslation()
  const currentWorkspace = useStore((s) => s.currentWorkspacePath)
  const projectPath = useStore((s) => s.projectPath)
  const connectionStatus = useStore((s) => s.connectionStatus)
  const workspace = currentWorkspace || projectPath

  const [data, setData] = useState<PluginsOverviewData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [unsupported, setUnsupported] = useState(false)
  const [opError, setOpError] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [showAllMarket, setShowAllMarket] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [pendingUninstall, setPendingUninstall] = useState<PluginInstalledSummary | null>(null)
  // 兜底 error 应答归属判断：getClient 抛错等场景 Kotlin 回 op=error，不刷新会永久 loading
  const pendingRef = useRef({ loading: false, busy: null as string | null })
  pendingRef.current = { loading, busy }

  const load = useCallback(() => {
    if (!workspace) return
    setLoading(true)
    setError('')
    setUnsupported(false)
    sendToJava({ op: 'pluginsOverview', workspacePath: workspace })
  }, [workspace])

  useEffect(() => {
    const off = onMessage((msg: JavaResponse) => {
      if (msg.op === 'pluginsOverview') {
        setLoading(false)
        if (!msg.supported) {
          setUnsupported(true)
          setError(msg.error ?? '')
          setData(msg.data ?? null)
          return
        }
        setUnsupported(false)
        if (msg.error) {
          setError(msg.error)
          return
        }
        setData(msg.data ?? null)
      } else if (msg.op === 'pluginsOperation') {
        setBusy(null)
        if (!msg.ok) setOpError(t('settings.plugins.opFailed', { error: msg.error ?? '' }))
        // 写操作后全量重拉（安装/启停/卸载/更新都会改 installed/available）
        if (msg.ok) {
          // 已装插件的技能/MCP 贡献会变：刷新设置页扫描器（新会话仍需重开会话）
          useStore.getState().loadSkills()
          useStore.getState().loadMcpServers('status')
          useStore.getState().loadAgents()
        }
        load()
      } else if (msg.op === 'error' && (pendingRef.current.loading || pendingRef.current.busy)) {
        // Kotlin 兜底 error（如 getClient 抛错）没有专属 op：收尾 loading/busy，避免永久转圈
        setLoading(false)
        setBusy(null)
        setError(msg.message ?? '')
      }
    })
    return off
  }, [load, t])

  useEffect(() => {
    if (connectionStatus === 'connected' || connectionStatus === 'mock') load()
  }, [connectionStatus, load])

  const run = (key: string, payload: Parameters<typeof sendToJava>[0]) => {
    if (busy) return
    setBusy(key)
    setOpError('')
    sendToJava(payload)
  }

  const installed = data?.installedPlugins ?? []
  const available = data?.availablePlugins ?? []
  const restorable = data?.restorableBuiltins ?? []
  const diagnostics = data?.diagnostics ?? []

  const q = query.trim().toLowerCase()
  const categories = useMemo(
    () => Array.from(new Set(available.map((p) => p.listing?.category).filter((c): c is string => !!c))).sort(),
    [available],
  )
  const filteredInstalled = useMemo(
    () => installed.filter((p) => matchesQuery(p, q)),
    [installed, q],
  )
  const filteredAvailable = useMemo(
    () => available.filter((p) =>
      !p.installed && matchesQuery(p, q) && (!category || p.listing?.category === category)),
    [available, q, category],
  )
  const filteredRestorable = useMemo(
    () => restorable.filter((p) => matchesQuery(p, q)),
    [restorable, q],
  )
  const marketplaceNames = useMemo(
    () => new Map((data?.marketplaces ?? []).map((m) => [m.id, m.name])),
    [data],
  )
  const marketGroups = useMemo(() => {
    const groups = new Map<string, PluginAvailableSummary[]>()
    for (const p of filteredAvailable) {
      const list = groups.get(p.marketplace) ?? []
      list.push(p)
      groups.set(p.marketplace, list)
    }
    return [...groups.entries()].map(([id, items]) => ({
      id,
      name: marketplaceNames.get(id) ?? id,
      total: items.length,
      items: showAllMarket ? items : items.slice(0, MARKET_GROUP_PAGE_SIZE),
    }))
  }, [filteredAvailable, marketplaceNames, showAllMarket])
  const hiddenMarketCount = filteredAvailable.length - marketGroups.reduce((n, g) => n + g.items.length, 0)

  const install = (p: PluginAvailableSummary) =>
    run(`install:${p.id}`, {
      op: 'pluginsInstall',
      workspacePath: workspace,
      pluginName: p.name,
      marketplace: p.marketplace,
      scope: 'user',
    })

  const toggle = (p: PluginInstalledSummary, enabled: boolean) =>
    run(`toggle:${p.id}`, {
      op: 'pluginsSetEnabled',
      workspacePath: workspace,
      pluginId: p.id,
      enabled,
      scope: p.scope,
    })

  const update = (p: PluginInstalledSummary) =>
    run(`update:${p.id}`, { op: 'pluginsUpdate', workspacePath: workspace, pluginId: p.id })

  const restore = (p: PluginAvailableSummary) =>
    run(`restore:${p.id}`, { op: 'pluginsRestoreBuiltin', workspacePath: workspace, pluginId: p.id })

  const confirmUninstall = () => {
    if (!pendingUninstall) return
    const p = pendingUninstall
    setPendingUninstall(null)
    run(`uninstall:${p.id}`, { op: 'pluginsUninstall', workspacePath: workspace, pluginId: p.id })
  }

  const body = () => {
    if (unsupported) {
      return (
        <>
          <div className="plugin-market__empty">
            <span className="codicon codicon-warning" />
            <div>
              <div className="plugin-market__empty-title">{t('settings.plugins.unsupported')}</div>
              <div>{t('settings.plugins.unsupportedHint')}</div>
            </div>
          </div>
          {(data?.installedPlugins.length ?? 0) > 0 && (
            <section className="plugin-market__section">
              <h3 className="plugin-market__heading">
                {t('settings.plugins.installedTitle')}
                <span className="plugin-market__count">{data!.installedPlugins.length}</span>
              </h3>
              {data!.installedPlugins.map((p) => (
                <PluginCard key={p.id} plugin={p} busy={false} />
              ))}
            </section>
          )}
        </>
      )
    }
    if (loading && !data) {
      return (
        <div className="plugin-market__empty">
          <span className="codicon codicon-loading spin" />
          {t('settings.plugins.loading')}
        </div>
      )
    }
    if (error && !data) {
      return (
        <div className="plugin-market__empty">
          <span className="codicon codicon-error" />
          <div>
            <div>{t('settings.plugins.error', { error })}</div>
            <button className="plugin-market__btn" onClick={load}>{t('settings.plugins.retry')}</button>
          </div>
        </div>
      )
    }
    if (!data) return null
    return (
      <>
        <section className="plugin-market__section">
          <h3 className="plugin-market__heading">
            {t('settings.plugins.installedTitle')}
            <span className="plugin-market__count">{filteredInstalled.length}</span>
          </h3>
          {filteredInstalled.length === 0 ? (
            <div className="plugin-market__hint">{t('settings.plugins.emptyInstalled')}</div>
          ) : (
            filteredInstalled.map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                busy={busy === `toggle:${p.id}` || busy === `update:${p.id}` || busy === `uninstall:${p.id}`}
                onToggle={(enabled) => toggle(p, enabled)}
                onUninstall={() => setPendingUninstall(p)}
                onUpdate={p.updateStatus === 'update-available' || p.updateStatus === 'version-changed' ? () => update(p) : undefined}
              />
            ))
          )}
        </section>

        <section className="plugin-market__section">
          <h3 className="plugin-market__heading">
            {t('settings.plugins.marketTitle')}
            <span className="plugin-market__count">{filteredAvailable.length}</span>
          </h3>
          {filteredAvailable.length === 0 ? (
            <div className="plugin-market__hint">{t('settings.plugins.emptyMarket')}</div>
          ) : (
            <>
              {marketGroups.map((group) => (
                <div className="plugin-market__group" key={group.id}>
                  <div className="plugin-market__group-head">
                    {group.name}
                    <span className="plugin-market__count">{group.total}</span>
                  </div>
                  {group.items.map((p) => (
                    <PluginCard
                      key={p.id}
                      plugin={p}
                      busy={busy === `install:${p.id}`}
                      onInstall={() => install(p)}
                    />
                  ))}
                </div>
              ))}
              {hiddenMarketCount > 0 && (
                <button className="plugin-market__more" onClick={() => setShowAllMarket((v) => !v)}>
                  {showAllMarket
                    ? t('settings.plugins.showLess')
                    : t('settings.plugins.showAll', { count: filteredAvailable.length })}
                </button>
              )}
            </>
          )}
        </section>

        {filteredRestorable.length > 0 && (
          <section className="plugin-market__section">
            <h3 className="plugin-market__heading">{t('settings.plugins.restorableTitle')}</h3>
            {filteredRestorable.map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                busy={busy === `restore:${p.id}`}
                onRestore={() => restore(p)}
              />
            ))}
          </section>
        )}

        {diagnostics.length > 0 && (
          <section className="plugin-market__section">
            <h3 className="plugin-market__heading">{t('settings.plugins.diagnostics')}</h3>
            {diagnostics.map((d: PluginDiagnostic, i) => (
              <div className={cx('plugin-market__diagnostic', `is-${d.severity}`)} key={`${d.code}-${i}`}>
                <span className="plugin-market__diag-code">{d.code}</span>
                <span>{d.message}</span>
              </div>
            ))}
          </section>
        )}
      </>
    )
  }

  return (
    <div className="plugin-market-view">
      <div className="plugin-market__toolbar">
        <div className="plugin-market__search">
          <span className="codicon codicon-search" />
          <input
            value={query}
            onChange={(e) => { setQuery(e.target.value); setShowAllMarket(false) }}
            placeholder={t('settings.plugins.searchPlaceholder')}
            spellCheck={false}
          />
        </div>
        {categories.length > 0 && (
          <select
            className="plugin-market__category"
            value={category}
            onChange={(e) => { setCategory(e.target.value); setShowAllMarket(false) }}
            aria-label={t('settings.plugins.category')}
          >
            <option value="">{t('settings.plugins.allCategories')}</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <button className="plugin-market__btn" onClick={load} disabled={loading || !workspace} title={t('settings.plugins.refresh')}>
          <span className={cx('codicon', loading ? 'codicon-loading spin' : 'codicon-refresh')} />
          {t('settings.plugins.refresh')}
        </button>
      </div>
      <div className="plugin-market__notice">{t('settings.plugins.newSessionHint')}</div>
      {opError && (
        <div className="plugin-market__error">
          <span className="codicon codicon-error" />
          {opError}
        </div>
      )}
      {body()}

      {pendingUninstall && (
        <ConfirmDialog
          title={t('settings.plugins.confirmUninstallTitle')}
          message={t('settings.plugins.confirmUninstallBody', { name: displayName(pendingUninstall) })}
          onConfirm={confirmUninstall}
          onCancel={() => setPendingUninstall(null)}
        />
      )}
    </div>
  )
}