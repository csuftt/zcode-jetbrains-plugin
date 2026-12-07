/**
 * 上下文明细弹窗（ContextRing 弹层「上下文明细」入口）
 *
 * 三个 tab：
 *   - 概览：上下文用量（阈值标记）、7 类构成（估算 token + 说明/建议）、缓存命中、
 *           Token 拆分（缓存读/写/未命中输入/思考/回复）、会话累计与费用；
 *   - 压缩记录：从消息里的 timeline/compaction part 聚合（pre → 真实 post、触发方式、
 *           摘要条数、服务端 willRetriggerNextTurn 预警）；
 *   - 逐轮：本地 db.sqlite turn_usage + model_usage 只读聚合（TTFT/耗时/TPS/重试/错误）。
 *
 * 数据说明：
 *   - 构成 token 为「本回合已用 token × 字符占比」的估算值，不是服务端精确分类；
 *   - 逐轮数据来自 Kotlin getTurnUsage（只读 node:sqlite），失败只在本页提示；
 *   - 完整请求内容（system/tools/messages 原文）仍走会话顶栏「调用轨迹」，本弹窗不重复。
 */

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { fmtTokens, fmtResetTimeCompact } from '@/utils/format'
import { formatDuration } from '@/utils/time'
import { readAutoCompactConfig } from '@/utils/autoCompactConfig'
import { aggregateContextBreakdown, contextCategoryInfoKeys } from '@/utils/contextCategories'
import { collectCompactions, compactionReduction } from '@/utils/compactionHistory'
import type { SessionUsageData, TurnUsageRow } from '@/types/messages'
import '../styles/context-details.less'

type Tab = 'overview' | 'compaction' | 'turns'

const TAB_LABEL_KEYS: Record<Tab, string> = {
  overview: 'usage.contextDetails.tabs.overview',
  compaction: 'usage.contextDetails.tabs.compaction',
  turns: 'usage.contextDetails.tabs.turns',
}

function fmtTtft(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** 一轮生成速度：model_usage main_turn/completed 的输出 token ÷ 生成窗口（不含工具等待）*/
function turnTps(row: TurnUsageRow): number | null {
  const output = row.generationOutputTokens
  const ms = row.generationMs
  if (output == null || ms == null || output <= 0 || ms <= 0) return null
  return output / (ms / 1000)
}

interface SplitSegment {
  id: 'cacheRead' | 'cacheWrite' | 'bareInput' | 'reasoning' | 'answers'
  labelKey: string
  color: string
  value: number
}

/** Token 拆分：缓存读/写、未命中输入、思考、回复（reasoning 是 output 的子集）*/
function splitSegments(usage: SessionUsageData | null): SplitSegment[] {
  if (!usage) return []
  const input = Math.max(0, usage.inputTokens ?? 0)
  const output = Math.max(0, usage.outputTokens ?? 0)
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0)
  const cacheWrite = Math.max(0, usage.cacheCreationTokens ?? 0)
  const bareInput = Math.max(0, input - cacheRead - cacheWrite)
  const reasoning = Math.min(Math.max(0, usage.reasoningTokens ?? 0), output)
  const answers = Math.max(0, output - reasoning)
  const segments: SplitSegment[] = [
    { id: 'cacheRead', labelKey: 'usage.contextDetails.split.cacheRead', color: '#4a9eff', value: cacheRead },
    { id: 'cacheWrite', labelKey: 'usage.contextDetails.split.cacheWrite', color: '#2bb3a3', value: cacheWrite },
    { id: 'bareInput', labelKey: 'usage.contextDetails.split.bareInput', color: '#8b5cf6', value: bareInput },
    { id: 'reasoning', labelKey: 'usage.contextDetails.split.reasoning', color: '#a855f7', value: reasoning },
    { id: 'answers', labelKey: 'usage.contextDetails.split.answers', color: '#4caf50', value: answers },
  ]
  return segments.filter((s) => s.value > 0)
}

interface Props {
  sessionId: string
  onClose: () => void
}

