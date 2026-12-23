/**
 * 浏览器标签页认领指引回归：
 * - 认领/交还成功回执 → 输入框前置 browser-use:control-browser 技能 chip + 指引文案
 * - 再次认领/交还原地更新数量（保留用户在冒号后补写内容），全部交还且未改动时移除
 * - 已有草稿时指引前置、原草稿接在冒号后；隐藏视图暂存，chat-view-shown 后落地且不抢焦点
 * - 技能清单懒加载兜底（listCommands 补插带 path chip；无该技能裸名兜底）
 * - store 回执层推导 count/browserLabel（stale/失败不触发）
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'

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
import type { SendAttachmentInput } from '@/types/messages'
import { serializeEditor } from '@/utils/inlineFileTags'
import { skillRefText } from '@/utils/skillRefPattern'
import {
  BROWSER_CLAIM_GUIDE_SKILL,
  deriveBrowserClaimGuide,
} from '@/utils/browserClaimGuide'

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

const SKILL = {
  name: BROWSER_CLAIM_GUIDE_SKILL,
  description: '调试已认领浏览器标签页',
  kind: 'skill' as const,
  source: 'plugin',
  path: 'C:\\Users\\t\\.zcode\\skills\\browser-use\\control-browser\\SKILL.md',
}

const CONNECTIONS = [
  { browserId: 'b1', browserName: 'Google Chrome', browserVersion: '126', extensionVersion: '0.2.0', instanceId: 'i1', generation: 1 },
  { browserId: 'b2', browserName: 'Microsoft Edge', browserVersion: '126', extensionVersion: '0.2.0', instanceId: 'i2', generation: 1 },
]

const SINGLE_TEXT = '用该技能调试已认领的 Chrome 标签页，我的需求：'
const MULTI_2_TEXT = '用该技能调试已认领的 Chrome 标签页（2 个），我的需求：'
const CHIP_SELECTOR = `[data-skill="1"][data-cmd="${BROWSER_CLAIM_GUIDE_SKILL}"]`

function deliverCommands(commands: unknown[]) {
  act(() => {
    for (const h of messageHandlers) h({ op: 'commands', commands })
  })
}

function dispatch(msg: Record<string, unknown>) {
  act(() => {
    handleResponse(
      msg as Parameters<typeof handleResponse>[0],
      useStore.setState,
      useStore.getState,
    )
  })
}

function claimTab(browserId: string, tabId: string, extra?: Record<string, unknown>) {
  dispatch({
    op: 'browserExtensionClaimed',
    ok: true,
    browserId,
    tabId,
    sessionId: 'sess_cur',
    ...extra,
  })
}

function releaseTab(browserId: string, tabId: string, extra?: Record<string, unknown>) {
  dispatch({
    op: 'browserExtensionReleased',
    ok: true,
    browserId,
    tabId,
    sessionId: 'sess_cur',
    ...extra,
  })
}

function setup() {
  const { container } = render(
    <InputBox
      onSend={vi.fn()}
      currentModel={{ modelId: 'GLM-5.2', providerId: 'p1' }}
      onModelSelect={() => {}}
    />,
  )
  const editor = container.querySelector('.input-editable') as HTMLElement
  return { container, editor }
}

/** 找到编辑器内的指引文本节点（模板文本以「用该技能」开头，直接挂在编辑器下） */
function guideTextNode(editor: HTMLElement): Text | null {
  for (const node of Array.from(editor.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && (node as Text).nodeValue?.startsWith('用该技能')) {
      return node as Text
    }
  }
  return null
}

function resetStore() {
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
    browserExtensionState: {
      running: true,
      port: 47821,
      directory: '',
      connections: CONNECTIONS,
    },
    extensionTabsByBrowser: {
      b1: [
        { id: 't1', title: '标签一', url: 'https://a.example' },
        { id: 't2', title: '标签二', url: 'https://b.example' },
      ],
      b2: [{ id: 't3', title: '标签三', url: 'https://c.example' }],
    },
    extensionClaims: {},
    extensionPendingTab: null,
    extensionPendingContext: null,
    browserSessionStatus: null,
    browserClaimGuide: null,
    browserError: null,
    slashCommands: null,
    slashCommandsRequested: false,
  })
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
  resetStore()
})
afterEach(cleanup)

