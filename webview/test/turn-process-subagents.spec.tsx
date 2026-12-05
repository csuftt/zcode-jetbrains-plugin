/**
 * 完成轮折叠栏的「后台还有活」徽标（issue #59）：
 * 主回合已结束、执行过程自动折叠时，子代理卡片与后台 Bash 卡片整个被折进去，外层看着像任务停了。
 * 折叠栏条尾挂转圈徽标：子代理与后台命令各按运行中的个数显示（同时有用「·」连起来）；
 * 子代理状态判定与子代理卡片同源（含防降级），后台命令与状态面板「任务」tab 同源。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  // setPersisted → scheduleKvFlush 首行调 isInJcef()，缺导出会 TypeError
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { MessageBubble } from '@/components/MessageBubble'
import { useStore } from '@/store/useStore'
import type { ZCodeMessage, MessagePart, ToolPart } from '@/types/messages'

function agentPart(callID: string): ToolPart {
  return {
    type: 'tool',
    callID,
    tool: 'Agent',
    state: {
      status: 'completed',
      title: `子代理 ${callID}`,
      input: { prompt: `探索任务 ${callID}` },
      output: '已在后台启动',
    },
  }
}

function assistantMsg(parts: MessagePart[]): ZCodeMessage {
  const created = 1787283860314
  return {
    info: { id: 'm_a1', sessionID: 's1', role: 'assistant', time: { created, completed: created + 41_000 } },
    parts,
  }
}

const CONCLUSION = '我正在并行探索，等结果回来后我会整理实现方案'
const running = (id: string) => ({ childSessionId: `s-${id}`, toolCallId: id, status: 'running' })
const ended = (id: string) => ({ childSessionId: `s-${id}`, toolCallId: id, status: 'completed' })

const badge = () => document.querySelector('.msg__process-bar-subagents')
const msg = () =>
  assistantMsg([agentPart('c1'), agentPart('c2'), agentPart('c3'), { type: 'text', text: CONCLUSION }])

describe('折叠栏子代理运行徽标', () => {
  /** 此环境 jsdom 的 window.localStorage 是无方法的空壳对象，装内存实现供 persist 通道用
   *  （「自动折叠执行过程」默认开 → 完成轮默认折叠）*/
  const memStore = new Map<string, string>()
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = () => {}
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
        setItem: (k: string, v: string) => void memStore.set(k, String(v)),
        removeItem: (k: string) => void memStore.delete(k),
        clear: () => void memStore.clear(),
      },
    })
    memStore.clear()
    useStore.setState({
      subagents: [],
      agents: [],
      subagentActivities: [],
      currentSessionId: 's1',
      backgroundWorksBySession: {},
      backgroundWorksFromTranscript: [],
      deliveredWorkStatuses: new Map(),
    })
  })
  afterEach(cleanup)

  /** 发起后台命令的 Bash 工具行：输出是官方后台化确认，带 exec_ 任务 ID */
  function bashPart(callID: string, workId: string): ToolPart {
    return {
      type: 'tool',
      callID,
      tool: 'Bash',
      state: {
        status: 'completed',
        title: '跑测试',
        input: { command: 'npm test' },
        output: `Command running in background with ID: ${workId}`,
      },
    }
  }
  const W1 = 'exec_11111111-1111-4111-8111-111111111111'
  const W2 = 'exec_22222222-2222-4222-8222-222222222222'
  const bgMsg = () => assistantMsg([bashPart('b1', W1), bashPart('b2', W2), { type: 'text', text: CONCLUSION }])
  const work = (workId: string, status: 'running' | 'resultPending' | 'ended'): import('@/types/messages').BackgroundWorkSummary => ({
    workId,
    kind: 'bash',
    title: 'npm test',
    status,
    startedAt: 1,
  })

  it('主回合已结束、子代理仍在后台运行：折叠栏挂徽标，写明运行中的个数', () => {
    useStore.setState({ subagents: [running('c1'), running('c2'), ended('c3')] })
    render(<MessageBubble message={msg()} />)
    // 主回合已完成 → 过程折叠，子代理卡片不在 DOM（外层不可见的根源）
    expect(document.querySelectorAll('.msg--assistant .tool-card')).toHaveLength(0)
    expect(badge()).toBeTruthy()
    expect(badge()!.textContent).toContain('2 个子代理运行中')
    expect(badge()!.querySelector('.codicon-loading')).toBeTruthy()
    // 折叠栏本体照常
    expect(document.querySelector('.msg__process-bar')!.textContent).toContain('执行过程')
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
  })

  it('子代理全部结束后徽标消失', () => {
    useStore.setState({ subagents: [running('c1'), ended('c2'), ended('c3')] })
    render(<MessageBubble message={msg()} />)
    expect(badge()).toBeTruthy()
    act(() => { useStore.setState({ subagents: [ended('c1'), ended('c2'), ended('c3')] }) })
    expect(badge()).toBeNull()
  })

  it('本地已终态时不被过期的 RPC running 盖回（防降级，与子代理卡片同源）', () => {
    useStore.setState({
      subagents: [running('c1'), ended('c2'), ended('c3')],
      agents: [{ description: '探索 c1', status: 'completed', callID: 'c1' }],
    })
    render(<MessageBubble message={msg()} />)
    expect(badge()).toBeNull()
  })

  it('没有子代理调用的轮次不渲染徽标', () => {
    useStore.setState({ subagents: [running('c-other')] })
    render(<MessageBubble message={assistantMsg([agentPart('c1'), { type: 'text', text: CONCLUSION }])} />)
    // c-other 不属于本轮
    expect(badge()).toBeNull()
    render(
      <MessageBubble
        message={assistantMsg([{ type: 'tool', callID: 'r1', tool: 'Read', state: { status: 'completed', title: '读文件', input: {}, output: '' } }, { type: 'text', text: CONCLUSION }])}
      />,
    )
    expect(badge()).toBeNull()
  })

  it('本轮发起的后台命令仍在运行：徽标写明个数；与子代理同时有用「·」连起来', () => {
    useStore.setState({
      backgroundWorksBySession: { s1: [work(W1, 'running'), work(W2, 'resultPending')] },
    })
    render(<MessageBubble message={bgMsg()} />)
    // resultPending 是跑完待投递，不算运行中
    expect(badge()!.textContent).toContain('1 个后台命令运行中')
    expect(badge()!.textContent).not.toContain('子代理')

    useStore.setState({ subagents: [running('c1'), running('c2'), ended('c3')] })
    render(<MessageBubble message={assistantMsg([agentPart('c1'), agentPart('c2'), agentPart('c3'), bashPart('b1', W1), { type: 'text', text: CONCLUSION }])} />)
    const all = document.querySelectorAll('.msg__process-bar-subagents')
    expect(all[1].textContent).toBe('2 个子代理运行中 · 1 个后台命令运行中')
    // 一段提示只挂一个转圈图标
    expect(all[1].querySelectorAll('.codicon-loading')).toHaveLength(1)
  })

  it('后台命令结束后徽标上这一段消失', () => {
    useStore.setState({ backgroundWorksBySession: { s1: [work(W1, 'running'), work(W2, 'running')] } })
    render(<MessageBubble message={bgMsg()} />)
    expect(badge()!.textContent).toContain('2 个后台命令运行中')
    act(() => { useStore.setState({ backgroundWorksBySession: { s1: [work(W1, 'ended'), work(W2, 'resultPending')] } }) })
    expect(badge()).toBeNull()
  })

  it('没后台化的 Bash 调用、别的会话的后台任务都不算', () => {
    useStore.setState({ backgroundWorksBySession: { s1: [work(W1, 'running')] } })
    render(
      <MessageBubble
        message={assistantMsg([
          { type: 'tool', callID: 'b0', tool: 'Bash', state: { status: 'completed', title: '同步命令', input: {}, output: 'done' } },
          { type: 'text', text: CONCLUSION },
        ])}
      />,
    )
    expect(badge()).toBeNull()
    // 本轮的 workId 在别的会话下运行：不属于当前会话
    useStore.setState({ backgroundWorksBySession: { s1: [], 's-other': [work(W2, 'running')] } })
    render(<MessageBubble message={assistantMsg([bashPart('b2', W2), { type: 'text', text: CONCLUSION }])} />)
    expect(badge()).toBeNull()
  })
})
