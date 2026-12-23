/**
 * textToInput 隐藏视图暂存回归：
 * 用户停在设置/历史页（聊天输入框 display:none）时推送正文不得丢失，
 * 先暂存并请求切回聊天视图，视图可见后（zcode:chat-view-shown）再追加到草稿末尾。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const state = vi.hoisted(() => ({
  handlers: [] as Array<(msg: Record<string, unknown>) => void>,
  sent: [] as Array<Record<string, unknown>>,
}))
vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (h: (msg: Record<string, unknown>) => void) => {
    state.handlers.push(h)
    return () => {}
  },
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => {
    state.sent.push(req)
  },
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { InputBox } from '@/components/InputBox'

const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
    key: (i: number) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size },
    clear: () => storage.clear(),
  },
})

beforeEach(() => {
  state.handlers.length = 0
  state.sent.length = 0
  storage.clear()
  if (!('innerText' in HTMLDivElement.prototype)) {
    Object.defineProperty(HTMLDivElement.prototype, 'innerText', {
      configurable: true,
      get(this: HTMLDivElement) { return this.textContent ?? '' },
      set(this: HTMLDivElement, v: string) { this.textContent = v },
    })
  }
  document.execCommand = ((cmd: string, _ui: unknown, value = '') => {
    if (cmd === 'insertText') {
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || el.getAttribute('contenteditable') !== null)) {
        el.textContent = (el.textContent ?? '') + value
        return true
      }
    }
    return false
  }) as typeof document.execCommand
  useStore.getState().init()
  useStore.setState({
    currentSessionId: 'sess_cur',
    currentModel: { modelId: 'GLM-5.2', providerId: 'builtin:bigmodel-coding-plan' },
    currentWorkspacePath: 'G:\\mock',
    streaming: false,
    messages: [],
    goal: null,
    selectedAgent: null,
    queuedMessages: [],
    sessions: [],
  })
})
afterEach(cleanup)

describe('textToInput 隐藏视图暂存', () => {
  it('输入框隐藏时暂存并请求回聊天视图，可见后追加到草稿末尾', () => {
    const { container } = render(
      <div style={{ display: 'none' }}>
        <InputBox
          onSend={() => {}}
          currentModel={{ modelId: 'GLM-5.2', providerId: 'p1' }}
          onModelSelect={() => {}}
        />
      </div>,
    )
    const wrapper = container.firstElementChild as HTMLElement
    const editor = container.querySelector('.input-editable') as HTMLElement
    editor.textContent = '用户草稿'
    expect(editor).not.toBeNull()

    // 模拟 App 收到「回聊天视图」事件后切可见并通知输入框
    let openChatCount = 0
    const onOpenChat = () => {
      openChatCount++
      wrapper.style.display = 'flex'
      window.dispatchEvent(new Event('zcode:chat-view-shown'))
    }
    window.addEventListener('zcode:open-chat-view', onOpenChat)

    act(() => {
      for (const h of [...state.handlers]) h({ op: 'textToInput', text: '追加正文' })
    })
    window.removeEventListener('zcode:open-chat-view', onOpenChat)

    expect(openChatCount).toBeGreaterThan(0)
    expect(editor.textContent).toContain('用户草稿')
    expect(editor.textContent).toContain('追加正文')
    expect(editor.textContent!.indexOf('用户草稿')).toBeLessThan(editor.textContent!.indexOf('追加正文'))
  })
})