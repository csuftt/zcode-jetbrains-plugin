/**
 * 模型连通性检测排队（issue #61：此前全局单槽，点别的模型静默无反应）：
 * 服务端普通请求严格串行、检测最长占 60s 且不可取消 → 检测不能并发发（并发只是排队，
 * 排头卡住时后面全被拖到超时误报），改本地排队一次一个。
 * - 点多个模型：各行都转圈，但同一时刻只发队首一个请求，回包后再发下一个
 * - 同一模型在队列/在途时连点不重复排
 * - 回包按组合键销账：结果落徽章，队列继续推进
 * - 回包丢失：看门狗到点按失败销账并放行下一个（不会永远转圈）
 * - 检测在途时其他请求的「请求超时」是排队所致：走黄色提示，不弹红条、不清活回合 UI 态
 * - 在途超过 10 秒：黄色提示换成「耗时较长」（服务端对额度用尽/限流会重试到 60s 上限）
 */

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, render, act, fireEvent } from '@testing-library/react'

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

import i18n from '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ModelListView } from '@/components/ModelListView'
import type { ModelManageProvider } from '@/types/messages'

const PA = 'uuid-router'
const PB = 'uuid-opencode'

const provider = (over: Partial<ModelManageProvider>): ModelManageProvider => ({
  providerName: over.providerId ?? 'p',
  enabled: true,
  models: [],
  ...over,
})

const SEED: ModelManageProvider[] = [
  provider({
    providerId: PA,
    providerName: 'TokenRouter',
    kind: 'anthropic',
    baseURL: 'https://api.tokenrouter.com/v1',
    models: [
      { modelId: 'm-a1', modelName: 'm-a1', enabled: true },
      { modelId: 'm-a2', modelName: 'm-a2', enabled: true },
    ],
  }),
  provider({
    providerId: PB,
    providerName: 'OpenCode Go',
    kind: 'anthropic',
    baseURL: 'https://opencode.ai/zen/go/v1',
    models: [{ modelId: 'm-b1', modelName: 'm-b1', enabled: true }],
  }),
]

