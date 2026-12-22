/**
 * 基础设置→行为「HTML 渲染预览」开关回归：
 * - 进入行为页签拉取 getHtmlPreviewEnabled 快照（含原 HTML Render 活跃态）
 * - 开关切换发 setHtmlPreviewEnabled，应答 htmlPreviewEnabledChanged 复位 busy
 * - 开关开启且原 HTML Render 活跃时显示重复入口提示；任一条件不满足时不显示
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup, act } from '@testing-library/react'

const sent: { op: string; [k: string]: unknown }[] = []
vi.mock('@/ipc/bridge', () => ({
  sendToJava: (req: { op: string }) => {
    sent.push(req)
  },
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import i18n from '@/i18n/config'
import { BasicSettingsView } from '@/components/BasicSettingsView'
import { useStore, handleResponse } from '@/store/useStore'

// BasicSettingsView 挂载链（useTheme/appearance）读 localStorage，jsdom 无实现须垫
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
    get length() {
      return 0
    },
    key: () => null,
  },
  configurable: true,
  writable: true,
})

function openBehaviorTab() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
  const target = tabs.find((t) => /行为|Behavior|動作|동작|行為/.test(t.textContent ?? ''))
  fireEvent.click(target!)
}

function htmlPreviewToggleButton(): HTMLButtonElement {
  const title = i18n.t('settings.behavior.htmlPreview.title')
  const cards = Array.from(document.querySelectorAll('.setting-toggle'))
  const card = cards.find((c) => (c.textContent ?? '').includes(title))
  return card!.querySelector('.setting-toggle__switch') as HTMLButtonElement
}

describe('HTML 渲染预览设置开关', () => {
  beforeEach(() => {
    sent.length = 0
    useStore.setState({
      htmlPreviewEnabled: null,
      htmlPreviewToggling: false,
      htmlPreviewOriginalActive: false,
      replyLanguage: null,
      replyLanguageSaving: false,
    })
  })
  afterEach(cleanup)

  it('进入行为页签拉取 getHtmlPreviewEnabled，开关切换发 setHtmlPreviewEnabled 并复位 busy', () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    expect(sent.some((m) => m.op === 'getHtmlPreviewEnabled')).toBe(true)

    act(() => {
      handleResponse(
        { op: 'htmlPreviewEnabled', enabled: false, originalHtmlRenderActive: true } as never,
        useStore.setState as never,
        useStore.getState,
      )
    })
    expect(useStore.getState().htmlPreviewEnabled).toBe(false)
    expect(useStore.getState().htmlPreviewOriginalActive).toBe(true)

    fireEvent.click(htmlPreviewToggleButton())
    const req = sent.filter((m) => m.op === 'setHtmlPreviewEnabled').pop()
    expect(req?.enabled).toBe(true)
    expect(useStore.getState().htmlPreviewToggling).toBe(true)

    act(() => {
      handleResponse(
        { op: 'htmlPreviewEnabledChanged', enabled: true, originalHtmlRenderActive: true } as never,
        useStore.setState as never,
        useStore.getState,
      )
    })
    expect(useStore.getState().htmlPreviewEnabled).toBe(true)
    expect(useStore.getState().htmlPreviewToggling).toBe(false)
  })

  it('开启且原插件活跃显示重复入口提示；关闭或原插件不活跃不显示', () => {
    render(<BasicSettingsView />)
    openBehaviorTab()
    const hint = i18n.t('settings.behavior.htmlPreview.duplicateHint')

    // 未开启：即使原插件活跃也不提示
    act(() => {
      handleResponse(
        { op: 'htmlPreviewEnabled', enabled: false, originalHtmlRenderActive: true } as never,
        useStore.setState as never,
        useStore.getState,
      )
    })
    expect(document.body.textContent).not.toContain(hint)

    // 开启 + 原插件活跃：显示提示
    act(() => {
      handleResponse(
        { op: 'htmlPreviewEnabledChanged', enabled: true, originalHtmlRenderActive: true } as never,
        useStore.setState as never,
        useStore.getState,
      )
    })
    expect(document.body.textContent).toContain(hint)

    // 开启 + 原插件不活跃：不提示
    act(() => {
      handleResponse(
        { op: 'htmlPreviewEnabledChanged', enabled: true, originalHtmlRenderActive: false } as never,
        useStore.setState as never,
        useStore.getState,
      )
    })
    expect(document.body.textContent).not.toContain(hint)
  })
})