/**
 * 输入框顶栏「智能操作」快捷弹层
 *
 * 入口=原电脑操作图标（改智能操作 wand 图标）。弹层第一项保留原行为：把
 * zcgui-computer-use 技能提及内联插进输入框；随后按已连接浏览器扩展分组列出
 * 可用标签页，点击即认领（与设置页「智能操作 → 浏览器」同一条 claim 链路）。
 *
 * 数据加载：打开即拉 browserExtensionStatus（store 应答里会对各连接自动刷新标签页），
 * 打开期间每 4s 轮询；右上角手动刷新按钮同步刷新。无会话/待命态认领语义由
 * claimBrowserExtensionTab 自带（workspaceKey 绑定，首个会话承接）。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import '../styles/smart-action-popover.less'

interface Props {
  /** 输入框当前是否已装 CUA 技能 chip（显示“已插入”）*/
  cuaInserted: boolean
  /** 插入 zcgui-computer-use 技能提及（原电脑操作入口行为）*/
  onInsertCua: () => void
  onClose: () => void
  /** 跳设置页「智能操作」分区（由 App 切视图，缺省不显示入口按钮）*/
  onOpenAutomationSettings?: () => void
}

export function SmartActionPopover({ cuaInserted, onInsertCua, onClose, onOpenAutomationSettings }: Props) {
  const { t } = useTranslation()
  const extensionState = useStore((s) => s.browserExtensionState)
  const tabsByBrowser = useStore((s) => s.extensionTabsByBrowser)
  const claims = useStore((s) => s.extensionClaims)
  const pendingTab = useStore((s) => s.extensionPendingTab)
  const loadBrowserExtensionStatus = useStore((s) => s.loadBrowserExtensionStatus)
  const refreshBrowserExtensionTabs = useStore((s) => s.refreshBrowserExtensionTabs)
  const claimBrowserExtensionTab = useStore((s) => s.claimBrowserExtensionTab)

  const [refreshing, setRefreshing] = useState(false)
  const refreshTimerRef = useRef<number | null>(null)
  /** 最近一次发起的认领目标（等待 pending 结束判定成功/失败）*/
  const claimingRef = useRef<{ browserId: string; tabId: string } | null>(null)
  /** pending 曾置位（区分“打开弹层时无 pending”与“本次认领请求结束”）*/
  const pendingSeenRef = useRef(false)
  const [claimError, setClaimError] = useState<string | null>(null)

  // 打开即拉状态（应答处理会顺带刷新各连接标签页）；打开期间轮询保持列表新鲜
  useEffect(() => {
    loadBrowserExtensionStatus()
    const timer = window.setInterval(loadBrowserExtensionStatus, 4000)
    return () => window.clearInterval(timer)
  }, [loadBrowserExtensionStatus])

  useEffect(
    () => () => {
      if (refreshTimerRef.current != null) window.clearTimeout(refreshTimerRef.current)
    },
    [],
  )

  // 认领请求收尾：成功（claims 落到该 tab）关闭弹层；失败（浏览器错误）留层内联展示
  useEffect(() => {
    if (pendingTab) {
      pendingSeenRef.current = true
      return
    }
    if (!pendingSeenRef.current) return
    pendingSeenRef.current = false
    const target = claimingRef.current
    if (!target) return
    claimingRef.current = null
    if (useStore.getState().extensionClaims[target.browserId] === target.tabId) {
      onClose()
    } else {
      setClaimError(useStore.getState().browserError || t('browser.external.claimFailed'))
    }
  }, [pendingTab, claims, onClose, t])

  const handleRefresh = () => {
    if (refreshing) return
    setRefreshing(true)
    loadBrowserExtensionStatus()
    // 已缓存连接立即重拉标签页，不等 status 应答（首开/已连接场景更快出结果）
    for (const c of useStore.getState().browserExtensionState?.connections ?? []) {
      refreshBrowserExtensionTabs(c.browserId)
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      setRefreshing(false)
    }, 800)
  }

  const handleClaim = (browserId: string, tabId: string) => {
    if (pendingTab) return
    setClaimError(null)
    claimingRef.current = { browserId, tabId }
    claimBrowserExtensionTab(browserId, tabId)
  }

  const openSettings = () => {
    onClose()
    onOpenAutomationSettings?.()
  }

  const connections = extensionState?.connections ?? []
  const running = extensionState?.running === true
  const totalTabs = connections.reduce((sum, c) => sum + (tabsByBrowser[c.browserId]?.length ?? 0), 0)
  const busy = !!pendingTab

  return (
    <div className="smart-action-popover" role="dialog" aria-label={t('browser.smartAction.title')}>
      <div className="smart-action__header">
        <span className="smart-action__header-title">
          <span className="codicon codicon-cursor" aria-hidden="true" />
          <span>{t('browser.smartAction.title')}</span>
        </span>
        <button
          type="button"
          className="smart-action__icon-btn"
          onClick={handleRefresh}
          disabled={refreshing}
          title={t('browser.smartAction.refresh')}
          aria-label={t('browser.smartAction.refresh')}
        >
          <span className={`codicon ${refreshing ? 'codicon-loading codicon-modifier-spin' : 'codicon-refresh'}`} />
        </button>
      </div>

      <div className="smart-action__scroll">
        {/* 第一项：原电脑操作入口行为（发送/插入 zcgui-computer-use 技能名） */}
        <button
          type="button"
          className={`smart-action__cua${cuaInserted ? ' is-inserted' : ''}`}
          onClick={() => {
            onInsertCua()
            onClose()
          }}
        >
          <span className="smart-action__cua-icon">
            <span className="codicon codicon-device-desktop" aria-hidden="true" />
          </span>
          <span className="smart-action__cua-body">
            <span className="smart-action__cua-title">{t('browser.smartAction.cuaTitle')}</span>
            <span className="smart-action__cua-desc">{t('browser.smartAction.cuaDesc')}</span>
          </span>
          <span className="smart-action__cua-action">
            <span className={`codicon ${cuaInserted ? 'codicon-check' : 'codicon-plus'}`} aria-hidden="true" />
            {cuaInserted ? t('browser.smartAction.cuaInserted') : t('browser.smartAction.cuaAction')}
          </span>
        </button>

        <div className="smart-action__section-head">
          <span className="smart-action__section-title">
            <span className="codicon codicon-browser" aria-hidden="true" />
            <span>{t('browser.smartAction.browserTabs')}</span>
            {totalTabs > 0 && <span className="smart-action__count">{totalTabs}</span>}
          </span>
          {onOpenAutomationSettings && (
            <button type="button" className="smart-action__link" onClick={openSettings}>
              {t('browser.smartAction.browserSettings')}
            </button>
          )}
        </div>

        {claimError && (
          <div className="smart-action__error" role="alert">
            <span className="codicon codicon-error" aria-hidden="true" />
            <span>{claimError}</span>
          </div>
        )}

        {extensionState === null ? (
          <div className="smart-action__placeholder">
            <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
            <span>{t('browser.smartAction.checking')}</span>
          </div>
        ) : !running ? (
          <div className="smart-action__placeholder">
            <span className="codicon codicon-plug" aria-hidden="true" />
            <span>{t('browser.smartAction.bridgeDown')}</span>
            <small>{t('browser.smartAction.connectHint')}</small>
            {onOpenAutomationSettings && (
              <button type="button" className="smart-action__link smart-action__link--btn" onClick={openSettings}>
                {t('browser.smartAction.openSettings')}
              </button>
            )}
          </div>
        ) : connections.length === 0 ? (
          <div className="smart-action__placeholder">
            <span className="codicon codicon-plug" aria-hidden="true" />
            <span>{t('browser.smartAction.notConnected')}</span>
            <small>{t('browser.smartAction.connectHint')}</small>
            {onOpenAutomationSettings && (
              <button type="button" className="smart-action__link smart-action__link--btn" onClick={openSettings}>
                {t('browser.smartAction.openSettings')}
              </button>
            )}
          </div>
        ) : (
          connections.map((connection) => {
            const tabs = tabsByBrowser[connection.browserId]
            const browserName = connection.browserName || 'Chromium'
            const version = connection.browserVersion ? ` ${connection.browserVersion}` : ''
            return (
              <div key={connection.browserId} className="smart-action__connection">
                <div className="smart-action__connection-head">
                  <span className="smart-action__connection-name" title={browserName + version}>
                    {browserName}
                    {version}
                  </span>
                  <span className="smart-action__connection-count">
                    {t('browser.external.tabCount', { count: tabs?.length ?? 0 })}
                  </span>
                </div>
                {tabs === undefined ? (
                  <div className="smart-action__placeholder smart-action__placeholder--sm">
                    <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
                    <span>{t('browser.smartAction.tabsLoading')}</span>
                  </div>
                ) : tabs.length === 0 ? (
                  <div className="smart-action__placeholder smart-action__placeholder--sm">
                    <span>{t('browser.external.tabsEmpty')}</span>
                  </div>
                ) : (
                  <div className="smart-action__tab-list" role="list">
                    {tabs.map((tab) => {
                      const tabLabel = tab.title || tab.url || tab.id
                      const claimedHere = claims[connection.browserId] === tab.id || tab.claimed === true
                      const occupiedBy = claimedHere ? undefined : tab.occupiedBy
                      const pending = pendingTab === `${connection.browserId}:${tab.id}`
                      const disabled = pending || busy || claimedHere || !!occupiedBy
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="listitem"
                          className={`smart-action__tab${claimedHere ? ' is-claimed' : ''}${occupiedBy ? ' is-occupied' : ''}`}
                          disabled={disabled}
                          onClick={() => handleClaim(connection.browserId, tab.id)}
                          title={occupiedBy ? t('browser.external.occupiedHint') : tab.url || tabLabel}
                        >
                          <span className="smart-action__tab-title">{tabLabel}</span>
                          <span className="smart-action__tab-state">
                            {pending ? (
                              <>
                                <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
                                <span>{t('browser.external.claiming')}</span>
                              </>
                            ) : claimedHere ? (
                              <>
                                <span className="codicon codicon-check" aria-hidden="true" />
                                <span>{t('browser.external.claimed')}</span>
                              </>
                            ) : occupiedBy ? (
                              <>
                                <span className="codicon codicon-lock" aria-hidden="true" />
                                <span>{t('browser.external.occupied')}</span>
                              </>
                            ) : (
                              <>
                                <span className="codicon codicon-link" aria-hidden="true" />
                                <span>{t('browser.external.claim')}</span>
                              </>
                            )}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}