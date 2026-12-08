/**
 * 上下文明细弹窗（ContextRing 弹层「上下文明细」入口）
 *
 * 六个 tab（参照 statusbar Context 视图的信息密度，按我们的数据源落地）：
 *   - 概览：KPI（轮次/请求/工具/Token/缓存/首字）+ 上下文用量 + Token 拆分 + 缓存 +
 *           耗时构成（首字/生成/工具执行）+ 模型明细 + 会话累计；
 *   - 构成：v4 组成的 11 细类 + 条目明细（工具/技能/规则等按 token 排行，历史会话可查）；
 *           老 CLI/查询失败回退 7 类协议估算 + model-io 精确构成；
 *   - 压缩记录：pre → 真实 post、缩减率、自动/手动、摘要条数、下轮再压缩预警；
 *   - 活动：命令执行、文件读写/搜索、错误与重试、工具质量（调用/错误/平均/P95）；
 *   - 逐轮：turn_usage 每轮 TTFT/耗时/TPS/请求重试/工具错误；
 *   - 轨迹：会话有 model-io 落盘时出现，模型调用列表，点行看完整请求/响应详情。
 *
 * 数据来源：
 *   - 用量/构成：session/read 的 contextUsage + model_complete 的 contextUsageBreakdown；
 *   - 组成：getContextCompositionV4（v4/conversation/contextComposition，11 细类 + 条目，
 *     历史会话 resume 后可查）；失败/老 CLI 回退协议估算；
 *   - 精确构成兜底：getContextComposition（只读 model-io 最近主回合请求的 system/tools 长度）；
 *   - 聚合：getTurnUsage（只读 db.sqlite turn_usage/model_usage/tool_usage）；
 *   - 轨迹：getModelTrajectory（只读 model-io 完整调用记录，进页才加载）；
 *   - 活动：当前 messages 里的 tool part（命令/文件读写/搜索），与逐轮聚合互补。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { fmtTokens, fmtResetTimeCompact } from '@/utils/format'
import { formatDuration } from '@/utils/time'
import { readAutoCompactConfig } from '@/utils/autoCompactConfig'
import { aggregateCompositionV4, aggregateContextBreakdown, contextCategoryInfoKeys } from '@/utils/contextCategories'
import { collectCompactions, compactionReduction } from '@/utils/compactionHistory'
import { TrajectoryListPanel } from './TrajectoryDialog'
import type { SessionUsageData, TurnUsageRow, ZCodeMessage } from '@/types/messages'
import '../styles/context-details.less'

type Tab = 'overview' | 'composition' | 'compaction' | 'activity' | 'turns' | 'trajectory'

const TAB_LABEL_KEYS: Record<Tab, string> = {
  overview: 'usage.contextDetails.tabs.overview',
  composition: 'usage.contextDetails.tabs.composition',
  compaction: 'usage.contextDetails.tabs.compaction',
  activity: 'usage.contextDetails.tabs.activity',
  turns: 'usage.contextDetails.tabs.turns',
  trajectory: 'usage.contextDetails.tabs.trajectory',
}

/** 首字等待：<1s 用 ms，否则一位小数秒 */
function fmtTtft(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** 耗时段：<1s 用 ms，<60s 用秒，再长用人类可读时长 */
function fmtDurationMs(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return formatDuration(ms)
}

/** 一轮生成速度：model_usage main_turn/completed 的输出 token ÷ 生成窗口 */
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

interface ActivityEntry {
  key: string
  time: number | null
  label: string
  /** 悬浮展示的完整原文（命令保留多行；列表里只截首行）*/
  full?: string
  tool?: string
  status?: string
}

interface ActivityData {
  commands: ActivityEntry[]
  reads: ActivityEntry[]
  writes: ActivityEntry[]
  searches: ActivityEntry[]
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'Search'])

