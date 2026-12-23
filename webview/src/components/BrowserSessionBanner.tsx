/**
 * 会话级外部浏览器状态横幅（聊天区顶部紧凑条）
 *
 * 数据源：browserExtensionSessionStatus（按 currentSessionId 查询，切换会话清理/重查）。
 * 展示：浏览器 / 全部已认领标签（多标签逐条 chip）/ 调试状态；提供「交还用户」与
 * 「浏览器设置」入口。
 */
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import type { BrowserSessionClaim } from '@/types/messages'
import '../styles/browser-session-banner.less'

export function BrowserSessionBanner({
  onOpenSettings,
}: {
  /** 打开设置页「智能操作 → 浏览器」子页 */
  onOpenSettings: () => void
}) {
  const { t } = useTranslation()
  const currentSessionId = useStore((s) => s.currentSessionId)
  const status = useStore((s) => s.browserSessionStatus)
  const pending = useStore((s) => s.extensionPendingTab)
  const loadSessionStatus = useStore((s) => s.loadBrowserExtensionSessionStatus)
  const releaseTab = useStore((s) => s.releaseBrowserExtensionTab)

  useEffect(() => {
    loadSessionStatus()
    if (!currentSessionId) return
    const timer = window.setInterval(loadSessionStatus, 3000)
    return () => window.clearInterval(timer)
  }, [currentSessionId, loadSessionStatus])

  if (!status) return null
  const standby = !currentSessionId

  const claims = status.claims
  const hasClaims = claims.length > 0 || !!(status.browserId && (status.tabId || status.debuggerAttached))
  const hasError = !!status.error || status.ok === false
  // 待命态仅展示乐观认领提示，不展示错误条（错误由设置页承接）
  if (!hasClaims && (standby || !hasError)) return null

  // 兼容旧形态（只有顶层 tabId 没有 claims 数组）：补成单条列表，统一渲染多标签
  const fallbackClaims: BrowserSessionClaim[] =
    status.browserId && status.tabId
      ? [{
          browserId: status.browserId,
          browserName: status.browserName,
          tabId: status.tabId,
          title: status.title,
          url: status.url,
          debuggerAttached: status.debuggerAttached,
        }]
      : []
  const displayClaims = claims.length > 0 ? claims : fallbackClaims
  const browserNames = Array.from(
    new Set(displayClaims.map((c) => c.browserName || c.browserId).filter((name): name is string => !!name)),
  )
  const browserLabel =
    browserNames.length > 0
      ? browserNames.join(' / ')
      : status.browserName || status.browserId || t('browser.session.unknownBrowser')
  const debuggerAttached =
    displayClaims.length > 0
      ? displayClaims.some((c) => c.debuggerAttached === true) || status.debuggerAttached
      : status.debuggerAttached
  const count = displayClaims.length

  const handleRelease = () => {
    if (displayClaims.length > 0) {
      displayClaims.forEach((c) => {
        if (c.browserId && c.tabId) releaseTab(c.browserId, c.tabId)
      })
    } else if (status.browserId && status.tabId) {
      releaseTab(status.browserId, status.tabId)
    }
  }

  if (!hasClaims) {
    return (
      <div className="browser-session-banner browser-session-banner--error" role="status">
        <span className="codicon codicon-warning browser-session-banner__icon" aria-hidden="true" />
        <span className="browser-session-banner__text browser-session-banner__error">{status.error}</span>
        <button
          type="button"
          className="browser-session-banner__btn browser-session-banner__btn--ghost"
          onClick={onOpenSettings}
        >
          {t('browser.session.openSettings')}
        </button>
      </div>
    )
  }

  return (
    <div className="browser-session-banner" role="status">
      <span className="browser-session-banner__chip" title={browserLabel}>
        {browserLabel}
      </span>
      {count > 1 && (
        <span className="browser-session-banner__count">
          {t('browser.external.tabCount', { count })}
        </span>
      )}
      {displayClaims.length > 0 && (
        <>
          <span className="browser-session-banner__sep" aria-hidden="true">·</span>
          <span className="browser-session-banner__tab-list" role="list">
            {displayClaims.map((c) => {
              const tabLabel = c.title || c.url || c.tabId || t('browser.session.unknownTab')
              return (
                <span
                  key={`${c.browserId}:${c.tabId}`}
                  role="listitem"
                  className="browser-session-banner__tab-chip"
                  title={c.url || tabLabel}
                >
                  <span className="browser-session-banner__tab-chip-title">{tabLabel}</span>
                </span>
              )
            })}
          </span>
        </>
      )}
      <span
        className={`browser-session-banner__debug${debuggerAttached ? ' is-on' : ' is-off'}`}
      >
        <span className="codicon codicon-debug-alt" aria-hidden="true" />
        <span>{debuggerAttached ? t('browser.session.debuggerOn') : t('browser.session.debuggerOff')}</span>
      </span>
      {standby && (
        <span className="browser-session-banner__standby-hint" role="note">
          <span className="codicon codicon-info" aria-hidden="true" />
          <span>{t('browser.session.bindPending')}</span>
        </span>
      )}
      <span className="browser-session-banner__spacer" />
      {status.error && (
        <span className="browser-session-banner__error" title={status.error}>{status.error}</span>
      )}
      <button
        type="button"
        className="browser-session-banner__btn"
        onClick={handleRelease}
        disabled={!!pending}
      >
        {t('browser.external.release')}
      </button>
      <button
        type="button"
        className="browser-session-banner__btn browser-session-banner__btn--ghost"
        onClick={onOpenSettings}
      >
        {t('browser.session.openSettings')}
      </button>
    </div>
  )
}
