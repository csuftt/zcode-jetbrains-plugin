/**
 * 浏览器设置页（BrowserSettingsView）交互回归：
 * - 进入页面拉 browserConfig 快照；快照未到时占位
 * - 浏览器控制开关走官方 plugins/setEnabled（与 ZCode 客户端共用配置）
 * - 清除全部 → ConfirmDialog 二次确认后才发 clearBrowserData(all)
 * - 「查看」概览弹窗按站点分组展示
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'

const sent: { op: string; [k: string]: unknown }[] = []
vi.mock('@/ipc/bridge', () => ({
  sendToJava: (req: { op: string }) => {
    sent.push(req)
  },
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { BrowserSettingsView } from '@/components/BrowserSettingsView'
import { useStore, handleResponse } from '@/store/useStore'

function setConfig(cfg: Record<string, unknown> | null) {
  useStore.setState({ browserConfig: cfg as never, browserBusy: null, browserError: null, browserCleared: null })
}

describe('浏览器设置页', () => {
  beforeEach(() => {
    sent.length = 0
    useStore.setState({
      currentWorkspacePath: 'G:/mock',
      currentSessionId: 'sess_test',
      activeWorkspacePath: '',
      projectPath: '',
      worktreeStandby: null,
      browserExtensionState: { running: false, directory: 'C:/mock/browser-extension', connections: [] },
      extensionTabsByBrowser: {},
      extensionClaims: {},
      extensionPendingTab: null,
      extensionPendingContext: null,
      browserSessionStatus: null,
      browserError: null,
    })
    setConfig(null)
  })
  afterEach(cleanup)

  it('进入页面拉取 browserConfig 快照', () => {
    render(<BrowserSettingsView />)
    expect(sent.some((m) => m.op === 'browserConfig')).toBe(true)
  })

  it('扩展桥状态入口不再显示准备扩展目录按钮，保留打开目录与对应浏览器扩展页动作', () => {
    render(<BrowserSettingsView />)
    expect(sent.some((m) => m.op === 'browserExtensionStatus')).toBe(true)
    expect(screen.queryByRole('button', { name: /准备扩展目录|Unpack extension folder/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /打开扩展目录|Open extension folder/i }))
    expect(sent.some((m) => m.op === 'browserExtensionOpenDirectory')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /打开 Chrome 扩展页|Open Chrome extensions/i }))
    expect(sent.some((m) => m.op === 'browserExtensionOpenPage' && m.browserName === 'Google Chrome')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /打开 Edge 扩展页|Open Edge extensions/i }))
    expect(sent.some((m) => m.op === 'browserExtensionOpenPage' && m.browserName === 'Microsoft Edge')).toBe(true)
  })

  it('扩展状态回包后自动拉取已连接浏览器的标签页', () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: 'C:/mock/browser-extension', connections: [] },
    })
    render(<BrowserSettingsView />)
    sent.length = 0
    handleResponse({
      op: 'browserExtensionStatus',
      running: true,
      port: 47821,
      directory: 'C:/mock/browser-extension',
      connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', extensionVersion: '0.1.4', generation: 1 }],
    } as never, useStore.setState as never, useStore.getState)
    expect(sent.some((m) => m.op === 'browserExtensionRefreshTabs' && m.browserId === 'extension:instance-12345678')).toBe(true)
  })

  it('扩展已连接后列出用户标签并支持显式认领和交还', async () => {
    useStore.setState({
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionTabsByBrowser: { 'extension:instance-12345678': [{ id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' }] },
    })
    render(<BrowserSettingsView />)
    fireEvent.click(screen.getByRole('button', { name: /交给 AI 控制|Let AI control/i }))
    expect(sent.some((m) => m.op === 'browserExtensionClaimTab' && m.tabId === 'chrome-tab:42')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /刷新标签页|Refresh tabs/i }))
    expect(sent.some((m) => m.op === 'browserExtensionRefreshTabs')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /打开 Chrome 扩展页|Open Chrome extensions/i }))
    expect(sent.some((m) => m.op === 'browserExtensionOpenPage')).toBe(true)
  })

  it('待命态认领的标签在懒创建会话后带新 sessionId 重发认领以自愈绑定', () => {
    useStore.setState({
      currentSessionId: null,
      extensionClaims: { 'extension:instance-12345678': 'chrome-tab:42' },
      browserSessionStatus: null,
      projectPath: 'G:/mock',
      activeWorkspacePath: 'G:/mock',
    })
    handleResponse(
      { op: 'createSession', sessionId: 'sess_lazy', workspacePath: 'G:/mock' } as never,
      useStore.setState as never,
      useStore.getState,
    )
    expect(useStore.getState().currentSessionId).toBe('sess_lazy')
    const reClaim = sent.filter((m) => m.op === 'browserExtensionClaimTab').pop()
    expect(reClaim?.sessionId).toBe('sess_lazy')
    expect(reClaim?.tabId).toBe('chrome-tab:42')
    expect(reClaim?.workspaceKey).toBe('G:/mock')
  })

  it('浏览器控制可启停：开关发官方 plugins/setEnabled', () => {
    setConfig({ browserControlEnabled: true, pluginInstalled: true })
    render(<BrowserSettingsView />)
    const sw = document.querySelector('.setting-toggle__switch') as HTMLButtonElement
    expect(sw).toBeTruthy()
    expect(sw.classList.contains('on')).toBe(true)
    expect(document.body.textContent).toContain('ZCode 客户端')

    fireEvent.click(sw)
    const req = sent.find((m) => m.op === 'pluginsSetEnabled')
    expect(req).toBeTruthy()
    expect(req!.pluginId).toBe('browser-use@zcode-plugins-official')
    expect(req!.enabled).toBe(false)
    expect(req!.scope).toBe('user')
    expect(req!.workspacePath).toBe('G:/mock')

    // 未安装：开关禁用并给出安装提示
    cleanup()
    setConfig({ browserControlEnabled: false, pluginInstalled: false })
    render(<BrowserSettingsView />)
    const sw2 = document.querySelector('.setting-toggle__switch') as HTMLButtonElement
    expect(sw2).toBeTruthy()
    expect(sw2.disabled).toBe(true)
    expect(document.body.textContent).toContain('Browser Use 插件未安装')
  })

  it('清除全部需二次确认，取消不发 op', () => {
    setConfig({ browserControlEnabled: false, pluginInstalled: true })
    render(<BrowserSettingsView />)
    const btns = screen.getAllByRole('button')
    const clearAllBtn = btns.find((b) => b.className.includes('action-btn--danger')) as HTMLButtonElement
    fireEvent.click(clearAllBtn)
    // ConfirmDialog 出现，取消
    expect(document.querySelector('.modal-overlay')).toBeTruthy()
    fireEvent.click(document.querySelector('.modal-overlay')!)
    expect(sent.some((m) => m.op === 'clearBrowserData')).toBe(false)
  })

  it('清除全部确认后发送 clearBrowserData(all)', async () => {
    setConfig({ browserControlEnabled: false, pluginInstalled: true })
    render(<BrowserSettingsView />)
    const clearAllBtn = screen.getAllByRole('button').find((b) => b.className.includes('action-btn--danger')) as HTMLButtonElement
    fireEvent.click(clearAllBtn)
    const confirmBtn = document.querySelector('.modal-content button[class*=confirm], .modal-content button:last-child') as HTMLButtonElement
    fireEvent.click(confirmBtn)
    await waitFor(() => {
      const last = sent[sent.length - 1]
      expect(last.op).toBe('clearBrowserData')
      expect((last as { mode?: string }).mode).toBe('all')
    })
  })

  it('「查看」按钮拉取概览，数据到达后弹窗按站点分组展示', async () => {
    setConfig({ browserControlEnabled: false, pluginInstalled: true })
    render(<BrowserSettingsView />)
    // 「清除全部」条目的查看按钮（最后一个查看按钮 = 全部档，展示全部站点与 Cookie 行）
    const viewBtn = screen.getAllByRole('button').filter((b) => b.textContent!.includes('查看')).pop()! as HTMLButtonElement
    fireEvent.click(viewBtn)
    expect(sent.some((m) => m.op === 'browserDataOverview')).toBe(true)

    // 模拟概览响应（handleResponse 不便直调，直接 setState 到达态）
    useStore.setState({
      browserBusy: null,
      browserOverview: {
        httpCacheBytes: 12 * 1024 * 1024, httpCacheEntries: 456, codeCacheBytes: 2048, cookieCount: 38,
        sites: [
          { origin: 'github.com', open: true, cookies: 12, cacheStorages: 2, serviceWorkers: 1, localStorageEntries: 58, indexedDbBytes: 0, hasIndexedDb: false },
          { origin: 'https://localhost:5173', open: false, cookies: 0, cacheStorages: 0, serviceWorkers: 0, localStorageEntries: -1, indexedDbBytes: 4096, hasIndexedDb: true },
        ],
      },
    })
    await waitFor(() => {
      // 站点分组展示：站点名 + 徽标 + 数据标签
      expect(document.querySelector('.browser-overview')).toBeTruthy()
      expect(document.body.textContent).toContain('github.com')
      expect(document.body.textContent).toContain('已打开')
      expect(document.body.textContent).toContain('Cookie 12')
      expect(document.body.textContent).toContain('localhost:5173')
      expect(document.body.textContent).toContain('IndexedDB 4.0 KB')
      // 全局行
      expect(document.body.textContent).toContain('HTTP 缓存')
      expect(document.body.textContent).toContain('12.0 MB')
    })
    // 关闭弹窗
    fireEvent.click(document.querySelector('.browser-overview__close')!)
    expect(document.querySelector('.browser-overview')).toBeFalsy()
  })

  it('缓存档概览只列有缓存类数据的站点', async () => {
    setConfig({ browserControlEnabled: false, pluginInstalled: true })
    render(<BrowserSettingsView />)
    const viewBtns = screen.getAllByRole('button').filter((b) => b.textContent!.includes('查看'))
    fireEvent.click(viewBtns[0]) // 第一个查看按钮 = 清除缓存条目
    useStore.setState({
      browserBusy: null,
      browserOverview: {
        httpCacheBytes: 1024, httpCacheEntries: 5, codeCacheBytes: 0, cookieCount: 3,
        sites: [
          { origin: 'a.com', open: true, cookies: 3, cacheStorages: 1, serviceWorkers: 0, localStorageEntries: 0, indexedDbBytes: 0, hasIndexedDb: false },
          { origin: 'b.com', open: false, cookies: 0, cacheStorages: 0, serviceWorkers: 0, localStorageEntries: -1, indexedDbBytes: 0, hasIndexedDb: true },
        ],
      },
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain('a.com')
      expect(document.body.textContent).not.toContain('b.com')
      // 缓存档不展示 Cookie 全局行
      expect(document.body.textContent).not.toContain('38 条')
    })
    fireEvent.click(document.querySelector('.browser-overview__close')!)
  })

  it('RD 后端 host 下浏览器控制卡显示远程不可用提示，本地环境不显示', () => {
    setConfig({ browserControlEnabled: true, pluginInstalled: true })
    // 本地环境（envStatus 无 rdHost）：不出现提示行
    render(<BrowserSettingsView />)
    expect(document.querySelector('.browser-settings__rd-note')).toBeFalsy()
    cleanup()

    // RD 后端（rdHost=true）：提示行出现
    useStore.setState({ envStatus: { rdHost: true } as never })
    render(<BrowserSettingsView />)
    const note = document.querySelector('.browser-settings__rd-note')
    expect(note).toBeTruthy()
    expect(note!.textContent).toContain('远程开发模式下不可用')
  })

  it('扩展连接块紧凑化：显示标签计数与横向单行列表，按钮保留可访问名称', () => {
    useStore.setState({
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionTabsByBrowser: {
        'extension:instance-12345678': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' },
          { id: 'chrome-tab:43', title: 'Docs', url: 'https://docs.example.com' },
        ],
      },
    })
    render(<BrowserSettingsView />)
    const list = document.querySelector('.browser-settings__external-tab-list')
    expect(list).toBeTruthy()
    expect(list!.getAttribute('role')).toBe('list')
    expect(document.body.textContent).toContain('2 个标签页')
    expect(document.querySelectorAll('.browser-settings__external-tab')).toHaveLength(2)
    expect(screen.getByRole('button', { name: /交给 AI 控制 Example/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /刷新标签页/i })).toBeTruthy()
  })

  it('刷新标签携带会话与工作区；已占用标签显示占用者并禁用认领，当前会话认领可交还', () => {
    useStore.setState({
      currentSessionId: 'sess_current',
      currentWorkspacePath: 'G:/mock',
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionClaims: {},
      extensionTabsByBrowser: {
        'extension:instance-12345678': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' },
          {
            id: 'chrome-tab:43', title: 'Busy', url: 'https://busy.example.com',
            occupiedBy: { sessionId: '…90abcdef', workspace: 'project-alpha' },
          },
          { id: 'chrome-tab:44', title: 'Mine', url: 'https://mine.example.com', claimed: true },
        ],
      },
    })
    render(<BrowserSettingsView />)

    fireEvent.click(screen.getByRole('button', { name: /刷新标签页|Refresh tabs/i }))
    const refresh = sent.find((m) => m.op === 'browserExtensionRefreshTabs')
    expect(refresh?.sessionId).toBe('sess_current')
    expect(refresh?.workspaceKey).toBe('G:/mock')

    // Occupied tab: owner hint uses short session/workspace names and offers forced release.
    expect(document.body.textContent).toContain('占用中：会话 …90abcdef · 工作区 project-alpha')
    const occupiedBtn = screen.getByRole('button', { name: /释放占用 Busy|Release control Busy/i }) as HTMLButtonElement
    expect(occupiedBtn.disabled).toBe(false)
    expect(screen.queryByRole('button', { name: /交给 AI 控制 Busy|Let AI control Busy/i })).toBeFalsy()

    // Tab claimed by the current session shows "Return to user" and sends the session id (not forced).
    fireEvent.click(screen.getByRole('button', { name: /交还用户 Mine|Return to user Mine/i }))
    const releaseReq = sent.find((m) => m.op === 'browserExtensionReleaseTab' && m.tabId === 'chrome-tab:44')
    expect(releaseReq?.sessionId).toBe('sess_current')
    expect(releaseReq?.force).toBeUndefined()

    // Chrome's native debugging prompt stays documented as a browser-level limitation.
    expect(document.body.textContent).toContain('整个浏览器而非单个标签页')
  })

  it('无会话时允许先认领标签，提示将在首个会话中接管', () => {
    useStore.setState({ currentSessionId: null })
    useStore.setState({
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionTabsByBrowser: { 'extension:instance-12345678': [{ id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' }] },
    })
    render(<BrowserSettingsView />)
    expect(document.querySelector('.browser-settings__no-session')?.textContent).toContain('首个会话中接管')
    fireEvent.click(screen.getByRole('button', { name: /交给 AI 控制 Example/i }))
    expect(sent.some((m) => m.op === 'browserExtensionClaimTab' && m.sessionId === undefined)).toBe(true)
    expect(useStore.getState().browserError).toBeNull()
    expect(useStore.getState().extensionPendingTab).toBe('extension:instance-12345678:chrome-tab:42')
  })

  it('占用标签点击释放占用需二次确认，取消不发请求，确认后强制释放并刷新占用状态', () => {
    useStore.setState({
      currentSessionId: 'sess_current',
      currentWorkspacePath: 'G:/mock',
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionClaims: {},
      extensionTabsByBrowser: {
        'extension:instance-12345678': [
          {
            id: 'chrome-tab:43', title: 'Busy', url: 'https://busy.example.com',
            occupiedBy: { sessionId: '…90abcdef', workspace: 'project-alpha' },
          },
        ],
      },
    })
    render(<BrowserSettingsView />)
    sent.length = 0

    const releaseBtn = screen.getByRole('button', { name: /释放占用 Busy|Release control Busy/i }) as HTMLButtonElement
    fireEvent.click(releaseBtn)
    const dialog = document.querySelector('.modal-content')
    expect(dialog).toBeTruthy()
    expect(dialog!.textContent).toContain('中断')
    expect(dialog!.textContent).toContain('不会关闭')
    expect(releaseBtn.disabled).toBe(true)

    // 取消不调用 release
    fireEvent.click(dialog!.querySelector('.modal-btn-cancel')!)
    expect(document.querySelector('.modal-content')).toBeFalsy()
    expect(sent.some((m) => m.op === 'browserExtensionReleaseTab')).toBe(false)

    // 确认后发送 force:true 并进入 pending
    fireEvent.click(releaseBtn)
    const confirmDialog = document.querySelector('.modal-content')!
    fireEvent.click(confirmDialog.querySelector('.modal-btn-danger')!)
    const releaseReq = sent.find((m) => m.op === 'browserExtensionReleaseTab')
    expect(releaseReq).toBeTruthy()
    expect(releaseReq!.force).toBe(true)
    expect(releaseReq!.browserId).toBe('extension:instance-12345678')
    expect(releaseReq!.tabId).toBe('chrome-tab:43')
    expect(releaseReq!.workspaceKey).toBe('G:/mock')
    expect(useStore.getState().extensionPendingTab).toBe('extension:instance-12345678:chrome-tab:43')
    expect(screen.getByRole('button', { name: /释放占用 Busy|Release control Busy/i })).toHaveProperty('disabled', true)

    // 成功回包：清 occupiedBy/claimed，清 pending，并触发标签刷新与会话状态重查
    sent.length = 0
    handleResponse(
      { op: 'browserExtensionReleased', ok: true, forced: true, browserId: 'extension:instance-12345678', tabId: 'chrome-tab:43' },
      useStore.setState,
      useStore.getState,
    )
    const st = useStore.getState()
    expect(st.extensionPendingTab).toBeNull()
    expect(st.extensionPendingContext).toBeNull()
    const tab = st.extensionTabsByBrowser['extension:instance-12345678'][0]
    expect(tab.occupiedBy).toBeUndefined()
    expect(tab.claimed).toBe(false)
    expect(sent.some((m) => m.op === 'browserExtensionRefreshTabs' && m.browserId === 'extension:instance-12345678')).toBe(true)
    expect(sent.some((m) => m.op === 'browserExtensionSessionStatus' && m.sessionId === 'sess_current')).toBe(true)
  })

  it('无会话时认领按待命落位链携带源工作区（worktree 副本归一到源工作区，否则取激活/项目目录）', () => {
    useStore.setState({
      currentSessionId: null,
      activeWorkspacePath: 'G:/worktrees/wt1',
      projectPath: 'G:/project',
      worktreeStandby: {
        supported: true,
        gitOk: true,
        sourceWorkspace: 'G:/source',
        resolvedFor: 'G:/worktrees/wt1',
      },
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      extensionTabsByBrowser: {
        'extension:instance-12345678': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' },
          { id: 'chrome-tab:43', title: 'Docs', url: 'https://docs.example.com' },
        ],
      },
    })
    render(<BrowserSettingsView />)
    fireEvent.click(screen.getByRole('button', { name: /交给 AI 控制 Example/i }))
    const first = sent.filter((m) => m.op === 'browserExtensionClaimTab').pop()
    expect(first?.sessionId).toBeUndefined()
    expect(first?.workspaceKey).toBe('G:/source')

    // 无 worktree 待命来源时回退激活目录（缺失再回退项目目录）
    useStore.setState({ worktreeStandby: null })
    sent.length = 0
    useStore.getState().claimBrowserExtensionTab('extension:instance-12345678', 'chrome-tab:43')
    const second = sent.find((m) => m.op === 'browserExtensionClaimTab')
    expect(second?.workspaceKey).toBe('G:/worktrees/wt1')
  })

  it('调试通道降级在控制卡常驻提示（替代横幅）并可重新检测，健康时不显示', () => {
    setConfig({ browserControlEnabled: true, pluginInstalled: true })
    useStore.setState({ envStatus: null })
    // 健康/未探测：无提示行
    render(<BrowserSettingsView />)
    expect(document.querySelector('.browser-settings__recheck')).toBeFalsy()
    cleanup()

    // cefDown：提示行出现（主界面横幅已撤，降级状态收敛到此卡），重新检测发 op
    useStore.setState({
      envStatus: { allOk: true, browserHost: { ok: false, code: 'browserHostCefDown' } } as never,
    })
    render(<BrowserSettingsView />)
    const note = document.querySelector('.browser-settings__rd-note')
    expect(note).toBeTruthy()
    expect(note!.textContent).toContain('CDP 端口不可达')
    fireEvent.click(document.querySelector('.browser-settings__recheck')!)
    expect(sent.some((m) => m.op === 'checkEnv')).toBe(true)
  })

  it('占用者属于当前项目或关联工作区时提供打开会话按钮并走 gotoSession，外部占用不显示', () => {
    useStore.setState({
      projectPath: 'G:/project',
      linkedWorkspaces: ['G:/linked'],
      currentSessionId: 'sess_current',
      currentWorkspacePath: 'G:/project',
      browserExtensionState: {
        running: true, port: 47821, directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-12345678', instanceId: 'instance-12345678', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.2.0', generation: 1 }],
      },
      extensionTabsByBrowser: {
        'extension:instance-12345678': [
          {
            id: 'chrome-tab:43', title: 'ManagedBusy', url: 'https://managed.example.com',
            occupiedBy: {
              sessionId: '…12345678', workspace: 'linked',
              sessionIdFull: 'sess_owner_full_12345678', workspacePath: 'G:/linked/',
            },
          },
          {
            id: 'chrome-tab:44', title: 'RemoteBusy', url: 'https://remote.example.com',
            occupiedBy: { sessionId: '…90abcdef', workspace: 'other-ide' },
          },
        ],
      },
    })
    render(<BrowserSettingsView />)
    const openBtn = screen.getByRole('button', { name: /打开会话 ManagedBusy/i })
    expect(openBtn).toBeTruthy()
    expect(screen.queryByRole('button', { name: /打开会话 RemoteBusy/i })).toBeNull()
    fireEvent.click(openBtn)
    const req = sent.find((m) => m.op === 'gotoSession')
    expect(req).toBeTruthy()
    expect(req!.sessionId).toBe('sess_owner_full_12345678')
    expect(req!.workspacePath).toBe('G:/linked/')
  })
})
