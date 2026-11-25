/**
 * 额度趋势「当日」档回归测试（2026-11-25 用户加当日维度）
 *
 * 断言：
 *   1. 默认仍是近 7 天：日均消耗卡可见，请求 days=7
 *   2. 点「当日」：请求 days=1；「日均消耗」卡隐藏（与区间消耗同值）；
 *      区间消耗/当前已用可见；柱状图只剩今天一根
 *   3. 档位顺序与「用量明细」一致：当日 / 近 7 天 / 近 30 天
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

const sentRequests: Array<Record<string, unknown>> = []

// jsdom 无 ResizeObserver，装空实现让 LineChart 挂载走通（line-chart-hover.spec 同款）
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { QuotaTrend } from '@/components/QuotaTrend'
import type { QuotaHistorySample } from '@/types/messages'

const atToday = (h: number, mi = 0): number => {
  const d = new Date()
  d.setHours(h, mi, 0, 0)
  return d.getTime()
}

/** 周额度采样（unit=6 是 pickWindow 的首选窗口）*/
const sample = (ts: number, weekly: number): QuotaHistorySample => ({
  ts,
  providerId: 'builtin:bigmodel-coding-plan',
  limits: [
    { type: 'TOKENS_LIMIT', unit: 3, percentage: 10, nextResetTime: ts + 3600_000 },
    { type: 'TOKENS_LIMIT', unit: 6, percentage: weekly, nextResetTime: ts + 5 * 86400_000 },
  ],
})

const requestsOf = (op: string) => sentRequests.filter((r) => r.op === op)

beforeEach(() => {
  sentRequests.length = 0
  useStore.setState({
    quotaHistory: [sample(atToday(1), 5), sample(atToday(5), 8), sample(atToday(9), 12)],
    quotaHistoryLoading: false,
    modelUsage: null,
  })
})

afterEach(() => {
  cleanup()
  useStore.setState({ quotaHistory: null })
})

describe('额度趋势「当日」档', () => {
  it('默认近 7 天：日均消耗卡可见，请求 days=7', () => {
    render(<QuotaTrend />)
    expect(requestsOf('getQuotaHistory').at(-1)).toEqual({ op: 'getQuotaHistory', days: 7 })
    expect(screen.getByText('日均消耗')).toBeTruthy()
    expect(screen.getByText('区间消耗')).toBeTruthy()
  })

  it('点当日：请求 days=1，日均卡隐藏，柱状图只剩今天一根', () => {
    render(<QuotaTrend />)
    const today = screen.getByText('当日')
    fireEvent.click(today)
    expect(requestsOf('getQuotaHistory').at(-1)).toEqual({ op: 'getQuotaHistory', days: 1 })
    expect(today.className).toContain('active')
    // 日均与区间消耗同值（1 天），当日档隐藏日均卡
    expect(screen.queryByText('日均消耗')).toBeNull()
    expect(screen.getByText('区间消耗')).toBeTruthy()
    expect(screen.getByText('当前已用')).toBeTruthy()
    // dateRangeKeys(1) → 只有今天一根柱
    expect(document.querySelectorAll('.quota-trend__bar-col')).toHaveLength(1)
  })

  it('档位顺序：当日 / 近 7 天 / 近 30 天（与用量明细一致）', () => {
    render(<QuotaTrend />)
    const tabs = Array.from(document.querySelectorAll('.usage-view__range-tabs .usage-view__range-tab'))
    expect(tabs.map((b) => b.textContent)).toEqual(['当日', '近 7 天', '近 30 天'])
  })
})
