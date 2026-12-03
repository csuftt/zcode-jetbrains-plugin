/**
 * 浏览器设置视图（设置页「智能操作 → 浏览器」子页签；对齐 ZCode 客户端 设置→浏览器 能力）：
 *
 *   浏览器控制：开关走官方 plugins/setEnabled（与 ZCode 客户端共用同一份插件配置，
 *              新会话生效）；未安装时开关禁用并提示去「插件」页安装。
 *   浏览器数据：清除缓存（HTTP 缓存/Cache Storage/Service Worker，保留 Cookie 与本地
 *              站点数据）/ 清除全部（追加 Cookie/localStorage/IndexedDB，不可撤销）；
 *              每个条目旁「查看」按钮弹数据概览（按站点分组，占用与数量级）
 *
 *   （「安全→忽略证书校验」曾于 0.2.3 实现后移除：IntelliJ 的 JCEF 对证书错误有自带
 *    的"另存为可信站点"弹窗接管，开关开与不开都会弹，无实际意义。）
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { onMessage, sendToJava } from '@/ipc/bridge'
import { ConfirmDialog } from './ConfirmDialog'
import { SettingToggle } from './SettingToggle'
import type { BrowserDataOverview, BrowserOverviewSite, EnvStatus } from '@/types/messages'
import type { TFunction } from 'i18next'
import '../styles/browser-settings.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** 字节 → B/KB/MB/GB（概览行内联展示）*/
function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

/** 单站点行的数据徽标（-1/0 不展示对应项）*/
function siteTags(t: TFunction, s: BrowserOverviewSite): string[] {
  const tags: string[] = []
  if (s.cookies > 0) tags.push(t('browser.overview.tagCookies', { count: s.cookies }))
  if (s.cacheStorages > 0) tags.push(t('browser.overview.tagCaches', { count: s.cacheStorages }))
  if (s.serviceWorkers > 0) tags.push(t('browser.overview.tagSw', { count: s.serviceWorkers }))
  if (s.localStorageEntries > 0) tags.push(t('browser.overview.tagLs', { count: s.localStorageEntries }))
  if (s.hasIndexedDb) tags.push(t('browser.overview.tagIdb', { size: fmtBytes(s.indexedDbBytes) }))
  if (!tags.length) tags.push(t('browser.overview.tagEmpty'))
  return tags
}

/** 浏览器调试通道降级档位（EnvBanner 撤出后状态在此常驻展示）*/
type ChannelDown = 'cefDown' | 'handlerMissing' | 'generic'

/** 由 envStatus.browserHost 推导降级档位；健康/未探测（null，RD/旧包）不评判 */
function channelDownOf(status: EnvStatus | null): ChannelDown | null {
  const bh = status?.browserHost
  if (!bh || bh.ok) return null
  if (bh.code === 'browserHostCefDown') return 'cefDown'
  if (bh.code === 'browserHostHandlerMissing') return 'handlerMissing'
  return 'generic'
}

