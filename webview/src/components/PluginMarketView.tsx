/**
 * 插件管理（设置页「插件」tab，官方 app-server plugins/* RPC）
 *
 * 布局：顶部分段（已装插件 / 插件市场）与搜索栏固定，内容区独立滚动。
 * 市场页按官方桌面端规则分三段：公开 / 社区 / 个人——
 *   - 公开：marketplace === zcode-plugins-official 且 listing.publisherType !== community
 *   - 社区：官方市场里 publisherType === community 的条目
 *   - 个人：其余市场（claude-plugins-official、用户自加市场等）
 * 公开/社区按分类分组（桌面端同款中文分类名），个人按市场分组。
 *
 * 数据：plugins/overview → { marketplaces, availablePlugins, installedPlugins,
 *       restorableBuiltins, diagnostics, capability }；写操作走 plugins/install /
 *       setEnabled / uninstall / update / restoreBuiltin，回执后全量重拉。
 *
 * 边界：
 * - 名称/描述优先取 listing 的 i18n 字段（目录自带 zh-CN 翻译）；语言 key 形如
 *   zh / zh-TW / en，按「精确 key → 同语言前缀 → 原文」回退（与桌面端同规则）。
 * - UI 插件（componentTypes 含 ui 且无 skill/command/mcp/hook/agent）标记“仅桌面端”：
 *   插件 webview 不是官方 MCP UI 宿主，装了也渲染不了，直接禁用安装。
 * - 安装/启停后新会话生效（技能/命令/MCP 在会话启动时装载）。
 * - 老 CLI 无插件市场能力时显示 unsupported，不把 -32601 当故障。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { onMessage, sendToJava } from '@/ipc/bridge'
import { useStore } from '@/store/useStore'
import type {
  JavaResponse,
  PluginAvailableSummary,
  PluginDiagnostic,
  PluginInstalledSummary,
  PluginListEntry,
  PluginsDescribeData,
  PluginsOverviewData,
} from '@/types/messages'
import { PluginAvatar } from './PluginAvatar'
import {
  isDesktopOnly,
  pluginDescription,
  pluginDisplayName,
} from '@/utils/pluginMeta'
import type { PluginSummary } from '@/utils/pluginMeta'
import { ConfirmDialog } from './ConfirmDialog'
import { PluginDetailView } from './PluginDetailView'
import '../styles/plugin-market-view.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** 官方公开市场 id：公开/社区从此分桶，其余市场一律归个人（与桌面端一致）*/
const ZCODE_OFFICIAL_MARKETPLACE_ID = 'zcode-plugins-official'

/** 每个分组首屏上限（个人市场 300+ 条，避免设置页一次挂数百卡片）*/
const MARKET_GROUP_PAGE_SIZE = 30

/** 已装卡片「…」菜单的尺寸估算（最多 更新/卸载 两项，定位防溢出用）*/
const MORE_MENU_W = 150
const MORE_MENU_H = 84

type PageTab = 'installed' | 'market'
type StoreSegment = 'public' | 'community' | 'personal'

const FALLBACK_CATEGORY = 'other'
/** 与桌面端一致：guides 归并到 utilities，其余按产品默认顺序 */
const CATEGORY_ORDER = ['productivity', 'developer-tools', 'utilities', 'finance', 'legal', 'template']
const CATEGORY_LABEL_KEYS: Record<string, string> = {
  'developer-tools': 'settings.plugins.categoryDeveloperTools',
  productivity: 'settings.plugins.categoryProductivity',
  utilities: 'settings.plugins.categoryUtilities',
  finance: 'settings.plugins.categoryFinance',
  legal: 'settings.plugins.categoryLegal',
  template: 'settings.plugins.categoryTemplate',
  other: 'settings.plugins.categoryOther',
}
/** 个人分段按市场分组；claude 市场给桌面端同款显示名 */
const PERSONAL_MARKETPLACE_LABEL_KEYS: Record<string, string> = {
  'claude-plugins-official': 'settings.plugins.claudeCodePlugins',
}

/** 官方目录条目 → 展示分段（与桌面端 resolvePluginStoreSegment 同规则）*/
function segmentOf(p: PluginAvailableSummary): StoreSegment {
  if (p.marketplace !== ZCODE_OFFICIAL_MARKETPLACE_ID) return 'personal'
  return p.listing?.publisherType === 'community' ? 'community' : 'public'
}

