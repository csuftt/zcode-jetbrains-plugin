/**
 * 编辑重放确认后的收敛兜底（issue #60，2026-12-05）
 *
 * 回卷被确认（rewound=true）后，状态条只剩「文本匹配的 turn.started」或 turnEnded 两条
 * 退役路径，且再无任何时限；流看门狗要 streaming=true 才启动。报告者截图：状态条挂着 +
 * 发送键是普通箭头（= 前端没见到新回合），十几分钟无反馈。
 * 兜底：确认起 90s 编排仍在、且前端既不在流式也没有流式壳 → 撤条 + 黄色提示 + 重拉快照
 * （只读不判失败）；新回合其实已在跑则不动；legacy 通道的自动重发要等快照落地，先补拉一次。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, act } from '@testing-library/react'

let messageHandler: ((msg: unknown) => void) | null = null
let streamBatchHandler: ((sid: string, events: unknown[]) => void) | null = null
const sentRequests: Array<Record<string, unknown>> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: () => {},
  onStreamBatch: (fn: (sid: string, events: unknown[]) => void) => { streamBatchHandler = fn },
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import '@/i18n/config'
import { useStore, resetTurnEndGuardsForTest } from '@/store/useStore'
import { commitStagedRewindCuts } from '@/utils/editHistory'

/* localStorage mock（jsdom 空壳，同 edit-replay.spec 模式）*/
function makeLocalStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    get length() { return store.size },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
  }
}
Object.defineProperty(window, 'localStorage', { value: makeLocalStorage(), configurable: true, writable: true })

const SID = 'sess_edit_settle'
const EDITED = '问题二（改）'
const SETTLE_MS = 90_000

function twoTurns() {
  return [
    { info: { role: 'user', time: { created: 1 }, id: 'u1', sessionID: SID }, parts: [{ type: 'text', text: '问题一' }] },
    { info: { role: 'assistant', time: { created: 2, completed: 3 }, id: 'a1', sessionID: SID, anchor: { turnId: 't1' } }, parts: [{ type: 'text', text: '回答一' }] },
    { info: { role: 'user', time: { created: 4 }, id: 'u2', sessionID: SID }, parts: [{ type: 'text', text: '问题二' }] },
    { info: { role: 'assistant', time: { created: 5, completed: 6 }, id: 'a2', sessionID: SID, anchor: { turnId: 't2' } }, parts: [{ type: 'text', text: '回答二' }] },
  ] as never[]
}

