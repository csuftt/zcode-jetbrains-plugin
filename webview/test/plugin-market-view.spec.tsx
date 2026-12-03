/**
 * 插件管理 UI 冒烟：顶部分段（已装插件/市场）、公开/社区/个人分桶、
 * 中文 listing 优先、安装/启停按钮发出对应 app-server op、UI 插件禁用安装。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'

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

const OFFICIAL = 'zcode-plugins-official'
const CLAUDE = 'claude-plugins-official'

const data: PluginsOverviewData = {
  marketplaces: [
    { id: OFFICIAL, name: OFFICIAL, pluginCount: 3, isOfficial: true },
    { id: CLAUDE, name: CLAUDE, pluginCount: 1, isOfficial: true },
  ],
  availablePlugins: [
    {
      id: `github@${OFFICIAL}`, name: 'github', marketplace: OFFICIAL, description: 'GitHub workflows',
      version: '1.0.0', installed: false, componentTypes: ['skill', 'mcp'],
      listing: { displayName: 'GitHub', category: 'developer-tools', publisherType: 'official' },
    },
    {
      id: `mimosa@${OFFICIAL}`, name: 'mimosa', marketplace: OFFICIAL,
      description: 'Local-first security guardrails',
      version: '1.0.4', installed: true, componentTypes: ['skill'],
      listing: {
        displayName: 'Code Security Protection',
        displayNameI18n: { en: 'Code Security Protection', 'zh-CN': '代码安全防护' },
        descriptionI18n: { en: 'Local-first security guardrails', 'zh-CN': '面向 ZCode 的本地优先代码安全防线' },
        category: 'developer-tools',
        publisherType: 'official',
      },
    },
    {
      id: `excalidraw@${OFFICIAL}`, name: 'excalidraw', marketplace: OFFICIAL, description: 'Diagrams',
      version: '0.2.0', installed: false, componentTypes: ['ui'],
      listing: { displayName: 'Excalidraw', category: 'productivity', publisherType: 'community' },
    },
    {
      id: `browser-use@${OFFICIAL}`, name: 'browser-use', marketplace: OFFICIAL,
      description: 'Built-in browser automation runtime',
      version: '0.5.3', installed: false, componentTypes: ['skill', 'mcp'],
      listing: {
        displayName: 'Browser Use',
        displayNameI18n: { en: 'Browser Use', 'zh-CN': '浏览器操作' },
        descriptionI18n: { en: 'Built-in browser automation runtime', 'zh-CN': '操作 ZCode 内置浏览器，检查网页并验证交互' },
        category: 'productivity',
        publisherType: 'official',
      },
    },
    {
      id: `presentations@${OFFICIAL}`, name: 'presentations', marketplace: OFFICIAL,
      description: 'Create and review presentation documents',
      version: '0.1.0', installed: false, componentTypes: ['ui'],
      listing: {
        displayName: 'Presentations',
        displayNameI18n: { en: 'Presentations', 'zh-CN': '演示文档' },
        descriptionI18n: { en: 'Create and review presentation documents', 'zh-CN': '创建、编辑与审阅演示文档' },
        category: 'productivity',
        publisherType: 'official',
      },
    },
    {
      id: `pdf@${CLAUDE}`, name: 'pdf', marketplace: CLAUDE, description: 'PDF tools',
      version: '0.1.0', installed: false, componentTypes: ['skill'],
      listing: { displayName: 'PDF', category: 'productivity' },
    },
  ],
  installedPlugins: [
    {
      id: `guide@${OFFICIAL}`, name: 'guide', marketplace: OFFICIAL, version: '0.1.0',
      enabled: true, scope: 'user', componentTypes: ['skill'],
      listing: { displayName: 'Guide' },
    },
  ],
  restorableBuiltins: [],
  diagnostics: [],
  capability: { supported: true },
  // plugins/list 投影：非 cache 源 = 内置（browser-use 启用、presentations 停用）
  plugins: [
    {
      id: `browser-use@${OFFICIAL}`, name: 'browser-use', description: 'Built-in browser automation runtime',
      version: '0.5.3', enabled: true, source: 'official', marketplace: OFFICIAL, author: 'Z.ai',
    },
    {
      id: `presentations@${OFFICIAL}`, name: 'presentations', description: 'Create and review presentation documents',
      version: '0.1.0', enabled: false, source: 'official', marketplace: OFFICIAL, author: 'Z.ai',
    },
    {
      id: `guide@${OFFICIAL}`, name: 'guide', description: 'Guide', version: '0.1.0',
      enabled: true, source: 'cache', marketplace: OFFICIAL,
    },
  ],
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

function openMarketTab() {
  fireEvent.click(screen.getByRole('tab', { name: '插件市场' }))
}

describe('插件管理 UI', () => {
  it('顶部两个 tab：默认已装页，切市场页展示公开分组', () => {
    render(<PluginMarketView />)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({ op: 'pluginsOverview', workspacePath: 'G:/ws' }))
    pushOverview()
    expect(screen.getByRole('tab', { name: '已装插件' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '插件市场' })).toBeTruthy()
    expect(screen.getByText('Guide')).toBeTruthy()

    openMarketTab()
    expect(screen.getByText('GitHub')).toBeTruthy()
    expect(screen.getByText('开发者工具')).toBeTruthy()
  })

  it('市场条目优先展示 listing 中文名与中文描述', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    expect(screen.getByText('代码安全防护')).toBeTruthy()
    expect(screen.getByText('面向 ZCode 的本地优先代码安全防线')).toBeTruthy()
  })

  it('公开/社区/个人分桶：社区只含 publisherType=community，个人按市场分组', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    // 公开：official 标记的 GitHub、mimosa；community 的 Excalidraw 不出现
    expect(screen.getByText('GitHub')).toBeTruthy()
    expect(screen.queryByText('Excalidraw')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '社区' }))
    expect(screen.getByText('Excalidraw')).toBeTruthy()
    expect(screen.queryByText('GitHub')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '个人' }))
    expect(screen.getByText('Claude Code 插件')).toBeTruthy()
    expect(screen.getByText('PDF')).toBeTruthy()
  })

  it('市场不隐藏已装插件：只标已安装，不提供启停/卸载', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    const card = screen.getByText('代码安全防护').closest('.plugin-card') as HTMLElement
    expect(card.textContent).toContain('已安装')
    const buttons = Array.from(card.querySelectorAll('button')).map((b) => b.textContent ?? '')
    expect(buttons.some((t) => /安装|停用|卸载|启用/.test(t))).toBe(false)
  })

  it('已装页展示内置插件并可启停（发 pluginsSetEnabled，scope=user）', () => {
    render(<PluginMarketView />)
    pushOverview()
    const browserCard = screen.getByText('浏览器操作').closest('.plugin-card') as HTMLElement
    expect(browserCard.textContent).toContain('内置')
    expect(browserCard.textContent).toContain('已启用')
    fireEvent.click(within(browserCard).getByRole('button', { name: /停用/ }))
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsSetEnabled',
      pluginId: `browser-use@${OFFICIAL}`,
      enabled: false,
      scope: 'user',
    }))
    // 停用中的内置项显示启用入口，且没有卸载按钮
    const presCard = screen.getByText('演示文档').closest('.plugin-card') as HTMLElement
    expect(within(presCard).getByRole('button', { name: /启用/ })).toBeTruthy()
    expect(within(presCard).queryByRole('button', { name: /卸载/ })).toBeNull()
  })

  it('市场里的内置插件只标内置，不给安装按钮', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    const card = screen.getByText('演示文档').closest('.plugin-card') as HTMLElement
    expect(card.textContent).toContain('内置')
    const buttons = Array.from(card.querySelectorAll('button')).map((b) => b.textContent ?? '')
    expect(buttons.some((t) => /安装/.test(t))).toBe(false)
  })

  it('安装可安装插件发出 pluginsInstall；UI-only 插件禁用安装', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    const github = screen.getByText('GitHub').closest('.plugin-card') as HTMLElement
    const githubBtn = Array.from(github.querySelectorAll('button')).find((b) => /安装|Install/.test(b.textContent ?? ''))! as HTMLButtonElement
    expect(githubBtn.disabled).toBe(false)
    fireEvent.click(githubBtn)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsInstall',
      pluginName: 'github',
      marketplace: OFFICIAL,
      scope: 'user',
    }))

    // 社区分段的 UI-only 插件：安装按钮禁用
    fireEvent.click(screen.getByRole('tab', { name: '社区' }))
    const excal = screen.getByText('Excalidraw').closest('.plugin-card') as HTMLElement
    const excalBtn = Array.from(excal.querySelectorAll('button')).find((b) => /安装/.test(b.textContent ?? '')) as HTMLButtonElement
    expect(excalBtn.disabled).toBe(true)
  })

  it('安装在途可取消：点取消发 pluginsCancelOperation，操作回执后收起取消按钮', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    const github = screen.getByText('GitHub').closest('.plugin-card') as HTMLElement
    const githubBtn = Array.from(github.querySelectorAll('button')).find((b) => /安装|Install/.test(b.textContent ?? ''))! as HTMLButtonElement
    fireEvent.click(githubBtn)
    // 在途 install → 工具栏出现「取消」
    const cancelBtn = screen.getByRole('button', { name: '取消' })
    fireEvent.click(cancelBtn)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({ op: 'pluginsCancelOperation' }))
    // 取消中…（防重复点）
    expect(screen.getByRole('button', { name: '取消中…' })).toBeTruthy()
    // 取消受理回执：不报错
    act(() => bridge.cb!({ op: 'pluginsOperationCancelled', cancelled: true }))
    // 随后安装失败回执到达：清 busy，取消按钮收起
    act(() => bridge.cb!({ op: 'pluginsOperation', action: 'install', ok: false, error: 'aborted' }))
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消中…' })).toBeNull()
  })

  it('无在途操作时取消回执 cancelled=false 提示', () => {
    render(<PluginMarketView />)
    pushOverview()
    act(() => bridge.cb!({ op: 'pluginsOperationCancelled', cancelled: false }))
    expect(screen.getByText(/该操作已完成或无法取消/)).toBeTruthy()
  })

  it('已安装插件可启停（发 pluginsSetEnabled）', () => {
    render(<PluginMarketView />)
    pushOverview()
    const guideCard = screen.getByText('Guide').closest('.plugin-card') as HTMLElement
    fireEvent.click(within(guideCard).getByRole('button', { name: /停用|Disable/ }))
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsSetEnabled',
      pluginId: `guide@${OFFICIAL}`,
      enabled: false,
      scope: 'user',
    }))
  })

  it('已装插件卸载收进「…」菜单（对齐桌面端）：点开才显示，确认后发 pluginsUninstall', () => {
    render(<PluginMarketView />)
    pushOverview()
    const guideCard = screen.getByText('Guide').closest('.plugin-card') as HTMLElement
    // 收起态：卡片内无卸载按钮，只有「…」入口
    expect(within(guideCard).queryByRole('button', { name: /卸载/ })).toBeNull()
    fireEvent.click(within(guideCard).getByRole('button', { name: '更多操作' }))
    // 菜单（portal 到 body）：出现卸载项
    const menu = document.body.querySelector('.plugin-card__menu') as HTMLElement
    expect(menu).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /卸载/ }))
    // 选中即收菜单 → 二次确认框
    expect(document.body.querySelector('.plugin-card__menu')).toBeNull()
    fireEvent.click(document.querySelector('.modal-btn-primary') as HTMLButtonElement)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsUninstall',
      pluginId: `guide@${OFFICIAL}`,
    }))
  })

  it('点已装卡片进详情：发 pluginsDescribe、渲染组件分区与信息区，无操作按钮；上一步返回', () => {
    render(<PluginMarketView />)
    pushOverview()
    const guideCard = screen.getByText('Guide').closest('.plugin-card') as HTMLElement
    fireEvent.click(guideCard)
    expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      op: 'pluginsDescribe',
      pluginName: 'guide',
      marketplace: OFFICIAL,
      workspacePath: 'G:/ws',
    }))
    // 详情页：加载态
    expect(screen.getByRole('button', { name: /上一步/ })).toBeTruthy()
    act(() => bridge.cb!({
      op: 'pluginsDescribe',
      pluginName: 'guide',
      ok: true,
      result: {
        components: [
          { kind: 'mcp', items: [{ name: 'guide_mcp' }] },
          { kind: 'skill', items: [{ name: 'zcode-guide', description: 'ZCode 使用指南' }] },
          { kind: 'command', items: [{ name: 'diagnose', description: '诊断环境' }] },
        ],
        metadata: { author: 'Z.ai', version: '0.1.0' },
      },
    }))
    expect(screen.getByText('MCP 服务器')).toBeTruthy()
    expect(screen.getByText('技能')).toBeTruthy()
    expect(screen.getByText('命令')).toBeTruthy()
    expect(screen.getByText('guide_mcp')).toBeTruthy()
    expect(screen.getByText('ZCode 使用指南')).toBeTruthy()
    expect(screen.getByText('信息')).toBeTruthy()
    expect(screen.getByText('开发者')).toBeTruthy()
    // 详情页无安装/启停/卸载等操作按钮
    const buttons = Array.from(document.querySelectorAll('.plugin-detail button')).map((b) => b.textContent ?? '')
    expect(buttons.some((t) => /安装|停用|启用|卸载|更新/.test(t))).toBe(false)
    // 上一步回列表（搜索框恢复）
    fireEvent.click(screen.getByRole('button', { name: /上一步/ }))
    expect(document.querySelector('.settings-search')).toBeTruthy()
    expect(screen.getByText('Guide')).toBeTruthy()
  })

  it('卡片内按钮点击不进详情（启停仍生效）', () => {
    render(<PluginMarketView />)
    pushOverview()
    const guideCard = screen.getByText('Guide').closest('.plugin-card') as HTMLElement
    fireEvent.click(within(guideCard).getByRole('button', { name: /停用/ }))
    expect(screen.queryByRole('button', { name: /上一步/ })).toBeNull()
    expect(bridge.send).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'pluginsDescribe' }))
  })

  it('市场未安装插件同样可看详情（组件为空时只展示信息区）', () => {
    render(<PluginMarketView />)
    pushOverview()
    openMarketTab()
    const card = screen.getByText('GitHub').closest('.plugin-card') as HTMLElement
    fireEvent.click(card)
    act(() => bridge.cb!({
      op: 'pluginsDescribe',
      pluginName: 'github',
      ok: true,
      result: { components: [], metadata: { author: 'Z.ai' } },
    }))
    expect(screen.getByText('信息')).toBeTruthy()
    expect(screen.queryByText('MCP 服务器')).toBeNull()
  })

  it('老 CLI unsupported 时详情降级：不报错、只展示信息区', () => {
    render(<PluginMarketView />)
    pushOverview()
    fireEvent.click(screen.getByText('Guide').closest('.plugin-card') as HTMLElement)
    act(() => bridge.cb!({ op: 'pluginsDescribe', pluginName: 'guide', ok: false, unsupported: true }))
    expect(screen.getByText('信息')).toBeTruthy()
    expect(document.querySelector('.plugin-detail__hint.is-error')).toBeNull()
  })

  it('老 CLI supported=false 且无 data（缺工作区等）时已装页也不白屏', () => {
    render(<PluginMarketView />)
    act(() => bridge.cb!({ op: 'pluginsOverview', supported: false, error: '缺少工作区路径' }))
    expect(screen.getByText('当前 CLI 不支持插件市场')).toBeTruthy()
  })

  it('老 CLI supported=false 时已装页仍展示回退列表，市场页提示不支持', () => {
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
    openMarketTab()
    expect(screen.getByText('当前 CLI 不支持插件市场')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /安装|Install/ })).toBeNull()
  })
})