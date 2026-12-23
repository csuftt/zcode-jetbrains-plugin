/**
 * textToInput 冷启动草稿保护回归（JCEF 内草稿尚未水合）：
 * 推送正文须先暂存，等 KV 水合/草稿恢复完成后再追加，保证旧草稿不被跳过/丢失，
 * 且追加顺序为「已有草稿 → 推送正文」。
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
  isInJcef: () => true,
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
import { KV_HYDRATED_EVENT } from '@/utils/persist'
import { persistComposerDraft } from '@/utils/composerDraft'

// jsdom 的 localStorage mock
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
  // jsdom 不实现 execCommand：焦点在编辑器上时追加纯文本
  document.execCommand = ((cmd: string, _ui: unknown, value = '') => {
    if (cmd === 'insertText') {
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || el.getAttribute('contenteditable') !== null)) {
        el.textContent = (el.textContent ?? '') + value
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        return true
      }
    }
    return false
  }) as typeof document.execCommand
  useStore.getState().init()
  useStore.setState({
    currentSessionId: 'sess_draft',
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

describe('textToInput 冷启动草稿保护', () => {
  it('草稿水合前推送先暂存，水合后恢复旧草稿再追加正文', () => {
    const { container } = render(
      <InputBox
        onSend={() => {}}
        currentModel={{ modelId: 'GLM-5.2', providerId: 'p1' }}
        onModelSelect={() => {}}
      />,
    )
    const editor = container.querySelector('.input-editable') as HTMLElement
    expect(editor).not.toBeNull()

    // 冷启动：权威草稿尚未水合，此时推送 textToInput 不得抢先占用编辑器
    act(() => {
      for (const h of [...state.handlers]) h({ op: 'textToInput', text: '页面元素引用' })
    })
    expect(editor.textContent).toBe('')

    // 模拟 kv 水合：权威草稿写回 localStorage 并派发水合事件
    persistComposerDraft('sess_draft', {
      html: '已有草稿',
      fileRefs: [],
      skillRefs: [],
      pasteTexts: [],
    })
    act(() => {
      window.dispatchEvent(new Event(KV_HYDRATED_EVENT))
    })

    expect(editor.textContent).toContain('已有草稿')
    expect(editor.textContent).toContain('页面元素引用')
    expect(editor.textContent!.indexOf('已有草稿')).toBeLessThan(editor.textContent!.indexOf('页面元素引用'))
  })
})