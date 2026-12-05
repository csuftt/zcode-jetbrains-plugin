// @vitest-environment jsdom
/**
 * 设置页左栏的知识库条目，以及「打开知识库设置」的跳转意图：
 * - 图标用工具窗那本书（内联 SVG，与聊天里的知识库工具卡同一个），不再是 codicon-book
 * - pendingSettingsSection='kb'（工具条「同步知识库」没配远端时被带过来）：切到知识库分区，
 *   焦点落到远端地址输入框，意图消费后清掉
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { SettingsView } from '@/components/SettingsView'
import { useStore } from '@/store/useStore'

/** jsdom 的 localStorage 是无方法死对象（见项目记忆）：注入 Map 桩，否则默认页签一渲染就炸 */
function installStorageStub() {
  const map = new Map<string, string>()
  const stub = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: stub })
}
installStorageStub()

describe('设置页左栏与知识库跳转', () => {
  afterEach(() => {
    cleanup()
    useStore.setState({ pendingSettingsSection: null })
  })

  it('知识库条目的图标是工具窗那本书，不再是 codicon-book', () => {
    const { container } = render(<SettingsView onBack={() => {}} />)
    const icon = container.querySelector('.settings-view__nav-item svg.settings-view__nav-kb')
    expect(icon).not.toBeNull()
    const kbItem = icon!.closest('.settings-view__nav-item')!
    expect(kbItem.querySelector('.codicon-book')).toBeNull()
    expect(container.querySelectorAll('.settings-view__nav-item')).toHaveLength(14)
  })

  it('左栏文字标签常显（不再只靠 hover），插件/MCP/技能/钩子按指定顺序连排', () => {
    const { container } = render(<SettingsView onBack={() => {}} />)
    const labels = [...container.querySelectorAll('.settings-view__nav-label')].map((n) => n.textContent ?? '')
    expect(labels).toHaveLength(14)
    expect(labels.every((l) => l.length > 0)).toBe(true)
    const idx = (k: string) => labels.indexOf(k)
    expect(idx('插件')).toBeGreaterThan(-1)
    expect(idx('插件')).toBeLessThan(idx('MCP'))
    expect(idx('MCP')).toBeLessThan(idx('技能'))
    expect(idx('技能')).toBeLessThan(idx('钩子'))
    // 12-02 顺序调整：进程紧随钩子后、知识库提到子代理前
    expect(labels[idx('钩子') + 1]).toBe('进程')
    expect(labels[idx('子代理') - 1]).toBe('知识库')
    // 12-03 浏览器+电脑控制合并为「智能操作」，宠物独立一级页签在其后
    expect(labels[idx('智能操作') + 1]).toBe('像素宠物')
    expect(labels[idx('像素宠物') + 1]).toBe('其他')
  })

  it('智能操作为合并页签并套紧凑样式（保持既有栏宽）', () => {
    const { container } = render(<SettingsView onBack={() => {}} />)
    const merged = [...container.querySelectorAll('.settings-view__nav-label')]
      .find((n) => n.textContent === '智能操作')
    expect(merged).toBeTruthy()
    expect(merged!.closest('.settings-view__nav-item')!.className).toContain('is-compact')
  })

  it('智能操作：浏览器/电脑控制收成子页签，默认浏览器、可切电脑控制', () => {
    const { container } = render(<SettingsView onBack={() => {}} />)
    const nav = [...container.querySelectorAll('.settings-view__nav-item')]
      .find((n) => n.textContent === '智能操作')
    fireEvent.click(nav!)
    const tabs = [...container.querySelectorAll('.settings-merged .basic-settings__tab')]
    expect(tabs.map((n) => n.textContent)).toEqual(['浏览器', '电脑控制'])
    expect(container.querySelector('.browser-settings')).not.toBeNull()
    fireEvent.click(tabs[1])
    expect(container.querySelector('.computer-settings')).not.toBeNull()
  })

  it('跳转意图 kb：切到知识库分区、焦点落在远端地址输入框、意图被消费', () => {
    useStore.setState({ pendingSettingsSection: 'kb' })
    const { container } = render(<SettingsView onBack={() => {}} />)
    expect(container.querySelector('.kb-settings')).not.toBeNull()
    const input = container.querySelector('.kb-settings .basic-settings__path-input') as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(useStore.getState().pendingSettingsSection).toBeNull()
  })

  it('没有跳转意图时进设置页不抢焦点', () => {
    useStore.setState({ pendingSettingsSection: null })
    render(<SettingsView onBack={() => {}} />)
    expect(document.activeElement).not.toBe(document.querySelector('.basic-settings__path-input'))
  })
})