/** 从消息 tool part 提取命令/文件读写/搜索活动（最近 50 条，时间倒序）*/
function collectActivity(messages: ZCodeMessage[] | null | undefined): ActivityData {
  const commands: ActivityEntry[] = []
  const reads: ActivityEntry[] = []
  const writes: ActivityEntry[] = []
  const searches: ActivityEntry[] = []
  if (!messages) return { commands, reads, writes, searches }
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'tool') continue
      const tool = part.tool
      const input = (part.state.input ?? {}) as Record<string, unknown>
      const time = part.state.time?.start ?? message.info.time?.created ?? null
      const status = part.state.status
      const key = `${message.info.id}:${part.callID}`
      if (tool === 'Bash' || tool === 'Shell' || tool === 'Terminal') {
        const cmd = String(input.command ?? input.cmd ?? input.script ?? '').trim()
        if (cmd) commands.push({ key, time, label: cmd.split('\n')[0].slice(0, 240), full: cmd, tool, status })
      } else if (tool === 'Read') {
        const p = String(input.file_path ?? input.path ?? '')
        if (p) reads.push({ key, time, label: p, tool, status })
      } else if (WRITE_TOOLS.has(tool)) {
        const p = String(input.file_path ?? input.path ?? '')
        if (p) writes.push({ key, time, label: p, tool, status })
      } else if (SEARCH_TOOLS.has(tool)) {
        const q = String(input.pattern ?? input.query ?? input.glob ?? '')
        if (q) searches.push({ key, time, label: q, tool, status })
      }
    }
  }
  const trim = (arr: ActivityEntry[]) => arr.sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, 50)
  return { commands: trim(commands), reads: trim(reads), writes: trim(writes), searches: trim(searches) }
}

function StatusBadge({ status, t }: { status?: string; t: (key: string) => string }) {
  if (!status) return null
  const cls = status === 'completed' ? 'is-ok' : status === 'error' || status === 'interrupted' ? 'is-error' : status === 'running' || status === 'pending' ? 'is-running' : ''
  const label = status === 'completed'
    ? t('usage.contextDetails.turns.completed')
    : status === 'error' || status === 'interrupted'
      ? t('usage.contextDetails.turns.errorStatus')
      : status === 'running'
        ? t('usage.contextDetails.turns.running')
        : status
  return <span className={`ctx-detail__status${cls ? ` ${cls}` : ''}`}>{label}</span>
}

interface Props {
  sessionId: string
  onClose: () => void
}