/** 浏览器控制卡（官方 plugins/setEnabled 开关；与 ZCode 客户端共用同一份配置）*/
function BrowserControlCard({
  enabled,
  installed,
  rdHost,
  channelDown,
  busy,
  error,
  onToggle,
}: {
  enabled: boolean
  installed: boolean
  rdHost: boolean
  channelDown: ChannelDown | null
  busy: boolean
  error: string | null
  onToggle: () => void
}) {
  const { t } = useTranslation()
  const checkEnv = useStore((s) => s.checkEnv)
  const [rechecking, setRechecking] = useState(false)

  // 重新检测：Java 侧对 handlerMissing 有补注册自愈，cefDown 指引重启 IDE
  const handleRecheck = () => {
    if (rechecking) return
    setRechecking(true)
    checkEnv()
    setTimeout(() => setRechecking(false), 3000)
  }

  return (
    <div className="browser-settings__control">
      <SettingToggle
        icon={enabled ? 'codicon-remote' : 'codicon-circle-slash'}
        title={t('browser.control.switchTitle')}
        desc={t('browser.control.switchDesc')}
        on={enabled}
        busy={busy}
        disabled={!installed}
        onHint={t('browser.control.onHint')}
        offHint={t('browser.control.offHint')}
        onToggle={onToggle}
      />
      {!installed && (
        <div className="browser-settings__rd-note">
          <span className="codicon codicon-warning" />
          <span>{t('browser.control.notInstalledHint')}</span>
        </div>
      )}
      {channelDown && (
        <div className="browser-settings__rd-note">
          <span className="codicon codicon-warning" />
          <span>
            {channelDown === 'cefDown'
              ? t('browser.control.cefDown')
              : channelDown === 'handlerMissing'
                ? t('browser.control.handlerMissing')
                : t('browser.control.channelDown')}
          </span>
          <button
            type="button"
            className="browser-settings__recheck"
            onClick={handleRecheck}
            disabled={rechecking}
          >
            <span className={`codicon codicon-refresh${rechecking ? ' codicon-modifier-spin' : ''}`} />
            {t('browser.control.recheck')}
          </button>
        </div>
      )}
      {rdHost && (
        <div className="browser-settings__action-desc browser-settings__rd-note">
          <span className="codicon codicon-remote" />
          <span>{t('browser.control.rdUnavailable')}</span>
        </div>
      )}
      {error && <div className="browser-settings__op-error">{error}</div>}
    </div>
  )
}

