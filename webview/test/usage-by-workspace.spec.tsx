/**
 * 按工作区聚合用量回归测试（设置页「应用用量」里的区块）
 *
 * 断言：
 *   1. 占比/缓存命中率文案：0%、不足 0.1% 显示「<0.1%」、无输入显示「-」
 *   2. store：loadUsageByWorkspace 发请求并置加载态；应答落数据；局部错误只落本区块
 *      （不污染应用用量的错误位）；切范围后的迟到应答丢弃；切换范围同时刷新两份数据
 *   3. 表格渲染：目录名 + 全路径两行、占比条宽度；空数据显示空态
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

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

import '@/i18n/config'
import i18n from '@/i18n/config'
import { useStore, handleResponse } from '@/store/useStore'
import { UsageView, shareLabel, cacheHitLabel } from '@/components/UsageView'
import type { UsageByWorkspaceData } from '@/types/messages'

// jsdom 29 的 window.localStorage 是空壳（setItem 等方法缺失）：Map 实现替换
const storage = new Map<string, string>()
const lsMock = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
}
Object.defineProperty(window, 'localStorage', { configurable: true, value: lsMock })

const DATA: UsageByWorkspaceData = {
  range: '7d',
  totalTokens: 2_808_640,
  requests: 2333,
  workspaces: [
    { path: 'G:\\AI-Agent\\ZcodeRemote\\zcode-idea-plugin', requests: 1420, sessions: 96, totalTokens: 2_100_000, inputTokens: 1_980_000, outputTokens: 120_000, cacheReadTokens: 1_920_000 },
    { path: 'E:\\1-软件项目\\23-新平台部署', requests: 640, sessions: 38, totalTokens: 520_000, inputTokens: 498_000, outputTokens: 22_000, cacheReadTokens: 470_000 },
    { path: 'C:\\Users\\Administrator\\IdeaProjects\\untitled3', requests: 3, sessions: 1, totalTokens: 240, inputTokens: 0, outputTokens: 40, cacheReadTokens: 0 },
  ],
}

const requestsOf = (op: string) => sentRequests.filter((r) => r.op === op)

/** 注入一条 Kotlin 应答（store 未 init 时 onMessage 未注册，直接驱动应答归约）*/
function respond(msg: Record<string, unknown>): void {
  act(() => handleResponse(msg as never, (partial) => useStore.setState(partial), useStore.getState))
}

beforeEach(() => {
  sentRequests.length = 0
  useStore.setState({
    appUsageRange: '7d',
    appUsage: null,
    appUsageError: null,
    usageByWorkspace: null,
    usageByWorkspaceError: null,
    usageByWorkspaceLoading: false,
  })
})

afterEach(cleanup)

describe('文案', () => {
  it('占比：0% / 一位小数 / 不足 0.1%', () => {
    expect(shareLabel(0)).toBe('0%')
    expect(shareLabel(0.69314)).toBe('69.3%')
    expect(shareLabel(0.0004)).toBe('<0.1%')
  })

  it('缓存命中率 = 缓存读 ÷ 输入；无输入显示 -', () => {
    expect(cacheHitLabel({ inputTokens: 1_980_000, cacheReadTokens: 1_920_000 })).toBe('97.0%')
    expect(cacheHitLabel({ inputTokens: 0, cacheReadTokens: 0 })).toBe('-')
  })
})

describe('store', () => {
  it('loadUsageByWorkspace 发请求并置加载态；应答落数据', () => {
    act(() => useStore.getState().loadUsageByWorkspace())
    expect(requestsOf('getUsageByWorkspace')).toEqual([{ op: 'getUsageByWorkspace', range: '7d' }])
    expect(useStore.getState().usageByWorkspaceLoading).toBe(true)

    act(() => respond({ op: 'usageByWorkspace', data: DATA }))
    const st = useStore.getState()
    expect(st.usageByWorkspaceLoading).toBe(false)
    expect(st.usageByWorkspace?.workspaces).toHaveLength(3)
    expect(st.usageByWorkspaceError).toBeNull()
  })

  it('局部错误只落本区块，不污染应用用量的错误位', () => {
    respond({ op: 'usageByWorkspace', error: '用量库结构与当前 CLI 不符' })
    const st = useStore.getState()
    expect(st.usageByWorkspaceError).toBe('用量库结构与当前 CLI 不符')
    expect(st.usageByWorkspace).toBeNull()
    expect(st.usageByWorkspaceLoading).toBe(false)
    expect(st.appUsageError).toBeNull()
  })

  it('缺 data 且缺 error 的畸形应答报错而非静默清空', () => {
    respond({ op: 'usageByWorkspace' })
    expect(useStore.getState().usageByWorkspaceError).toBe(i18n.t('usage.app.workspace.badResponse'))
    expect(useStore.getState().usageByWorkspaceLoading).toBe(false)
  })

  it('切范围后的迟到应答丢弃', () => {
    useStore.setState({ appUsageRange: '30d' })
    respond({ op: 'usageByWorkspace', data: DATA })
    expect(useStore.getState().usageByWorkspace).toBeNull()
  })

  it('切换范围同时刷新应用用量与按工作区', () => {
    act(() => useStore.getState().setAppUsageRange('all'))
    expect(requestsOf('getAppUsage')).toEqual([{ op: 'getAppUsage', range: 'all' }])
    expect(requestsOf('getUsageByWorkspace')).toEqual([{ op: 'getUsageByWorkspace', range: 'all' }])
  })
})