export function ContextDetailsDialog({ sessionId, onClose }: Props) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<Tab>('overview')
  const [expandedCat, setExpandedCat] = useState<string | null>(null)
  // 活动行悬浮全文：JCEF 不渲染原生 title，复用 .inline-chip-tip fixed 挂 body
  // （BackgroundTaskList/TurnFileChangesDialog 同款：量宽收敛 + 上/下翻转）
  const [tip, setTip] = useState<{ text: string; left: number; top: number; bottom: number } | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  // 轨迹详情弹窗开着时，Esc 只关最上层详情，不连带关明细
  const [trajDetailOpen, setTrajDetailOpen] = useState(false)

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
  const composition = useStore((s) => s.contextComposition)
  const compositionLoading = useStore((s) => s.contextCompositionLoading)
  const compositionError = useStore((s) => s.contextCompositionError)
  const compositionV4 = useStore((s) => s.contextCompositionV4)
  const compositionV4Loading = useStore((s) => s.contextCompositionV4Loading)
  const compositionV4Error = useStore((s) => s.contextCompositionV4Error)
  const compositionV4Unsupported = useStore((s) => s.contextCompositionV4Unsupported)
  const loadContextCompositionV4 = useStore((s) => s.loadContextCompositionV4)
  const trajectory = useStore((s) => s.trajectory)
  const loadContextComposition = useStore((s) => s.loadContextComposition)
  const loadSessionUsage = useStore((s) => s.loadSessionUsage)
  const loadSessionDebug = useStore((s) => s.loadSessionDebug)

  const autoCompact = readAutoCompactConfig()
  const used = ctx?.used ?? 0
  const size = ctx?.size ?? 0
  const hasData = ctx != null && size > 0
  const percentage = hasData ? Math.min(100, Math.max(0, (used / size) * 100)) : 0
  const thresholdTokens = hasData ? Math.round((size * autoCompact.thresholdPercent) / 100) : null
  const cache = sessionDebug?.cache ?? null

  // 打开时补拉会话累计/调试快照；逐轮与精确构成按会话懒加载
  useEffect(() => {
    if (!sessionUsage) loadSessionUsage()
    if (!sessionDebug) loadSessionDebug()
    loadTurnUsage(sessionId)
    loadContextComposition(sessionId)
    loadContextCompositionV4(sessionId, currentModel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Esc 关闭（与明细弹窗其它 modal 一致；点遮罩也关）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !trajDetailOpen) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, trajDetailOpen])

  // 悬浮气泡定位：默认在行上方，顶部放不下翻到下方；左右收敛在视口内
  useLayoutEffect(() => {
    const node = tipRef.current
    if (!tip || !node) return
    const w = node.offsetWidth
    const h = node.offsetHeight
    let x = Math.max(8, tip.left)
    if (x + w > window.innerWidth - 8) x = Math.max(8, window.innerWidth - 8 - w)
    node.style.left = `${x}px`
    if (tip.top - h - 6 >= 8) {
      node.style.top = `${tip.top - 6}px`
      node.style.transform = 'translateY(-100%)'
    } else {
      node.style.top = `${tip.bottom + 6}px`
      node.style.transform = 'none'
    }
  }, [tip])

  const showTip = (e: React.MouseEvent<HTMLElement>, text: string) => {
    if (!text) return
    const rect = e.currentTarget.getBoundingClientRect()
    setTip({ text, left: rect.left, top: rect.top, bottom: rect.bottom })
  }
  const hideTip = () => setTip(null)

  const categoryRows = useMemo(
    () => aggregateContextBreakdown(breakdown, { usedTokens: ctx?.used ?? null, splitOther: true }),
    [breakdown, ctx?.used],
  )
  // 切会话后旧组成不该串到新会话：只认 sessionId 匹配的数据
  const compositionV4ForSession = compositionV4 && compositionV4.sessionId === sessionId ? compositionV4 : null
  const compositionV4Rows = useMemo(
    () => aggregateCompositionV4(compositionV4ForSession?.categories),
    [compositionV4ForSession],
  )

  const compactions = useMemo(() => collectCompactions(messages), [messages])
  const reductions = useMemo(
    () => compactions.map(compactionReduction).filter((x): x is number => x != null),
    [compactions],
  )
  const avgReduction = reductions.length > 0 ? reductions.reduce((a, b) => a + b, 0) / reductions.length : null
  const lastCompaction = compactions.length > 0 ? compactions[compactions.length - 1] : null
  const autoCompactions = compactions.filter((c) => c.auto === true).length
  const manualCompactions = compactions.length - autoCompactions

  const split = useMemo(() => splitSegments(sessionUsage), [sessionUsage])
  const splitTotal = split.reduce((sum, s) => sum + s.value, 0)

  const sessionCost = useMemo(
    () => messages.reduce((sum, m) => sum + (typeof m.info.cost === 'number' ? m.info.cost : 0), 0),
    [messages],
  )

  const activity = useMemo(() => collectActivity(messages), [messages])

  const turnSnapshot = turnUsage && turnUsage.sessionId === sessionId ? turnUsage : null
  const turnRows = turnSnapshot?.turns ?? []
  const models = turnSnapshot?.models ?? []
  const toolRows = turnSnapshot?.tools ?? []
  const errorRows = turnSnapshot?.errors ?? []
  const timing = turnSnapshot?.timing
  const totals = turnSnapshot?.totals
  // 已有快照时刷新中不闪加载占位（空快照也要能显示流式提示/空态）
  const turnsBusy = turnUsageLoading && turnSnapshot == null

  const kpiTurns = totals?.turns ?? turnRows.length
  const kpiRequests = totals?.requests ?? sessionUsage?.modelRequestCount ?? 0
  const kpiToolCalls = totals?.toolCalls ?? turnRows.reduce((sum, r) => sum + (r.toolCallCount ?? 0), 0)
  const kpiToolErrors = totals?.toolErrors ?? turnRows.reduce((sum, r) => sum + (r.toolErrorCount ?? 0), 0)
  const kpiModelErrors = totals?.modelErrors ?? sessionUsage?.modelErrorCount ?? 0
  const avgTtft = timing?.avgTtftMs ?? null
  const cacheHit = cache?.hitRate ?? null

  const timingSegments = useMemo(() => {
    if (!timing) return [] as { key: string; labelKey: string; color: string; value: number }[]
    return [
      { key: 'ttft', labelKey: 'usage.contextDetails.timing.ttft', color: '#3b82f6', value: timing.ttftMs || 0 },
      { key: 'generation', labelKey: 'usage.contextDetails.timing.generation', color: '#10b981', value: timing.genMs || 0 },
      { key: 'tools', labelKey: 'usage.contextDetails.timing.tools', color: '#f59e0b', value: timing.toolMs || 0 },
    ].filter((x) => x.value > 0)
  }, [timing])
  const timingTotal = timingSegments.reduce((sum, x) => sum + x.value, 0)

  const exactTools = composition?.tools ?? []
  const exactToolChars = exactTools.reduce((sum, x) => sum + x.chars, 0)
  const exactTotalChars = (composition?.systemChars ?? 0) + exactToolChars
  const maxToolChars = exactTools.length > 0 ? exactTools[0].chars : 1
  const estimateTokens = (chars: number) => Math.round(chars / 4)
  const inputTokenCount = composition?.inputTokens ?? 0
  const compositionShare = exactTotalChars > 0 && inputTokenCount > 0
    ? (estimateTokens(exactTotalChars) / inputTokenCount) * 100
    : null

  // 轨迹页仅在会话有 model-io 落盘时出现：精确构成能读到即说明文件里有主回合记录；
  // 已加载过同会话轨迹（records/sourceFiles 非空）也作为存在依据
  const trajectoryAvailable =
    composition != null ||
    (trajectory?.sessionId === sessionId &&
      (trajectory.records.length > 0 || trajectory.sourceFiles.length > 0))

  const compositionGroupLabel = (group: string) =>
    group === 'mcp'
      ? t('usage.contextDetails.compositionExact.groupMcp')
      : group === 'page'
        ? t('usage.contextDetails.compositionExact.groupPage')
        : t('usage.contextDetails.compositionExact.groupBuiltin')

  const renderFileList = (title: string, entries: ActivityEntry[], emptyKey: string) => (
    <section className="ctx-detail__card">
      <div className="ctx-detail__card-head">
        <span className="ctx-detail__card-title">{title}</span>
        <span className="ctx-detail__muted">{entries.length}</span>
      </div>
      {entries.length === 0 ? (
        <div className="ctx-detail__empty">{t(emptyKey)}</div>
      ) : (
        <div className="ctx-detail__activity-list">
          {entries.slice(0, 30).map((e) => (
            <div
              className="ctx-detail__activity-row"
              key={e.key}
              onMouseEnter={(ev) => showTip(ev, e.full ?? e.label)}
              onMouseLeave={hideTip}
            >
              <span className="ctx-detail__activity-time">
                {e.time != null ? fmtResetTimeCompact(e.time) : '—'}
              </span>
              {e.tool && <span className="ctx-detail__activity-tag">{e.tool}</span>}
              <span className="ctx-detail__activity-main">{e.label}</span>
              <StatusBadge status={e.status} t={t} />
            </div>
          ))}
        </div>
      )}
    </section>
  )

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
          {(Object.keys(TAB_LABEL_KEYS) as Tab[])
            .filter((id) => id !== 'trajectory' || trajectoryAvailable)
            .map((id) => (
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
              {/* KPI 六格 */}
              <div className="ctx-detail__kpi-grid">
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.turns')}</span><span className="ctx-detail__kpi-v">{kpiTurns}</span></div>
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.requests')}</span><span className="ctx-detail__kpi-v">{kpiRequests}</span></div>
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.toolCalls')}</span><span className="ctx-detail__kpi-v">{kpiToolCalls}</span></div>
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.totalTokens')}</span><span className="ctx-detail__kpi-v">{sessionUsage ? fmtTokens(sessionUsage.totalTokens) : '—'}</span></div>
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.cacheHit')}</span><span className="ctx-detail__kpi-v">{cacheHit != null ? `${(cacheHit * 100).toFixed(1)}%` : '—'}</span></div>
                <div className="ctx-detail__kpi"><span className="ctx-detail__kpi-k">{t('usage.contextDetails.kpi.avgTtft')}</span><span className="ctx-detail__kpi-v">{avgTtft != null ? fmtTtft(avgTtft) : '—'}</span></div>
              </div>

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

              {/* Token 拆分 + 缓存命中 */}
              <div className="ctx-detail__grid">
                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.split.title')}</span>
                    <span className="ctx-detail__num">{splitTotal > 0 ? fmtTokens(splitTotal) : ''}</span>
                  </div>
                  {split.length > 0 ? (
                    <>
                      <div className="ctx-detail__split-bar">
                        {split.map((seg) => (
                          <span key={seg.id} style={{ width: `${(seg.value / splitTotal) * 100}%`, background: seg.color }} />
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

                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.cache.title')}</span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.avg')}</span>
                    <span className="ctx-detail__num">
                      {cache?.hitRate != null ? `${(cache.hitRate * 100).toFixed(1)}%` : '—'}
                      {cache?.hitRateRequestCount != null && (
                        <span className="ctx-detail__suffix">{t('usage.contextDetails.cache.requests', { count: cache.hitRateRequestCount })}</span>
                      )}
                    </span>
                  </div>
                  <div className="ctx-detail__kv">
                    <span>{t('usage.contextDetails.cache.last')}</span>
                    <span className="ctx-detail__num">{ctx?.hitRate != null ? `${(ctx.hitRate * 100).toFixed(1)}%` : '—'}</span>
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
              </div>

              {/* 耗时构成 */}
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.timing.title')}</span>
                  {timing?.tps != null && (
                    <span className="ctx-detail__tps-badge">{t('usage.contextDetails.timing.tps', { value: timing.tps.toFixed(1) })}</span>
                  )}
                </div>
                {timingTotal > 0 ? (
                  <>
                    <div className="ctx-detail__timing-bar">
                      {timingSegments.map((seg) => (
                        <span key={seg.key} style={{ width: `${(seg.value / timingTotal) * 100}%`, background: seg.color }} />
                      ))}
                    </div>
                    <div className="ctx-detail__legend">
                      {timingSegments.map((seg) => (
                        <div className="ctx-detail__legend-item" key={seg.key}>
                          <span className="ctx-detail__dot" style={{ background: seg.color }} />
                          <span className="ctx-detail__legend-label">{t(seg.labelKey)}</span>
                          <span className="ctx-detail__num">{fmtDurationMs(seg.value)} · {((seg.value / timingTotal) * 100).toFixed(1)}%</span>
                        </div>
                      ))}
                    </div>
                    <div className="ctx-detail__timing-foot">
                      <span>{t('usage.contextDetails.timing.active', { value: fmtDurationMs(timing?.totalDurationMs) })}</span>
                      <span>{t('usage.contextDetails.timing.avgTtft', { value: fmtTtft(timing?.avgTtftMs) })}</span>
                    </div>
                  </>
                ) : (
                  <div className="ctx-detail__empty">{t('usage.contextDetails.timing.empty')}</div>
                )}
              </section>

              {/* 模型明细 */}
              <section className="ctx-detail__card ctx-detail__card--flush">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.models.title')}</span>
                  <span className="ctx-detail__muted">{models.length}</span>
                </div>
                {models.length === 0 ? (
                  <div className="ctx-detail__empty">{t('usage.contextDetails.models.empty')}</div>
                ) : (
                  <div className="ctx-detail__table-wrap ctx-detail__table-wrap--auto">
                    <table className="ctx-detail__table">
                      <thead>
                        <tr>
                          <th>{t('usage.contextDetails.models.colModel')}</th>
                          <th>{t('usage.contextDetails.models.colTokens')}</th>
                          <th>{t('usage.contextDetails.models.colRequests')}</th>
                          <th>{t('usage.contextDetails.models.colSpeed')}</th>
                          <th>{t('usage.contextDetails.models.colErrors')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {models.map((m) => {
                          const speed = m.generationMs > 0 ? m.generationOutputTokens / (m.generationMs / 1000) : null
                          return (
                            <tr key={`${m.modelId}:${m.providerId ?? ''}`}>
                              <td>
                                <span className="ctx-detail__table-name">{m.modelId}</span>
                                {m.providerId && <span className="ctx-detail__table-sub">{m.providerId}</span>}
                              </td>
                              <td className="ctx-detail__num">{fmtTokens(m.inputTokens + m.outputTokens)}</td>
                              <td className="ctx-detail__num">{m.requests}</td>
                              <td className="ctx-detail__num">{speed != null ? `${speed.toFixed(1)} tok/s` : '—'}</td>
                              <td className="ctx-detail__num">
                                {m.errorCount > 0 ? <span className="ctx-detail__error-count">{m.errorCount}</span> : '0'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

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

          {tab === 'composition' && (
            <>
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
                    <span className="ctx-detail__bar-marker" style={{ left: `${Math.min(100, Math.max(0, autoCompact.thresholdPercent))}%` }} />
                  )}
                </div>
              </section>

              {compositionV4ForSession ? (
                <>
                  <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.compositionV4.title')}</span>
                    <span className="ctx-detail__num">
                      <span className={`ctx-detail__badge${compositionV4ForSession.phase === 'request' ? ' is-auto' : ''}`}>
                        {t(compositionV4ForSession.phase === 'request'
                          ? 'usage.contextDetails.compositionV4.phaseRequest'
                          : 'usage.contextDetails.compositionV4.phasePreview')}
                      </span>
                      {' '}
                      ≈{fmtTokens(compositionV4ForSession.estimatedTokens)}
                    </span>
                  </div>

                  {compositionV4Rows.coarse.length > 0 && (
                    <>
                      <div className="ctx-detail__split-bar">
                        {compositionV4Rows.coarse.map((seg) => (
                          <span
                            key={seg.source}
                            style={{
                              width: `${(seg.tokens / (compositionV4Rows.total || 1)) * 100}%`,
                              background: seg.color,
                            }}
                          />
                        ))}
                      </div>
                      <div className="ctx-detail__legend">
                        {compositionV4Rows.coarse.map((seg) => (
                          <div className="ctx-detail__legend-item" key={seg.source}>
                            <span className="ctx-detail__dot" style={{ background: seg.color }} />
                            <span className="ctx-detail__legend-label">{t(seg.labelKey)}</span>
                            <span className="ctx-detail__num">{fmtTokens(seg.tokens)}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                  </section>

                  {/* 细类明细独立成卡（与上方色条/图例分开，用户 2026-12-08 反馈太挤） */}
                  <section className="ctx-detail__card">
                    <div className="ctx-detail__card-head">
                      <span className="ctx-detail__card-title">{t('usage.contextDetails.composition.title')}</span>
                    </div>

                  <div className="ctx-detail__cats">
                    {compositionV4Rows.fine.map((row) => (
                      <div className="ctx-detail__cat" key={row.id}>
                        <button
                          type="button"
                          className={`ctx-detail__cat-row${expandedCat === row.id ? ' is-open' : ''}`}
                          onClick={() => setExpandedCat((prev) => (prev === row.id ? null : row.id))}
                          aria-expanded={expandedCat === row.id}
                        >
                          <span className="ctx-detail__dot" style={{ background: row.color }} />
                          <span className="ctx-detail__cat-label">{t(row.labelKey)}</span>
                          <span className="ctx-detail__cat-bar">
                            <span style={{ width: `${Math.max(1, row.pct)}%`, background: row.color }} />
                          </span>
                          <span className="ctx-detail__cat-pct">{row.pct.toFixed(1)}%</span>
                          <span className="ctx-detail__cat-tokens">{fmtTokens(row.tokens)}</span>
                          {row.items.length > 0 && (
                            <span className={`codicon ${expandedCat === row.id ? 'codicon-chevron-down' : 'codicon-chevron-right'} ctx-detail__cat-chev`} />
                          )}
                        </button>
                        {expandedCat === row.id && row.items.length > 0 && (
                          <div className="ctx-detail__comp-items">
                            {row.items.map((item) => (
                              <div className="ctx-detail__comp-item" key={item.name}>
                                <span className="ctx-detail__comp-name" title={item.name}>{item.name}</span>
                                <span className="ctx-detail__num">{fmtTokens(item.tokens)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="ctx-detail__timing-foot">
                    <span>{compositionV4ForSession.model.modelId}</span>
                    <span>
                      {[
                        compositionV4ForSession.providerInputTokens != null
                          ? t('usage.contextDetails.compositionV4.providerInput', { tokens: fmtTokens(compositionV4ForSession.providerInputTokens) })
                          : null,
                        compositionV4ForSession.freeTokens != null
                          ? t('usage.contextDetails.compositionV4.free', { tokens: fmtTokens(compositionV4ForSession.freeTokens) })
                          : null,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                </section>
                </>
              ) : (
                <>
                  <section className="ctx-detail__card">
                    <div className="ctx-detail__card-head">
                      <span className="ctx-detail__card-title">{t('usage.contextDetails.composition.title')}</span>
                      <span className="ctx-detail__muted">
                        {compositionV4Loading
                          ? t('usage.contextDetails.compositionV4.loading')
                          : compositionV4Unsupported
                            ? t('usage.contextDetails.compositionV4.unsupported')
                            : compositionV4Error
                              ? compositionV4Error
                              : t('usage.contextDetails.compositionV4.unavailable')}
                      </span>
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
                              <span className="ctx-detail__cat-tokens">{row.tokens != null ? `≈${fmtTokens(row.tokens)}` : '—'}</span>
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

                  {/* 精确构成（model-io，v4 组成不可用时的兜底）*/}
                  <section className="ctx-detail__card">
                    <div className="ctx-detail__card-head">
                      <span className="ctx-detail__card-title">{t('usage.contextDetails.compositionExact.title')}</span>
                      {composition && (
                        <span className="ctx-detail__muted">
                          {t('usage.contextDetails.compositionExact.source', { id: composition.requestId.slice(-8) })}
                        </span>
                      )}
                    </div>
                    {compositionLoading && !composition ? (
                      <div className="ctx-detail__empty">{t('usage.contextDetails.compositionExact.loading')}</div>
                    ) : compositionError ? (
                      <div className="ctx-detail__empty ctx-detail__empty--error">{t('usage.contextDetails.compositionExact.error')}</div>
                    ) : !composition ? (
                      <div className="ctx-detail__empty">{t('usage.contextDetails.compositionExact.noRecord')}</div>
                    ) : (
                      <>
                        <div className="ctx-detail__muted ctx-detail__exact-note">
                          {t('usage.contextDetails.compositionExact.note')}
                        </div>
                        <div className="ctx-detail__kv-grid">
                          <div className="ctx-detail__kv">
                            <span>{t('usage.contextDetails.compositionExact.systemPrompt')}</span>
                            <span className="ctx-detail__num">
                              {composition.systemChars.toLocaleString()} chars · ≈{fmtTokens(estimateTokens(composition.systemChars))}
                            </span>
                          </div>
                          <div className="ctx-detail__kv">
                            <span>{t('usage.contextDetails.compositionExact.tools')}</span>
                            <span className="ctx-detail__num">
                              {t('usage.contextDetails.compositionExact.toolCount', { count: composition.toolCount })}
                              {' · '}
                              {exactToolChars.toLocaleString()} chars · ≈{fmtTokens(estimateTokens(exactToolChars))}
                            </span>
                          </div>
                        </div>
                        {compositionShare != null && (
                          <div className="ctx-detail__muted ctx-detail__exact-note">
                            {t('usage.contextDetails.compositionExact.share', {
                              percent: compositionShare.toFixed(1),
                            })}
                          </div>
                        )}
                        {exactTools.length > 0 && (
                          <div className="ctx-detail__schema-list">
                            {exactTools.slice(0, 20).map((tool) => (
                              <div className="ctx-detail__schema-row" key={tool.name}>
                                <span className={`ctx-detail__badge ctx-detail__badge--${tool.group}`}>
                                  {compositionGroupLabel(tool.group)}
                                </span>
                                <span className="ctx-detail__schema-name" title={tool.name}>{tool.name}</span>
                                <span className="ctx-detail__schema-bar">
                                  <span style={{ width: `${Math.max(1, (tool.chars / maxToolChars) * 100)}%` }} />
                                </span>
                                <span className="ctx-detail__num">{tool.chars.toLocaleString()}</span>
                                <span className="ctx-detail__schema-tokens">≈{fmtTokens(estimateTokens(tool.chars))}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </section>
                </>
              )}
            </>
          )}

          {tab === 'compaction' && (
            <>
              <section className="ctx-detail__card">
                <div className="ctx-detail__card-head">
                  <span className="ctx-detail__card-title">{t('usage.contextDetails.compaction.title')}</span>
                </div>
                <div className="ctx-detail__kv-grid">
                  <div className="ctx-detail__kv"><span>{t('usage.contextDetails.compaction.count')}</span><span className="ctx-detail__num">{compactions.length}</span></div>
                  <div className="ctx-detail__kv"><span>{t('usage.contextDetails.compaction.avgReduction')}</span><span className="ctx-detail__num">{avgReduction != null ? `-${(avgReduction * 100).toFixed(1)}%` : '—'}</span></div>
                  <div className="ctx-detail__kv"><span>{t('usage.contextDetails.compaction.last')}</span><span className="ctx-detail__num">{lastCompaction?.time != null ? fmtResetTimeCompact(lastCompaction.time) : '—'}</span></div>
                  <div className="ctx-detail__kv"><span>{t('usage.contextDetails.compaction.autoCount')}</span><span className="ctx-detail__num">{autoCompactions}</span></div>
                  <div className="ctx-detail__kv"><span>{t('usage.contextDetails.compaction.manualCount')}</span><span className="ctx-detail__num">{manualCompactions}</span></div>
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
                            <span className="ctx-detail__compact-time">{rec.time != null ? fmtResetTimeCompact(rec.time) : '—'}</span>
                            <span className={`ctx-detail__badge${rec.auto ? ' is-auto' : ''}`}>
                              {rec.auto ? t('usage.contextDetails.compaction.auto') : t('usage.contextDetails.compaction.manual')}
                            </span>
                            {willRetrigger && <span className="ctx-detail__badge is-warn">{t('usage.contextDetails.compaction.willRetrigger')}</span>}
                          </div>
                          <div className="ctx-detail__compact-meta">
                            <span className="ctx-detail__num">{fmtTokens(rec.preTokens)} → {fmtTokens(rec.postTokens)}</span>
                            {reduction != null && reduction > 0 && <span className="ctx-detail__reduction">-{(reduction * 100).toFixed(1)}%</span>}
                            {rec.summarized != null && <span>{t('usage.contextDetails.compaction.summarized', { count: rec.summarized })}</span>}
                            {rec.kept != null && rec.kept > 0 && <span>{t('usage.contextDetails.compaction.kept', { count: rec.kept })}</span>}
                            {rec.trigger && rec.trigger !== 'auto' && rec.trigger !== 'manual' && (
                              <span className="ctx-detail__muted">{t('usage.contextDetails.compaction.trigger', { trigger: rec.trigger })}</span>
                            )}
                            {rec.threshold != null && <span className="ctx-detail__muted">{t('usage.contextDetails.compaction.threshold', { tokens: fmtTokens(rec.threshold) })}</span>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'activity' && (
            <>
              <div className="ctx-detail__grid">
                {renderFileList(t('usage.contextDetails.activity.commands'), activity.commands, 'usage.contextDetails.activity.noCommands')}
                {renderFileList(t('usage.contextDetails.activity.files'), [...activity.reads, ...activity.writes, ...activity.searches], 'usage.contextDetails.activity.noFiles')}
              </div>

              <div className="ctx-detail__grid">
                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.activity.errors')}</span>
                    <span className={`ctx-detail__num${kpiModelErrors > 0 ? ' ctx-detail__num--warn' : ''}`}>
                      {t('usage.contextDetails.activity.failed', { failed: kpiModelErrors, total: kpiRequests })}
                    </span>
                  </div>
                  {errorRows.length === 0 ? (
                    <div className="ctx-detail__empty">{t('usage.contextDetails.activity.noErrors')}</div>
                  ) : (
                    <div className="ctx-detail__error-list">
                      {errorRows.map((e) => (
                        <div className="ctx-detail__error-row" key={e.errorType}>
                          <span className="ctx-detail__error-name">{e.errorType}</span>
                          <span className="ctx-detail__error-bar">
                            <span style={{ width: `${Math.max(2, (e.count / Math.max(1, errorRows[0]?.count ?? 1)) * 100)}%` }} />
                          </span>
                          <span className="ctx-detail__num">{e.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="ctx-detail__card">
                  <div className="ctx-detail__card-head">
                    <span className="ctx-detail__card-title">{t('usage.contextDetails.activity.tools')}</span>
                    <span className="ctx-detail__muted">{kpiToolErrors} err</span>
                  </div>
                  {toolRows.length === 0 ? (
                    <div className="ctx-detail__empty">{t('usage.contextDetails.activity.noTools')}</div>
                  ) : (
                    <div className="ctx-detail__table-wrap ctx-detail__table-wrap--auto">
                      <table className="ctx-detail__table">
                        <thead>
                          <tr>
                            <th>{t('usage.contextDetails.activity.colTool')}</th>
                            <th>{t('usage.contextDetails.activity.colCalls')}</th>
                            <th>{t('usage.contextDetails.activity.colErrors')}</th>
                            <th>{t('usage.contextDetails.activity.colAvg')}</th>
                            <th>{t('usage.contextDetails.activity.colP95')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {toolRows.map((row) => (
                            <tr key={row.toolName}>
                              <td><span className="ctx-detail__table-name">{row.toolName}</span></td>
                              <td className="ctx-detail__num">{row.calls}</td>
                              <td className="ctx-detail__num">{row.errors > 0 ? <span className="ctx-detail__error-count">{row.errors}</span> : '0'}</td>
                              <td className="ctx-detail__num">{row.calls > 0 ? fmtDurationMs(row.totalDurationMs / row.calls) : '—'}</td>
                              <td className="ctx-detail__num">{row.p95Ms != null ? fmtDurationMs(row.p95Ms) : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            </>
          )}

          {tab === 'turns' && (
            <section className="ctx-detail__card ctx-detail__card--flush ctx-detail__card--fill">
              <div className="ctx-detail__card-head">
                <span className="ctx-detail__card-title">{t('usage.contextDetails.turns.title')}</span>
                {turnRows.length > 0 && (
                  <span className="ctx-detail__muted">{t('usage.contextDetails.turns.total', { count: turnRows.length })}</span>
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
                  {streaming && <div className="ctx-detail__note">{t('usage.contextDetails.turns.streamingNote')}</div>}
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
                          const statusClass = status === 'completed' ? 'is-ok' : status === 'cancelled' ? 'is-cancelled' : status === 'error' ? 'is-error' : ''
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
                              <td className="ctx-detail__num">{fmtTokens(row.inputTokens)} / {fmtTokens(row.outputTokens)}</td>
                              <td className="ctx-detail__num">{fmtTtft(row.timeToFirstTokenMs)}</td>
                              <td className="ctx-detail__num">{row.durationMs != null ? formatDuration(row.durationMs) : '—'}</td>
                              <td className="ctx-detail__num">{tps != null ? `${tps.toFixed(1)} tok/s` : '—'}</td>
                              <td className="ctx-detail__num">{row.modelRequestCount ?? 0} / {row.modelRetryCount ?? 0}</td>
                              <td className="ctx-detail__num">{row.toolCallCount ?? 0} / {row.toolErrorCount ?? 0}</td>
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

          {tab === 'trajectory' && trajectoryAvailable && (
            <TrajectoryListPanel sessionId={sessionId} onDetailOpenChange={setTrajDetailOpen} />
          )}
        </div>
      </div>
      {tip && createPortal(
        <div ref={tipRef} className="inline-chip-tip ctx-detail__tip" style={{ left: tip.left, top: tip.top }}>
          {tip.text}
        </div>,
        document.body,
      )}
    </div>
  )
}