const testOps = () => sentRequests.filter((r) => r.op === 'modelTestConnectivity')
const spinning = () => document.querySelectorAll('.model-list-view__model-test.is-testing').length
const reply = (providerId: string, modelId: string, ok: boolean, error?: string) => {
  act(() => { messageHandler?.({ op: 'modelConnectivityResult', ok, providerId, modelId, error }) })
}
const testAll = (...ids: Array<[string, string]>) => {
  act(() => {
    const { testConnectivity } = useStore.getState()
    ids.forEach(([p, m]) => testConnectivity(p, m))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  sentRequests.length = 0
  // init() 只注册一次消息处理器（bridgeInitialized 守卫），messageHandler 不能在用例间清空
  useStore.getState().init()
  sentRequests.length = 0
  useStore.setState({
    modelProviders: SEED.map((p) => structuredClone(p)),
    modelManageLoading: false,
    modelManageNewCli: true,
    connectivityTestingKeys: {},
    connectivityQueue: [],
    connectivityActiveKey: null,
    connectivityResults: {},
    lastError: null,
    lastNotice: null,
    quotaBannerError: null,
    streaming: false,
    streamingMessageId: null,
    waitingSince: null,
    backgroundTasks: {},
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('连通性检测排队', () => {
  it('点三个模型：三行都转圈，但同一时刻只发出队首一个请求', () => {
    testAll([PA, 'm-a1'], [PA, 'm-a2'], [PB, 'm-b1'])
    expect(testOps()).toHaveLength(1)
    expect(testOps()[0]).toMatchObject({ providerId: PA, modelId: 'm-a1' })
    expect(useStore.getState().connectivityActiveKey).toBe(`${PA}|m-a1`)
    expect(useStore.getState().connectivityQueue.map((q) => q.key)).toEqual([
      `${PA}|m-a1`, `${PA}|m-a2`, `${PB}|m-b1`,
    ])
    render(<ModelListView />)
    expect(spinning()).toBe(3)
  })

  it('队首回包后才发下一个，逐个推进；失败详情落到对应模型', () => {
    testAll([PA, 'm-a1'], [PA, 'm-a2'], [PB, 'm-b1'])
    render(<ModelListView />)

    reply(PA, 'm-a1', true)
    expect(testOps()).toHaveLength(2)
    expect(testOps()[1]).toMatchObject({ providerId: PA, modelId: 'm-a2' })
    expect(useStore.getState().connectivityResults[`${PA}|m-a1`]).toEqual({ ok: true, error: undefined })
    expect(spinning()).toBe(2)

    reply(PA, 'm-a2', false, 'HTTP 401: bad key')
    expect(testOps()).toHaveLength(3)
    expect(testOps()[2]).toMatchObject({ providerId: PB, modelId: 'm-b1' })
    const failBadge = document.querySelector('.model-list-view__model-badge--conn-fail') as HTMLElement
    fireEvent.click(failBadge)
    expect(document.querySelector('.model-list-view__conn-error-text')!.textContent).toBe('HTTP 401: bad key')
    expect(spinning()).toBe(1)

    reply(PB, 'm-b1', true)
    expect(testOps()).toHaveLength(3)
    expect(useStore.getState().connectivityActiveKey).toBeNull()
    expect(useStore.getState().connectivityQueue).toEqual([])
    expect(spinning()).toBe(0)
  })

  it('同一模型在队列或在途时连点不重复排', () => {
    testAll([PA, 'm-a1'], [PA, 'm-a1'])
    expect(testOps()).toHaveLength(1)
    expect(useStore.getState().connectivityQueue).toHaveLength(1)
    // 回包后可以再测
    reply(PA, 'm-a1', true)
    testAll([PA, 'm-a1'])
    expect(testOps()).toHaveLength(2)
  })

  it('回包丢失：看门狗到点按失败销账并放行下一个，不会永远转圈', () => {
    testAll([PA, 'm-a1'], [PA, 'm-a2'])
    render(<ModelListView />)
    expect(spinning()).toBe(2)

    act(() => { vi.advanceTimersByTime(90_000) })
    expect(useStore.getState().connectivityResults[`${PA}|m-a1`]).toEqual({
      ok: false,
      error: i18n.t('models.testTimeout'),
    })
    expect(useStore.getState().connectivityActiveKey).toBe(`${PA}|m-a2`)
    expect(testOps()).toHaveLength(2)
    expect(spinning()).toBe(1)

    reply(PA, 'm-a2', true)
    expect(spinning()).toBe(0)
    // 迟到的 m-a1 回包只落结果，不扰动已空闲的队列
    reply(PA, 'm-a1', true)
    expect(useStore.getState().connectivityActiveKey).toBeNull()
    expect(testOps()).toHaveLength(2)
  })

  it('检测在途时其他请求超时：走黄色提示，不弹红条、不清活回合 UI 态', () => {
    useStore.setState({
      streaming: true,
      streamingMessageId: 'stream_a1',
      waitingSince: 123,
      backgroundTasks: { call_bg: { id: 'exec_1', startedAt: 1 } },
    })
    testAll([PA, 'm-a1'])

    act(() => {
      messageHandler?.({ op: 'error', message: '处理失败: 请求超时: session/list (10000ms)' })
    })
    const st = useStore.getState()
    expect(st.lastError).toBeNull()
    expect(st.lastNotice).toBe(i18n.t('app.connectivityBusyHint'))
    expect(st.streaming).toBe(true)
    expect(st.streamingMessageId).toBe('stream_a1')
    expect(st.waitingSince).toBe(123)
    expect(st.backgroundTasks).toEqual({ call_bg: { id: 'exec_1', startedAt: 1 } })

    // 队列排空后撤下这条提示
    reply(PA, 'm-a1', true)
    expect(useStore.getState().lastNotice).toBeNull()
  })

  it('检测在途时的后端报错（多来自检测探测本身）不当成本会话故障弹红条', () => {
    testAll([PA, 'm-a1'])
    act(() => {
      messageHandler?.({
        op: 'backendError',
        statusCode: 429,
        code: 'credit_quota_exceeded',
        message: 'Token Plan Person monthly quota limit exceeded',
      })
    })
    expect(useStore.getState().lastError).toBeNull()
  })

  it('在途超过 10 秒：提示换成「耗时较长」，之后其他请求超时不把它降回通用条；回包后撤下', () => {
    testAll([PA, 'm-a1'])
    // 10 秒内：只有别的请求超时才出通用提示
    act(() => { vi.advanceTimersByTime(9_000) })
    expect(useStore.getState().lastNotice).toBeNull()
    act(() => {
      messageHandler?.({ op: 'error', message: '处理失败: 请求超时: session/debug (5000ms)' })
    })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivityBusyHint'))

    act(() => { vi.advanceTimersByTime(2_000) })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivitySlowHint'))
    act(() => {
      messageHandler?.({ op: 'error', message: '处理失败: 请求超时: session/debug (5000ms)' })
    })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivitySlowHint'))
    expect(useStore.getState().lastError).toBeNull()

    // 额度用尽的检测到 60 秒上限才回包：回包即撤下提示
    act(() => { vi.advanceTimersByTime(50_000) })
    reply(PA, 'm-a1', false, 'HTTP 429: Token Plan Person monthly quota limit exceeded')
    expect(useStore.getState().lastNotice).toBeNull()
    expect(useStore.getState().connectivityResults[`${PA}|m-a1`]).toEqual({
      ok: false,
      error: 'HTTP 429: Token Plan Person monthly quota limit exceeded',
    })
  })

  it('耗时检测回包后还有排队：提示换回通用条，下一个检测重新计时', () => {
    testAll([PA, 'm-a1'], [PA, 'm-a2'])
    act(() => { vi.advanceTimersByTime(11_000) })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivitySlowHint'))

    reply(PA, 'm-a1', false, 'HTTP 429: quota')
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivityBusyHint'))
    act(() => { vi.advanceTimersByTime(9_000) })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivityBusyHint'))
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(useStore.getState().lastNotice).toBe(i18n.t('app.connectivitySlowHint'))

    // 提示被别的信息顶掉或用户关掉后，回包不乱动提示槽
    useStore.setState({ lastNotice: null })
    reply(PA, 'm-a2', true)
    expect(useStore.getState().lastNotice).toBeNull()
  })

  it('回包丢失走到看门狗：耗时提示同样收尾', () => {
    testAll([PA, 'm-a1'])
    act(() => { vi.advanceTimersByTime(90_000) })
    expect(useStore.getState().lastNotice).toBeNull()
    expect(useStore.getState().connectivityResults[`${PA}|m-a1`]).toEqual({
      ok: false,
      error: i18n.t('models.testTimeout'),
    })
  })

  it('不在检测时，请求超时照常弹红条并收尾', () => {
    useStore.setState({ streaming: true, waitingSince: 5 })
    act(() => {
      messageHandler?.({ op: 'error', message: '处理失败: 请求超时: session/list (10000ms)' })
    })
    const st = useStore.getState()
    expect(st.lastError).toBe('处理失败: 请求超时: session/list (10000ms)')
    expect(st.streaming).toBe(false)
    expect(st.waitingSince).toBeNull()
  })

  it('检测在途但不是超时的错误照常弹红条', () => {
    testAll([PA, 'm-a1'])
    act(() => { messageHandler?.({ op: 'error', message: '未知 op: foo' }) })
    expect(useStore.getState().lastError).toBe('未知 op: foo')
  })
})