export function ContextDetailsDialog({ sessionId, onClose }: Props) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<Tab>('overview')
  const [expandedCat, setExpandedCat] = useState<string | null>(null)

  const ctx = useStore((s) => s.contextUsage)
  const breakdown = useStore((s) => s.contextBreakdown)
  const sessionUsage = useStore((s) => s.sessionUsage)
  const sessionDebug = useStore((s) => s.sessionDebug)
  const messages = useStore((s) => s.messages)
  const currentModel = useStore((s) => s.currentModel)
  const streaming = useStore((s) => s.streaming)
  const turnUsage = useStore((s) => s.turnUsage)
  const turnUsageLoading = useStore((s) => s.turnUsageLoading)
  const turnUsageError = useStore((s) => s.turnUsageError)
  const loadTurnUsage = useStore((s) => s.loadTurnUsage)
  const loadSessionUsage = useStore((s) => s.loadSessionUsage)
  const loadSessionDebug = useStore((s) => s.loadSessionDebug)

  const autoCompact = readAutoCompactConfig()
  const used = ctx?.used ?? 0
  const size = ctx?.size ?? 0
  const hasData = ctx != null && size > 0
  const percentage = hasData ? Math.min(100, Math.max(0, (used / size) * 100)) : 0
  const thresholdTokens = hasData ? Math.round((size * autoCompact.thresholdPercent) / 100) : null
  const cache = sessionDebug?.cache ?? null

  // 打开时补拉会话累计/调试快照；逐轮数据懒加载（只读本地库）
  useEffect(() => {
    if (!sessionUsage) loadSessionUsage()
    if (!sessionDebug) loadSessionDebug()
    loadTurnUsage(sessionId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Esc 关闭（与明细弹窗其它 modal 一致；点遮罩也关）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const categoryRows = useMemo(
    () => aggregateContextBreakdown(breakdown, { usedTokens: ctx?.used ?? null, splitOther: true }),
    [breakdown, ctx?.used],
  )

  const compactions = useMemo(() => collectCompactions(messages), [messages])
  const reductions = useMemo(
    () => compactions.map(compactionReduction).filter((x): x is number => x != null),
    [compactions],
  )
  const avgReduction = reductions.length > 0 ? reductions.reduce((a, b) => a + b, 0) / reductions.length : null
  const lastCompaction = compactions.length > 0 ? compactions[compactions.length - 1] : null

  const split = useMemo(() => splitSegments(sessionUsage), [sessionUsage])
  const splitTotal = split.reduce((sum, s) => sum + s.value, 0)

  const sessionCost = useMemo(
    () => messages.reduce((sum, m) => sum + (typeof m.info.cost === 'number' ? m.info.cost : 0), 0),
    [messages],
  )

  const turnSnapshot = turnUsage && turnUsage.sessionId === sessionId ? turnUsage : null
  const turnRows = turnSnapshot?.turns ?? []
  // 已有快照时刷新中不闪加载占位（空快照也要能显示流式提示/空态）
  const turnsBusy = turnUsageLoading && turnSnapshot == null

  return (
    <div className="modal-overlay ctx-detail-overlay" onClick={onClose} role="presentation">
      <div className="modal-content ctx-detail-dialog" onClick={(e) => e.stopPropagation()}>
        <header className="ctx-detail__header">
          <div className="ctx-detail__heading">
            <h3 className="ctx-detail__title">{t('usage.contextDetails.title')}</h3>
            <span className="ctx-detail__subtitle">
              {currentModel?.modelId
                ? t('usage.contextDetails.subtitleModel', { model: currentModel.modelId })
                : t('usage.contextDetails.subtitle')}
            </span>
          </div>
          <button
            type="button"
            className="ctx-detail__close"
            onClick={onClose}
            aria-label={t('usage.contextDetails.close')}
          >
            <span className="codicon codicon-close" />
          </button>
        </header>

        <nav className="ctx-detail__tabs" role="tablist">
          {(Object.keys(TAB_LABEL_KEYS) as Tab[]).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`ctx-detail__tab${tab === id ? ' is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {t(TAB_LABEL_KEYS[id])}
            </button>
          ))}
        </nav>

        <div className="ctx-detail__body">
          {tab === 'overview' && (
            <>
              {/* 上下文用量 + 自动压缩阈值标记 */}
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.usage.title')}</span>
                  <span className="ctx-detail__num">
                    {hasData
                      ? `${fmtTokens(used)} / ${fmtTokens(size)} (${percentage.toFixed(1)}%)`
                      : t('usage.context.waitingData')}
                  </span>
                </div>
                <div className="ctx-detail__bar">
                  <span
                    className="ctx-detail__bar-fill"
                    style={{
                      width: `${percentage}%`,
                      background: percentage > 90 ? 'var(--status-error)' : percentage > 70 ? 'var(--status-warning)' : 'var(--ring-normal, #2bb3a3)',
                    }}
                  />
                  {autoCompact.enabled && (
                    <span
                      className="ctx-detail__bar-marker"
                      style={{ left: `${Math.min(100, Math.max(0, autoCompact.thresholdPercent))}%` }}
                    />
                  )}
                </div>
                {autoCompact.enabled && thresholdTokens != null && (
                  <div className="ctx-detail__muted">
                    {t('usage.contextDetails.usage.threshold', {
                      percent: autoCompact.thresholdPercent,
                      tokens: fmtTokens(thresholdTokens),
                    })}
                  </div>
                )}
              </section>

              {/* 7 类构成：估算 token + 展开说明/建议 */}
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.composition.title')}</span>
                  <span className="ctx-detail__muted">{t('usage.contextDetails.composition.note')}</span>
                </div>
                {categoryRows.length > 0 ? (
                  <div className="ctx-detail__cats">
                    {categoryRows.map((row) => (
                      <div className="ctx-detail__cat" key={row.source}>
                        <button
                          type="button"
                          className={`ctx-detail__cat-row${expandedCat === row.source ? ' is-open' : ''}`}
                          onClick={() => setExpandedCat((prev) => (prev === row.source ? null : row.source))}
                          aria-expanded={expandedCat === row.source}
                        >
                          <span className="ctx-detail__dot" style={{ background: row.color }} />
                          <span className="ctx-detail__cat-label">{t(row.labelKey)}</span>
                          <span className="ctx-detail__cat-bar">
                            <span style={{ width: `${Math.max(1, row.pct)}%`, background: row.color }} />
                          </span>
                          <span className="ctx-detail__cat-pct">{row.pct.toFixed(1)}%</span>
                          <span className="ctx-detail__cat-tokens">
                            {row.tokens != null ? `≈${fmtTokens(row.tokens)}` : '—'}
                          </span>
                          <span className={`codicon ${expandedCat === row.source ? 'codicon-chevron-down' : 'codicon-chevron-right'} ctx-detail__cat-chev`} />
                        </button>
                        {expandedCat === row.source && (
                          <div className="ctx-detail__cat-info">
                            <div>{t(contextCategoryInfoKeys(row.source).desc)}</div>
                            <div className="ctx-detail__cat-advice">{t(contextCategoryInfoKeys(row.source).advice)}</div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ctx-detail__empty">{t('usage.contextDetails.composition.empty')}</div>
                )}
              </section>

              {/* 缓存命中 + Token 拆分 */}
              <div className="ctx-detail__grid">
                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.cache.title')}</span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.avg')}</span>
                    <span className="ctx-detail__num">
                      {cache?.hitRate != null ? `${(cache.hitRate * 100).toFixed(1)}%` : '—'}
                      {cache?.hitRateRequestCount != null && (
                        <span className="ctx-detail__suffix">
                          {t('usage.contextDetails.cache.requests', { count: cache.hitRateRequestCount })}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.last')}</span>
                    <span className="ctx-detail__num">
                      {ctx?.hitRate != null ? `${(ctx.hitRate * 100).toFixed(1)}%` : '—'}
                    </span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.read')}</span>
                    <span className="ctx-detail__num">{fmtTokens(sessionUsage?.cacheReadTokens ?? null)}</span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.write')}</span>
                    <span className="ctx-detail__num">{fmtTokens(sessionUsage?.cacheCreationTokens ?? null)}</span>
                  </div>
                </section>

                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.split.title')}</span>
                    <span className="ctx-detail__num">{splitTotal > 0 ? fmtTokens(splitTotal) : ''}</span>
                  </div>
                  {split.length > 0 ? (
                    <>
                      <div className="ctx-detail__split-bar">
                        {split.map((seg) => (
                          <span
                            key={seg.id}
                            style={{ width: `${(seg.value / splitTotal) * 100}%`, background: seg.color }}
                          />
                        ))}
                      </div>
                      <div className="ctx-detail__legend">
                        {split.map((seg) => (
                          <div className="ctx-detail__legend-item" key={seg.id}>
                            <span className="ctx-detail__dot" style={{ background: seg.color }} />
                            <span className="ctx-detail__legend-label">{t(seg.labelKey)}</span>
                            <span className="ctx-detail__num">{fmtTokens(seg.value)}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="ctx-detail__empty">{t('usage.contextDetails.split.empty')}</div>
                  )}
                </section>
              </div>

              {/* 会话累计 */}
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.session.title')}</span>
                </div>
                {sessionUsage ? (
                  <div className="ctx-detail__kv-grid">
                    <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.total')}</span><span className="ctx-detail__num">{fmtTokens(sessionUsage.totalTokens)}</span></div>
                    <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.io')}</span><span className="ctx-detail__num">{fmtTokens(sessionUsage.inputTokens)} / {fmtTokens(sessionUsage.outputTokens)}</span></div>
                    <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.reasoning')}</span><span className="ctx-detail__num">{fmtTokens(sessionUsage.reasoningTokens)}</span></div>
                    <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.cache')}</span><span className="ctx-detail__num">{fmtTokens(sessionUsage.cacheReadTokens)} / {fmtTokens(sessionUsage.cacheCreationTokens)}</span></div>
                    <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.requests')}</span><span className="ctx-detail__num">{sessionUsage.modelRequestCount} / {sessionUsage.modelErrorCount}</span></div>
                    {sessionCost > 0 && (
                      <div className="ctx-detail__kv"><span>{t('usage.contextDetails.session.cost')}</span><span className="ctx-detail__num">${sessionCost.toFixed(4)}</span></div>
                    )}
                  </div>
                ) : (
                  <div className="ctx-detail__empty">{t('usage.contextDetails.session.loading')}</div>
                )}
              </section>
            </>
          )}

          {tab === 'compaction' && (
            <>
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.compaction.title')}</span>
                </div>
                <div className="ctx-detail__kv-grid">
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.compaction.count')}</span>
                    <span className="ctx-detail__num">{compactions.length}</span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.compaction.avgReduction')}</span>
                    <span className="ctx-detail__num">
                      {avgReduction != null ? `-${(avgReduction * 100).toFixed(1)}%` : '—'}
                    </span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.compaction.last')}</span>
                    <span className="ctx-detail__num">
                      {lastCompaction?.time != null ? fmtResetTimeCompact(lastCompaction.time) : '—'}
                    </span>
                  </div>
                </div>
              </section>

              <section className="ctx-detail__card">
                {compactions.length === 0 ? (
                  <div className="ctx-detail__empty">{t('usage.contextDetails.compaction.empty')}</div>
                ) : (
                  <div className="ctx-detail__compact-list">
                    {compactions.slice().reverse().map((rec) => {
                      const reduction = compactionReduction(rec)
                      const willRetrigger = rec.willRetrigger
                        ?? (autoCompact.enabled && rec.postTokens != null && thresholdTokens != null
                          ? rec.postTokens >= thresholdTokens
                          : null)
                      return (
                        <div className="ctx-detail__compact" key={rec.key}>
                          <div className="ctx-detail__compact-head">
                            <span className="ctx-detail__compact-time">
                              {rec.time != null ? fmtResetTimeCompact(rec.time) : '—'}
                            </span>
                            <span className={`ctx-detail__badge${rec.auto ? ' is-auto' : ''}`}>
                              {rec.auto ? t('usage.contextDetails.compaction.auto') : t('usage.contextDetails.compaction.manual')}
                            </span>
                            {willRetrigger && (
                              <span className="ctx-detail__badge is-warn">{t('usage.contextDetails.compaction.willRetrigger')}</span>
                            )}
                          </div>
                          <div className="ctx-detail__compact-meta">
                            <span className="ctx-detail__num">
                              {fmtTokens(rec.preTokens)} → {fmtTokens(rec.postTokens)}
                            </span>
                            {reduction != null && reduction > 0 && (
                              <span className="ctx-detail__reduction">-{(reduction * 100).toFixed(1)}%</span>
                            )}
                            {rec.summarized != null && (
                              <span>{t('usage.contextDetails.compaction.summarized', { count: rec.summarized })}</span>
                            )}
                            {rec.kept != null && rec.kept > 0 && (
                              <span>{t('usage.contextDetails.compaction.kept', { count: rec.kept })}</span>
                            )}
                            {rec.trigger && (
                              <span className="ctx-detail__muted">
                                {t('usage.contextDetails.compaction.trigger', { trigger: rec.trigger })}
                              </span>
                            )}
                            {rec.threshold != null && (
                              <span className="ctx-detail__muted">
                                {t('usage.contextDetails.compaction.threshold', { tokens: fmtTokens(rec.threshold) })}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'turns' && (
            <section className="ctx-detail__card ctx-detail__card--flush">
              <div className="ctx-detail__card-head">
                <span className="ctx-detail__card-title">{t('usage.contextDetails.turns.title')}</span>
                {turnRows.length > 0 && (
                  <span className="ctx-detail__muted">
                    {t('usage.contextDetails.turns.total', { count: turnRows.length })}
                  </span>
                )}
              </div>
              {turnsBusy ? (
                <div className="ctx-detail__empty">{t('usage.contextDetails.turns.loading')}</div>
              ) : turnUsageError ? (
                <div className="ctx-detail__empty ctx-detail__empty--error">{turnUsageError}</div>
              ) : turnRows.length === 0 ? (
                <div className="ctx-detail__empty">
                  {t('usage.contextDetails.turns.empty')}
                  {streaming && <div className="ctx-detail__muted">{t('usage.contextDetails.turns.streamingNote')}</div>}
                </div>
              ) : (
                <>
                  {streaming && (
                    <div className="ctx-detail__note">{t('usage.contextDetails.turns.streamingNote')}</div>
                  )}
                  <div className="ctx-detail__table-wrap">
                    <table className="ctx-detail__table">
                      <thead>
                        <tr>
                          <th>{t('usage.contextDetails.turns.time')}</th>
                          <th>{t('usage.contextDetails.turns.status')}</th>
                          <th>{t('usage.contextDetails.turns.tokens')}</th>
                          <th>{t('usage.contextDetails.turns.ttft')}</th>
                          <th>{t('usage.contextDetails.turns.duration')}</th>
                          <th>{t('usage.contextDetails.turns.tps')}</th>
                          <th>{t('usage.contextDetails.turns.requests')}</th>
                          <th>{t('usage.contextDetails.turns.tools')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {turnRows.map((row) => {
                          const status = row.status ?? ''
                          const statusClass = status === 'completed'
                            ? 'is-ok'
                            : status === 'cancelled'
                              ? 'is-cancelled'
                              : status === 'error'
                                ? 'is-error'
                                : ''
                          const tps = turnTps(row)
                          return (
                            <tr key={row.turnId}>
                              <td>{row.startedAt != null ? fmtResetTimeCompact(row.startedAt) : '—'}</td>
                              <td>
                                <span className={`ctx-detail__status${statusClass ? ` ${statusClass}` : ''}`}>
                                  {status === 'completed'
                                    ? t('usage.contextDetails.turns.completed')
                                    : status === 'cancelled'
                                      ? t('usage.contextDetails.turns.cancelled')
                                      : status === 'error'
                                        ? t('usage.contextDetails.turns.errorStatus')
                                        : status || '—'}
                                </span>
                                {row.errorType && <div className="ctx-detail__error-type">{row.errorType}</div>}
                              </td>
                              <td className="ctx-detail__num">
                                {fmtTokens(row.inputTokens)} / {fmtTokens(row.outputTokens)}
                              </td>
                              <td className="ctx-detail__num">{fmtTtft(row.timeToFirstTokenMs)}</td>
                              <td className="ctx-detail__num">
                                {row.durationMs != null ? formatDuration(row.durationMs) : '—'}
                              </td>
                              <td className="ctx-detail__num">
                                {tps != null ? `${tps.toFixed(1)} tok/s` : '—'}
                              </td>
                              <td className="ctx-detail__num">
                                {row.modelRequestCount ?? 0} / {row.modelRetryCount ?? 0}
                              </td>
                              <td className="ctx-detail__num">
                                {row.toolCallCount ?? 0} / {row.toolErrorCount ?? 0}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}