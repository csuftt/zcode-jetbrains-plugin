/**
 * 无结论段默认展开的跨轮通用规则：
 * 仅最新一轮助手保留无结论默认展开；出现后续助手轮次后，旧段自动折叠。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  sendToJava: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ChatView } from '@/components/ChatView'
import { mergeTurnMessages } from '@/utils/mergeTurnMessages'
import type { ZCodeMessage, ToolPart } from '@/types/messages'

class IOStub { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
;(globalThis as Record<string, unknown>).IntersectionObserver = IOStub
;(globalThis as Record<string, unknown>).ResizeObserver = IOStub

const SID = 'sess_fold_seq'
const CREATED = 1787283860314

function toolPart(callID: string, tool = 'Read'): ToolPart {
  return {
    type: 'tool',
    callID,
    tool,
    state: { status: 'completed', title: `工具${callID}`, input: {}, output: 'ok' },
  }
}

function userMsg(id: string, text: string, created: number): ZCodeMessage {
  return {
    info: { id, sessionID: SID, role: 'user', time: { created } },
    parts: [{ type: 'text', text }],
  }
}

function assistantMsg(
  id: string,
  created: number,
  parts: ZCodeMessage['parts'],
): ZCodeMessage {
  return {
    info: { id, sessionID: SID, role: 'assistant', time: { created, completed: created + 10_000 } },
    parts,
  }
}

function stepAssistant(
  id: string,
  parentID: string,
  created: number,
  parts: ZCodeMessage['parts'],
): ZCodeMessage {
  return {
    info: {
      id,
      sessionID: SID,
      role: 'assistant',
      parentID,
      time: { created, completed: created + 2_000 },
    },
    parts: [{ type: 'step-start' }, ...parts],
  }
}

beforeEach(() => {
  cleanup()
  window.HTMLElement.prototype.scrollIntoView = () => {}
  const memStore = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
      setItem: (k: string, v: string) => void memStore.set(k, String(v)),
      removeItem: (k: string) => void memStore.delete(k),
      clear: () => void memStore.clear(),
    },
  })
  useStore.getState().init()
  useStore.setState({
    currentSessionId: SID,
    streaming: false,
    streamingMessageId: null,
    messages: [],
    subagents: [],
    agents: [],
    subagentActivities: [],
    goal: null,
    searchActive: false,
  })
})
afterEach(cleanup)

const processBars = () => [...document.querySelectorAll('.msg__process-bar')]
const toolCards = () => document.querySelectorAll('.msg--assistant .tool-card')

describe('跨轮折叠通用规则', () => {
  it('旧的无结论段已过一轮：自动折叠；最新无结论段保持展开', () => {
    const oldText = '旧一轮的进度说明'
    const latestText = '最新一轮的进度说明'
    const messages: ZCodeMessage[] = [
      userMsg('u1', '第一轮', CREATED),
      assistantMsg('a1', CREATED + 1, [
        { type: 'text', text: oldText },
        toolPart('o1'), toolPart('o2', 'Bash'), toolPart('o3', 'Grep'),
      ]),
      userMsg('u2', '第二轮', CREATED + 20_000),
      assistantMsg('a2', CREATED + 20_001, [
        { type: 'text', text: latestText },
        toolPart('n1'), toolPart('n2', 'Bash'), toolPart('n3', 'Grep'),
      ]),
    ]
    render(<ChatView messages={messages} loading={false} waiting={false} streamingMessageId={null} />)

    const bars = processBars()
    expect(bars).toHaveLength(2)
    expect(bars[0].querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(bars[1].querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(document.body.textContent).not.toContain(oldText)
    expect(document.body.textContent).toContain(latestText)
    expect(toolCards()).toHaveLength(3)
  })

  it('旧的无结论段后面已有新结论轮次：旧段自动折叠', () => {
    const oldText = '已过轮次的进度说明'
    const conclusion = '新一轮最终结论'
    const messages: ZCodeMessage[] = [
      userMsg('u1', '第一轮', CREATED),
      assistantMsg('a1', CREATED + 1, [
        { type: 'text', text: oldText },
        toolPart('o1'), toolPart('o2', 'Bash'), toolPart('o3', 'Grep'),
      ]),
      userMsg('u2', '第二轮', CREATED + 20_000),
      assistantMsg('a2', CREATED + 20_001, [{ type: 'text', text: conclusion }]),
    ]
    render(<ChatView messages={messages} loading={false} waiting={false} streamingMessageId={null} />)

    const bars = processBars()
    expect(bars).toHaveLength(1)
    expect(bars[0].querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(document.body.textContent).not.toContain(oldText)
    expect(document.body.textContent).toContain(conclusion)
    expect(toolCards()).toHaveLength(0)
  })

  it('只有思考/工具、无正文的旧轮段（引导消息之前）也自动折叠', () => {
    const messages: ZCodeMessage[] = [
      userMsg('u1', '开始', CREATED),
      assistantMsg('a1', CREATED + 1, [
        { type: 'reasoning', text: '旧轮纯思考过程' },
        toolPart('o1'), toolPart('o2', 'Bash'),
      ]),
      userMsg('u2', '引导消息', CREATED + 20_000),
      assistantMsg('a2', CREATED + 20_001, [{ type: 'text', text: '最新轮结论' }]),
    ]
    render(<ChatView messages={messages} loading={false} waiting={false} streamingMessageId={null} />)

    const bars = processBars()
    expect(bars).toHaveLength(1)
    expect(bars[0].querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(bars[0].textContent).toContain('思考 1 次')
    expect(document.body.textContent).not.toContain('旧轮纯思考过程')
    expect(document.body.textContent).toContain('最新轮结论')
    expect(toolCards()).toHaveLength(0)
  })

  it('steer 引导后两段 step 合并为同一执行过程栏，不拆成两个折叠栏', () => {
    const steerUser: ZCodeMessage = {
      info: {
        id: 'u_steer',
        sessionID: SID,
        role: 'user',
        time: { created: CREATED + 15_000 },
        metadata: { inputPresentation: 'user_steer' },
      },
      parts: [{ type: 'text', text: '继续' }],
    }
    const raw: ZCodeMessage[] = [
      userMsg('u1', '开始', CREATED),
      stepAssistant('pre', 'u1', CREATED + 1, [
        { type: 'reasoning', text: '引导前思考' },
        toolPart('p1'), toolPart('p2', 'Bash'),
      ]),
      steerUser,
      stepAssistant('post1', 'u_steer', CREATED + 16_000, [
        { type: 'text', text: '引导后进度' },
        toolPart('q1'), toolPart('q2', 'Bash'), toolPart('q3', 'Grep'),
      ]),
      stepAssistant('post2', 'u1', CREATED + 20_000, [
        { type: 'reasoning', text: '引导后的续步思考' },
      ]),
      userMsg('u2', '下一轮', CREATED + 30_000),
      assistantMsg('a_final', CREATED + 30_001, [{ type: 'text', text: '下一轮结论' }]),
    ]
    const messages = mergeTurnMessages(raw)
    expect(messages.find((m) => m.info.id === 'post1')!.info.time.completed).toBe(CREATED + 22_000)
    render(<ChatView messages={messages} loading={false} waiting={false} streamingMessageId={null} />)

    const bars = processBars()
    expect(bars).toHaveLength(2)
    expect(bars[0].querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(bars[1].querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(bars[1].textContent).toContain('思考 1 次')
    expect(bars[1].textContent).toContain('3 个工具')
    expect(document.body.textContent).not.toContain('引导后进度')
    expect(document.body.textContent).not.toContain('引导后的续步思考')
    expect(document.body.textContent).toContain('下一轮结论')
  })

  it('仅一轮无结论执行过程：仍是最新一轮，默认展开', () => {
    const text = '当前轮次的进度说明'
    const messages: ZCodeMessage[] = [
      userMsg('u1', '第一轮', CREATED),
      assistantMsg('a1', CREATED + 1, [
        { type: 'text', text },
        toolPart('o1'), toolPart('o2', 'Bash'), toolPart('o3', 'Grep'),
      ]),
    ]
    render(<ChatView messages={messages} loading={false} waiting={false} streamingMessageId={null} />)
    expect(processBars()).toHaveLength(1)
    expect(processBars()[0].querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(document.body.textContent).toContain(text)
    expect(toolCards()).toHaveLength(3)
  })
})