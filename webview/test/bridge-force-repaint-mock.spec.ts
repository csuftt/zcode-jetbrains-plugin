/**
 * bridge mock：无桥环境发 forceRepaint 不得回「mock 不支持 op」错误。
 *
 * 背景（2026-12-05 真机）：App 的 [currentView] effect 挂载即发 forceRepaint，是唯一一个
 * 不等桥就绪的启动期请求；生产冷启动时 Kotlin 桥注入（onLoadStart/onLoadEnd → invokeLater）
 * 可能晚于 React 首轮 effect，该请求落到 mockRespond。mockResponse 缺分支时回
 * {op:'error', message:'mock 不支持 op: forceRepaint'}，启动即弹红条。
 */

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { onMessage, sendToJava } from '@/ipc/bridge'

beforeEach(() => {
  vi.useFakeTimers()
  // mockRespond 自带 console.log，测试里静音
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('bridge mock：forceRepaint 静默', () => {
  it('无桥环境发 forceRepaint 不产生任何应答（不弹 mock 不支持 op 红条）', () => {
    const received: unknown[] = []
    const off = onMessage((msg) => received.push(msg))

    sendToJava({ op: 'forceRepaint' })
    // mockRespond 标准路径 200ms 后派发应答
    vi.advanceTimersByTime(1000)

    expect(received).toEqual([])
    off()
  })
})