describe('InputBox 浏览标签页认领指引', () => {
  it('认领 1 个 Chrome 标签成功：最前插入技能 chip + 单标签文案，序列化走 skillRefText，并 focus 输入框', () => {
    const { editor } = setup()
    deliverCommands([SKILL])
    claimTab('b1', 't1')

    const chip = editor.querySelector(CHIP_SELECTOR)
    expect(chip).not.toBeNull()
    expect(chip!.getAttribute('data-path')).toBe(SKILL.path)
    expect(chip!.querySelector('.cmd-ref__name')!.textContent).toBe('control-browser')
    expect(guideTextNode(editor)!.nodeValue).toBe(SINGLE_TEXT)
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${SINGLE_TEXT}`,
    )
    // chip 在编辑器最前
    expect(editor.firstElementChild).toBe(chip)
    expect(editor.classList.contains('input-editable--empty')).toBe(false)
    expect(document.activeElement).toBe(editor)
  })

  it('再认领第 2 个标签：同一句原地更新为多标签文案，chip 仍 1 个，保留冒号后用户补写', () => {
    const { editor } = setup()
    deliverCommands([SKILL])
    claimTab('b1', 't1')
    const textNode = guideTextNode(editor)!
    expect(textNode).not.toBeNull()
    // 模拟用户在冒号后补写需求（文本节点变为 模板 + 用户内容）
    textNode.nodeValue = `${textNode.nodeValue}帮我检查登录流程`

    claimTab('b1', 't2')

    expect(editor.querySelectorAll(CHIP_SELECTOR).length).toBe(1)
    expect(guideTextNode(editor)).toBe(textNode)
    expect(textNode.nodeValue).toBe(`${MULTI_2_TEXT}帮我检查登录流程`)
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${MULTI_2_TEXT}帮我检查登录流程`,
    )
  })

  it('交还 1 个回到单标签形态；全部交还且指引未改 → 移除 chip 与文案并同步 hasText', () => {
    const { editor } = setup()
    deliverCommands([SKILL])
    claimTab('b1', 't1')
    claimTab('b1', 't2')

    releaseTab('b1', 't1')
    expect(guideTextNode(editor)!.nodeValue).toBe(SINGLE_TEXT)
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${SINGLE_TEXT}`,
    )

    releaseTab('b1', 't2')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
    expect(guideTextNode(editor)).toBeNull()
    expect(editor.textContent).toBe('')
    expect(serializeEditor(editor)).toBe('')
    expect(editor.classList.contains('input-editable--empty')).toBe(true)
  })

  it('指引被用户改动后：交还不覆盖用户改动；再次认领在最前重新插入新指引', () => {
    const { editor } = setup()
    deliverCommands([SKILL])
    claimTab('b1', 't1')
    const textNode = guideTextNode(editor)!
    textNode.nodeValue = '我想自己写点东西'

    releaseTab('b1', 't1')
    // 模板被改（不再是原模板前缀）→ 交还不处理
    expect(textNode.nodeValue).toBe('我想自己写点东西')
    expect(editor.querySelector(CHIP_SELECTOR)).not.toBeNull()

    // 再次认领 → 在编辑器最前重新插入新指引，不覆盖用户改动
    claimTab('b1', 't1')
    expect(editor.querySelectorAll(CHIP_SELECTOR).length).toBe(2)
    expect(editor.firstElementChild).toBe(editor.querySelector(CHIP_SELECTOR))
    const serialized = serializeEditor(editor)
    expect(serialized).toContain(`${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${SINGLE_TEXT}`)
    expect(serialized.endsWith('我想自己写点东西')).toBe(true)
  })

  it('已有草稿时认领：指引前置，原草稿接在冒号后，光标停在编辑器末尾', () => {
    const { editor } = setup()
    deliverCommands([SKILL])
    editor.textContent = '帮我核对这个页面'

    claimTab('b1', 't1')

    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${SINGLE_TEXT}帮我核对这个页面`,
    )
    expect(editor.textContent).toContain(`${SINGLE_TEXT}帮我核对这个页面`)
    expect(document.activeElement).toBe(editor)
    const sel = window.getSelection()
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    expect(range?.collapsed).toBe(true)
    expect(range?.endContainer).toBe(editor)
    expect(range?.endOffset).toBe(editor.childNodes.length)
  })

  it('编辑器隐藏（设置页场景）认领：暂存，chat-view-shown 后插入且不抢焦点', () => {
    const { container, editor } = setup()
    deliverCommands([SKILL])
    container.style.display = 'none'

    claimTab('b1', 't1')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()

    container.style.display = ''
    act(() => {
      window.dispatchEvent(new Event('zcode:chat-view-shown'))
    })
    expect(editor.querySelector(CHIP_SELECTOR)).not.toBeNull()
    expect(guideTextNode(editor)!.nodeValue).toBe(SINGLE_TEXT)
    expect(document.activeElement).not.toBe(editor)
  })
})