beforeEach(() => {
  vi.useFakeTimers()
  resetTurnEndGuardsForTest()
  sentRequests.length = 0
  useStore.getState().init()
  sentRequests.length = 0
  window.localStorage.removeItem('zcode.edit.rewind-cuts-v2')
  commitStagedRewindCuts(SID, [])
  useStore.setState({
    currentSessionId: SID,
    currentWorkspacePath: 'G:\\mock',
    messages: twoTurns(),
    streaming: false,
    streamingMessageId: null,
    waitingSince: null,
    queuedMessages: [],
    compacting: false,
    editingMessageId: null,
    editReplay: null,
    editViaV4: null,
    loadingMessages: false,
    lastNotice: null,
    lastError: null,
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function streamBatch(events: unknown[]) {
  act(() => { streamBatchHandler?.(SID, events) })
}
/** 常规快照重拉（排除看门狗对账探测与目标模式定向刷新）*/
const pulls = () => sentRequests.filter((r) => r.op === 'messages' && !r.reconcile && !r.goalRefresh)
const sends = () => sentRequests.filter((r) => r.op === 'send')
const state = () => useStore.getState()
/** 假时钟走到绝对时刻 t */
function advanceTo(t: number) {
  act(() => { vi.advanceTimersByTime(Math.max(0, t - Date.now())) })
}

/** v2 空闲编辑：提交 → editAccepted(newCli, rewind) 就地确认，此后重发回合的事件再没来。
 *  返回确认时刻（兜底定时器自此起算）*/
function submitAndAckV2(): number {
  useStore.setState({ editingMessageId: 'u2' })
  act(() => { state().submitEdit(EDITED) })
  act(() => {
    messageHandler?.({ op: 'editAccepted', sessionId: SID, disposition: 'rewind', newCli: true })
  })
  expect(state().editReplay).toMatchObject({ rewound: true, via: 'v4' })
  return Date.now()
}

describe('v4 通道：确认后没见到新回合', () => {
  it('90s 到点：撤条 + 黄色提示 + 重拉快照，不按失败报错；到点前不动', () => {
    const armedAt = submitAndAckV2()
    advanceTo(armedAt + SETTLE_MS - 1)
    expect(state().editReplay).toMatchObject({ rewound: true })
    expect(state().lastNotice).toBeNull()
    expect(pulls()).toHaveLength(0)

    advanceTo(armedAt + SETTLE_MS)
    expect(state().editReplay).toBeNull()
    expect(state().lastNotice).toContain('已停止等待并刷新为服务端最新内容')
    expect(state().lastError).toBeNull()
    expect(pulls()).toHaveLength(1)
    expect(pulls()[0]).toMatchObject({ op: 'messages', sessionId: SID })
  })

  it('乱序窗口（疑似的死锁时序）：新回合在 ack 前已结束被吞掉，ack 之后同样收敛', () => {
    useStore.setState({ editingMessageId: 'u2' })
    act(() => { state().submitEdit(EDITED) })
    // 重发回合的终点先于 ack 到达：命令在途（ackPending），收尾被让过——此后没有回合在跑
    streamBatch([{ type: 'turn.completed', sessionId: SID, turnId: 't_new', timestamp: 11, payload: { response: '' } }])
    expect(state().editReplay).toMatchObject({ rewound: false, ackPending: true })
    act(() => {
      messageHandler?.({ op: 'editAccepted', sessionId: SID, disposition: 'rewind', newCli: true })
    })
    expect(state().editReplay).toMatchObject({ rewound: true })

    advanceTo(Date.now() + SETTLE_MS)
    expect(state().editReplay).toBeNull()
    expect(state().lastNotice).toContain('已停止等待并刷新为服务端最新内容')
    expect(state().lastError).toBeNull()
  })

  it('期间正常退役（turn.started 文本匹配）：到点瞬间不多拉、不提示', () => {
    const armedAt = submitAndAckV2()
    streamBatch([
      { type: 'turn.started', sessionId: SID, turnId: 't_new', timestamp: 12, payload: { turnNumber: 1, input: EDITED, messageId: 'u2_edited' } },
    ])
    expect(state().editReplay).toBeNull()
    streamBatch([{ type: 'turn.completed', sessionId: SID, turnId: 't_new', timestamp: 20, payload: { response: '回答' } }])

    // 只看越过到点瞬间的增量：窗口内轮末 300ms 重拉等常规请求与本兜底无关
    advanceTo(armedAt + SETTLE_MS - 1)
    const before = pulls().length
    advanceTo(armedAt + SETTLE_MS)
    expect(state().editReplay).toBeNull()
    expect(state().lastNotice).toBeNull()
    expect(pulls()).toHaveLength(before)
  })

  it('未确认段仍走原有 90s 失败提示（ack 不回）', () => {
    useStore.setState({ editingMessageId: 'u2' })
    act(() => { state().submitEdit(EDITED) })
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(state().editReplay).toBeNull()
    expect(state().lastError).toBe('消息回退未生效，编辑已取消，请重试')
    expect(state().lastNotice).toBeNull()
    expect(pulls()).toHaveLength(0)
  })
})

describe('新回合其实已在跑：不收敛', () => {
  it('v2 重发回合不带 turn.started：streaming 仍为 false，首个产出 delta 补建流式壳即视为在跑', () => {
    const armedAt = submitAndAckV2()
    streamBatch([
      { type: 'model.streaming', sessionId: SID, turnId: 't_new', timestamp: 14, payload: { kind: 'text_delta', delta: '好', assistantMessageId: 'a_new' } },
    ])
    expect(state().streamingMessageId).toBe('a_new')
    expect(state().streaming).toBe(false) // 钉住 v2 形态：拦住收敛的只能是流式壳，不是 streaming

    advanceTo(armedAt + SETTLE_MS + 5_000)
    expect(state().editReplay).toMatchObject({ rewound: true })
    expect(state().lastNotice).toBeNull()
    expect(pulls()).toHaveLength(0)

    // 既有链路照旧：回合结束才收尾
    streamBatch([{ type: 'turn.completed', sessionId: SID, turnId: 't_new', timestamp: 30, payload: { response: '回答' } }])
    expect(state().editReplay).toBeNull()
  })

  it('turn.started 到了但文本对不上（回合在跑）：照旧等回合结束', () => {
    const armedAt = submitAndAckV2()
    streamBatch([
      { type: 'turn.started', sessionId: SID, turnId: 't_new', timestamp: 12, payload: { turnNumber: 1, input: '另一段文本', messageId: 'x1' } },
    ])
    expect(state().streaming).toBe(true)

    advanceTo(armedAt + SETTLE_MS)
    expect(state().editReplay).toMatchObject({ rewound: true })
    expect(state().lastNotice).toBeNull()
  })
})

describe('legacy 通道：自动重发要等快照落地', () => {
  const REWIND_EVENT = { type: 'rewind.triggered', sessionId: SID, turnId: 't_rw', timestamp: 11, payload: { rewindId: 'rw1', scope: 'conversation', strategy: 'active_chain', targetMessageId: 'u2', branchCutAfterMessageId: 'cmd1', branchGeneration: 1 } }

  /** 提交 → rewind 命令轮走完 → 轮末 300ms 重拉发出（应答不回）。
   *  返回确认时刻（兜底自此起算）与此刻的常规重拉次数 */
  function legacyUpToLostRefetch(): { armedAt: number; first: number } {
    useStore.setState({ editingMessageId: 'u2', editViaV4: false })
    act(() => { state().submitEdit('问题二（修改）') })
    sentRequests.length = 0
    streamBatch([
      { type: 'turn.started', sessionId: SID, turnId: 't_rw', timestamp: 10, payload: { turnNumber: 2, input: '/rewind conversation u2', messageId: 'u2' } },
    ])
    streamBatch([REWIND_EVENT])
    expect(state().editReplay).toMatchObject({ via: 'legacy', rewound: true })
    const armedAt = Date.now()
    streamBatch([
      { type: 'turn.completed', sessionId: SID, turnId: 't_rw', timestamp: 12, payload: { response: 'Rewound conversation to before message u2.' } },
    ])
    act(() => { vi.advanceTimersByTime(350) })
    expect(state().editReplay).toMatchObject({ via: 'legacy', rewound: true })
    return { armedAt, first: pulls().length }
  }

  it('那次重拉没回来：90s 补拉一次，快照落地即接上原有的自动重发', () => {
    const { armedAt, first } = legacyUpToLostRefetch()
    expect(first).toBe(1)

    advanceTo(armedAt + SETTLE_MS - 1)
    const before = pulls().length
    advanceTo(armedAt + SETTLE_MS)
    expect(pulls()).toHaveLength(before + 1)
    expect(pulls()[pulls().length - 1]).toMatchObject({ op: 'messages', sessionId: SID })
    expect(state().editReplay).toMatchObject({ via: 'legacy', rewound: true })
    expect(state().lastNotice).toBeNull()

    act(() => { messageHandler?.({ op: 'messages', sessionId: SID, messages: twoTurns() }) })
    expect(state().editReplay).toBeNull()
    expect(sends().map((r) => r.text)).toEqual(['问题二（修改）'])
    // 重发的新回合正常走完
    streamBatch([
      { type: 'turn.started', sessionId: SID, turnId: 't_resend', timestamp: 20, payload: { turnNumber: 3, input: '问题二（修改）', messageId: 'u2_new' } },
    ])
    streamBatch([{ type: 'turn.completed', sessionId: SID, turnId: 't_resend', timestamp: 30, payload: { response: '回答' } }])
    // 第二轮到点瞬间也不该冒出提示或多拉
    advanceTo(armedAt + 2 * SETTLE_MS - 1)
    const afterResend = pulls().length
    advanceTo(armedAt + 2 * SETTLE_MS)
    expect(state().editReplay).toBeNull()
    expect(state().lastNotice).toBeNull()
    expect(pulls()).toHaveLength(afterResend)
  })

  it('补拉仍没落地：再等 90s 才放弃自动重发（撤条 + 黄色提示，不重发）', () => {
    const { armedAt } = legacyUpToLostRefetch()
    advanceTo(armedAt + SETTLE_MS)
    expect(state().editReplay).toMatchObject({ via: 'legacy', rewound: true })
    expect(state().lastNotice).toBeNull()

    advanceTo(armedAt + 2 * SETTLE_MS - 1)
    const before = pulls().length
    advanceTo(armedAt + 2 * SETTLE_MS)
    expect(state().editReplay).toBeNull()
    expect(state().lastNotice).toContain('已停止等待并刷新为服务端最新内容')
    expect(state().lastError).toBeNull()
    expect(pulls()).toHaveLength(before + 1)
    expect(sends()).toHaveLength(0)
  })
})
