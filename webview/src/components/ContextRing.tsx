/**
 * 上下文用量圆环（输入框模型选择左边）
 *
 * 移植 CC-GUI TokenIndicator 的 SVG 双 circle 方案：
 *   - 背景灰圈 + 进度弧（strokeDasharray/strokeDashoffset），rotate(-90deg) 起点在顶部
 *   - 按百分比阈值变色：<70% 正常 / 70-90% 橙 / >90% 红
 *
 * 交互（2026-12-07 弹层 2.0）：
 *   - hover 预览：进入圆环打开；移出后 180ms 收起（给「圆环→弹层」留过桥时间）
 *   - 点击固定：点击圆环把弹层钉住，鼠标移出/弹层失焦都不收；Esc/点外部/再点圆环关闭
 *   - 双击仍保留为压缩快捷方式（显式按钮为主入口）
 *
 * 内容：
 *   - 上下文用量（进度 + 标记自动压缩阈值线 + 已用/总量）
 *   - 自动压缩阈值内联调整（开关 + 步进/输入，直接写 utils/autoCompactConfig）
 *   - 上下文构成（7 类中占比极小的两类合并「其他」；每类估算 token + 可展开说明/建议）
 *   - 缓存命中（本轮 + 本会话平均）、生成速度、本会话累计、GLM 额度
 *   - 底部动作：压缩上下文（二次确认）/ 上下文明细（明细弹窗）
 *
 * 数据：contextUsage（session/read）、contextBreakdown（model_complete 事件）、
 *       sessionDebug（TPS/缓存聚合）、sessionUsage（会话累计）、quota（HTTP quota/limit）
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useStore, isBigmodelProvider, isQuotaInFlight } from '@/store/useStore'
import { fmtTokens, limitTitle, fmtResetTimeCompact, fmtTime } from '@/utils/format'
import {
  AUTO_COMPACT_PERCENT_MAX,
  AUTO_COMPACT_PERCENT_MIN,
  clampAutoCompactPercent,
  readAutoCompactConfig,
  writeAutoCompactConfig,
} from '@/utils/autoCompactConfig'
import { aggregateContextBreakdown, contextCategoryInfoKeys } from '@/utils/contextCategories'
import { readGlmQuotaDisplayConfig } from '@/utils/glmQuotaDisplayConfig'
import { quotaWindowRows, remainingPercent, formatRemainPct, WINDOW_LABEL_I18N } from '@/utils/quotaWindows'
import type { QuotaWindowKey } from '@/utils/quotaWindows'
import { lastTpsRound, weightedAvgTps } from '@/utils/tps'
import type { ContextSource } from '@/types/messages'
import { ConfirmDialog } from './ConfirmDialog'
import { ContextDetailsDialog } from './ContextDetailsDialog'
import '../styles/input-box.less'

const POP_W = 340
/** hover 预览收起延迟：给鼠标从圆环挪进弹层留过桥时间 */
const CLOSE_DELAY_MS = 180

/** 上下文圆环配色（2026-10-08 用户从四方案预览中选定 B，基环透明度两轮微调后定 30%）：
 *  基环 = 青绿 30% 透明底（替代原灰底——灰色在顶栏彩色图标间突兀），常态弧 = 青绿实色
 *  （与下方分类明细的 skills 分类同族色）；>70% 黄 / >90% 红警示档不变。
 *  预览页 docs/internal/probe/context-ring-color-preview.html（本地 8471 服务） */
const RING_TRACK_COLOR = 'rgba(43,179,163,0.30)'
const RING_NORMAL_COLOR = '#2bb3a3'

/** 额度窗口进度条颜色（对齐官方客户端 chat-input-toolbar 额度面板：
    5h 蓝 / 周 绿 / 工具 紫 / 兜底行 橙。官方工具调用=--color-usage-chart-3，
    暗色主题下解析到 Tailwind violet-400=#a78bfa，取同值）
    2026-10-13 用户裁定：工具调用对齐官方紫，勿改青绿 */
