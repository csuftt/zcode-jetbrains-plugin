/**
 * forceRepaint 触发面：视图切换与全屏遮罩弹窗开合共用同一套「首帧画完后发、期间合并」的排队。
 *
 * 背景（2026-12-06 真机）：压缩摘要弹窗打开后头部一条是旧帧——弹窗开合原先不在触发面里，
 * 只有 App 的 [currentView] effect 发 forceRepaint。
 */

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const sendToJava = vi.fn()
vi.mock('@/ipc/bridge', () => ({ sendToJava: (...args: unknown[]) => sendToJava(...args) }))

import {
  FULLSCREEN_OVERLAY_SELECTOR,
  cancelForceRepaint,
  scheduleForceRepaint,
  watchFullscreenOverlays
} from '@/utils/forceRepaint'

let queue: Map<number, FrameRequestCallback>
let nextId: number
// 每个用例的监听器用完即停：留到下一个用例会被 beforeEach 清 DOM 触发
let stops: Array<() => void> = []

function watch() {
  const stop = watchFullscreenOverlays()
  stops.push(stop)
  return stop
}

/** 推进 n 帧：每帧执行本轮已排队的回调（回调里再排的落到下一帧） */
function flushFrames(n: number) {
  for (let i = 0; i < n; i++) {
    const pending = [...queue.entries()]
    queue.clear()
    pending.forEach(([, cb]) => cb(0))
  }
}

beforeEach(() => {
  sendToJava.mockReset()
  queue = new Map()
  nextId = 1
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++
    queue.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue.delete(id)
  })
  cancelForceRepaint()
  document.body.innerHTML = ''
})

afterEach(() => {
  stops.forEach((stop) => stop())
  stops = []
  vi.unstubAllGlobals()
})

describe('scheduleForceRepaint', () => {
  it('首帧画完后的下一帧才发，且只发一次', () => {
    scheduleForceRepaint()
    scheduleForceRepaint()
    scheduleForceRepaint()
    flushFrames(1)
    expect(sendToJava).not.toHaveBeenCalled()
    flushFrames(1)
    expect(sendToJava).toHaveBeenCalledTimes(1)
    expect(sendToJava).toHaveBeenCalledWith({ op: 'forceRepaint' })
    // 发出后不再占着排队位
    flushFrames(3)
    expect(sendToJava).toHaveBeenCalledTimes(1)
  })

  it('上一请求发出后可以再排', () => {
    scheduleForceRepaint()
    flushFrames(2)
    scheduleForceRepaint()
    flushFrames(2)
    expect(sendToJava).toHaveBeenCalledTimes(2)
  })

  it('cancelForceRepaint 撤掉还没发出的请求', () => {
    scheduleForceRepaint()
    flushFrames(1)
    cancelForceRepaint()
    flushFrames(3)
    expect(sendToJava).not.toHaveBeenCalled()
    // 撤销后排队位是空的，新请求能正常发出
    scheduleForceRepaint()
    flushFrames(2)
    expect(sendToJava).toHaveBeenCalledTimes(1)
  })
})

describe('watchFullscreenOverlays', () => {
  it('弹窗挂载后首帧画完触发一次', async () => {
    watch()
    const overlay = document.createElement('div')
    overlay.className = 'subagent-detail-overlay'
    document.body.appendChild(overlay)
    await Promise.resolve() // MutationObserver 回调在微任务里
    flushFrames(1)
    expect(sendToJava).not.toHaveBeenCalled()
    flushFrames(1)
    expect(sendToJava).toHaveBeenCalledTimes(1)
  })

  it('弹窗卸载也触发', async () => {
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay'
    document.body.appendChild(overlay)
    watch()
    overlay.remove()
    await Promise.resolve()
    flushFrames(2)
    expect(sendToJava).toHaveBeenCalledTimes(1)
  })

  it('弹窗在整块挂载 / 卸载的子树里面也能认出来', async () => {
    watch()
    const wrapper = document.createElement('section')
    wrapper.innerHTML = '<div class="image-preview-overlay"></div>'
    document.body.appendChild(wrapper)
    await Promise.resolve()
    flushFrames(2)
    expect(sendToJava).toHaveBeenCalledTimes(1)

    wrapper.remove()
    await Promise.resolve()
    flushFrames(2)
    expect(sendToJava).toHaveBeenCalledTimes(2)
  })

  it('普通节点增删与文本变化不触发', async () => {
    watch()
    const bubble = document.createElement('div')
    bubble.className = 'msg-bubble'
    bubble.textContent = '流式增量'
    document.body.appendChild(bubble)
    bubble.appendChild(document.createTextNode('more'))
    bubble.firstChild!.textContent = 'changed'
    bubble.remove()
    await Promise.resolve()
    flushFrames(4)
    expect(sendToJava).not.toHaveBeenCalled()
  })

  it('同一次开合里连续多次变更只发一次', async () => {
    watch()
    document.body.innerHTML =
      '<div class="subagent-detail-overlay"></div><div class="changelog-dialog__overlay"></div>'
    await Promise.resolve()
    flushFrames(3)
    expect(sendToJava).toHaveBeenCalledTimes(1)
  })

  it('停靠态的询问回顾不算全屏弹窗', async () => {
    watch()
    document.body.innerHTML = '<div class="ask-user-overlay ask-user-overlay--dock"></div>'
    await Promise.resolve()
    flushFrames(3)
    expect(sendToJava).not.toHaveBeenCalled()
  })

  it('取消监听后不再触发', async () => {
    const stop = watch()
    stop()
    document.body.innerHTML = '<div class="pairing-overlay"></div>'
    await Promise.resolve()
    flushFrames(3)
    expect(sendToJava).not.toHaveBeenCalled()
  })

  it('选择器里的每一项都能匹配到对应类名的元素（防手误）', () => {
    for (const selector of FULLSCREEN_OVERLAY_SELECTOR.split(',')) {
      const base = selector.split(':')[0].slice(1)
      const el = document.createElement('div')
      el.className = base
      expect(el.matches(FULLSCREEN_OVERLAY_SELECTOR), selector).toBe(true)
    }
  })
})
