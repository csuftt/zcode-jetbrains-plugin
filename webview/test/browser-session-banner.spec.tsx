/**
 * 会话级外部浏览器状态横幅 + claim/release/sessionStatus 归约回归：
 * - 进入会话/切换会话按当前 sessionId 查询，旧会话迟到回包丢弃
 * - 标准 op browserExtensionClaimed / browserExtensionReleased 清 pending 并更新认领
 * - 失败展示真实错误（字符串或 { code, message }）
 * - Banner 展示浏览器/标签/调试状态与交还/设置入口
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

const sent: { op: string; [k: string]: unknown }[] = []
vi.mock('@/ipc/bridge', () => ({
  sendToJava: (req: { op: string }) => { sent.push(req) },
  isInJcef: () => false,
  onMessage: () => () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  initBridge: () => {},
  getWorkspacePath: () => 'G:/mock',
  getTabWorkspacePath: () => '',
}))

import '@/i18n/config'
import { BrowserSessionBanner } from '@/components/BrowserSessionBanner'
import { ChatHeader } from '@/components/ChatHeader'
import { useStore, handleResponse } from '@/store/useStore'

function dispatch(msg: Parameters<typeof handleResponse>[0]) {
  handleResponse(msg, useStore.setState, useStore.getState)
}

describe('BrowserSessionBanner 与浏览器扩展会话归约', () => {
  beforeEach(() => {
    sent.length = 0
    useStore.setState({
      currentSessionId: 'sess_1',
      currentWorkspacePath: 'G:/mock',
      browserExtensionState: {
        running: true,
        port: 47821,
        directory: 'C:/mock/browser-extension',
        connections: [{ browserId: 'extension:instance-1', instanceId: 'instance-1', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.1.3', generation: 1 }],
      },
      browserSessionStatus: null,
      extensionClaims: {},
      extensionPendingTab: null,
      extensionPendingContext: null,
      extensionTabsByBrowser: {},
      browserError: null,
      browserPaneVisible: false,
    })
  })
  afterEach(cleanup)

  it('挂载时按当前会话查询 sessionStatus，展示浏览器/标签/调试状态并提供交还与设置入口', () => {
    const onOpenSettings = vi.fn()
    render(<BrowserSessionBanner onOpenSettings={onOpenSettings} />)
    const req = sent.find((m) => m.op === 'browserExtensionSessionStatus')
    expect(req).toBeTruthy()
    expect(req!.sessionId).toBe('sess_1')

    act(() => {
      dispatch({
        op: 'browserExtensionSessionStatus',
        sessionId: 'sess_1',
        ok: true,
        running: true,
        tabs: [{ browserId: 'extension:instance-1', browserName: 'Google Chrome', tabId: 'chrome-tab:42', title: 'Example', url: 'https://example.com', debuggerAttached: true }],
      })
    })
    const el = document.querySelector('.browser-session-banner')
    expect(el).toBeTruthy()
    expect(el!.textContent).toContain('Google Chrome')
    expect(el!.textContent).toContain('Example')
    expect(el!.textContent).toContain('调试已连接')

    fireEvent.click(screen.getByRole('button', { name: '交还用户' }))
    const rel = sent.find((m) => m.op === 'browserExtensionReleaseTab')
    expect(rel).toBeTruthy()
    expect(rel!.browserId).toBe('extension:instance-1')
    expect(rel!.tabId).toBe('chrome-tab:42')

    fireEvent.click(screen.getByRole('button', { name: '浏览器设置' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('兼容 Java 实际回包形态（无 sessionId 字段、tab/browser 顶层字段、仅 connected 无 tab 时隐藏）', () => {
    render(<BrowserSessionBanner onOpenSettings={() => {}} />)
    // Java 实际响应：无 sessionId、无 claims 数组，顶层 browser/tab/debugging
    act(() => {
      dispatch({
        op: 'browserExtensionSessionStatus',
        connected: true,
        browserId: 'extension:instance-1',
        browserName: 'Google Chrome',
        tabId: 'chrome-tab:42',
        title: 'Java tab',
        url: 'https://example.com',
        debugging: true,
      } as never)
    })
    const el = document.querySelector('.browser-session-banner')
    expect(el).toBeTruthy()
    expect(el!.textContent).toContain('Google Chrome')
    expect(el!.textContent).toContain('Java tab')
    expect(el!.textContent).toContain('调试已连接')
    expect(useStore.getState().browserSessionStatus?.sessionId).toBe('sess_1')

    // 仅 connected + browser 信息、无 tab：不显示认领横幅
    act(() => {
      dispatch({
        op: 'browserExtensionSessionStatus',
        connected: true,
        browserId: 'extension:instance-1',
        browserName: 'Google Chrome',
        debugging: false,
      } as never)
    })
    expect(useStore.getState().browserSessionStatus?.claims).toHaveLength(0)
    expect(document.querySelector('.browser-session-banner')).toBeNull()
  })

  it('会话切换清理旧状态，旧会话迟到 sessionStatus 回包被丢弃', () => {
    useStore.setState({ currentSessionId: 'sess_1' })
    useStore.getState().loadBrowserExtensionSessionStatus()
    dispatch({
      op: 'browserExtensionSessionStatus',
      sessionId: 'sess_1',
      ok: true,
      tabs: [{ browserId: 'extension:instance-1', tabId: 'chrome-tab:42', title: 'Old tab', debuggerAttached: true }],
    })
    expect(useStore.getState().browserSessionStatus?.claims).toHaveLength(1)

    // 切会话：sessionResetBase 清状态并重查
    useStore.setState({
      currentSessionId: 'sess_2',
      browserSessionStatus: null,
      extensionClaims: {},
      extensionTabsByBrowser: {},
    })
    useStore.getState().loadBrowserExtensionSessionStatus()
    dispatch({
      op: 'browserExtensionSessionStatus',
      sessionId: 'sess_1',
      ok: true,
      tabs: [{ browserId: 'extension:instance-1', tabId: 'chrome-tab:99', title: 'Stale tab', debuggerAttached: true }],
    })
    expect(useStore.getState().browserSessionStatus).toBeNull()
  })

  it('多标签认证时横幅逐条展示全部标签；关闭一个后只剩其余标签', () => {
    render(<BrowserSessionBanner onOpenSettings={() => {}} />)
    act(() => {
      dispatch({
        op: 'browserExtensionSessionStatus',
        sessionId: 'sess_1',
        ok: true,
        claims: [
          { browserId: 'extension:instance-1', browserName: 'Google Chrome', tabId: 'chrome-tab:1', title: '运维平台', url: 'https://a.example', debuggerAttached: true },
          { browserId: 'extension:instance-1', browserName: 'Google Chrome', tabId: 'chrome-tab:2', title: '百度一下', url: 'https://b.example', debuggerAttached: true },
        ],
      } as never)
    })
    const el = document.querySelector('.browser-session-banner')!
    expect(el).toBeTruthy()
    expect(el.querySelectorAll('.browser-session-banner__tab-chip')).toHaveLength(2)
    expect(el.textContent).toContain('运维平台')
    expect(el.textContent).toContain('百度一下')
    expect(el.textContent).toContain('2 个标签页')

    // 关闭/释放其中一个后：刷新状态只保留剩余标签（不再回退显示“上一个”覆盖当前）
    act(() => {
      dispatch({
        op: 'browserExtensionSessionStatus',
        sessionId: 'sess_1',
        ok: true,
        claims: [
          { browserId: 'extension:instance-1', browserName: 'Google Chrome', tabId: 'chrome-tab:2', title: '百度一下', url: 'https://b.example', debuggerAttached: true },
        ],
      } as never)
    })
    const after = document.querySelector('.browser-session-banner')!
    expect(after.querySelectorAll('.browser-session-banner__tab-chip')).toHaveLength(1)
    expect(after.textContent).toContain('百度一下')
    expect(after.textContent).not.toContain('运维平台')
  })

  it('标准 op browserExtensionClaimed 成功清 pending，更新认领并刷新会话状态', () => {
    useStore.setState({
      extensionTabsByBrowser: {
        'extension:instance-1': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com', occupiedBy: { sessionId: 'other' } },
        ],
      },
    })
    useStore.getState().claimBrowserExtensionTab('extension:instance-1', 'chrome-tab:42')
    expect(useStore.getState().extensionPendingTab).toBe('extension:instance-1:chrome-tab:42')
    dispatch({ op: 'browserExtensionClaimed', ok: true, tab: { tabId: 'chrome-tab:42', url: 'https://example.com', title: 'Example' } })
    expect(useStore.getState().extensionPendingTab).toBeNull()
    expect(useStore.getState().extensionPendingContext).toBeNull()
    expect(useStore.getState().extensionClaims['extension:instance-1']).toBe('chrome-tab:42')
    expect(useStore.getState().browserSessionStatus?.claims[0].tabId).toBe('chrome-tab:42')
    expect(useStore.getState().extensionTabsByBrowser['extension:instance-1'][0].claimed).toBe(true)
    expect(useStore.getState().extensionTabsByBrowser['extension:instance-1'][0].occupiedBy).toBeUndefined()
    expect(sent.some((m) => m.op === 'browserExtensionSessionStatus')).toBe(true)
  })

  it('标准 op browserExtensionClaimed 失败清 pending 并展示真实错误（对象形态）', () => {
    useStore.getState().claimBrowserExtensionTab('extension:instance-1', 'chrome-tab:42')
    sent.length = 0
    dispatch({
      op: 'browserExtensionClaimed',
      ok: false,
      error: { code: 'ref_not_found', message: 'Tab is gone' },
    })
    expect(useStore.getState().extensionPendingTab).toBeNull()
    expect(useStore.getState().browserError).toBe('Tab is gone')
    expect(useStore.getState().extensionClaims).toEqual({})
  })

  it('标准 op browserExtensionReleased 成功只移除对应认领并清 pending', () => {
    useStore.setState({
      extensionClaims: { 'extension:instance-1': 'chrome-tab:42', 'extension:instance-2': 'chrome-tab:7' },
      extensionTabsByBrowser: {
        'extension:instance-1': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com', claimed: true },
        ],
      },
      browserSessionStatus: {
        sessionId: 'sess_1', ok: true, debuggerAttached: true,
        claims: [
          { browserId: 'extension:instance-1', tabId: 'chrome-tab:42', debuggerAttached: true },
          { browserId: 'extension:instance-2', tabId: 'chrome-tab:7', debuggerAttached: true },
        ],
      },
    })
    useStore.getState().releaseBrowserExtensionTab('extension:instance-1', 'chrome-tab:42')
    dispatch({ op: 'browserExtensionReleased', ok: true })
    expect(useStore.getState().extensionPendingTab).toBeNull()
    expect(useStore.getState().extensionClaims['extension:instance-1']).toBeUndefined()
    expect(useStore.getState().extensionClaims['extension:instance-2']).toBe('chrome-tab:7')
    expect(useStore.getState().browserSessionStatus?.claims).toHaveLength(1)
    expect(useStore.getState().extensionTabsByBrowser['extension:instance-1'][0].claimed).toBe(false)
  })

  it('error op（浏览器扩展来源）清 pending 并落到设置页内联错误', () => {
    useStore.getState().claimBrowserExtensionTab('extension:instance-1', 'chrome-tab:42')
    dispatch({ op: 'error', sourceOp: 'browserExtensionClaimTab', message: '浏览器扩展未连接' })
    expect(useStore.getState().extensionPendingTab).toBeNull()
    expect(useStore.getState().browserError).toBe('浏览器扩展未连接')
    expect(useStore.getState().lastError).toBeNull()
  })

  it('待命新标签认领成功后立即显示横幅并提示发送消息后绑定，交还可清除', () => {
    useStore.setState({
      currentSessionId: null,
      extensionTabsByBrowser: {
        'extension:instance-1': [
          { id: 'chrome-tab:42', title: 'Example', url: 'https://example.com' },
        ],
      },
    })
    render(<BrowserSessionBanner onOpenSettings={() => {}} />)
    act(() => {
      useStore.getState().claimBrowserExtensionTab('extension:instance-1', 'chrome-tab:42')
      dispatch({ op: 'browserExtensionClaimed', ok: true, tab: { tabId: 'chrome-tab:42', title: 'Example', url: 'https://example.com' } })
    })
    const claimReq = sent.find((m) => m.op === 'browserExtensionClaimTab')
    expect(claimReq?.sessionId).toBeUndefined()
    const el = document.querySelector('.browser-session-banner')
    expect(el).toBeTruthy()
    expect(el!.textContent).toContain('Google Chrome')
    expect(el!.textContent).toContain('Example')
    expect(el!.textContent).toContain('发送消息创建会话后绑定')

    fireEvent.click(screen.getByRole('button', { name: '交还用户' }))
    const rel = sent.find((m) => m.op === 'browserExtensionReleaseTab')
    expect(rel?.tabId).toBe('chrome-tab:42')
    act(() => dispatch({ op: 'browserExtensionReleased', ok: true }))
    expect(document.querySelector('.browser-session-banner')).toBeNull()
  })

  it('ChatHeader 浏览器按钮在会话认领后具备 active 态与对应 tooltip', () => {
    useStore.setState({
      browserSessionStatus: {
        sessionId: 'sess_1', ok: true, debuggerAttached: true,
        claims: [{ browserId: 'extension:instance-1', tabId: 'chrome-tab:42', debuggerAttached: true }],
      },
    })
    render(
      <ChatHeader
        currentView="chat"
        sessionTitle="Test"
        onBack={() => {}}
        onNewSession={() => {}}
        onNewTab={() => {}}
        onOpenBrowser={() => {}}
        onSearch={() => {}}
        onHistory={() => {}}
        onSettings={() => {}}
        onTitleChange={() => {}}
        onRegenerateTitle={() => {}}
        canRegenerateTitle={false}
        regeneratingTitle={false}
      />,
    )
    const btn = document.querySelector('.icon-button--active')
    expect(btn).toBeTruthy()
    expect(btn!.getAttribute('data-tooltip')).toContain('本会话正在控制外部标签页')
  })
})