/** 概览弹窗：全局占用行 + 按站点分组（缓存档只列有缓存类数据的站点；全部档列全部站点）*/
function OverviewDialog({ all, data, onClose }: { all: boolean; data: BrowserDataOverview; onClose: () => void }) {
  const { t } = useTranslation()

  const sites = all
    ? data.sites
    : data.sites.filter((s) => s.cacheStorages > 0 || s.serviceWorkers > 0)

  const globalRows: { label: string; value: string }[] = [
    {
      label: t('browser.overview.httpCache'),
      value: `${fmtBytes(data.httpCacheBytes)} · ${t('browser.overview.entries', { count: data.httpCacheEntries })}`,
    },
    { label: t('browser.overview.codeCache'), value: fmtBytes(data.codeCacheBytes) },
  ]
  if (all && data.cookieCount >= 0) {
    globalRows.push({
      label: t('browser.overview.cookies'),
      value: t('browser.overview.cookieCount', { count: data.cookieCount }),
    })
  }

  return (
    <div className="modal-overlay" onClick={onClose} role="presentation">
      <div className="modal-content browser-overview" onClick={(e) => e.stopPropagation()}>
        <h3 className="browser-overview__title">
          {t(all ? 'browser.data.clearAll' : 'browser.data.clearCache')}
        </h3>

        <div className="browser-overview__rows">
          {globalRows.map((r) => (
            <div className="browser-overview__row" key={r.label}>
              <span className="browser-overview__label">{r.label}</span>
              <span className="browser-overview__value">{r.value}</span>
            </div>
          ))}
        </div>

        <div className="browser-overview__site-head">{t('browser.overview.bySite')}</div>
        {sites.length === 0 ? (
          <div className="browser-overview__empty">{t('browser.overview.noSites')}</div>
        ) : (
          <div className="browser-overview__sites">
            {sites.map((s) => (
              <div className="browser-overview__site" key={s.origin}>
                <div className="browser-overview__site-origin">
                  <span className={cx('codicon', s.open ? 'codicon-browser' : 'codicon-circle-filled')} />
                  <span className="browser-overview__site-name" title={s.origin}>{s.origin}</span>
                  {s.open && <span className="browser-overview__badge">{t('browser.overview.openBadge')}</span>}
                </div>
                <div className="browser-overview__site-tags">
                  {siteTags(t, s).map((tag) => (
                    <span className="browser-overview__tag" key={tag}>{tag}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <p className="browser-overview__note">{t('browser.overview.note')}</p>
        <div className="browser-overview__footer">
          <button className="browser-overview__close" onClick={onClose}>
            {t('common.confirm.ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function BrowserSettingsView() {
  const { t } = useTranslation()
  const config = useStore((s) => s.browserConfig)
  const busy = useStore((s) => s.browserBusy)
  const error = useStore((s) => s.browserError)
  const cleared = useStore((s) => s.browserCleared)
  const overview = useStore((s) => s.browserOverview)
  const envStatus = useStore((s) => s.envStatus)
  const rdHost = useStore((s) => s.envStatus?.rdHost === true)
  const channelDown = channelDownOf(envStatus)
  const loadBrowserConfig = useStore((s) => s.loadBrowserConfig)
  const clearBrowserData = useStore((s) => s.clearBrowserData)
  const loadBrowserOverview = useStore((s) => s.loadBrowserOverview)
  const clearBrowserError = useStore((s) => s.clearBrowserError)
  const currentWorkspacePath = useStore((s) => s.currentWorkspacePath)
  const projectPath = useStore((s) => s.projectPath)
  const workspace = currentWorkspacePath || projectPath
  const [confirmAll, setConfirmAll] = useState(false)
  /** 概览弹窗档位（null=关闭；打开时每次重拉）*/
  const [overviewFor, setOverviewFor] = useState<'cache' | 'all' | null>(null)
  // 浏览器控制启停（官方 plugins/setEnabled；与 ZCode 客户端写同一份配置）
  const [controlBusy, setControlBusy] = useState(false)
  const [controlError, setControlError] = useState<string | null>(null)
  const controlTimerRef = useRef<number | null>(null)

  useEffect(() => {
    loadBrowserConfig()
  }, [loadBrowserConfig])

  // 启停回执（pluginsOperation）；15s 无回包兜底复位，防开关永远转圈
  useEffect(() => {
    const off = onMessage((msg) => {
      if (msg.op !== 'pluginsOperation' || msg.action !== 'setEnabled') return
      if (controlTimerRef.current != null) {
        window.clearTimeout(controlTimerRef.current)
        controlTimerRef.current = null
      }
      setControlBusy(false)
      if (msg.ok) {
        setControlError(null)
        loadBrowserConfig()
      } else {
        setControlError(msg.error || t('browser.control.toggleFailed'))
      }
    })
    return () => {
      off()
      if (controlTimerRef.current != null) window.clearTimeout(controlTimerRef.current)
    }
  }, [loadBrowserConfig, t])

  const toggleControl = () => {
    if (!config || !config.pluginInstalled || controlBusy) return
    setControlBusy(true)
    setControlError(null)
    sendToJava({
      op: 'pluginsSetEnabled',
      workspacePath: workspace || undefined,
      pluginId: 'browser-use@zcode-plugins-official',
      enabled: !config.browserControlEnabled,
      scope: 'user',
    })
    controlTimerRef.current = window.setTimeout(() => {
      controlTimerRef.current = null
      setControlBusy(false)
      setControlError(t('browser.control.toggleFailed'))
    }, 15000)
  }

  // 清理结果提示几秒后自动消失
  const [clearedVisible, setClearedVisible] = useState(false)
  useEffect(() => {
    if (!cleared) return
    setClearedVisible(true)
    const timer = setTimeout(() => setClearedVisible(false), 8000)
    return () => clearTimeout(timer)
  }, [cleared])

  const openOverview = (mode: 'cache' | 'all') => {
    setOverviewFor(mode)
    loadBrowserOverview()
  }

  const loaded = config != null

  return (
    <div className="browser-settings">
      {/* 浏览器控制（官方 plugins/setEnabled 开关；与 ZCode 客户端共用配置） */}
      <section className="browser-settings__section">
        <h3 className="browser-settings__section-title">{t('browser.control.title')}</h3>
        {loaded ? (
          <BrowserControlCard
            enabled={config.browserControlEnabled}
            installed={config.pluginInstalled}
            rdHost={rdHost}
            channelDown={channelDown}
            busy={controlBusy}
            error={controlError}
            onToggle={toggleControl}
          />
        ) : (
          <div className="browser-settings__readonly">{t('browser.loading')}</div>
        )}
        <small className="browser-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('browser.control.applyHint')}</span>
        </small>
      </section>

      {/* 浏览器数据 */}
      <section className="browser-settings__section">
        <h3 className="browser-settings__section-title">{t('browser.data.title')}</h3>
        <div className="browser-settings__action-row">
          <div className="browser-settings__action-body">
            <div className="browser-settings__action-name">{t('browser.data.clearCache')}</div>
            <div className="browser-settings__action-desc">{t('browser.data.clearCacheDesc')}</div>
          </div>
          <div className="browser-settings__action-btns">
            <button
              className="browser-settings__action-btn browser-settings__action-btn--ghost"
              onClick={() => openOverview('cache')}
              disabled={busy != null}
              title={t('browser.overview.title')}
            >
              <span className={cx('codicon', busy === 'overview' && !overview ? 'codicon-loading spin' : 'codicon-eye')} />
              {t('browser.overview.btn')}
            </button>
            <button
              className="browser-settings__action-btn"
              onClick={() => clearBrowserData('cache')}
              disabled={busy != null}
            >
              <span className={cx('codicon', busy === 'cache' ? 'codicon-loading spin' : 'codicon-clear-all')} />
              {busy === 'cache' ? t('browser.data.clearing') : t('browser.data.clearCacheBtn')}
            </button>
          </div>
        </div>
        <div className="browser-settings__action-row">
          <div className="browser-settings__action-body">
            <div className="browser-settings__action-name">{t('browser.data.clearAll')}</div>
            <div className="browser-settings__action-desc">{t('browser.data.clearAllDesc')}</div>
          </div>
          <div className="browser-settings__action-btns">
            <button
              className="browser-settings__action-btn browser-settings__action-btn--ghost"
              onClick={() => openOverview('all')}
              disabled={busy != null}
              title={t('browser.overview.title')}
            >
              <span className={cx('codicon', busy === 'overview' && !overview ? 'codicon-loading spin' : 'codicon-eye')} />
              {t('browser.overview.btn')}
            </button>
            <button
              className="browser-settings__action-btn browser-settings__action-btn--danger"
              onClick={() => setConfirmAll(true)}
              disabled={busy != null}
            >
              <span className={cx('codicon', busy === 'all' ? 'codicon-loading spin' : 'codicon-trash')} />
              {busy === 'all' ? t('browser.data.clearing') : t('browser.data.clearAllBtn')}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="browser-settings__error" onClick={() => clearBrowserError()}>
          <span className="codicon codicon-error" />
          <span>{error}</span>
        </div>
      )}
      {clearedVisible && cleared && (
        <div className="browser-settings__cleared">
          <span className="codicon codicon-pass" />
          <span>
            {t('browser.data.cleared', {
              httpCache: cleared.httpCache ? t('browser.data.cachePart') : '',
              cookies: cleared.all && cleared.cookies ? t('browser.data.cookiesPart') : '',
              sites: cleared.sites.length,
            })}
          </span>
        </div>
      )}

      {confirmAll && (
        <ConfirmDialog
          title={t('browser.data.clearAll')}
          message={t('browser.data.clearAllDesc')}
          danger
          onConfirm={() => {
            setConfirmAll(false)
            clearBrowserData('all')
          }}
          onCancel={() => setConfirmAll(false)}
        />
      )}

      {overviewFor != null && overview && (
        <OverviewDialog
          all={overviewFor === 'all'}
          data={overview}
          onClose={() => setOverviewFor(null)}
        />
      )}
    </div>
  )
}
