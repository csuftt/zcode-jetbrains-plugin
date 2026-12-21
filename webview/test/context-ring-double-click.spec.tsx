/**
 * 上下文圆环交互测试（0.3.8 双击压缩 + 2026-12-07 弹层 2.0）
 *
 * 覆盖：
 *   1. 双击圆环 → 确认框 → sendMessage('/compact')；取消不发送；无数据不响应
 *   2. 点击固定：mouseLeave 不收，Esc/点外部关闭
 *   3. 弹层内自动压缩开关/阈值调整写 utils/autoCompactConfig（与设置页同源）
 *   4. 弹层动作：压缩按钮（二次确认）/「上下文明细」打开明细弹窗
 *   5. 命中率（仅当前 turn 一条）、分项估算 token 渲染
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: vi.fn(),
  isInJcef: () => false,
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
  useStore.setState({
    sendMessage: sendSpy as typeof realSendMessage,
    contextUsage: { used: 50000, size: 190000, hitRate: 0.8 },
    contextBreakdown: [
      { source: 'messages', chars: 600 },
      { source: 'system_tool_schemas', chars: 200 },
      { source: 'mcp_tool_schemas', chars: 100 },
    ],
    sessionDebug: {
      rounds: [],
      cache: { hitRateRequestCount: 12, totalInputTokens: 100000, totalCacheReadTokens: 88000, hitRate: 0.88 },
    },
  })
})

afterEach(() => {
  cleanup()
  useStore.setState({
    sendMessage: realSendMessage,
    contextUsage: null,
    contextBreakdown: null,
    sessionDebug: null,
    sessionUsage: null,
    sessionUsageLoading: false,
  })
})

const ring = () => document.querySelector('.context-ring') as HTMLElement
const popover = () => document.querySelector('.ctx-popover') as HTMLElement | null

describe('双击压缩（保留快捷方式）', () => {
  it('双击弹出确认框', () => {
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    expect(screen.getByText('压缩上下文')).toBeTruthy()
    expect(screen.getByText(/\/compact/)).toBeTruthy()
  })

  it('确认后发 /compact（与输入框同路，回合中由 store 自动入队）', () => {
    render(<ContextRing />)
    fireEvent.doubleClick(ring())
    fireEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledWith('/compact')
  })

  it('取消不发送', () => {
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
})

describe('点击固定弹层', () => {
  it('点击圆环固定后鼠标移出不收起，Esc 关闭', () => {
    render(<ContextRing />)
    fireEvent.click(ring())
    expect(popover()).toBeTruthy()
    fireEvent.mouseLeave(ring())
    expect(popover()).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(popover()).toBeNull()
  })

  it('固定后点外部关闭', () => {
    render(<ContextRing />)
    fireEvent.click(ring())
    fireEvent.mouseDown(document.body)
    expect(popover()).toBeNull()
  })

  it('弹层内点击不关闭', () => {
    render(<ContextRing />)
    fireEvent.click(ring())
    fireEvent.mouseDown(popover()!)
    expect(popover()).toBeTruthy()
  })

  it('pin 按钮可取消固定（hover 仍在时保持打开，移出后收起）', () => {
    render(<ContextRing />)
    fireEvent.click(ring())
    fireEvent.click(screen.getByLabelText('取消固定'))
    expect(popover()).toBeTruthy()
    fireEvent.mouseLeave(ring())
    expect(popover()).toBeTruthy() // hover 还在弹层上，等 mouseLeave 才收
  })
})

describe('弹层内自动压缩阈值', () => {
  const input = () => screen.queryByLabelText('自动压缩阈值百分比') as HTMLInputElement | null
  const saved = () => JSON.parse(storage.get('zcode.autoCompact.config') ?? '{}')

  it('默认关闭：不显示步进/输入', () => {
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(input()).toBeNull()
  })

  it('开启后显示阈值输入；修改写回配置', () => {
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60 }))
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(input()?.value).toBe('60')
    fireEvent.change(input()!, { target: { value: '45' } })
    fireEvent.blur(input()!)
    expect(saved().enabled).toBe(true)
    expect(saved().thresholdPercent).toBe(45)
  })

  it('开关点击写回 enabled', () => {
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    const toggle = screen.getByRole('switch', { name: '自动压缩' })
    fireEvent.click(toggle)
    expect(saved().enabled).toBe(true)
    expect(input()?.value).toBe('60')
  })

  it('低于/高于范围的值被钳到 10..90', () => {
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60 }))
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    fireEvent.change(input()!, { target: { value: '5' } })
    fireEvent.blur(input()!)
    expect(saved().thresholdPercent).toBe(10)
  })

  it('触发时机下拉默认回合结束，可切换为实时强制并写回配置', () => {
    storage.set('zcode.autoCompact.config', JSON.stringify({ enabled: true, thresholdPercent: 60, mode: 'turnEnd' }))
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    const select = screen.getByLabelText('触发时机') as HTMLSelectElement
    expect(select.value).toBe('turnEnd')
    fireEvent.change(select, { target: { value: 'immediate' } })
    expect(saved().mode).toBe('immediate')
  })
})

describe('弹层内容与动作', () => {
  it('不再显示会话平均命中（与当前命中重复），分项估算 token 保留', () => {
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    expect(screen.queryByText('本会话平均命中')).toBeNull()
    // 当前命中率仍显示（0.8 → 80.0%）
    expect(screen.getByText('80.0%')).toBeTruthy()
    // 构成行：3 行都渲染估算 token 后缀（具体单位随语言，只断言存在）
    expect(document.querySelectorAll('.ctx-popover__cat-tokens').length).toBe(3)
  })

  it('「压缩上下文」按钮打开确认框并发送', () => {
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }))
    expect(screen.getByText(/\/compact/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(sendSpy).toHaveBeenCalledWith('/compact')
  })

  it('「上下文明细」打开明细弹窗', () => {
    useStore.setState({ currentSessionId: 's1' })
    render(<ContextRing />)
    fireEvent.mouseEnter(ring())
    fireEvent.click(screen.getByRole('button', { name: '上下文明细' }))
    expect(screen.getByRole('heading', { name: '上下文明细' })).toBeTruthy()
    cleanup()
    useStore.setState({ currentSessionId: null })
  })
})