describe('区块渲染', () => {
  /** 应用用量最小应答：区块在模型明细与工具调用之间渲染，需要 appUsage 已加载；
   *  带一条工具数据让「工具调用」区块渲染出来（顺序断言要用） */
  const respondAppUsage = () =>
    respond({
      op: 'appUsage',
      data: {
        range: '7d',
        models: [],
        tools: [{ toolName: 'Bash', callCount: 5, errorCount: 0, errorRate: 0 }],
        dailyModelUsage: [],
      },
    })

  it('挂载时发起加载，应答后显示表格：目录名 + 全路径两行，占比条按占比宽度，位置在工具调用之前', () => {
    render(<UsageView />)
    expect(requestsOf('getUsageByWorkspace')).toHaveLength(1)
    expect(screen.getAllByText(i18n.t('usage.quota.loading')).length).toBeGreaterThan(0)

    respond({ op: 'usageByWorkspace', data: DATA })
    respondAppUsage()
    expect(screen.getByText('zcode-idea-plugin')).toBeTruthy()
    expect(screen.getByText('G:\\AI-Agent\\ZcodeRemote\\zcode-idea-plugin')).toBeTruthy()
    expect(screen.getByText('97.0%')).toBeTruthy()
    // 第三行占比 240 / 2,808,640 ≈ 0.009%：不足 0.1%
    expect(screen.getByText('<0.1%')).toBeTruthy()
    const bars = Array.from(document.querySelectorAll<HTMLElement>('.usage-table__ws-bar i'))
    expect(bars).toHaveLength(3)
    const first = parseFloat(bars[0].style.width)
    expect(first).toBeGreaterThan(74)
    expect(first).toBeLessThan(76)
    // 行多时限高滚动
    expect(document.querySelector('.usage-view__ws-scroll')).toBeTruthy()
    // 用户定序：按工作区在工具调用之前
    const titles = Array.from(document.querySelectorAll('.usage-view__chart-title')).map((e) => e.textContent)
    expect(titles.indexOf('按工作区')).toBeGreaterThan(-1)
    expect(titles.indexOf('工具调用')).toBeGreaterThan(titles.indexOf('按工作区'))
  })

  it('没有用量记录时显示空态', () => {
    render(<UsageView />)
    respondAppUsage()
    respond({ op: 'usageByWorkspace', data: { range: '7d', totalTokens: 0, requests: 0, workspaces: [] } })
    expect(screen.getByText(i18n.t('usage.app.workspace.empty'))).toBeTruthy()
    expect(document.querySelector('.usage-table--ws')).toBeNull()
  })

  it('读取失败只在区块内提示，应用用量照常显示加载', () => {
    render(<UsageView />)
    respond({ op: 'usageByWorkspace', error: '用量库结构与当前 CLI 不符' })
    expect(screen.getByText('用量库结构与当前 CLI 不符')).toBeTruthy()
    expect(document.querySelector('.usage-table--ws')).toBeNull()
  })

  it('应用用量失败时按工作区区块独立存在', () => {
    render(<UsageView />)
    respond({ op: 'appUsage', error: 'usage/stats 不可用' })
    respond({ op: 'usageByWorkspace', data: DATA })
    expect(screen.getByText('zcode-idea-plugin')).toBeTruthy()
    expect(screen.getByText('usage/stats 不可用')).toBeTruthy()
  })
})
