// @vitest-environment jsdom
/**
 * 设置页记住上一次选中的页签（用户 12-04：切回主界面再进设置页总是落回基础页）：
 * - 返回再进恢复上次页签；认不出的值（新版删掉的页签）回基础页
 * - 跳转意图（如右键菜单「宠物设置」）优先于记住的页签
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

/** jsdom 的 localStorage 是无方法死对象（见项目记忆）：注入 Map 桩 */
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

const KEY = 'zcode.settings.lastTab'
const activeLabel = (container: HTMLElement) =>
  container.querySelector('.settings-view__nav-item.active .settings-view__nav-label')?.textContent ?? ''

const clickNav = (container: HTMLElement, label: string) => {
  const nav = [...container.querySelectorAll('.settings-view__nav-item')].find((n) => n.textContent?.trim() === label)
  fireEvent.click(nav!)
}

describe('设置页记住上一次的页签', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    useStore.setState({ pendingSettingsSection: null })
  })

  it('返回主界面再进设置页，恢复上一次选中的页签', () => {
    const first = render(<SettingsView onBack={() => {}} />)
    expect(activeLabel(first.container)).toBe('基础')
    clickNav(first.container, '记忆')
    expect(activeLabel(first.container)).toBe('记忆')
    expect(localStorage.getItem(KEY)).toBe('memory')
    first.unmount()

    const second = render(<SettingsView onBack={() => {}} />)
    expect(activeLabel(second.container)).toBe('记忆')
  })

  it('记住的页签认不出（如新版删掉了）就回基础页', () => {
    localStorage.setItem(KEY, 'removed-in-new-version')
    const { container } = render(<SettingsView onBack={() => {}} />)
    expect(activeLabel(container)).toBe('基础')
  })

  it('跳转意图优先于记住的页签', () => {
    localStorage.setItem(KEY, 'memory')
    useStore.setState({ pendingSettingsSection: 'models' })
    const { container } = render(<SettingsView onBack={() => {}} />)
    expect(activeLabel(container)).toBe('模型')
    expect(localStorage.getItem(KEY)).toBe('models')
  })
})
