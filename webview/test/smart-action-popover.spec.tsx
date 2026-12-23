/**
 * 输入框「智能操作」快捷弹层回归：
 * - 点击入口打开弹层并拉取 browserExtensionStatus；第一项是电脑操作技能，其后是浏览器标签页
 * - 点击可认领标签页发 browserExtensionClaimTab（带当前 sessionId/workspaceKey），
 *   认领成功自动关闭弹层；已认领/被占用标签页禁用展示状态
 * - 无连接时展示引导并可从弹层跳设置页「智能操作」；点外部/Escape 关闭
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup, act, waitFor } from '@testing-library/react'

const sentRequests: Array<Record<string, unknown>> = []
const messageHandlers: Array<(msg: Record<string, unknown>) => void> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (h: (msg: Record<string, unknown>) => void) => {
    messageHandlers.push(h)
    return () => {}
  },
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import '@/i18n/config'
import { useStore, handleResponse } from '@/store/useStore'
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

function deliver(msg: Record<string, unknown>) {
  act(() => {
    for (const h of messageHandlers) h(msg)
  })
}

const CONNECTION = {
  browserId: 'b1',
  browserName: 'Google Chrome',
  browserVersion: '155',
  extensionVersion: '0.2.0',
  instanceId: 'inst-1',
  generation: 1,
}

function setup(onOpenAutomationSettings = vi.fn()) {
  const { container } = render(
    <InputBox
      onSend={vi.fn()}
      currentModel={{ modelId: 'GLM-5.2', providerId: 'p1' }}
      onModelSelect={() => {}}
      onOpenAutomationSettings={onOpenAutomationSettings}
    />,
  )
  return { container, onOpenAutomationSettings }
}

function openPopup(container: HTMLElement) {
  fireEvent.click(container.querySelector('.cua-entry') as HTMLButtonElement)
  return container.querySelector('.smart-action-popover') as HTMLElement | null
}

beforeEach(() => {
  sentRequests.length = 0
  messageHandlers.length = 0
  storage.clear()
  if (!('innerText' in HTMLDivElement.prototype)) {
    Object.defineProperty(HTMLDivElement.prototype, 'innerText', {
      configurable: true,
      get(this: HTMLDivElement) { return this.textContent ?? '' },
      set(this: HTMLDivElement, v: string) { this.textContent = v },
    })
  }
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
    cuaEnabled: true,
    cuaInputButton: true,
    browserExtensionState: null,
    extensionTabsByBrowser: {},
    extensionClaims: {},
    extensionPendingTab: null,
    extensionPendingContext: null,
    browserError: null,
  })
})
afterEach(cleanup)

describe('InputBox 智能操作快捷弹层', () => {
  it('打开弹层：拉取浏览器扩展状态，第一项电脑操作技能在浏览器标签页之前', () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: '', connections: [CONNECTION] },
      extensionTabsByBrowser: {
        b1: [{ id: 't1', title: '运维管理平台', url: 'https://ops.example.com/log-retrieval' }],
      },
    })
    const { container } = setup()
    const popup = openPopup(container)
    expect(popup).not.toBeNull()
    expect(sentRequests.some((r) => r.op === 'browserExtensionStatus')).toBe(true)
    expect(popup!.textContent).toContain('电脑操作')
    expect(popup!.textContent).toContain('运维管理平台')
    const cua = popup!.querySelector('.smart-action__cua')!
    const tabs = popup!.querySelector('.smart-action__tab')!
    expect(cua.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('点击可认领标签页：发 claim 请求，成功回包后自动关闭弹层', async () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: '', connections: [CONNECTION] },
      extensionTabsByBrowser: {
        b1: [{ id: 't1', title: '运维管理平台', url: 'https://ops.example.com/log-retrieval' }],
      },
    })
    const { container } = setup()
    openPopup(container)

    const row = container.querySelector('.smart-action__tab') as HTMLButtonElement
    fireEvent.click(row)

    const req = sentRequests.find((r) => r.op === 'browserExtensionClaimTab')
    expect(req).toBeTruthy()
    expect(req!.browserId).toBe('b1')
    expect(req!.tabId).toBe('t1')
    expect(req!.sessionId).toBe('sess_cur')
    expect(useStore.getState().extensionPendingTab).toBe('b1:t1')

    act(() => {
    handleResponse(
      { op: 'browserExtensionClaimed', ok: true, browserId: 'b1', tabId: 't1', sessionId: 'sess_cur' } as Parameters<typeof handleResponse>[0],
      useStore.setState,
      useStore.getState,
    )
  })
    await waitFor(() => expect(container.querySelector('.smart-action-popover')).toBeNull())
    expect(useStore.getState().extensionClaims.b1).toBe('t1')
  })

  it('已认领/被占用标签页禁用并展示对应状态', () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: '', connections: [CONNECTION] },
      extensionTabsByBrowser: {
        b1: [
          { id: 't1', title: '可认领页', url: 'https://a.example' },
          { id: 't2', title: '已认领页', url: 'https://b.example', claimed: true },
          { id: 't3', title: '占用页', url: 'https://c.example', occupiedBy: { sessionId: 's2', workspace: 'other' } },
        ],
      },
    })
    const { container } = setup()
    const popup = openPopup(container)!
    const rows = Array.from(popup.querySelectorAll('.smart-action__tab')) as HTMLButtonElement[]
    expect(rows).toHaveLength(3)
    expect(rows[0].disabled).toBe(false)
    expect(rows[1].disabled).toBe(true)
    expect(rows[1].className).toContain('is-claimed')
    expect(rows[2].disabled).toBe(true)
    expect(rows[2].className).toContain('is-occupied')
    expect(rows[1].textContent).toContain('已认领')
    expect(rows[2].textContent).toContain('已被占用')
    // 单行优先标题：行内不渲染 URL 第二行（完整 URL 留在 title tooltip）
    expect(popup.querySelector('.smart-action__tab-url')).toBeNull()
    expect(rows[0].textContent).toContain('可认领页')
    expect(rows[0].textContent).not.toContain('https://a.example')
  })

  it('未连接扩展：展示引导，点「打开浏览器设置」跳转设置页并关闭弹层', () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: '', connections: [] },
    })
    const onOpenSettings = vi.fn()
    const { container } = setup(onOpenSettings)
    const popup = openPopup(container)!
    expect(popup.textContent).toContain('未检测到已连接的 Chrome / Edge 扩展')
    const link = popup.querySelector('.smart-action__link--btn') as HTMLButtonElement
    expect(link).not.toBeNull()
    fireEvent.click(link)
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.smart-action-popover')).toBeNull()
  })

  it('点外部关闭弹层（点弹层内部不关闭）', () => {
    useStore.setState({
      browserExtensionState: { running: true, port: 47821, directory: '', connections: [] },
    })
    const { container } = setup()
    openPopup(container)
    const popup = container.querySelector('.smart-action-popover')!
    fireEvent.mouseDown(popup)
    expect(container.querySelector('.smart-action-popover')).not.toBeNull()
    fireEvent.mouseDown(document.body)
    expect(container.querySelector('.smart-action-popover')).toBeNull()
  })
})