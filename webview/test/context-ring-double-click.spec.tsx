/**
 * 上下文圆环双击压缩测试（0.3.8 新功能）
 *
 * 交互链路：双击 ContextRing → ConfirmDialog 确认 → sendMessage('/compact')。
 * 发送与输入框完全同路：streaming 中由 store 自动入队、/compact 前缀触发 compacting 态。
 *
 * 断言：
 *   1. 双击圆环 → 弹确认框（标题「压缩上下文」）
 *   2. 确认 → sendMessage('/compact') 恰好一次
 *   3. 取消 → 不发送
 *   4. 无上下文数据（新会话未对话）→ 双击不响应
 *   5. hover popover 含「双击圆环可压缩上下文」常驻提示行
 *   6. 自动压缩开启时「已用」行尾带阈值后缀（未开启/无数据不显示）
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: vi.fn(),
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ContextRing } from '@/components/ContextRing'

const realSendMessage = useStore.getState().sendMessage
const sendSpy = vi.fn()

// autoCompactConfig 走 persist kv（window.localStorage）：jsdom 29 是空壳，Map 桩替换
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

beforeEach(() => {
  sendSpy.mockClear()
  storage.clear()
  useStore.setState({ sendMessage: sendSpy as typeof realSendMessage })
})

afterEach(() => {
  cleanup()
  useStore.setState({ sendMessage: realSendMessage, contextUsage: null, sessionUsage: null, sessionUsageLoading: false })
})

const ring = () => document.querySelector('.context-ring') as HTMLElement

describe('上下文圆环双击压缩', () => {
  it('双击弹出确认框', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    expect(screen.getByText('压缩上下文')).toBeTruthy()
    expect(screen.getByText(/\/compact/)).toBeTruthy()
  })

  it('确认后发 /compact（与输入框同路，回合中由 store 自动入队）', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    fireEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledWith('/compact')
  })

  it('取消不发送', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('无上下文数据时双击不响应', () => {
    useStore.setState({ contextUsage: null })
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    expect(screen.queryByText('压缩上下文')).toBeNull()
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('hover popover 含双击压缩提示行', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(screen.getByText('双击圆环可压缩上下文')).toBeTruthy()
  })
})

describe('已用行尾的自动压缩阈值后缀', () => {
  const suffix = () => document.querySelector('.ctx-popover__num-suffix')?.textContent ?? null

  it('开启时显示阈值（默认 60%）', () => {
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60 }))
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(suffix()).toContain('压缩阈值 60%')
  })

  it('未开启不显示', () => {
    useStore.setState({ contextUsage: { used: 50000, size: 190000, hitRate: 0.8 } })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(suffix()).toBeNull()
  })

  it('无数据不显示（等待会话数据时不带后缀）', () => {
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60 }))
    useStore.setState({ contextUsage: null })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(suffix()).toBeNull()
    expect(screen.getByText('等待会话数据…')).toBeTruthy()
  })
})

describe('本会话用量', () => {
  const usage = {
    sessionId: 's1',
    totalTokens: 285600,
    inputTokens: 271200,
    outputTokens: 14400,
    reasoningTokens: 3200,
    cacheCreationTokens: 1200,
    cacheReadTokens: 198000,
    modelRequestCount: 46,
    modelErrorCount: 1,
  }

  it('hover 显示会话累计 token 与请求/错误数', () => {
    useStore.setState({
      contextUsage: { used: 50000, size: 190000, hitRate: 0.8 },
      sessionUsage: usage,
      sessionUsageLoading: false,
    })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(screen.getByText('本会话用量')).toBeTruthy()
    // 每行一组数据（不再有「本轮」重复区块；缓存读/思考 2026-12-02 移除——用户反馈意义不大）
    for (const label of ['Token 总量', '输入 / 输出', '请求 / 错误']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.queryByText('缓存读 / 思考')).toBeNull()
    expect(screen.getByText(/46\s*\/\s*1/)).toBeTruthy()
    expect(screen.queryByText('本轮')).toBeNull()
  })

  it('加载中且无数据时显示加载占位', () => {
    useStore.setState({
      contextUsage: { used: 50000, size: 190000, hitRate: 0.8 },
      sessionUsage: null,
      sessionUsageLoading: true,
    })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(screen.getByText('用量加载中…')).toBeTruthy()
  })
})