describe('待命认领后发送首条消息（懒创建自动补绑定）', () => {
  function setupWithStoreSend() {
    const onSend = vi.fn((text: string, _filePaths: string[], attachments: SendAttachmentInput[]) => {
      useStore.getState().sendMessage(text, attachments)
    })
    const { container } = render(
      <InputBox
        onSend={onSend}
        currentModel={{ modelId: 'GLM-5.2', providerId: 'p1' }}
        onModelSelect={() => {}}
      />,
    )
    const editor = container.querySelector('.input-editable') as HTMLElement
    const sendBtn = (Array.from(container.querySelectorAll('button')).find(
      (b) => b.className.includes('submit-button') && !b.className.includes('stop-button'),
    ) ?? container.querySelector('.submit-button')) as HTMLButtonElement
    return { editor, sendBtn, onSend }
  }

  it('发送首条后自动补绑定回执不重新插入指引：输入框为空、无模板、无幽灵排队，仅发送一次', () => {
    useStore.setState({
      currentSessionId: null,
      currentWorkspacePath: 'G:\\mock',
      activeWorkspacePath: 'G:\\mock',
      projectPath: 'G:\\mock',
      sessions: [],
      streaming: false,
      pendingFirstMessage: null,
      pendingFirstAttachments: null,
      creatingSession: false,
    })
    const { editor, sendBtn, onSend } = setupWithStoreSend()
    deliverCommands([SKILL])

    // 待命态（sid=null）用户主动认领：生产回执形态（无 sessionId/browserId，tab 内带 tabId）
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    expect(editor.querySelector(CHIP_SELECTOR)).not.toBeNull()
    expect(guideTextNode(editor)!.nodeValue).toBe(SINGLE_TEXT)

    // 用户补写需求后点击发送（onSend 调 store.sendMessage，与 App attachments 传法一致）
    guideTextNode(editor)!.nodeValue = `${SINGLE_TEXT}帮我检查登录流程`
    const sentBody = serializeEditor(editor)
    fireEvent.input(editor)
    fireEvent.click(sendBtn)
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(editor.textContent).toBe('')

    // 懒创建回执：自动带新 sid 补发 claim；回执到达前编辑器保持为空
    dispatch({ op: 'createSession', sessionId: 'sess_new', workspacePath: 'G:\\mock' })
    const claimReqs = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab')
    expect(claimReqs).toHaveLength(2)
    expect(claimReqs[1]).toMatchObject({ sessionId: 'sess_new', browserId: 'b1', tabId: 't1' })
    expect(editor.textContent).toBe('')
    expect(sentRequests.filter((r) => r.op === 'send')).toHaveLength(1)
    expect(sentRequests.find((r) => r.op === 'send')).toMatchObject({
      sessionId: 'sess_new',
      text: sentBody,
    })

    // 自动补绑定回执到达（旧格式无 requestId 也兼容）
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })

    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
    expect(guideTextNode(editor)).toBeNull()
    expect(editor.textContent).toBe('')
    expect(useStore.getState().queuedMessages).toEqual([])
    expect(sentRequests.filter((r) => r.op === 'send')).toHaveLength(1)
    expect(useStore.getState().extensionClaims).toEqual({ b1: 't1' })
    expect(useStore.getState().browserSessionStatus?.claims).toEqual([
      expect.objectContaining({ browserId: 'b1', tabId: 't1' }),
    ])
  })

  it('自动补绑定回执迟到且已有新草稿：不污染新草稿；用户再次主动认领仍插入指引', () => {
    useStore.setState({
      currentSessionId: null,
      currentWorkspacePath: 'G:\\mock',
      activeWorkspacePath: 'G:\\mock',
      projectPath: 'G:\\mock',
      sessions: [],
      streaming: false,
      pendingFirstMessage: null,
      pendingFirstAttachments: null,
      creatingSession: false,
    })
    const { editor, sendBtn } = setupWithStoreSend()
    deliverCommands([SKILL])

    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    const standbyReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: standbyReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    guideTextNode(editor)!.nodeValue = `${SINGLE_TEXT}帮我检查登录流程`
    fireEvent.input(editor)
    fireEvent.click(sendBtn)
    dispatch({ op: 'createSession', sessionId: 'sess_new', workspacePath: 'G:\\mock' })

    const claimReqs = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab')
    const autoReq = claimReqs[1]
    expect(autoReq?.requestId).toEqual(expect.any(String))
    expect(autoReq.requestId).not.toBe(standbyReq.requestId)

    // 自动补绑定回执到达前，用户已在新会话输入自己的草稿
    editor.textContent = '我自己的新草稿'
    fireEvent.input(editor)
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: autoReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    expect(editor.textContent).toBe('我自己的新草稿')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
    expect(guideTextNode(editor)).toBeNull()
    expect(useStore.getState().extensionClaims).toEqual({ b1: 't1' })

    // 真正用户再次主动认领：仍按主动意图插入指引并保留新草稿
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't2')
    })
    const activeReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: activeReq.requestId,
      tab: { tabId: 't2', title: '标签二', url: 'https://b.example' },
    })
    expect(editor.querySelector(CHIP_SELECTOR)).not.toBeNull()
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${MULTI_2_TEXT}我自己的新草稿`,
    )
  })

  it('自动补绑与用户主动认领并发：自动回执不产生指引且不清除新 pending，主动回执正常插入', () => {
    useStore.setState({
      currentSessionId: null,
      currentWorkspacePath: 'G:\\mock',
      activeWorkspacePath: 'G:\\mock',
      projectPath: 'G:\\mock',
      sessions: [],
      streaming: false,
      pendingFirstMessage: null,
      pendingFirstAttachments: null,
      creatingSession: false,
    })
    const { editor, sendBtn } = setupWithStoreSend()
    deliverCommands([SKILL])
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    const standbyReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: standbyReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    guideTextNode(editor)!.nodeValue = `${SINGLE_TEXT}帮我检查登录流程`
    fireEvent.input(editor)
    fireEvent.click(sendBtn)
    dispatch({ op: 'createSession', sessionId: 'sess_new', workspacePath: 'G:\\mock' })
    const autoReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab')[1]

    // 自动补绑定在途时，用户又主动认领另一标签（覆盖单一 pending）
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't2')
    })
    const activeReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    expect(useStore.getState().extensionPendingContext).toMatchObject({
      browserId: 'b1',
      tabId: 't2',
      requestId: activeReq.requestId,
    })

    // 自动补绑定回执先到：按 requestId 关联为自动来源，不插指引、不清用户新 pending
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: autoReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    expect(editor.textContent).toBe('')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
    expect(useStore.getState().extensionPendingContext).toMatchObject({
      browserId: 'b1',
      tabId: 't2',
      requestId: activeReq.requestId,
    })

    // 用户主动认领回执随后到：正常插入指引并清 pending
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: activeReq.requestId,
      tab: { tabId: 't2', title: '标签二', url: 'https://b.example' },
    })
    expect(useStore.getState().extensionPendingContext).toBeNull()
    expect(editor.querySelector(CHIP_SELECTOR)).not.toBeNull()
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${MULTI_2_TEXT}`,
    )
    expect(useStore.getState().browserSessionStatus?.claims).toHaveLength(2)
  })

  it('待命期主动认领请求在新建会话后才回执：视为过期，不向新会话草稿插入指引', () => {
    useStore.setState({
      currentSessionId: null,
      currentWorkspacePath: 'G:\\mock',
      activeWorkspacePath: 'G:\\mock',
      projectPath: 'G:\\mock',
      sessions: [],
      streaming: false,
      pendingFirstMessage: null,
      pendingFirstAttachments: null,
      creatingSession: false,
    })
    const { editor, sendBtn } = setupWithStoreSend()
    deliverCommands([SKILL])

    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    const standbyReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    editor.textContent = '帮我检查登录流程'
    fireEvent.input(editor)
    fireEvent.click(sendBtn)
    dispatch({ op: 'createSession', sessionId: 'sess_new', workspacePath: 'G:\\mock' })
    // 待命认领回执尚未到达，建会话时未捕获到 extensionClaims，不会自动补绑定
    expect(sentRequests.filter((r) => r.op === 'browserExtensionClaimTab')).toHaveLength(1)

    editor.textContent = '新草稿'
    fireEvent.input(editor)
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: standbyReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    expect(editor.textContent).toBe('新草稿')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
    expect(guideTextNode(editor)).toBeNull()
    expect(useStore.getState().browserClaimGuide).toBeNull()
  })

  it('自动补绑定失败仍展示错误并清 pending，不插指引', () => {
    useStore.setState({
      currentSessionId: null,
      currentWorkspacePath: 'G:\\mock',
      activeWorkspacePath: 'G:\\mock',
      projectPath: 'G:\\mock',
      sessions: [],
      streaming: false,
      pendingFirstMessage: null,
      pendingFirstAttachments: null,
      creatingSession: false,
    })
    const { editor, sendBtn } = setupWithStoreSend()
    deliverCommands([SKILL])
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    const standbyReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    dispatch({
      op: 'browserExtensionClaimTab',
      ok: true,
      requestId: standbyReq.requestId,
      tab: { tabId: 't1', title: '标签一', url: 'https://a.example' },
    })
    guideTextNode(editor)!.nodeValue = `${SINGLE_TEXT}帮我检查登录流程`
    fireEvent.input(editor)
    fireEvent.click(sendBtn)
    dispatch({ op: 'createSession', sessionId: 'sess_new', workspacePath: 'G:\\mock' })
    const autoReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab')[1]

    dispatch({
      op: 'browserExtensionClaimTab',
      ok: false,
      requestId: autoReq.requestId,
      error: 'claim failed',
    })
    expect(useStore.getState().browserError).toBe('claim failed')
    expect(useStore.getState().extensionPendingTab).toBeNull()
    expect(useStore.getState().extensionPendingContext).toBeNull()
    expect(editor.textContent).toBe('')
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()
  })
})

