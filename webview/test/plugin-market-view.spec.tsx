/**
 * 插件市场 UI 冒烟：overview 到达后渲染已安装/市场两组；
 * 安装/启停按钮发出对应 app-server op；UI 插件（仅 ui 组件）禁用安装。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

const bridge = vi.hoisted(() => ({
  cb: null as null | ((msg: unknown) => void),
  send: vi.fn(),
}))

vi.mock('@/ipc/bridge', () => ({
  onMessage: (cb: (msg: unknown) => void) => {
    bridge.cb = cb
    return () => { bridge.cb = null }
  },
  sendToJava: bridge.send,
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { PluginMarketView } from '@/components/PluginMarketView'
import type { PluginsOverviewData } from '@/types/messages'

const data: PluginsOverviewData = {
  marketplaces: [{ id: 'official', name: 'Official', pluginCount: 2, isOfficial: true }],
  availablePlugins: [
    {
      id: 'github@official', name: 'github', marketplace: 'official', description: 'GitHub workflows',
      version: '1.0.0', installed: false, componentTypes: ['skill', 'mcp'],
      listing: { displayName: 'GitHub', category: 'developer-tools' },
    },
    {
      id: 'excalidraw@official', name: 'excalidraw', marketplace: 'official', description: 'Diagrams',
      version: '0.2.0', installed: false, componentTypes: ['ui'],
      listing: { displayName: 'Excalidraw', category: 'productivity' },
    },
  ],
  installedPlugins: [
    {
      id: 'guide@official', name: 'guide', marketplace: 'official', version: '0.1.0',
      enabled: true, scope: 'user', componentTypes: ['skill'],
      listing: { displayName: 'Guide' },
    },
  ],
  restorableBuiltins: [],
  diagnostics: [],
  capability: { supported: true },
}

beforeEach(() => {
  bridge.send.mockClear()
  bridge.cb = null
  useStore.setState({
    currentWorkspacePath: 'G:/ws',
    projectPath: 'G:/ws',
    connectionStatus: 'connected',
  })
})
afterEach(cleanup)

function pushOverview(payload: PluginsOverviewData = data) {
  act(() => bridge.cb!({ op: 'pluginsOverview', supported: true, data: payload }))
}

describe('插件市场 UI', () => {
  it('overview 到达后渲染已安装与市场分组', () => {
    render(<PluginMarketView />)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({ op: 'pluginsOverview', workspacePath: 'G:/ws' }))
    pushOverview()
    expect(screen.getByText('已安装')).toBeTruthy()
    expect(screen.getByText('插件市场')).toBeTruthy()
    expect(screen.getByText('Guide')).toBeTruthy()
    expect(screen.getByText('GitHub')).toBeTruthy()
  })

  it('安装可安装插件发出 pluginsInstall；UI-only 插件禁用安装', () => {
    render(<PluginMarketView />)
    pushOverview()
    const installButtons = screen.getAllByRole('button', { name: /安装|Install/ })
    // GitHub 可安装；Excalidraw 为 UI-only（禁用）
    const githubBtn = installButtons.find((b) => !(b as HTMLButtonElement).disabled && b.textContent?.includes('安装'))!
    fireEvent.click(githubBtn)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsInstall',
      pluginName: 'github',
      marketplace: 'official',
      scope: 'user',
    }))
    // Excalidraw 卡片上的安装按钮禁用
    const excal = screen.getByText('Excalidraw').closest('.plugin-card') as HTMLElement
    const excalBtn = Array.from(excal.querySelectorAll('button')).find((b) => /安装/.test(b.textContent ?? '')) as HTMLButtonElement
    expect(excalBtn.disabled).toBe(true)
  })

  it('已安装插件可启停（发 pluginsSetEnabled）', () => {
    render(<PluginMarketView />)
    pushOverview()
    fireEvent.click(screen.getByRole('button', { name: /停用|Disable/ }))
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsSetEnabled',
      pluginId: 'guide@official',
      enabled: false,
      scope: 'user',
    }))
  })

  it('老 CLI supported=false 时仍展示回退的已安装列表（不提供安装）', () => {
    render(<PluginMarketView />)
    act(() => bridge.cb!({
      op: 'pluginsOverview',
      supported: false,
      error: '当前 ZCode CLI 版本不支持插件市场，已回退到已安装列表',
      data: {
        ...data,
        marketplaces: [],
        availablePlugins: [],
        installedPlugins: data.installedPlugins,
        restorableBuiltins: [],
      },
    }))
    expect(screen.getByText('Guide')).toBeTruthy()
    expect(screen.getByText('当前 CLI 不支持插件市场')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /安装|Install/ })).toBeNull()
  })
})