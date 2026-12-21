/**
 * 行为页签「回复语言」设置回归（与 ZCode 客户端共享 setting.json 顶层 replyLanguage）：
 * - 进入行为页签拉取 getReplyLanguage；快照同步进输入框（空串=跟随对话语言）
 * - 保存发 setReplyLanguage（trim）；清空保存发空串；快照刷新不覆盖编辑中的输入
 * - replyLanguageSaved 应答更新回显并复位保存中转圈
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react'

const sent: { op: string; [k: string]: unknown }[] = []
vi.mock('@/ipc/bridge', () => ({
  sendToJava: (req: { op: string }) => {
    sent.push(req)
  },
  isInJcef: () => false,
}))

import '@/i18n/config'
import i18n from '@/i18n/config'
import { BasicSettingsView } from '@/components/BasicSettingsView'
import { useStore, handleResponse } from '@/store/useStore'

// BasicSettingsView 挂载链（useTheme/appearance）读 localStorage，jsdom 无实现须垫
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: () => null, setItem: () => {}, removeItem: () => {},
    clear: () => {}, get length() { return 0 }, key: () => null,
  },
  configurable: true,
  writable: true,
})

function openBehaviorTab() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
  const target = tabs.find((t) => /行为|Behavior|動作|동작|行為/.test(t.textContent ?? ''))
  fireEvent.click(target!)
}

const replyInput = () =>
  document.querySelector('.basic-settings__reply-language-input') as HTMLInputElement | null

const replySaveButton = () =>
  replyInput()?.parentElement?.querySelector('button') as HTMLButtonElement | null

describe('回复语言设置', () => {
  beforeEach(() => {
    sent.length = 0
    useStore.setState({ replyLanguage: null, replyLanguageSaving: false })
  })
  afterEach(cleanup)

  it('进入行为页签即拉取 getReplyLanguage，快照同步进输入框', async () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    expect(sent.some((m) => m.op === 'getReplyLanguage')).toBe(true)

    useStore.setState({ replyLanguage: '简体中文' })
    await waitFor(() => expect(replyInput()?.value).toBe('简体中文'))
    expect(document.body.textContent).toContain(i18n.t('settings.behavior.replyLanguage.label'))
  })

  it('留空快照显示为空输入框', async () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    useStore.setState({ replyLanguage: '' })
    await waitFor(() => expect(replyInput()?.value).toBe(''))
  })

  it('保存发 setReplyLanguage 且 trim', () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    useStore.setState({ replyLanguage: '简体中文' })
    fireEvent.change(replyInput()!, { target: { value: '  English  ' } })
    fireEvent.click(replySaveButton()!)
    const req = sent.find((m) => m.op === 'setReplyLanguage')
    expect(req).toBeTruthy()
    expect(req!.replyLanguage).toBe('English')
    expect(useStore.getState().replyLanguageSaving).toBe(true)
  })

  it('清空保存发空串（语义=跟随对话语言）', () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    useStore.setState({ replyLanguage: 'English' })
    fireEvent.change(replyInput()!, { target: { value: '   ' } })
    fireEvent.click(replySaveButton()!)
    const req = sent.find((m) => m.op === 'setReplyLanguage')
    expect(req!.replyLanguage).toBe('')
  })

  it('快照刷新不覆盖用户编辑中的输入，未编辑时跟随刷新', async () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    useStore.setState({ replyLanguage: '简体中文' })
    await waitFor(() => expect(replyInput()?.value).toBe('简体中文'))

    // 用户开始编辑（未保存）
    fireEvent.change(replyInput()!, { target: { value: '日本語' } })
    // 后台重新拉取快照（客户端侧改了）
    useStore.setState({ replyLanguage: 'English' })
    await waitFor(() => expect(useStore.getState().replyLanguage).toBe('English'))
    expect(replyInput()?.value).toBe('日本語')
  })

  it('replyLanguageSaved 应答回显生效值并复位保存中状态', () => {
    useStore.setState({ replyLanguage: '简体中文', replyLanguageSaving: true })
    handleResponse(
      { op: 'replyLanguageSaved', replyLanguage: 'English' } as Parameters<typeof handleResponse>[0],
      useStore.setState,
      useStore.getState,
    )
    expect(useStore.getState().replyLanguage).toBe('English')
    expect(useStore.getState().replyLanguageSaving).toBe(false)
  })
})