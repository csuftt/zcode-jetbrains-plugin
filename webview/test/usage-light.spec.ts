/**
 * 流式用量轻读 + 轮询失败退避（2026-12-03 真机）
 *
 * 背景：两个大会话同时流式时，getUsage 每 5s 触发一次 session/read 全量快照重建
 * （2508 条消息单次 1~13s），app-server 单线程被占满，session/list 等轻请求
 * 10s×2 超时。修复两层：
 * 1. 流式轮询改 light 读（服务端只留尾部窗口重建 snapshot）——used/size 不变，
 *    hitRate 退化为尾窗聚合，前端保留上次全量读的值；
 * 2. 轮询失败后按会话退避（usage 15s / sessionDebug 10s），别在忙窗口里继续空转。
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
})

let messageHandler: ((msg: unknown) => void) | null = null
const sentRequests: Array<Record<string, unknown>> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import { useStore } from '@/store/useStore'

const SID = 'sess_light_1'

function usageOps(): Array<Record<string, unknown>> {
  return sentRequests.filter((r) => r.op === 'getUsage')
}
function debugOps(): Array<Record<string, unknown>> {
  return sentRequests.filter((r) => r.op === 'getSessionDebug')
}

beforeAll(() => {
  vi.useFakeTimers()
})

beforeEach(() => {
  storage.clear()
  sentRequests.length = 0
  useStore.setState({
    currentSessionId: SID,
    contextUsage: null,
    contextBreakdown: null,
    streaming: false,
  })
  useStore.getState().init()
})

describe('流式用量轮询轻读', () => {
  it('loadUsage(true) 下发 light 标记', () => {
    useStore.getState().loadUsage(true)
    expect(usageOps()).toHaveLength(1)
    expect(usageOps()[0]).toMatchObject({ op: 'getUsage', sessionId: SID, light: true })
  })

  it('loadUsage() 默认不带 light（会话打开/回合结束走全量读）', () => {
    useStore.getState().loadUsage()
    expect(usageOps()[0]).not.toHaveProperty('light')
  })

  it('流式轮询走轻读', () => {
    useStore.setState({ streaming: true })
    expect(usageOps()).toHaveLength(1)
    expect(usageOps()[0]).toMatchObject({ light: true })
    useStore.setState({ streaming: false })
  })

  it('light 应答保留上次全量读的 hitRate，used/size 照常更新', () => {
    useStore.setState({ contextUsage: { used: 100, size: 200000, hitRate: 0.98 } })
    messageHandler!({
      op: 'usage', sessionId: SID, used: 5000, size: 200000, hitRate: 0.999, light: true,
    })
    expect(useStore.getState().contextUsage).toEqual({ used: 5000, size: 200000, hitRate: 0.98 })
  })

  it('light 首读没有全量读数时用尾窗值兜底', () => {
    messageHandler!({
      op: 'usage', sessionId: SID, used: 5000, size: 200000, hitRate: 0.9, light: true,
    })
    expect(useStore.getState().contextUsage?.hitRate).toBe(0.9)
  })

  it('light 退化 0 值（尾窗没覆盖到带 tokens 的 assistant）不覆盖非 0 旧读数', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 200000, hitRate: 0.98 } })
    messageHandler!({ op: 'usage', sessionId: SID, used: 0, size: 200000, light: true })
    expect(useStore.getState().contextUsage).toEqual({ used: 50000, size: 200000, hitRate: 0.98 })
  })

  it('全量读应答照常覆盖 hitRate', () => {
    useStore.setState({ contextUsage: { used: 100, size: 200000, hitRate: 0.98 } })
    messageHandler!({ op: 'usage', sessionId: SID, used: 5000, size: 200000, hitRate: 0.7 })
    expect(useStore.getState().contextUsage?.hitRate).toBe(0.7)
  })
})

describe('轮询失败退避', () => {
  it('usageError 后流式轮询退避 15s，成功应答解除', () => {
    useStore.setState({ streaming: true })
    expect(usageOps()).toHaveLength(1)
    messageHandler!({ op: 'usageError', sessionId: SID, message: '请求超时: session/read (6000ms)' })

    vi.advanceTimersByTime(10000)
    expect(usageOps()).toHaveLength(1)

    vi.advanceTimersByTime(6000)
    expect(usageOps()).toHaveLength(2)

    // 成功应答清除退避：下一轮 5s 照常
    messageHandler!({ op: 'usage', sessionId: SID, used: 5000, size: 200000, light: true })
    vi.advanceTimersByTime(5000)
    expect(usageOps()).toHaveLength(3)
    useStore.setState({ streaming: false })
  })

  it('sessionDebugError 后 10s 内不再拉 session/debug', () => {
    useStore.getState().loadSessionDebug()
    expect(debugOps()).toHaveLength(1)
    messageHandler!({ op: 'sessionDebugError', sessionId: SID, message: '请求超时: session/debug (5000ms)' })

    useStore.getState().loadSessionDebug()
    expect(debugOps()).toHaveLength(1)

    vi.advanceTimersByTime(10000)
    useStore.getState().loadSessionDebug()
    expect(debugOps()).toHaveLength(2)
  })
})