describe('InputBox 认领指引技能清单懒加载兜底', () => {
  it('清单未加载：认领时直发 listCommands，回包后补插带 path 的 chip', () => {
    const { editor } = setup()
    claimTab('b1', 't1')

    expect(sentRequests.some((r) => r.op === 'listCommands')).toBe(true)
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()

    deliverCommands([SKILL, { name: 'review', kind: 'command', description: '代码评审' }])
    const chip = editor.querySelector(CHIP_SELECTOR)
    expect(chip).not.toBeNull()
    expect(chip!.getAttribute('data-path')).toBe(SKILL.path)
    expect(chip!.getAttribute('data-tip')).toContain(SKILL.path)
    expect(serializeEditor(editor)).toBe(
      `${skillRefText(BROWSER_CLAIM_GUIDE_SKILL, SKILL.path)} ${SINGLE_TEXT}`,
    )
  })

  it('清单响应没有该技能：插入裸名 chip 兜底（序列化 $browser-use:control-browser）', () => {
    const { editor } = setup()
    claimTab('b1', 't1')
    deliverCommands([{ name: 'review', kind: 'command', description: '代码评审' }])

    const chip = editor.querySelector(CHIP_SELECTOR)
    expect(chip).not.toBeNull()
    expect(chip!.getAttribute('data-path')).toBeNull()
    expect(guideTextNode(editor)!.nodeValue).toBe(SINGLE_TEXT)
    expect(serializeEditor(editor)).toBe(`$${BROWSER_CLAIM_GUIDE_SKILL} ${SINGLE_TEXT}`)
  })

  it('清单回包前连续认领：只保留最新一次同步，只发一次 listCommands，回包后只插一条多标签指引', () => {
    const { editor } = setup()
    claimTab('b1', 't1')
    claimTab('b1', 't2')

    expect(sentRequests.filter((r) => r.op === 'listCommands').length).toBe(1)
    expect(editor.querySelector(CHIP_SELECTOR)).toBeNull()

    deliverCommands([SKILL])
    expect(editor.querySelectorAll(CHIP_SELECTOR).length).toBe(1)
    expect(guideTextNode(editor)!.nodeValue).toBe(MULTI_2_TEXT)
  })
})

