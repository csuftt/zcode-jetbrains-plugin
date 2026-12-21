/**
 * 上下文阈值自动压缩回归测试（行为设置「达到阈值自动压缩」，默认关闭）
 *
 * 断言：
 *   1. 纯判定 autoCompactDuePercent：开关关闭/用量未知/未达阈值/低于压后下限 → null
 *   2. 回合结束占比达阈值 → 置压缩态 + 发 compactContext，排队消息不抢发（批量路径）；
 *      命令延迟 300ms 发出（躲服务端回合清算窗口，缺陷IQ 僵尸队列）
 *   3. 压缩回合 turn.started 不建流式消息；turn.completed → 清压缩态，排队消息等快照落地后
 *      才发出（单推路径）
 *   4. 压缩回合结束不连着再触发
 *   5. 压后仍达阈值（两次采样确认）→ 提示 + 记压后下限，后续回合结束不再触发
 *   6. 受理被拒 → 恢复常态、队列照常发出、错误条；compactOperationLock 被拒按
 *      activeTurnKind 分类黄条提示（真在压=跳过 / 无压缩在跑=疑似僵尸锁提示重启）
 *   7. 受理后迟迟未见压缩回合起跑 → 超时恢复
 *   8. 开关关闭 → 回合结束照常发出排队消息，不发压缩命令
 *   9. 后台任务在跑 → 不触发
 * 10. 后台任务已结束（endedAt 保留）→ 仍触发
 * 11. 回合结束时的旧用量读数随后升到阈值 → 1.5s 补判定触发
 * 12. 命令发出等待期有别的回合起跑 → 撤回本次触发，不发压缩命令
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---- mock localStorage（node 环境无实现；persist.ts 经 window.localStorage 访问）----
const storage = new Map<string, string>()
const lsMock = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
}
vi.stubGlobal('localStorage', lsMock)
// store 走 window.setTimeout/addEventListener；定时器经 getter 取当前（假）定时器
vi.stubGlobal('window', {
  localStorage: lsMock,
  dispatchEvent: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  get setTimeout() { return globalThis.setTimeout },
  get clearTimeout() { return globalThis.clearTimeout },
  __ZCODE_KVSTORE__: null,
})

// ---- mock 桥接层：捕获 sendToJava，手动注入事件/响应 ----
let messageHandler: ((msg: unknown) => void) | null = null
let streamEventHandler: ((sid: string, event: unknown) => void) | null = null
let batchHandler: ((sid: string, events: unknown[]) => void) | null = null
const sentRequests: Array<Record<string, unknown>> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: (fn: (sid: string, event: unknown) => void) => { streamEventHandler = fn },
  onStreamBatch: (fn: (sid: string, events: unknown[]) => void) => { batchHandler = fn },
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import { useStore, stopSubagentStatusPolling, resetTurnEndGuardsForTest, autoCompactDuePercent } from '@/store/useStore'
import { writeAutoCompactConfig } from '@/utils/autoCompactConfig'
import i18n from '@/i18n/config'

const SID = 'sess_autocompact_1'
const SIZE = 1_000_000
const COMPACT_TURN = 'turn_compact_1'

function ev(type: string, turnId: string, payload: Record<string, unknown> = {}): Record<string, unknown> {
  return { type, seq: 100, sessionId: SID, turnId, timestamp: Date.now(), payload }
}

/** 单推路径事件（Kotlin 生命周期帧直推）*/
function pushEvent(type: string, turnId: string, payload: Record<string, unknown> = {}): void {
  streamEventHandler!(SID, ev(type, turnId, payload))
}

/** 批量路径事件（delta 批）*/
function pushBatch(...events: Record<string, unknown>[]): void {
  batchHandler!(SID, events)
}

/** 注入一条 usage 响应（模拟 Kotlin getUsage 回包）*/
function pushUsage(used: number, extra: Record<string, unknown> = {}): void {
  messageHandler!({ op: 'usage', sessionId: SID, used, size: SIZE, hitRate: 0.9, ...extra })
}

const compactRequests = () => sentRequests.filter((r) => r.op === 'compactContext')
const sendRequests = () => sentRequests.filter((r) => r.op === 'send')