function storeCategory(p: PluginAvailableSummary): string {
  const raw = p.listing?.category?.trim()
  if (!raw) return FALLBACK_CATEGORY
  return raw === 'guides' ? 'utilities' : raw
}

function compareCategory(a: string, b: string): number {
  if (a === b) return 0
  if (a === FALLBACK_CATEGORY) return 1
  if (b === FALLBACK_CATEGORY) return -1
  const ia = CATEGORY_ORDER.indexOf(a)
  const ib = CATEGORY_ORDER.indexOf(b)
  if (ia !== -1 && ib !== -1) return ia - ib
  if (ia !== -1) return -1
  if (ib !== -1) return 1
  return a < b ? -1 : 1
}

function PluginCard({
  plugin,
  mode,
  locale,
  builtin,
  busy,
  onInstall,
  onToggle,
  onUninstall,
  onUpdate,
  onRestore,
  onOpen,
}: {
  plugin: PluginAvailableSummary | PluginInstalledSummary
  mode: 'installed' | 'market'
  locale: string
  /** 内置插件（plugins/list 非 cache 源）：标题行标「内置」，市场卡不给安装入口 */
  builtin?: boolean
  busy: boolean
  onInstall?: () => void
  onToggle?: (enabled: boolean) => void
  onUninstall?: () => void
  onUpdate?: () => void
  onRestore?: () => void
  /** 点卡片进详情（点卡片内的按钮不触发）*/
  onOpen?: () => void
}) {
  const { t } = useTranslation()
  const isInstalled = 'enabled' in plugin
  const inst = isInstalled ? (plugin as PluginInstalledSummary) : null
  const avail = !isInstalled ? (plugin as PluginAvailableSummary) : null
  const desktopOnly = avail ? isDesktopOnly(avail) : false
  const name = pluginDisplayName(plugin, locale)
  const description = pluginDescription(plugin, locale)
  const updateAvailable =
    inst?.updateStatus === 'update-available' || inst?.updateStatus === 'version-changed'

  // 已装插件行尾「…」菜单（对齐桌面端：更新/卸载收进省略号，点开才显示）。
  // 菜单用 portal 锚按钮弹出于下方（贴近视口底部时上翻），backdrop 点击关闭
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const toggleMenu = () => {
    if (menuPos) {
      setMenuPos(null)
      return
    }
    const rect = moreRef.current?.getBoundingClientRect()
    if (!rect) return
    const top =
      rect.bottom + 6 + MORE_MENU_H > window.innerHeight
        ? rect.top - MORE_MENU_H - 6
        : rect.bottom + 6
    setMenuPos({ top, left: Math.max(8, rect.right - MORE_MENU_W) })
  }

  return (
    <div
      className={cx(
        'plugin-card',
        `plugin-card--${mode}`,
        onOpen && 'is-clickable',
        inst && !inst.enabled && 'is-disabled',
        desktopOnly && 'is-desktop-only',
      )}
      onClick={(e) => {
        // 卡片内按钮（启停/安装/…菜单）不触发详情
        if (!onOpen || (e.target as HTMLElement).closest('button')) return
        onOpen()
      }}
      onKeyDown={(e) => {
        if (!onOpen || (e.target as HTMLElement).closest('button')) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <PluginAvatar icon={plugin.listing?.icon} label={name} />
      <div className="plugin-card__body">
        <div className="plugin-card__title-row">
          <span className="plugin-card__name" title={plugin.id}>{name}</span>
          {inst && plugin.version && (
            <span className="plugin-card__version">{t('settings.plugins.version', { version: plugin.version })}</span>
          )}
          {inst && !builtin && <span className="plugin-card__market">{plugin.marketplace}</span>}
          {builtin && <span className="plugin-card__market">{t('settings.plugins.builtin')}</span>}
          {inst && (
            <span className={cx('plugin-card__badge', inst.enabled ? 'is-on' : 'is-off')}>
              {inst.enabled ? t('settings.plugins.enabled') : t('settings.plugins.disabled')}
            </span>
          )}
          {inst && !builtin && (
            <span className="plugin-card__scope">
              {inst.scope === 'workspace' ? t('settings.plugins.scopeWorkspace') : t('settings.plugins.scopeUser')}
            </span>
          )}
          {desktopOnly && (
            <span className="plugin-card__badge is-warn" title={t('settings.plugins.desktopOnlyHint')}>
              {t('settings.plugins.desktopOnly')}
            </span>
          )}
          {updateAvailable && <span className="plugin-card__badge is-warn">{t('settings.plugins.update')}</span>}
        </div>
        {description && <div className="plugin-card__desc" title={description}>{description}</div>}
      </div>
      {/* 已装插件行尾（对齐桌面端）：启停靠右；更新/卸载收进「…」菜单，点开才显示。
          内置插件只有启停，无菜单 */}
      {inst && (onToggle || onUninstall) && (
        <div className="plugin-card__side-actions">
          {onUninstall && (
            <button
              ref={moreRef}
              type="button"
              className="plugin-card__more"
              disabled={busy}
              title={t('settings.plugins.moreActions')}
              aria-label={t('settings.plugins.moreActions')}
              onClick={toggleMenu}
            >
              <span className="codicon codicon-ellipsis" />
            </button>
          )}
          {onToggle && (
            <button className="plugin-market__btn" disabled={busy} onClick={() => onToggle(!inst.enabled)}>
              <span className={cx('codicon', inst.enabled ? 'codicon-circle-slash' : 'codicon-check')} />
              {inst.enabled ? t('settings.plugins.disable') : t('settings.plugins.enable')}
            </button>
          )}
        </div>
      )}
      {menuPos && (onUninstall || (updateAvailable && onUpdate)) &&
        createPortal(
          <>
            {/* 全屏透明 backdrop：点击外部关闭菜单（与分叉菜单同款做法） */}
            <div className="plugin-card__menu-backdrop" onClick={() => setMenuPos(null)} aria-hidden="true" />
            <div className="plugin-card__menu" style={{ top: menuPos.top, left: menuPos.left }} role="menu">
              {updateAvailable && onUpdate && (
                <button
                  type="button"
                  role="menuitem"
                  className="plugin-card__menu-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuPos(null)
                    onUpdate()
                  }}
                >
                  <span className="codicon codicon-sync" />
                  {t('settings.plugins.update')}
                </button>
              )}
              {onUninstall && (
                <button
                  type="button"
                  role="menuitem"
                  className="plugin-card__menu-item is-danger"
                  disabled={busy}
                  onClick={() => {
                    setMenuPos(null)
                    onUninstall()
                  }}
                >
                  <span className="codicon codicon-trash" />
                  {t('settings.plugins.uninstall')}
                </button>
              )}
            </div>
          </>,
          document.body,
        )}
      {!inst && avail && (
        <div className="plugin-card__actions">
          {builtin && (
            <span className="plugin-card__builtin">{t('settings.plugins.builtin')}</span>
          )}
          {!builtin && !avail.installed && onInstall && (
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
          {!builtin && avail.installed && (
            <span className="plugin-card__installed">
              <span className="codicon codicon-check" />
              {t('settings.plugins.installed')}
            </span>
          )}
          {onRestore && (
            <button className="plugin-market__btn" disabled={busy} onClick={onRestore}>
              <span className="codicon codicon-history" />
              {t('settings.plugins.restore')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function PluginMarketView() {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage || i18n.language || 'zh'
  const currentWorkspace = useStore((s) => s.currentWorkspacePath)
  const projectPath = useStore((s) => s.projectPath)
  const connectionStatus = useStore((s) => s.connectionStatus)
  const workspace = currentWorkspace || projectPath

  const [data, setData] = useState<PluginsOverviewData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [unsupported, setUnsupported] = useState(false)
  const [opError, setOpError] = useState('')
  const [pageTab, setPageTab] = useState<PageTab>('installed')
  const [installedQuery, setInstalledQuery] = useState('')
  const [marketQuery, setMarketQuery] = useState('')
  const [segment, setSegment] = useState<StoreSegment>('public')
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState<string | null>(null)
  // 已对当前在途操作点过「取消」（按钮置灰防重复点；操作回执到达后复位）
  const [cancelRequested, setCancelRequested] = useState(false)
  const [pendingUninstall, setPendingUninstall] = useState<PluginInstalledSummary | null>(null)
  // 详情页（点卡片进入）：plugin 快照 + plugins/describe 组件明细
  const [detail, setDetail] = useState<{ plugin: PluginSummary; builtin?: boolean } | null>(null)
  const [describeData, setDescribeData] = useState<PluginsDescribeData | null>(null)
  const [describeLoading, setDescribeLoading] = useState(false)
  const [describeError, setDescribeError] = useState('')
  // describe 应答归属：只接受当前详情插件名的回执（切卡片/返回后丢弃在途应答）
  const detailRef = useRef(detail)
  detailRef.current = detail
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
        setCancelRequested(false)
        if (!msg.ok) setOpError(t('settings.plugins.opFailed', { error: msg.error ?? '' }))
        // 写操作后全量重拉（安装/启停/卸载/更新都会改 installed/available）
        if (msg.ok) {
          // 已装插件的技能/MCP 贡献会变：刷新设置页扫描器（新会话仍需重开会话）
          useStore.getState().loadSkills()
          useStore.getState().loadMcpServers('status')
          useStore.getState().loadAgents()
          // 插件显示名/图标可能随安装、启停变化：MCP/技能页分组元数据强制重拉
          useStore.getState().loadPluginMeta(true)
        }
        load()
      } else if (msg.op === 'pluginsOperationCancelled') {
        // cancelled=true：中止已受理，随后 pluginsOperation 会带失败到达并清 busy；
        // false：无在途操作（已完成/不存在），提示用户
        if (!msg.cancelled) {
          setCancelRequested(false)
          setOpError(t('settings.plugins.cancelUnavailable'))
        }
      } else if (msg.op === 'pluginsDescribe') {
        // 只处理当前详情的回执；返回/切卡片后到达的过期应答直接丢弃
        const current = detailRef.current
        if (msg.pluginName && current?.plugin.name !== msg.pluginName) return
        setDescribeLoading(false)
        if (msg.ok) {
          setDescribeData((msg.result as PluginsDescribeData | undefined) ?? { components: [] })
          setDescribeError('')
        } else if (msg.unsupported) {
          // 老 CLI 无 plugins/describe：只展示 listing 信息，不报错
          setDescribeData(null)
          setDescribeError('')
        } else {
          setDescribeData(null)
          setDescribeError(msg.error ?? t('settings.plugins.detailFailed'))
        }
      } else if (
        msg.op === 'error' &&
        (pendingRef.current.loading || pendingRef.current.busy) &&
        // 只认本页发起的操作（sourceOp 由 Kotlin 回显原 op）：聊天/其它设置域的
        // 全局错误不能把插件页的 loading/busy 清掉并顶一条无关错文
        (msg.sourceOp?.startsWith('plugins'))
      ) {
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

  // 切分段/改搜索词时收起分组展开状态，避免展开位置错位
  useEffect(() => {
    setExpandedGroups(new Set())
  }, [segment, marketQuery])

  const run = (key: string, payload: Parameters<typeof sendToJava>[0]) => {
    if (busy) return
    setBusy(key)
    setCancelRequested(false)
    setOpError('')
    sendToJava(payload)
  }

  // 可取消的在途操作：install / 启停（toggle、builtin）。update/uninstall/restore 无取消通道。
  const busyCancellable = !!busy && /^(install|toggle|builtin):/.test(busy)
  const cancelBusy = () => {
    if (!busyCancellable || cancelRequested) return
    setCancelRequested(true)
    sendToJava({ op: 'pluginsCancelOperation' })
  }

  /** 点卡片进详情：拉 plugins/describe（组件分区）；同名卡片重复点直接复用当前详情 */
  const openDetail = (plugin: PluginSummary, builtin?: boolean) => {
    setDetail({ plugin, builtin })
    setDescribeData(null)
    setDescribeError('')
    if (!workspace) {
      setDescribeLoading(false)
      return
    }
    setDescribeLoading(true)
    sendToJava({
      op: 'pluginsDescribe',
      workspacePath: workspace,
      pluginName: plugin.name,
      marketplace: plugin.marketplace,
    })
  }

  const closeDetail = () => {
    setDetail(null)
    setDescribeData(null)
    setDescribeError('')
    setDescribeLoading(false)
  }

  const installed = data?.installedPlugins ?? []
  const available = data?.availablePlugins ?? []
  const restorable = data?.restorableBuiltins ?? []
  const diagnostics = data?.diagnostics ?? []
  const marketplaceNames = useMemo(
    () => new Map((data?.marketplaces ?? []).map((m) => [m.id, m.name])),
    [data],
  )
  const marketplaceOrder = useMemo(
    () => new Map((data?.marketplaces ?? []).map((m, i) => [m.id, i])),
    [data],
  )

  const matches = useCallback(
    (p: PluginAvailableSummary | PluginInstalledSummary, q: string) => {
      if (!q) return true
      const hay = [
        pluginDisplayName(p, locale),
        p.name,
        pluginDescription(p, locale) ?? '',
        p.description ?? '',
      ].join('\n').toLowerCase()
      return hay.includes(q)
    },
    [locale],
  )

  const qInstalled = installedQuery.trim().toLowerCase()
  const qMarket = marketQuery.trim().toLowerCase()

  const filteredInstalled = useMemo(
    () => installed.filter((p) => matches(p, qInstalled)),
    [installed, matches, qInstalled],
  )
  const filteredRestorable = useMemo(
    () => restorable.filter((p) => matches(p, qInstalled)),
    [restorable, matches, qInstalled],
  )
  const availableById = useMemo(
    () => new Map(available.map((p) => [p.id, p])),
    [available],
  )
  // 内置插件 = plugins/list 中非 cache 源（与桌面端插件管理「内置」分组同口径）
  const builtinEntries = useMemo(
    () => (data?.plugins ?? []).filter((p) => p.source !== 'cache'),
    [data],
  )
  const filteredBuiltins = useMemo(
    () =>
      builtinEntries.filter((entry) => {
        if (!qInstalled) return true
        const avail = availableById.get(entry.id)
        const hay = [
          avail ? pluginDisplayName(avail, locale) : entry.name,
          entry.name,
          avail ? (pluginDescription(avail, locale) ?? '') : '',
          entry.description ?? '',
        ].join('\n').toLowerCase()
        return hay.includes(qInstalled)
      }),
    [builtinEntries, availableById, qInstalled, locale],
  )
  const builtinIds = useMemo(
    () => new Set(builtinEntries.map((p) => p.id)),
    [builtinEntries],
  )
  // 市场保留已装项（只标「已安装」，不提供启停/卸载），与桌面端商店一致
  const segmentItems = useMemo(
    () => available.filter((p) => segmentOf(p) === segment),
    [available, segment],
  )
  const filteredMarket = useMemo(
    () => segmentItems.filter((p) => matches(p, qMarket)),
    [segmentItems, matches, qMarket],
  )

  const sortByName = useCallback(
    (a: PluginAvailableSummary, b: PluginAvailableSummary) =>
      pluginDisplayName(a, locale).localeCompare(pluginDisplayName(b, locale), locale),
    [locale],
  )

  const marketGroups = useMemo(() => {
    if (segment === 'personal') {
      const byMarket = new Map<string, PluginAvailableSummary[]>()
      for (const p of filteredMarket) {
        const list = byMarket.get(p.marketplace) ?? []
        list.push(p)
        byMarket.set(p.marketplace, list)
      }
      return [...byMarket.entries()]
        .sort(
          (a, b) =>
            (marketplaceOrder.get(a[0]) ?? Number.MAX_SAFE_INTEGER) -
              (marketplaceOrder.get(b[0]) ?? Number.MAX_SAFE_INTEGER) ||
            a[0].localeCompare(b[0]),
        )
        .map(([id, items]) => ({
          key: `market:${id}`,
          label: PERSONAL_MARKETPLACE_LABEL_KEYS[id]
            ? t(PERSONAL_MARKETPLACE_LABEL_KEYS[id])
            : (marketplaceNames.get(id) ?? id),
          items: [...items].sort(sortByName),
          total: items.length,
        }))
    }
    const byCategory = new Map<string, PluginAvailableSummary[]>()
    for (const p of filteredMarket) {
      const cat = storeCategory(p)
      const list = byCategory.get(cat) ?? []
      list.push(p)
      byCategory.set(cat, list)
    }
    return [...byCategory.entries()]
      .sort((a, b) => compareCategory(a[0], b[0]))
      .map(([cat, items]) => ({
        key: `category:${cat}`,
        label: CATEGORY_LABEL_KEYS[cat] ? t(CATEGORY_LABEL_KEYS[cat]) : cat,
        items: [...items].sort(sortByName),
        total: items.length,
      }))
  }, [filteredMarket, marketplaceNames, marketplaceOrder, segment, sortByName, t])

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

  /** 内置插件启停：写用户级配置（plugins/list 条目没有 scope 字段）*/
  const toggleBuiltin = (p: PluginListEntry, enabled: boolean) =>
    run(`builtin:${p.id}`, {
      op: 'pluginsSetEnabled',
      workspacePath: workspace,
      pluginId: p.id,
      enabled,
      scope: 'user',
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

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const unsupportedNotice = (
    <div className="plugin-market__empty">
      <span className="codicon codicon-warning" />
      <div>
        <div className="plugin-market__empty-title">{t('settings.plugins.unsupported')}</div>
        <div>{t('settings.plugins.unsupportedHint')}</div>
      </div>
    </div>
  )

  const loadingOrError = () => {
    if (loading && !data) {
      return (
        <div className="plugin-market__empty">
          <span className="codicon codicon-loading spin" />
          {t('settings.plugins.loading')}
        </div>
      )
    }
    if (error && !data && !unsupported) {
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
    return undefined
  }

  const installedBody = () => {
    // 老 CLI 兜底可能不带 data（如缺工作区路径）：也要展示提示，不能白屏
    if (unsupported && !data) return unsupportedNotice
    const state = loadingOrError()
    if (state !== undefined) return state
    // 老 CLI 的 installedPlugins 已含 plugins/list 全量条目，再列内置会重复
    const showBuiltinSection = !unsupported && filteredBuiltins.length > 0
    return (
      <>
        {unsupported && unsupportedNotice}
        {filteredInstalled.length === 0 && !showBuiltinSection ? (
          <div className="plugin-market__hint">{t('settings.plugins.emptyInstalled')}</div>
        ) : (
          filteredInstalled.map((p) => (
            <PluginCard
              key={p.id}
              plugin={p}
              mode="installed"
              locale={locale}
              busy={busy === `toggle:${p.id}` || busy === `update:${p.id}` || busy === `uninstall:${p.id}`}
              onToggle={(enabled) => toggle(p, enabled)}
              onOpen={() => openDetail(p)}
              onUninstall={() => setPendingUninstall(p)}
              onUpdate={
                p.updateStatus === 'update-available' || p.updateStatus === 'version-changed'
                  ? () => update(p)
                  : undefined
              }
            />
          ))
        )}

        {/* 内置插件：plugins/list 非 cache 源，随 CLI 自带，只能启停不能卸载 */}
        {showBuiltinSection && (
          <section className="plugin-market__section">
            <h3 className="plugin-market__heading">
              {t('settings.plugins.builtin')}
              <span className="plugin-market__count">{filteredBuiltins.length}</span>
            </h3>
            {filteredBuiltins.map((entry) => {
              const avail = availableById.get(entry.id)
              const pseudo: PluginInstalledSummary = {
                id: entry.id,
                name: entry.name,
                marketplace: entry.marketplace ?? '',
                description: entry.description,
                version: entry.version,
                enabled: entry.enabled,
                scope: 'user',
                componentTypes: avail?.componentTypes,
                listing: avail?.listing,
              }
              return (
                <PluginCard
                  key={entry.id}
                  plugin={pseudo}
                  mode="installed"
                  locale={locale}
                  builtin
                  busy={busy === `builtin:${entry.id}`}
                  onToggle={(enabled) => toggleBuiltin(entry, enabled)}
                  onOpen={() => openDetail(pseudo, true)}
                />
              )
            })}
          </section>
        )}

        {filteredRestorable.length > 0 && (
          <section className="plugin-market__section">
            <h3 className="plugin-market__heading">{t('settings.plugins.restorableTitle')}</h3>
            <div className="plugin-market__grid">
              {filteredRestorable.map((p) => (
                <PluginCard
                  key={p.id}
                  plugin={p}
                  mode="market"
                  locale={locale}
                  busy={busy === `restore:${p.id}`}
                  onRestore={() => restore(p)}
                  onOpen={() => openDetail(p)}
                />
              ))}
            </div>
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

  const marketBody = () => {
    if (unsupported) return unsupportedNotice
    const state = loadingOrError()
    if (state !== undefined) return state
    if (filteredMarket.length === 0) {
      return <div className="plugin-market__hint">{t('settings.plugins.emptyMarket')}</div>
    }
    return marketGroups.map((group) => {
      const expanded = expandedGroups.has(group.key)
      const shown = expanded ? group.items : group.items.slice(0, MARKET_GROUP_PAGE_SIZE)
      return (
        <section className="plugin-market__group" key={group.key}>
          <div className="plugin-market__group-head">
            <span>{group.label}</span>
            <span className="plugin-market__count">{group.total}</span>
          </div>
          <div className="plugin-market__grid">
            {shown.map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                mode="market"
                locale={locale}
                builtin={builtinIds.has(p.id)}
                busy={busy === `install:${p.id}`}
                onInstall={() => install(p)}
                onOpen={() => openDetail(p, builtinIds.has(p.id))}
              />
            ))}
          </div>
          {group.total > MARKET_GROUP_PAGE_SIZE && (
            <button className="plugin-market__more" onClick={() => toggleGroup(group.key)}>
              {expanded
                ? t('settings.plugins.showLess')
                : t('settings.plugins.showAll', { count: group.total })}
            </button>
          )}
        </section>
      )
    })
  }

  // 详情页：整页替换列表（对齐桌面端商店详情，上一步返回；只读，无操作按钮）
  if (detail) {
    return (
      <div className="plugin-market-view">
        <PluginDetailView
          plugin={detail.plugin}
          builtin={detail.builtin}
          locale={locale}
          describe={describeData}
          loading={describeLoading}
          error={describeError}
          onBack={closeDetail}
        />
      </div>
    )
  }

  const segments: { key: StoreSegment; label: string }[] = [
    { key: 'public', label: t('settings.plugins.segmentPublic') },
    { key: 'community', label: t('settings.plugins.segmentCommunity') },
    { key: 'personal', label: t('settings.plugins.segmentPersonal') },
  ]

  return (
    <div className="plugin-market-view">
      <div className="plugin-market__header">
        <div className="plugin-market__tabs" role="tablist">
          {([
            { key: 'installed' as const, label: t('settings.plugins.tabInstalled') },
            { key: 'market' as const, label: t('settings.plugins.tabMarket') },
          ]).map((tab) => (
            <button
              key={tab.key}
              role="tab"
              aria-selected={pageTab === tab.key}
              className={cx('plugin-market__tab', pageTab === tab.key && 'is-active')}
              onClick={() => setPageTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="plugin-market__toolbar">
          {pageTab === 'market' && (
            <div className="plugin-market__segments" role="tablist" aria-label={t('settings.plugins.tabMarket')}>
              {segments.map((seg) => (
                <button
                  key={seg.key}
                  role="tab"
                  aria-selected={segment === seg.key}
                  className={cx('plugin-market__segment', segment === seg.key && 'is-active')}
                  onClick={() => setSegment(seg.key)}
                >
                  {seg.label}
                </button>
              ))}
            </div>
          )}
          <div className="settings-search">
            <span className="codicon codicon-search" />
            {pageTab === 'installed' ? (
              <input
                value={installedQuery}
                onChange={(e) => setInstalledQuery(e.target.value)}
                placeholder={t('settings.plugins.searchPlaceholder')}
                spellCheck={false}
              />
            ) : (
              <input
                value={marketQuery}
                onChange={(e) => setMarketQuery(e.target.value)}
                placeholder={t('settings.plugins.searchPlaceholder')}
                spellCheck={false}
              />
            )}
          </div>
          {busyCancellable && (
            <button
              className="plugin-market__btn"
              onClick={cancelBusy}
              disabled={cancelRequested}
              title={t('settings.plugins.cancelOperation')}
            >
              <span className={cx('codicon', cancelRequested ? 'codicon-loading spin' : 'codicon-close')} />
              {cancelRequested ? t('settings.plugins.cancelling') : t('settings.plugins.cancelOperation')}
            </button>
          )}
          <button
            className="settings-refresh"
            onClick={load}
            disabled={loading || !workspace}
            title={t('settings.plugins.refresh')}
          >
            <span className={cx('codicon', loading ? 'codicon-loading spin' : 'codicon-refresh')} />
            {t('settings.plugins.refresh')}
          </button>
        </div>
      </div>

      <div className="plugin-market__body">
        <div className="plugin-market__notice">{t('settings.plugins.newSessionHint')}</div>
        {opError && (
          <div className="plugin-market__error">
            <span className="codicon codicon-error" />
            {opError}
          </div>
        )}
        {pageTab === 'installed' ? installedBody() : marketBody()}
      </div>

      {pendingUninstall && (
        <ConfirmDialog
          title={t('settings.plugins.confirmUninstallTitle')}
          message={t('settings.plugins.confirmUninstallBody', {
            name: pluginDisplayName(pendingUninstall, locale),
          })}
          onConfirm={confirmUninstall}
          onCancel={() => setPendingUninstall(null)}
        />
      )}
    </div>
  )
}
