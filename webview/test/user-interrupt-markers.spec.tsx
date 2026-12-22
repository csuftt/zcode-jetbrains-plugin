/**
 * 用户主动中断提示（暗红小字）：
 *   1. 实时 stopStreaming：立即标记当前助手段，发送 stop
 *   2. 快照中断标记：interrupt_marker 归属前一条助手行，经 step 合并保留并落 KV
 *   3. 服务端未回传标记/冷读：按点击停止时刻兜底定位最终助手 id 并持久化
 *   4. 新用户轮已开始且助手尚未输出时不误标上一轮
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: () => {},
}))

import '@/i18n/config'
import { MessageBubble } from '@/components/MessageBubble'
import { handleResponse, useStore, resetTurnEndGuardsForTest } from '@/store/useStore'
import {
  markSnapshotUserInterruptions,
  pickActiveAssistantForStop,
  readUserInterruptMarkers,
} from '@/utils/userInterruptMarkers'
import type { MessageInfo, ZCodeMessage, ToolPart } from '@/types/messages'

const SID = 'sess_user_interrupt'
const CREATED = 1787283860314

function toolPart(callID: string): ToolPart {
  return {
    type: 'tool',
    callID,
    tool: 'Read',
    state: { status: 'completed', title: `工具${callID}`, input: {}, output: 'ok' },
  }
}

function userMsg(id: string, text: string, created = CREATED): ZCodeMessage {
  return {
    info: { id, sessionID: SID, role: 'user', time: { created } } as MessageInfo,
    parts: [{ type: 'text', text }],
  }
}

function assistantMsg(
  id: string,
  created: number,
  parts: ZCodeMessage['parts'],
  extraInfo: Partial<MessageInfo> = {},
): ZCodeMessage {
  return {
    info: {
      id,
      sessionID: SID,
      role: 'assistant',
      time: { created, completed: created + 2000 },
      ...extraInfo,
    } as MessageInfo,
    parts,
  }
}

function interruptMarkerMsg(id: string, created: number): ZCodeMessage {
  return {
    info: {
      id,
      sessionID: SID,
      role: 'user',
      time: { created },
      synthetic: true,
      visibility: 'model-only',
      metadata: { source: 'interrupt_marker', runtimeMessage: { source: 'interrupt_marker' } },
      semantics: {
        origin: 'agent_runtime',
        kind: 'system_reminder',
        source: 'interrupt_marker',
        uiVisibility: 'hidden',
      },
    } as MessageInfo,
    parts: [{ type: 'text', text: '[Request interrupted by user]', synthetic: true }],
  }
}

const hint = () => document.querySelector('.msg__user-interrupted')

beforeEach(() => {
  cleanup()
  resetTurnEndGuardsForTest()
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
    currentWorkspacePath: 'G:\\mock',
    messages: [],
    streaming: false,
    streamingMessageId: null,
    waitingSince: null,
    compacting: false,
    queuedMessages: [],
    steerPending: null,
    steeredMessageIds: [],
    userInterruptedMessageIds: [],
    subagents: [],
    agents: [],
    subagentActivities: [],
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('用户主动中断提示', () => {
  it('带用户中断标记的助手消息渲染暗红提示；普通消息不渲染', () => {
    render(<MessageBubble message={assistantMsg('a1', CREATED, [{ type: 'text', text: '执行到一半' }], { userInterrupted: true })} />)
    expect(hint()).toBeTruthy()
    expect(hint()!.textContent).toContain('用户已中断本轮')
    expect(hint()!.querySelector('.codicon-circle-slash')).toBeTruthy()
    cleanup()
    render(<MessageBubble message={assistantMsg('a2', CREATED, [{ type: 'text', text: '正常完成' }])} />)
    expect(hint()).toBeNull()
  })

  it('step 行合并后保留快照 interrupt_marker 标记，并落本地持久集合', () => {
    const raw: ZCodeMessage[] = [
      userMsg('u1', '开始任务'),
      assistantMsg('a1', CREATED, [{ type: 'step-start' }, { type: 'text', text: '阶段进展' }, toolPart('t1')], { parentMessageId: 'u1' }),
      assistantMsg('a2', CREATED + 1000, [{ type: 'step-start' }, toolPart('t2')], { parentMessageId: 'u1' }),
      interruptMarkerMsg('marker1', CREATED + 1500),
      userMsg('u2', '下一个问题', CREATED + 5000),
    ]
    handleResponse(
      { op: 'messages', sessionId: SID, messages: raw } as never,
      useStore.setState,
      useStore.getState,
    )
    const assistant = useStore.getState().messages.find((m) => m.info.role === 'assistant')!
    expect(assistant.info.id).toBe('a1')
    expect(assistant.info.userInterrupted).toBe(true)
    expect(useStore.getState().messages.some((m) => m.info.id === 'marker1')).toBe(false)
    expect(useStore.getState().userInterruptedMessageIds).toContain('a1')
    expect(readUserInterruptMarkers()).toContain('a1')
  })

  it('interrupt_marker 前面隔着新用户消息时不误标上一轮助手', () => {
    const raw: ZCodeMessage[] = [
      userMsg('u1', '第一轮'),
      assistantMsg('a1', CREATED, [{ type: 'text', text: '已完成上一轮' }]),
      userMsg('u2', '第二轮', CREATED + 5000),
      interruptMarkerMsg('marker_new_turn', CREATED + 6000),
    ]
    handleResponse(
      { op: 'messages', sessionId: SID, messages: raw } as never,
      useStore.setState,
      useStore.getState,
    )
    const assistant = useStore.getState().messages.find((m) => m.info.role === 'assistant')!
    expect(assistant.info.id).toBe('a1')
    expect(assistant.info.userInterrupted).toBeUndefined()
    expect(useStore.getState().userInterruptedMessageIds).toEqual([])
  })

  it('stopStreaming 立即标记当前流式助手；快照缺 marker 时按点击时刻兜底落盘', () => {
    const stopAt = Date.now()
    const live = assistantMsg('stream_live', stopAt - 1000, [
      { type: 'text', text: '执行中' },
      toolPart('t1'), toolPart('t2'), toolPart('t3'),
    ], { turnId: 'turn_live' })
    useStore.setState({
      messages: [userMsg('u1', '开始'), live],
      streaming: true,
      streamingMessageId: 'stream_live',
    })

    useStore.getState().stopStreaming()
    const marked = useStore.getState().messages.find((m) => m.info.id === 'stream_live')!
    expect(marked.info.userInterrupted).toBe(true)
    // 模拟 stopped 应答清掉流式态，随后权威快照正常落地
    useStore.setState({ streaming: false, streamingMessageId: null })

    const finalMsg = assistantMsg('msg_final', stopAt - 1200, [
      { type: 'text', text: '执行中' },
      toolPart('t1'), toolPart('t2'), toolPart('t3'),
    ])
    handleResponse(
      { op: 'messages', sessionId: SID, messages: [userMsg('u1', '开始'), finalMsg] } as never,
      useStore.setState,
      useStore.getState,
    )
    const assistant = useStore.getState().messages.find((m) => m.info.id === 'msg_final')!
    expect(assistant.info.userInterrupted).toBe(true)
    expect(useStore.getState().userInterruptedMessageIds).toContain('msg_final')
    expect(readUserInterruptMarkers()).toContain('msg_final')
  })

  it('持久化 id 在无服务端 marker 的冷快照里仍触发提示', () => {
    useStore.setState({ userInterruptedMessageIds: ['msg_cold'] })
    render(<MessageBubble message={assistantMsg('msg_cold', CREATED, [{ type: 'text', text: '冷恢复内容' }])} />)
    expect(hint()).toBeTruthy()
    expect(hint()!.textContent).toContain('用户已中断本轮')
  })

  it('自动压缩/编辑重放等系统 stop 同刻的 marker 不冒充用户中断', () => {
    const raw: ZCodeMessage[] = [
      userMsg('u1', '开始'),
      assistantMsg('a1', CREATED, [{ type: 'text', text: '执行中' }]),
      interruptMarkerMsg('marker_sys', CREATED + 2000),
    ]
    const marked = markSnapshotUserInterruptions(raw, {
      steeredIds: [],
      systemStoppedAt: CREATED + 2100,
    })
    expect(marked.find((m) => m.info.id === 'a1')!.info.userInterrupted).toBeUndefined()
    // 远离系统停止时刻的真实用户中断标记仍正常生效
    const farMarker = markSnapshotUserInterruptions(raw, {
      steeredIds: [],
      systemStoppedAt: CREATED - 60_000,
    })
    expect(farMarker.find((m) => m.info.id === 'a1')!.info.userInterrupted).toBe(true)
  })

  it('stop 定位：steer 后按旧段标记，新用户轮等待助手输出时不标记上一轮', () => {
    const oldAssistant = assistantMsg('a_old', CREATED, [{ type: 'text', text: '上一轮' }])
    const steerUser = userMsg('u_steer', '中途引导', CREATED + 100)
    expect(pickActiveAssistantForStop([oldAssistant, steerUser], null, ['u_steer'])).toBe(0)
    const newUser = userMsg('u_new', '新一轮', CREATED + 200)
    expect(pickActiveAssistantForStop([oldAssistant, newUser], null, [])).toBe(-1)
  })
})