/** 回到「回合进行中、上下文 70%」的常态 */
function resetToRunning(overrides: Record<string, unknown> = {}): void {
  useStore.setState({
    connectionStatus: 'mock',
    currentSessionId: SID,
    currentWorkspacePath: 'G:\\mock',
    messages: [],
    streaming: true,
    streamingMessageId: null,
    waitingSince: null,
    compacting: false,
    queuedMessages: [],
    backgroundTasks: {},
    subagentActivities: [],
    subagents: [],
    goal: null,
    editReplay: null,
    modelPendingSwitch: null,
    modelSwitchInFlightAt: null,
    askUser: null,
    askUserPendingActive: false,
    permissionRequest: null,
    exitPlanApproval: null,
    contextUsage: { used: 700_000, size: SIZE, hitRate: null },
    lastError: null,
    lastNotice: null,
    currentModel: { modelId: 'GLM-5.3', providerId: 'builtin' },
    sessions: [{ sessionId: SID, title: 'auto-compact-test', status: 'idle', mode: 'yolo', workspacePath: 'G:\\mock', workspaceKey: 'G:\\mock', createdAt: 1, updatedAt: 1 }],
    ...overrides,
  })
  sentRequests.length = 0
}

beforeEach(() => {
  vi.useFakeTimers()
  stopSubagentStatusPolling()
  resetTurnEndGuardsForTest()
  storage.clear()
  writeAutoCompactConfig({ enabled: true, thresholdPercent: 60, mode: 'turnEnd' })
  sentRequests.length = 0
  useStore.getState().init()
  sentRequests.length = 0
  resetToRunning()
})

describe('autoCompactDuePercent（纯判定）', () => {
  it('开关关闭 / 用量未知 / 未达阈值 → null；达阈值 → 返回占比', () => {
    const st = () => useStore.getState()
    expect(autoCompactDuePercent(st(), SID)).toBeCloseTo(70)
    writeAutoCompactConfig({ enabled: false, thresholdPercent: 60, mode: 'turnEnd' })
    expect(autoCompactDuePercent(st(), SID)).toBeNull()
    writeAutoCompactConfig({ enabled: true, thresholdPercent: 60, mode: 'turnEnd' })
    expect(autoCompactDuePercent({ contextUsage: null }, SID)).toBeNull()
    expect(autoCompactDuePercent({ contextUsage: { used: 100, size: 0, hitRate: null } }, SID)).toBeNull()
    useStore.setState({ contextUsage: { used: 590_000, size: SIZE, hitRate: null } })
    expect(autoCompactDuePercent(st(), SID)).toBeNull()
    useStore.setState({ contextUsage: { used: 600_000, size: SIZE, hitRate: null } })
    expect(autoCompactDuePercent(st(), SID)).toBeCloseTo(60)
  })

  it('配置读取：缺失/损坏回默认（关闭、60%、回合结束），越界阈值钳到 10–90，未知 mode 回默认', async () => {
    const { readAutoCompactConfig } = await import('@/utils/autoCompactConfig')
    storage.clear()
    expect(readAutoCompactConfig()).toEqual({ enabled: false, thresholdPercent: 60, mode: 'turnEnd' })
    storage.set('zcode.autoCompact.config', '{broken')
    expect(readAutoCompactConfig()).toEqual({ enabled: false, thresholdPercent: 60, mode: 'turnEnd' })
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 150 }))
    expect(readAutoCompactConfig()).toEqual({ enabled: true, thresholdPercent: 90, mode: 'turnEnd' })
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 1, mode: 'bogus' }))
    expect(readAutoCompactConfig()).toEqual({ enabled: true, thresholdPercent: 10, mode: 'turnEnd' })
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60, mode: 'immediate' }))
    expect(readAutoCompactConfig()).toEqual({ enabled: true, thresholdPercent: 60, mode: 'immediate' })
  })
})