const QUOTA_WINDOW_COLORS: Record<QuotaWindowKey | 'other', string> = {
  '5h': '#4a9eff',
  weekly: '#4caf50',
  tool: '#a78bfa',
  other: '#e09850',
}

export function ContextRing() {
  const { t } = useTranslation()
  const ctx = useStore((s) => s.contextUsage)
  const breakdown = useStore((s) => s.contextBreakdown)
  const currentModel = useStore((s) => s.currentModel)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const quota = useStore((s) => s.quota)
  const quotaFetchedAt = useStore((s) => s.quotaFetchedAt)
  const loadQuota = useStore((s) => s.loadQuota)
  const sessionDebug = useStore((s) => s.sessionDebug)
  const loadSessionDebug = useStore((s) => s.loadSessionDebug)
  const sessionUsage = useStore((s) => s.sessionUsage)
  const sessionUsageLoading = useStore((s) => s.sessionUsageLoading)
  const loadSessionUsage = useStore((s) => s.loadSessionUsage)
  const sendMessage = useStore((s) => s.sendMessage)

  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null)
  const [confirmCompact, setConfirmCompact] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [autoCompact, setAutoCompact] = useState(readAutoCompactConfig)
  const [thresholdInput, setThresholdInput] = useState(() => String(readAutoCompactConfig().thresholdPercent))
  const [expandedCat, setExpandedCat] = useState<string | null>(null)
  const ringRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | null>(null)

  const open = hovered || pinned

  // 无数据时显示空环占位（不隐藏，新会话也能看到圆环，数据来了自动更新）
  const hasData = ctx && ctx.size > 0
  const percentage = hasData ? Math.min(100, Math.max(0, (ctx!.used / ctx!.size) * 100)) : 0
  const color = !hasData
    ? 'var(--text-muted)'
    : percentage > 90
      ? 'var(--status-error)'
      : percentage > 70
        ? 'var(--status-warning)'
        : RING_NORMAL_COLOR

  // bigmodel 系模型可查额度（coding-plan 订阅 + API Key 渠道，monitor 按账号返回套餐；
  // 第三方 provider 不显示也不拉取）。「始终显示 GLM 用量」开关（设置→行为）绕过渠道
  // 判定：路由网关等实际走 GLM 的第三方渠道也显示（渲染时取值，无状态——设置页改动
  // 后切回聊天视图 ChatView 重挂即应用，钉住打开期间配置不会变）
  const isGlmPlan = isBigmodelProvider(currentModel?.providerId) || readGlmQuotaDisplayConfig().alwaysShow

  // 分类明细聚合（v1：session/read 的 runtime.breakdown；NEW 代：主回合完成事件的
  // contextUsageBreakdown，见 applyContextBreakdownEvent）。弹层合并「其他」保持紧凑。
  const categoryRows = aggregateContextBreakdown(breakdown, {
    usedTokens: ctx?.used ?? null,
    splitOther: false,
  })
  const expandedRow = expandedCat ? categoryRows.find((r) => r.source === expandedCat) : null

  // 额度窗口行（三标准窗 + 兜底行），弹窗额度区渲染唯一输入
  const quotaRows = quotaWindowRows(quota?.limits)

  // 生成速度聚合（session/debug 真值；空 = agent 进程内尚无完成请求，重启后从新回合累计）
  const tpsRounds = sessionDebug?.rounds ?? []
  const tpsLast = lastTpsRound(tpsRounds)
  const tpsAvg = weightedAvgTps(tpsRounds)
  // 有任一真值才渲染速度行（无数据不占行，弹窗不因本功能变长）——并成命中率下的
  // 单行而非独立区块：弹窗纵向已很长，独立区块（标题+3行+明细）真机反馈过长
  const hasTps = tpsLast != null || tpsAvg != null

  // 会话累计只有真消费过才显示（新会话/旧 CLI 全 0 不占弹层）
  const hasSessionUsage =
    sessionUsage != null && (sessionUsage.totalTokens > 0 || sessionUsage.modelRequestCount > 0)

  // 自动压缩：百分比阈值 → 有效 token 阈值（与顶部百分比同口径，按标称窗口算）
  const thresholdTokens = hasData ? Math.round((ctx!.size * autoCompact.thresholdPercent) / 100) : null
  const overThreshold = !!hasData && autoCompact.enabled && percentage >= autoCompact.thresholdPercent

  const clearCloseTimer = () => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const syncAutoCompact = () => {
    const cfg = readAutoCompactConfig()
    setAutoCompact(cfg)
    setThresholdInput(String(cfg.thresholdPercent))
  }

  const reposition = useCallback(() => {
    const rect = ringRef.current?.getBoundingClientRect()
    if (!rect) return
    let left = rect.left + rect.width / 2 - POP_W / 2
    left = Math.max(8, Math.min(left, window.innerWidth - POP_W - 8))
    // 弹层锚在圆环正上方：高度上限取圆环上缘到视口顶的距离，超了内部滚动，
    // 避免展开构成说明/自动压缩控件后顶部被窗口裁掉。
    setPos({
      left,
      bottom: window.innerHeight - rect.top + 6,
      maxHeight: Math.max(200, rect.top - 8),
    })
  }, [])

  const prefetch = () => {
    // 生成速度懒加载：每次打开拉一次（单请求 RPC，官方客户端常态 1s 轮询，
    // hover 触发量可忽略）；streaming 期间 WaitingIndicator 的 2s 轮询会让本区跟着活
    loadSessionDebug()
    // 本会话累计 token（session/usage）：与 TPS 同频懒加载，失败静默保留旧值
    loadSessionUsage()
    // 额度懒加载：GLM 套餐模型或开关开启时才拉取；无数据或超过 5 分钟则拉取
    // （在途判定用 isQuotaInFlight 而非裸 quotaLoading：应答丢失时超时放行，缺陷FM）
    if (isGlmPlan) {
      const stale = !quota || Date.now() - quotaFetchedAt > 5 * 60 * 1000
      if (stale && !isQuotaInFlight()) loadQuota()
    }
  }

  const openPreview = () => {
    clearCloseTimer()
    syncAutoCompact()
    reposition()
    setHovered(true)
    prefetch()
  }

  const scheduleClose = () => {
    if (pinned) return
    clearCloseTimer()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setHovered(false)
    }, CLOSE_DELAY_MS)
  }

  const closeAll = () => {
    clearCloseTimer()
    setPinned(false)
    setHovered(false)
    setExpandedCat(null)
  }

  const onRingClick = (e: { stopPropagation: () => void }) => {
    e.stopPropagation()
    clearCloseTimer()
    const next = !pinned
    setPinned(next)
    if (next) {
      syncAutoCompact()
      reposition()
      setHovered(true)
      prefetch()
    }
  }

  // Esc / 点外部关闭（弹层内交互不关闭；明细弹窗的遮罩点击不连坐）
  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (ringRef.current?.contains(target) || popRef.current?.contains(target)) return
      if ((target as Element).closest?.('.modal-overlay')) return
      closeAll()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAll()
    }
    const onResize = () => reposition()
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pinned, reposition])

  // 卸载清收起定时器
  useEffect(() => () => clearCloseTimer(), [])

  // 双击 = 压缩上下文：确认后发 /compact（与输入框发出完全同路，回合进行中由
  // sendMessage 自动入队）。尚无上下文数据（新会话未对话）时双击不响应。
  // 点击固定也走 click：双击会先触发两次 click（pin 状态回到原点），这里强制收起。
  const onDoubleClick = () => {
    // Chromium 双击默认产生词选区，可能落到相邻「智能」按钮文字上，清掉
    window.getSelection()?.removeAllRanges()
    closeAll()
    if (!hasData) return
    setConfirmCompact(true)
  }

  const openCompactConfirm = () => {
    closeAll()
    if (!hasData) return
    setConfirmCompact(true)
  }

  const openDetails = () => {
    closeAll()
    setDetailsOpen(true)
  }

  const updateAutoCompact = (patch: Partial<typeof autoCompact>) => {
    const next = { ...autoCompact, ...patch }
    setAutoCompact(next)
    setThresholdInput(String(next.thresholdPercent))
    writeAutoCompactConfig(next)
  }

  const setThreshold = (value: number) => {
    const next = clampAutoCompactPercent(value)
    setAutoCompact((prev) => {
      const cfg = { ...prev, thresholdPercent: next }
      writeAutoCompactConfig(cfg)
      return cfg
    })
    setThresholdInput(String(next))
  }

  const commitThresholdInput = () => {
    const value = Number(thresholdInput)
    if (!Number.isFinite(value)) {
      setThresholdInput(String(autoCompact.thresholdPercent))
      return
    }
    setThreshold(value)
  }

  const toggleCategory = (source: ContextSource | 'other') => {
    setExpandedCat((prev) => (prev === source ? null : source))
  }

  const size = 14
  const stroke = 1.5
  const radius = (size - stroke) / 2
  const center = size / 2
  const circumference = 2 * Math.PI * radius
  const strokeOffset = circumference * (1 - percentage / 100)

  return (
    <>
      <div
        className={`context-ring${pinned ? ' context-ring--pinned' : ''}`}
        ref={ringRef}
        onMouseEnter={openPreview}
        onMouseLeave={scheduleClose}
        onClick={onRingClick}
        onDoubleClick={onDoubleClick}
        role="button"
        tabIndex={0}
        aria-label={t('usage.context.titleUsage')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onRingClick(e)
          }
        }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(-90deg)' }}>
          <circle cx={center} cy={center} r={radius} fill="none" stroke={RING_TRACK_COLOR} strokeWidth={stroke} />
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeOffset}
            style={{ transition: 'stroke-dashoffset 0.3s ease' }}
          />
        </svg>
      </div>

      {open && pos &&
        createPortal(
          <div
            className={`ctx-popover${pinned ? ' ctx-popover--pinned' : ''}`}
            ref={popRef}
            style={{ position: 'fixed', left: pos.left, bottom: pos.bottom, width: POP_W, maxHeight: pos.maxHeight }}
            onMouseEnter={() => clearCloseTimer()}
            onMouseLeave={scheduleClose}
          >
            {/* 上下文用量 */}
            <div className="ctx-popover__section">
              <div className="ctx-popover__title-row">
                <span className="ctx-popover__title">{t('usage.context.titleUsage')}</span>
                <button
                  type="button"
                  className={`ctx-popover__pin${pinned ? ' is-pinned' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setPinned((v) => !v)
                  }}
                  aria-pressed={pinned}
                  aria-label={pinned ? t('usage.context.unpin') : t('usage.context.pin')}
                >
                  <span className={`codicon ${pinned ? 'codicon-pinned' : 'codicon-pin'}`} />
                </button>
              </div>
              <div className="ctx-popover__bar">
                <div className="ctx-popover__bar-fill" style={{ width: `${percentage}%`, background: color }} />
                {autoCompact.enabled && (
                  <span
                    className="ctx-popover__bar-marker"
                    style={{ left: `${Math.min(100, Math.max(0, autoCompact.thresholdPercent))}%` }}
                  />
                )}
              </div>
              <div className="ctx-popover__row">
                <span>{t('usage.context.used')}</span>
                <span className="ctx-popover__num">
                  {hasData ? `${fmtTokens(ctx!.used)} / ${fmtTokens(ctx!.size)} (${percentage.toFixed(1)}%)` : t('usage.context.waitingData')}
                </span>
              </div>
            </div>

            {/* 自动压缩阈值：标题/开关/步进/有效 token 同一行；写 utils/autoCompactConfig（与设置页同源）*/}
            <div className="ctx-popover__section">
              <div className="ctx-popover__row ctx-popover__ac-line">
                <span className="ctx-popover__label">{t('usage.context.autoCompact.title')}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoCompact.enabled}
                  className={`ctx-popover__switch${autoCompact.enabled ? ' is-on' : ''}`}
                  onClick={() => updateAutoCompact({ enabled: !autoCompact.enabled })}
                  aria-label={t('usage.context.autoCompact.title')}
                >
                  <span className="ctx-popover__switch-thumb" />
                </button>
                {autoCompact.enabled && (
                  <>
                    <span className="ctx-popover__ac-inline">
                      <button
                        type="button"
                        className="ctx-popover__step"
                        onClick={() => setThreshold(autoCompact.thresholdPercent - 5)}
                        aria-label={t('usage.context.autoCompact.decrease')}
                      >
                        −
                      </button>
                      <input
                        type="number"
                        className="ctx-popover__ac-input"
                        min={AUTO_COMPACT_PERCENT_MIN}
                        max={AUTO_COMPACT_PERCENT_MAX}
                        value={thresholdInput}
                        onChange={(e) => setThresholdInput(e.target.value)}
                        onBlur={commitThresholdInput}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur()
                        }}
                        aria-label={t('usage.context.autoCompact.thresholdLabel')}
                      />
                      <span className="ctx-popover__ac-unit">%</span>
                      <button
                        type="button"
                        className="ctx-popover__step"
                        onClick={() => setThreshold(autoCompact.thresholdPercent + 5)}
                        aria-label={t('usage.context.autoCompact.increase')}
                      >
                        +
                      </button>
                    </span>
                    <span className="ctx-popover__ac-tokens">
                      {thresholdTokens != null
                        ? t('usage.context.autoCompact.effective', { tokens: fmtTokens(thresholdTokens) })
                        : ''}
                    </span>
                  </>
                )}
              </div>
              {autoCompact.enabled && (
                <>
                  <div className="ctx-popover__row ctx-popover__ac-mode-row">
                    <span className="ctx-popover__label">{t('usage.context.autoCompact.modeLabel')}</span>
                    <select
                      className="ctx-popover__ac-select"
                      value={autoCompact.mode}
                      onChange={(e) => updateAutoCompact({ mode: e.target.value === 'immediate' ? 'immediate' : 'turnEnd' })}
                      aria-label={t('usage.context.autoCompact.modeLabel')}
                    >
                      <option value="turnEnd">{t('usage.context.autoCompact.modeTurnEnd')}</option>
                      <option value="immediate">{t('usage.context.autoCompact.modeImmediate')}</option>
                    </select>
                  </div>
                  <div className="ctx-popover__ac-hint">
                    {t(
                      autoCompact.mode === 'immediate'
                        ? 'usage.context.autoCompact.hintImmediate'
                        : 'usage.context.autoCompact.hint',
                    )}
                  </div>
                  {overThreshold && (
                    <div className="ctx-popover__warn">
                      {t(
                        autoCompact.mode === 'immediate'
                          ? 'usage.context.autoCompact.overThresholdImmediate'
                          : 'usage.context.autoCompact.overThreshold',
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 上下文构成（v1：session/read runtime.breakdown；NEW 代：主回合完成事件
                payload.contextUsageBreakdown，仅主 turn 有数据；新会话首回合前显空态）*/}
            <div className="ctx-popover__section">
              <div className="ctx-popover__title">{t('usage.context.titleBreakdown')}</div>
              {categoryRows.length > 0 ? (
                <>
                  {categoryRows.map((row) => (
                    <div
                      className={`ctx-popover__row ctx-popover__cat${expandedCat === row.source ? ' is-open' : ''}`}
                      key={row.source}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleCategory(row.source)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          toggleCategory(row.source)
                        }
                      }}
                    >
                      <span className="ctx-popover__dot" style={{ background: row.color }} />
                      <span className="ctx-popover__label">{t(row.labelKey)}</span>
                      <span className="ctx-popover__bar-mini">
                        <span style={{ width: `${Math.max(2, row.pct)}%`, background: row.color }} />
                      </span>
                      <span className="ctx-popover__cat-num">
                        {row.pct.toFixed(1)}%{row.tokens != null && (
                          <span className="ctx-popover__cat-tokens">
                            ≈{fmtTokens(row.tokens)}
                          </span>
                        )}
                      </span>
                      <span className="codicon codicon-info ctx-popover__cat-info-icon" />
                    </div>
                  ))}
                  {expandedRow && (
                    <div className="ctx-popover__cat-info">
                      <div>{t(contextCategoryInfoKeys(expandedRow.source).desc)}</div>
                      <div className="ctx-popover__cat-advice">
                        {t(contextCategoryInfoKeys(expandedRow.source).advice)}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="ctx-popover__muted">{t('usage.context.noBreakdown')}</div>
              )}
              {/* 缓存命中在上（用户定稿排序），生成速度在下；hitRate=null 表示本 turn
                  暂无统计（新 turn 首次模型调用完成前），显示"—"而非误导性的 0% */}
              <div className="ctx-popover__row ctx-popover__row--highlight">
                <span className="ctx-popover__label">{t('usage.context.hitRate')}</span>
                <span className="ctx-popover__num">
                  {hasData && ctx!.hitRate != null ? `${(ctx!.hitRate * 100).toFixed(1)}%` : '—'}
                </span>
              </div>
              {/* 会话级平均命中率行已移除（与上方当前命中重复，用户 2026-12-08 定稿）：
                  悬浮面板只保留一条命中率，降低弹层高度 */}
              {/* 生成速度（session/debug 真值，官方开发者工具面板同源）；单请求耗时明细
                  不进弹窗保长度；会话累计在下方独立区块 */}
              {hasTps && (
                <div className="ctx-popover__row">
                  <span className="ctx-popover__label">{t('usage.speed.title')}</span>
                  <span className="ctx-popover__num">
                    {tpsLast?.tokensPerSecond != null
                      ? t('usage.speed.live', { tps: tpsLast.tokensPerSecond.toFixed(1) })
                      : '—'}
                    {tpsAvg != null && (
                      <span className="ctx-popover__num-suffix">
                        {t('usage.speed.avgSuffix', { tps: tpsAvg.toFixed(1) })}
                      </span>
                    )}
                  </span>
                </div>
              )}
            </div>

            {/* 本会话累计用量（session/usage）。每行一组数据：本轮 token 已在每条
                助手消息的 footer 展示，弹层不再重复同一组指标（用户 2026-12-01 反馈）*/}
            {(hasSessionUsage || sessionUsageLoading) && (
              <div className="ctx-popover__section">
                <div className="ctx-popover__title">{t('usage.session.title')}</div>
                {sessionUsage && hasSessionUsage ? (
                  <>
                    <div className="ctx-popover__row">
                      <span className="ctx-popover__label">{t('usage.session.total')}</span>
                      <span className="ctx-popover__num">{fmtTokens(sessionUsage.totalTokens)}</span>
                    </div>
                    <div className="ctx-popover__row">
                      <span className="ctx-popover__label">{t('usage.session.inputOutput')}</span>
                      <span className="ctx-popover__num">
                        {fmtTokens(sessionUsage.inputTokens)} / {fmtTokens(sessionUsage.outputTokens)}
                      </span>
                    </div>
                    <div className="ctx-popover__row">
                      <span className="ctx-popover__label">{t('usage.session.requestsErrors')}</span>
                      <span className="ctx-popover__num">
                        {sessionUsage.modelRequestCount} / {sessionUsage.modelErrorCount}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="ctx-popover__muted">{t('usage.session.loading')}</div>
                )}
              </div>
            )}

            {/* GLM 额度窗口卡（GLM 套餐模型或「始终显示」开关开启，且实际拿到额度窗口数据）：
                官方客户端同构三列并排——每列「窗口名 / 剩余% · 重置时间 / 彩色进度条」
                （5h 蓝/周 绿/工具 紫），填充即剩余占比。三标准窗按 (type,unit,number) 挑选；
                其余形状落「通用额度」列（超过 3 列自动换行）。套餐档位（MAX 等）以 chip
                徽标缀标题右侧，首字母大写其余小写（MAX→Max，2026-10-13 用户定稿）。
                reset 统一到分（fmtResetTimeCompact：当日 HH:mm / 跨日 MM-dd HH:mm），
                MCP 额度独立接口不在 quota/limit 返回内，不展示。
                异常获取不到（查询失败 / 无窗口数据 / 仅加载中）整块不显示——即使当前是
                GLM 渠道也不在弹窗里塞错误占位（2026-12-17 用户要求） */}
            {isGlmPlan && quotaRows.length > 0 && (
              <div className="ctx-popover__section">
                <div className="ctx-popover__title ctx-popover__quota-head">
                  <span className="ctx-popover__quota-title">
                    {t('usage.context.glmQuota')}
                    {quota?.level ? (
                      <span className="ctx-popover__quota-badge">
                        {quota.level.charAt(0).toUpperCase() + quota.level.slice(1).toLowerCase()}
                      </span>
                    ) : null}
                  </span>
                  {quotaFetchedAt > 0 && (
                    <span className="ctx-popover__refresh">
                      {t('usage.quota.lastRefresh', { time: fmtTime(quotaFetchedAt) })}
                    </span>
                  )}
                </div>
                <div className="ctx-popover__quota-grid">
                  {quotaRows.map(({ key, limit }, i) => {
                    const remain = remainingPercent(limit)
                    return (
                      <div className="ctx-popover__quota" key={i}>
                        <div className="ctx-popover__quota-label">
                          {key === 'other' ? limitTitle(limit) : t(WINDOW_LABEL_I18N[key])}
                        </div>
                        <div className="ctx-popover__quota-meta">
                          <span className="ctx-popover__quota-pct">{remain !== null ? formatRemainPct(remain) : '--'}</span>
                          {limit.nextResetTime ? (
                            <span className="ctx-popover__quota-reset">· {fmtResetTimeCompact(limit.nextResetTime)}</span>
                          ) : null}
                        </div>
                        <div className="ctx-popover__quota-bar">
                          <div
                            className="ctx-popover__quota-bar-fill"
                            style={{ width: `${remain ?? 0}%`, background: QUOTA_WINDOW_COLORS[key] }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 底部动作：与 statusbar 参考一致——等宽描边、图标+文字；按钮高度压到 28px */}
            <div className="ctx-popover__actions">
              <button
                type="button"
                className="ctx-popover__btn"
                onClick={openDetails}
                disabled={!currentSessionId}
              >
                <span className="codicon codicon-clock" />
                <span>{t('usage.context.details')}</span>
              </button>
              <button
                type="button"
                className="ctx-popover__btn ctx-popover__btn--accent"
                onClick={openCompactConfirm}
                disabled={!hasData}
              >
                <span className="codicon codicon-collapse-all" />
                <span>{t('usage.context.compactNow')}</span>
              </button>
            </div>

            <div className="ctx-popover__hint">{t('usage.context.pinHint')}</div>
          </div>,
          document.body,
        )}

      {confirmCompact && (
        <ConfirmDialog
          title={t('usage.context.compactConfirmTitle')}
          message={t('usage.context.compactConfirmMessage')}
          onConfirm={() => {
            setConfirmCompact(false)
            sendMessage('/compact')
          }}
          onCancel={() => setConfirmCompact(false)}
        />
      )}

      {detailsOpen && currentSessionId && (
        <ContextDetailsDialog sessionId={currentSessionId} onClose={() => setDetailsOpen(false)} />
      )}
    </>
  )
}