describe('认领指引推导（deriveBrowserClaimGuide）', () => {
  it('多浏览器短名归一、去重并按 Chrome / Edge 稳定排序', () => {
    expect(
      deriveBrowserClaimGuide(
        [
          { browserId: 'b2', tabId: 't3' },
          { browserId: 'b1', tabId: 't1' },
          { browserId: 'b1', tabId: 't1' },
          { browserId: 'b1', tabId: 't2' },
        ],
        CONNECTIONS,
      ),
    ).toEqual({ count: 3, browserLabel: 'Chrome / Edge' })
  })

  it('claims 缺失回退 extensionClaims；缺连接名回退原始 browserName / Chromium，不产生空串', () => {
    expect(
      deriveBrowserClaimGuide([], CONNECTIONS, { b1: 't1', b2: 't2', bX: undefined, bY: '' }),
    ).toEqual({ count: 2, browserLabel: 'Chrome / Edge' })
    expect(
      deriveBrowserClaimGuide([{ browserId: 'unknown', browserName: '', tabId: 't9' }], CONNECTIONS),
    ).toEqual({ count: 1, browserLabel: 'Chromium' })
    expect(
      deriveBrowserClaimGuide([{ browserId: 'bx', browserName: ' Brave ', tabId: 'tx' }], CONNECTIONS),
    ).toEqual({ count: 1, browserLabel: 'Brave' })
  })
})