describe('回合结束触发（批量路径）', () => {
  it('占比达阈值 → 置压缩态，命令延迟一拍发出；排队消息不抢发', () => {
    resetToRunning({ queuedMessages: [{ id: 'q1', text: '压缩完继续这个问题', queuedAt: 1 }] })
    pushBatch(ev('turn.completed', 'turn_t1'))
    let st = useStore.getState()
    // 压缩态即时置上（UI 立即反馈），命令未发：躲服务端回合清算窗口（缺陷IQ）
    expect(st.compacting).toBe(true)
    expect(st.streaming).toBe(true)
    expect(st.lastNotice).toBe(i18n.t('chat.compaction.autoStarted', { percent: 70 }))
    expect(compactRequests()).toHaveLength(0)
    vi.advanceTimersByTime(300)
    st = useStore.getState()
    expect(compactRequests()).toHaveLength(1)
    expect(compactRequests()[0].sessionId).toBe(SID)
    // 排队消息留给压缩回合结束后的延迟 flush
    expect(sendRequests()).toHaveLength(0)
    expect(st.queuedMessages).toHaveLength(1)
  })

  it('开关关闭 → 照常发出排队消息，不发压缩命令', () => {
    writeAutoCompactConfig({ enabled: false, thresholdPercent: 60, mode: 'turnEnd' })
    resetToRunning({ queuedMessages: [{ id: 'q1', text: '下一问', queuedAt: 1 }] })
    pushBatch(ev('turn.completed', 'turn_t1'))
    expect(compactRequests()).toHaveLength(0)
    expect(sendRequests().some((r) => r.text === '下一问')).toBe(true)
    expect(useStore.getState().compacting).toBe(false)
  })

  it('后台任务在跑 → 不触发（留给下一个回合结束）', () => {
    resetToRunning({ backgroundTasks: { call_1: { id: 'exec_1', startedAt: 1 } } })
    pushBatch(ev('turn.completed', 'turn_t1'))
    expect(compactRequests()).toHaveLength(0)
    expect(useStore.getState().compacting).toBe(false)
  })

  it('后台任务已结束（endedAt 保留）→ 仍触发（缺陷：已结束任务永久挡住压缩）', () => {
    resetToRunning({ backgroundTasks: { call_1: { id: 'exec_1', startedAt: 1, endedAt: 2 } } })
    pushBatch(ev('turn.completed', 'turn_t1'))
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
    expect(useStore.getState().compacting).toBe(true)
  })

  it('回合结束读数是旧值、随后 usage 升到阈值 → 1.5s 补判定触发（含发出延迟）', () => {
    resetToRunning({ contextUsage: { used: 500_000, size: SIZE, hitRate: null } })
    pushBatch(ev('turn.completed', 'turn_t1'))
    expect(compactRequests()).toHaveLength(0)
    pushUsage(700_000)
    vi.advanceTimersByTime(1800)
    expect(compactRequests()).toHaveLength(1)
  })
})

describe('自动压缩回合的生命周期（单推路径）', () => {
  /** 回合结束触发自动压缩（命令延迟 300ms 后已发出），并把排队消息留到压缩之后 */
  function triggerWithQueued(): void {
    resetToRunning({ queuedMessages: [{ id: 'q1', text: '压缩完继续这个问题', queuedAt: 1 }] })
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
  }

  it('压缩回合不建流式消息；结束后排队消息等快照落地才发出', () => {
    triggerWithQueued()
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    let st = useStore.getState()
    expect(st.messages).toHaveLength(0)
    expect(st.streamingMessageId).toBeNull()
    expect(st.compacting).toBe(true)

    pushEvent('turn.completed', COMPACT_TURN)
    st = useStore.getState()
    expect(st.compacting).toBe(false)
    expect(st.streaming).toBe(false)
    // 触发时的「正在压缩…」提示随压缩回合结束撤下
    expect(st.lastNotice).toBeNull()
    expect(sendRequests()).toHaveLength(0)

    // 300ms 善后批重拉快照；落地后排队消息才发出
    vi.advanceTimersByTime(400)
    expect(sentRequests.some((r) => r.op === 'messages' && r.sessionId === SID)).toBe(true)
    expect(sendRequests()).toHaveLength(0)
    messageHandler!({ op: 'messages', sessionId: SID, messages: [] })
    expect(sendRequests().some((r) => r.text === '压缩完继续这个问题')).toBe(true)
    expect(useStore.getState().queuedMessages).toHaveLength(0)
  })

  it('压缩回合结束不连着再触发', () => {
    resetToRunning()
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.completed', COMPACT_TURN)
    vi.advanceTimersByTime(400)
    expect(compactRequests()).toHaveLength(1)
  })

  it('压后仍达阈值：两次采样确认后提示并记下限，后续回合结束不再触发', () => {
    resetToRunning()
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.completed', COMPACT_TURN)

    // 样本1：回合结束处的滞后读数（仍报压缩回合）→ 不结论，3s 后复采
    vi.advanceTimersByTime(400)
    pushUsage(700_000, { activeTurnKind: 'compact', activeTurnId: COMPACT_TURN })
    expect(useStore.getState().lastNotice).toBeNull()
    expect(useStore.getState().compacting).toBe(false)

    // 样本2：确认仍 70% → 提示调高阈值
    vi.advanceTimersByTime(3100)
    pushUsage(700_000)
    expect(useStore.getState().lastNotice).toBe(i18n.t('chat.compaction.autoStillAbove', { percent: 70 }))

    // 下一个普通回合结束：占比未变（低于下限的 1.2 倍）→ 不再触发
    sentRequests.length = 0
    pushEvent('turn.started', 'turn_t3', { turnNumber: 3 })
    pushEvent('turn.completed', 'turn_t3')
    vi.advanceTimersByTime(400)
    expect(compactRequests()).toHaveLength(0)
  })

  it('压后回落到阈值以下 → 回检结束，后续照常', () => {
    resetToRunning()
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.completed', COMPACT_TURN)
    vi.advanceTimersByTime(400)
    pushUsage(40_000)
    expect(useStore.getState().lastNotice).toBeNull()
    expect(useStore.getState().lastError).toBeNull()
  })

  it('受理被拒 → 恢复常态、队列照常发出、错误条', () => {
    triggerWithQueued()
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'restoreWarning' })
    let st = useStore.getState()
    expect(st.compacting).toBe(false)
    // 排队消息照常发出：发出即进入新回合的流式态
    expect(sendRequests().some((r) => r.text === '压缩完继续这个问题')).toBe(true)
    expect(st.streaming).toBe(true)
    // 失败原因不被 sendMessage 的清错误条抹掉；「正在压缩…」提示已撤下换成错误条
    expect(st.lastError).toBe(i18n.t('chat.compaction.autoFailed', { reason: 'restoreWarning' }))
    expect(st.lastNotice).toBeNull()

    // 队列为空时被拒：回到空闲态（换一个回合 id——同 id 的终止帧会被幂等判重拦掉）
    resetToRunning()
    pushEvent('turn.completed', 'turn_t2')
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'restoreWarning' })
    st = useStore.getState()
    expect(st.streaming).toBe(false)
    expect(st.compacting).toBe(false)
    expect(st.lastError).toBe(i18n.t('chat.compaction.autoFailed', { reason: 'restoreWarning' }))
  })

  it('受理后迟迟未见压缩回合起跑 → 超时恢复', () => {
    resetToRunning()
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: true })

    // 流式轮询的用量样本：服务端一直报无活动回合；未到超时不动
    vi.advanceTimersByTime(5000)
    pushUsage(700_000)
    expect(useStore.getState().compacting).toBe(true)
    // 超时窗口要盖住 Kotlin 侧 3×8s 重试（最坏 ~27s），30s 后才判「没起来」
    vi.advanceTimersByTime(26_000)
    pushUsage(700_000)
    const st = useStore.getState()
    expect(st.compacting).toBe(false)
    expect(st.streaming).toBe(false)
    expect(st.lastError).toBe(i18n.t('chat.compaction.autoNotStarted'))
  })

  it('压缩回合已在跑时的迟到失败应答不动状态', () => {
    resetToRunning()
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'late' })
    expect(useStore.getState().compacting).toBe(true)
    expect(useStore.getState().lastError).toBeNull()
  })

  it('compactOperationLock 被拒且真有压缩在跑 → 黄条跳过提示，不上错误条', () => {
    triggerWithQueued()
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'Compact is already running or queued', reasonCode: 'compactOperationLock' })
    let st = useStore.getState()
    expect(st.compacting).toBe(false)
    // 恢复常态、队列照常发出，且不是错误（分类提示等 usage 回包）
    expect(sendRequests().some((r) => r.text === '压缩完继续这个问题')).toBe(true)
    expect(st.lastError).toBeNull()
    // 探针读回：activeTurnKind=compact → 已有压缩在跑（别处触发）的宽心黄条
    pushUsage(700_000, { activeTurnKind: 'compact', activeTurnId: 'turn_other_compact' })
    st = useStore.getState()
    expect(st.lastNotice).toBe(i18n.t('chat.compaction.autoLockRunning'))
    expect(st.lastError).toBeNull()
  })

  it('compactOperationLock 被拒且无压缩在跑 → 黄条提示重启可解（僵尸锁，缺陷IQ）', () => {
    triggerWithQueued()
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'Compact is already running or queued', reasonCode: 'compactOperationLock' })
    expect(useStore.getState().lastError).toBeNull()
    // 探针读回：无 activeTurnKind（服务端报无活动回合）→ 占着锁却没有压缩在跑
    pushUsage(700_000)
    const st = useStore.getState()
    expect(st.lastNotice).toBe(i18n.t('chat.compaction.autoLockStuck'))
    expect(st.lastError).toBeNull()
  })

  it('命令发出等待期有别的回合起跑 → 撤回本次触发，不发压缩命令', () => {
    resetToRunning({ queuedMessages: [{ id: 'q1', text: '压缩完继续这个问题', queuedAt: 1 }] })
    pushEvent('turn.completed', 'turn_t1')
    expect(useStore.getState().compacting).toBe(true)
    // 300ms 窗口内 steer 注入/后台唤醒等起了新回合：此刻再发必被服务端判忙入队
    pushEvent('turn.started', 'turn_foreign', { turnNumber: 2 })
    const st = useStore.getState()
    expect(st.compacting).toBe(false)
    expect(st.lastNotice).toBeNull() // 「正在压缩…」随撤回收起
    // 排队消息照常随撤回发出（外层 turn.started 置回流式态）
    expect(sendRequests().some((r) => r.text === '压缩完继续这个问题')).toBe(true)
    vi.advanceTimersByTime(400)
    expect(compactRequests()).toHaveLength(0)
  })
})