describe('store 认领指引回执层', () => {
  it('claim/release 成功产生正确 count/browserLabel/action 且 seq 单调递增', () => {
    claimTab('b1', 't1')
    const g1 = useStore.getState().browserClaimGuide!
    expect(g1).toMatchObject({ count: 1, browserLabel: 'Chrome', action: 'claim' })

    claimTab('b1', 't2')
    const g2 = useStore.getState().browserClaimGuide!
    expect(g2).toMatchObject({ count: 2, browserLabel: 'Chrome', action: 'claim' })
    expect(g2.seq).toBeGreaterThan(g1.seq)

    claimTab('b2', 't3')
    const g3 = useStore.getState().browserClaimGuide!
    expect(g3).toMatchObject({ count: 3, browserLabel: 'Chrome / Edge', action: 'claim' })

    releaseTab('b1', 't1')
    const g4 = useStore.getState().browserClaimGuide!
    expect(g4).toMatchObject({ count: 2, browserLabel: 'Chrome / Edge', action: 'release' })
    expect(g4.seq).toBeGreaterThan(g3.seq)

    releaseTab('b1', 't2')
    const g5 = useStore.getState().browserClaimGuide!
    expect(g5).toMatchObject({ count: 1, browserLabel: 'Edge', action: 'release' })

    releaseTab('b2', 't3')
    const g6 = useStore.getState().browserClaimGuide!
    expect(g6).toMatchObject({ count: 0, browserLabel: '', action: 'release' })
    expect(g6.seq).toBeGreaterThan(g5.seq)
  })

  it('无 requestId 且无 pending 的兼容回执（回执自带目标）在活跃会话仍产生指引', () => {
    dispatch({
      op: 'browserExtensionClaimed',
      ok: true,
      browserId: 'b1',
      tabId: 't1',
    })
    expect(useStore.getState().browserClaimGuide).toMatchObject({
      count: 1,
      browserLabel: 'Chrome',
      action: 'claim',
    })
    expect(useStore.getState().extensionClaims).toEqual({ b1: 't1' })
  })

  it('无 requestId 但明确关联待命的 pending 在会话建立后回执过期，不产生指引', () => {
    useStore.setState({
      currentSessionId: null,
      extensionPendingTab: 'b1:t1',
      extensionPendingContext: { browserId: 'b1', tabId: 't1', sessionId: null },
      browserClaimGuide: null,
    })
    useStore.setState({ currentSessionId: 'sess_new' })
    dispatch({
      op: 'browserExtensionClaimed',
      ok: true,
      tab: { tabId: 't1' },
    })
    expect(useStore.getState().browserClaimGuide).toBeNull()
    expect(useStore.getState().extensionPendingContext).toBeNull()
  })

  it('带 requestId 但无在途登记的 release 回执：整帧忽略，不清当前会话横幅', () => {
    useStore.setState({
      browserSessionStatus: {
        sessionId: 'sess_cur',
        ok: true,
        debuggerAttached: true,
        claims: [
          { browserId: 'b1', tabId: 't1', debuggerAttached: true },
          { browserId: 'b2', tabId: 't3', debuggerAttached: true },
        ],
      },
      extensionClaims: { b1: 't1', b2: 't3' },
      browserError: null,
    })
    dispatch({
      op: 'browserExtensionReleaseTab',
      ok: true,
      requestId: 'unknown-release-id',
    })
    expect(useStore.getState().browserSessionStatus?.claims).toHaveLength(2)
    expect(useStore.getState().extensionClaims).toEqual({ b1: 't1', b2: 't3' })
    expect(useStore.getState().browserClaimGuide).toBeNull()
    expect(useStore.getState().browserError).toBeNull()
  })

  it('带 requestId 的过期失败回执：不写当前会话错误/claims，不清其他当前 pending', () => {
    useStore.setState({ currentSessionId: null })
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't1')
    })
    const staleReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    useStore.setState({ currentSessionId: 'sess_new' })
    act(() => {
      useStore.getState().claimBrowserExtensionTab('b1', 't2')
    })
    const activeReq = sentRequests.filter((r) => r.op === 'browserExtensionClaimTab').at(-1)!
    useStore.setState({
      extensionClaims: { b1: 't1' },
      browserSessionStatus: {
        sessionId: 'sess_new',
        ok: true,
        debuggerAttached: true,
        claims: [{ browserId: 'b1', tabId: 't1', debuggerAttached: true }],
      },
      browserError: null,
    })

    dispatch({
      op: 'browserExtensionClaimTab',
      ok: false,
      requestId: staleReq.requestId,
      error: 'old standby failure',
    })
    expect(useStore.getState().browserError).toBeNull()
    expect(useStore.getState().extensionClaims).toEqual({ b1: 't1' })
    expect(useStore.getState().extensionPendingContext).toMatchObject({
      browserId: 'b1',
      tabId: 't2',
      requestId: activeReq.requestId,
    })
  })

  it('stale 回执与失败回执不产生新指引信号', () => {
    claimTab('b1', 't1')
    const before = useStore.getState().browserClaimGuide
    expect(before).not.toBeNull()

    // 跨会话迟到回执（stale）
    claimTab('b1', 't2', { sessionId: 'sess_other' })
    expect(useStore.getState().browserClaimGuide).toBe(before)

    // 失败回执
    dispatch({
      op: 'browserExtensionClaimed',
      ok: false,
      browserId: 'b1',
      tabId: 't2',
      sessionId: 'sess_cur',
      error: 'claim failed',
    })
    expect(useStore.getState().browserClaimGuide).toBe(before)

    // 交还 stale
    releaseTab('b1', 't1', { sessionId: 'sess_other' })
    expect(useStore.getState().browserClaimGuide).toBe(before)
  })
})