describe('实时强制模式（mode=immediate，中断→压缩→自动续跑）', () => {
  const stopRequests = () => sentRequests.filter((r) => r.op === 'stop')
  function useImmediate(): void {
    writeAutoCompactConfig({ enabled: true, thresholdPercent: 60, mode: 'immediate' })
  }

  it('回合中达到阈值 → 发 stop 中断；终止帧到后立即压缩；压缩成功自动续跑', () => {
    useImmediate()
    pushUsage(700_000)
    let st = useStore.getState()
    expect(stopRequests()).toHaveLength(1)
    expect(stopRequests()[0].sessionId).toBe(SID)
    expect(st.lastNotice).toBe(i18n.t('chat.compaction.autoForcedStopping', { percent: 70 }))
    expect(compactRequests()).toHaveLength(0)

    // 停止应答（服务端已收手）与当前回合终止帧先后到达
    messageHandler!({ op: 'stopped', sessionId: SID })
    pushEvent('turn.completed', 'turn_t1')
    st = useStore.getState()
    expect(st.compacting).toBe(true)
    expect(st.streaming).toBe(true)
    expect(st.lastNotice).toBe(i18n.t('chat.compaction.autoStarted', { percent: 70 }))
    // 压缩命令仍延迟一拍（躲服务端清算窗口）
    expect(compactRequests()).toHaveLength(0)
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)

    // 压缩回合起跑并成功结束 → 续跑消息入本地队列，等快照落地后才发出
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.completed', COMPACT_TURN)
    st = useStore.getState()
    expect(st.compacting).toBe(false)
    expect(st.queuedMessages).toHaveLength(1)
    expect(st.queuedMessages[0].text).toBe(i18n.t('chat.compaction.autoResumeMessage'))
    expect(sendRequests()).toHaveLength(0)

    vi.advanceTimersByTime(400)
    expect(sentRequests.some((r) => r.op === 'messages' && r.sessionId === SID)).toBe(true)
    messageHandler!({ op: 'messages', sessionId: SID, messages: [] })
    expect(sendRequests().some((r) => r.text === i18n.t('chat.compaction.autoResumeMessage'))).toBe(true)
    expect(useStore.getState().queuedMessages).toHaveLength(0)
  })

  it('默认回合结束模式：回合中达到阈值不中断，等回合结束再压缩', () => {
    pushUsage(700_000)
    expect(stopRequests()).toHaveLength(0)
    expect(compactRequests()).toHaveLength(0)
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
  })

  it('后台任务/交互弹窗进行中不强制中断', () => {
    useImmediate()
    resetToRunning({ backgroundTasks: { call_1: { id: 'exec_1', startedAt: 1 } } })
    pushUsage(700_000)
    expect(stopRequests()).toHaveLength(0)

    resetToRunning({ askUser: { requestId: 'r1', toolName: 'AskUserQuestion', questions: [] } })
    sentRequests.length = 0
    pushUsage(700_000)
    expect(stopRequests()).toHaveLength(0)
    expect(compactRequests()).toHaveLength(0)
  })

  it('停止应答后服务端未补终止帧 → 兜底超时直接起压缩', () => {
    useImmediate()
    pushUsage(700_000)
    expect(stopRequests()).toHaveLength(1)
    messageHandler!({ op: 'stopped', sessionId: SID })
    vi.advanceTimersByTime(3500)
    expect(useStore.getState().compacting).toBe(true)
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
  })

  it('强制压缩被拒（非锁）→ 错误条 + 自动续跑 + 记下限不再反复中断', () => {
    useImmediate()
    pushUsage(700_000)
    messageHandler!({ op: 'stopped', sessionId: SID })
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    expect(compactRequests()).toHaveLength(1)
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'model unavailable' })
    const st = useStore.getState()
    expect(sendRequests().some((r) => r.text === i18n.t('chat.compaction.autoResumeMessage'))).toBe(true)
    expect(st.lastError).toBe(i18n.t('chat.compaction.autoFailed', { reason: 'model unavailable' }))
    // 续跑回合里再次达到同一用量：压后下限挡住，不重复强停
    sentRequests.length = 0
    pushUsage(700_000)
    expect(sentRequests.some((r) => r.op === 'stop')).toBe(false)
  })

  it('强制压缩遇 compactOperationLock → 不自动续跑（等锁分类黄条）', () => {
    useImmediate()
    pushUsage(700_000)
    messageHandler!({ op: 'stopped', sessionId: SID })
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    messageHandler!({ op: 'contextCompact', sessionId: SID, accepted: false, error: 'Compact is already running or queued', reasonCode: 'compactOperationLock' })
    expect(sendRequests()).toHaveLength(0)
    expect(useStore.getState().lastError).toBeNull()
  })

  it('压缩完成时已有用户排队消息 → 不插自动续跑，用户消息照常发出', () => {
    useImmediate()
    resetToRunning({ queuedMessages: [{ id: 'q1', text: '我自己的下一问', queuedAt: 1 }] })
    pushUsage(700_000)
    messageHandler!({ op: 'stopped', sessionId: SID })
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.completed', COMPACT_TURN)
    expect(useStore.getState().queuedMessages).toHaveLength(1)
    expect(useStore.getState().queuedMessages[0].text).toBe('我自己的下一问')
    vi.advanceTimersByTime(400)
    messageHandler!({ op: 'messages', sessionId: SID, messages: [] })
    expect(sendRequests().map((r) => r.text)).toEqual(['我自己的下一问'])
  })

  it('压缩回合失败 → 不自动续跑，黄条说明回合已中断', () => {
    useImmediate()
    pushUsage(700_000)
    messageHandler!({ op: 'stopped', sessionId: SID })
    pushEvent('turn.completed', 'turn_t1')
    vi.advanceTimersByTime(300)
    pushEvent('turn.started', COMPACT_TURN, { turnNumber: 2 })
    pushEvent('turn.failed', COMPACT_TURN, { error: { message: 'boom' } })
    expect(sendRequests()).toHaveLength(0)
    expect(useStore.getState().queuedMessages).toHaveLength(0)
    expect(useStore.getState().lastNotice).toBe(i18n.t('chat.compaction.autoResumeFailed'))
  })
})
