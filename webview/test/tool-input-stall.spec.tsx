// @vitest-environment jsdom
/**
 * 工具参数流停不下来提示条测试（2026-11-25 GLM-5.3-Flash 参数流陷入循环的复盘）
 *
 * 覆盖：
 *   1. 判定（utils/toolInputStall）：inputRaw 还在累积的工具 part 才算「参数在流」；
 *      tool_call 到达后不再算；没有起点时间 / 没有流式消息 → null
 *   2. 不满阈值不渲染；满阈值渲染（文案含工具名与秒数），秒数随 tick 跳动
 *   3. 停止本轮 → store.stopStreaming（sendToJava op=stop）
 *   4. 参数流结束（tool_call 到达）/ 回合不再流式 → 提示条消失
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

const sendToJavaMock = vi.fn()
let streamBatchHandler: ((sid: string, events: unknown[]) => void) | null = null

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => {},
  onStreamEvent: () => {},
  onStreamBatch: (fn: (sid: string, events: unknown[]) => void) => { streamBatchHandler = fn },
  sendToJava: (...args: unknown[]) => sendToJavaMock(...args),
}))

import * as React from 'react'
import { useStore } from '@/store/useStore'
import { applyStreamEvent } from '@/utils/streamReducer'
import { TOOL_INPUT_STALL_MS, findStreamingToolInput } from '@/utils/toolInputStall'
import { ToolInputStallBanner } from '@/components/ToolInputStallBanner'
import type { StreamEvent, ToolPart, ZCodeMessage } from '@/types/messages'

const SID = 'sess_1'
const MID = 'msg_1'
const CALL = 'call_1'
const TOOL = 'mcp__zcgui-knowledge__kb_add'
/** 提示条里显示的是工具卡上的名字（toolDisplayName），不是原始的 mcp__ 名 */
const TOOL_LABEL = '知识库收录'
const T0 = 1795574016000

function ev(payload: Record<string, unknown>, timestamp = T0): StreamEvent {
  return { type: 'model.streaming', seq: 1, sessionId: SID, turnId: 'turn_1', timestamp, payload } as StreamEvent
}

function baseMessages(): ZCodeMessage[] {
  return [{ info: { role: 'assistant', id: MID, sessionID: SID, time: { created: 1 } }, parts: [] }] as ZCodeMessage[]
}

/** 参数流刚开始的消息：工具 part 由 tool_input_start 建立，inputRaw 在累积（归约器真实产出） */
function streamingMessages(): ZCodeMessage[] {
  let msgs = applyStreamEvent(
    baseMessages(),
    ev({ kind: 'tool_input_start', toolCallId: CALL, toolName: TOOL }),
    MID,
  ).messages
  for (let i = 0; i < 3; i++) {
    msgs = applyStreamEvent(
      msgs,
      ev({ kind: 'tool_input_delta', toolCallId: CALL, delta: '{"path":"a"}' }, T0 + i),
      MID,
    ).messages
  }
  return msgs
}

/** 写入类工具的参数流：content 大字段开始累积（lastInputAt 取 delta 到达时刻） */
function writeStreamingMessages(deltaAt: number): ZCodeMessage[] {
  let msgs = applyStreamEvent(
    baseMessages(),
    ev({ kind: 'tool_input_start', toolCallId: CALL, toolName: 'Write' }),
    MID,
  ).messages
  msgs = applyStreamEvent(
    msgs,
    ev({ kind: 'tool_input_delta', toolCallId: CALL, delta: '{"file_path":"a","content":"x' }, deltaAt),
    MID,
  ).messages
  return msgs
}

function setStateWith(messages: ZCodeMessage[], streaming = true) {
  act(() => {
    useStore.setState({
      currentSessionId: SID,
      streaming,
      streamingMessageId: streaming ? MID : null,
      messages,
    })
  })
}

function renderBanner() {
  return render(<ToolInputStallBanner onStop={useStore.getState().stopStreaming} />)
}

const banner = (container: HTMLElement) => container.querySelector('.tool-input-stall-banner')

beforeEach(() => {
  sendToJavaMock.mockClear()
  useStore.getState().init()
  useStore.setState({ connectionStatus: 'mock', currentWorkspacePath: 'G:\\mock', currentView: 'chat' })
  vi.useFakeTimers()
  // 参数流从 T0 开始；挂载时离阈值还差 1 秒
  vi.setSystemTime(new Date(T0 + TOOL_INPUT_STALL_MS - 1000))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('参数在流的判定', () => {
  it('inputRaw 还在累积的工具 part，带它的起点时刻', () => {
    expect(findStreamingToolInput(streamingMessages(), MID)).toEqual({
      callID: CALL,
      tool: TOOL,
      startedAt: T0,
      lastInputAt: T0 + 2,
    })
  })

  it('tool_call 到达后参数流结束 → null', () => {
    const done = applyStreamEvent(
      streamingMessages(),
      ev({ kind: 'tool_call', toolCallId: CALL, input: { path: 'a' } }, T0 + 5),
      MID,
    ).messages
    expect(findStreamingToolInput(done, MID)).toBeNull()
  })

  it('工具已开始/完成（inputRaw 残留）→ null：v4 流没有 tool_call 收尾，不能把残留当在途', () => {
    const msgs = streamingMessages()
    const part = msgs[0].parts[0] as ToolPart
    // input 已解析成对象（started/result 带来）→ 参数流结束
    msgs[0].parts = [{ ...part, state: { ...part.state, input: { path: 'a' } } }]
    expect(findStreamingToolInput(msgs, MID)).toBeNull()
    // input 省略时按 status 兜底：已不在 pending = 参数流结束
    msgs[0].parts = [{ ...part, state: { ...part.state, status: 'running' } }]
    expect(findStreamingToolInput(msgs, MID)).toBeNull()
  })

  it('started 带 input → 清掉残留 inputRaw（残留源头）', () => {
    const msgs = applyStreamEvent(
      streamingMessages(),
      {
        ...ev({}),
        type: 'tool.updated',
        payload: { kind: 'started', toolCallId: CALL, toolName: TOOL, input: { path: 'a' }, startedAt: T0 + 100 },
      },
      MID,
    ).messages
    const part = msgs[0].parts[0] as ToolPart
    expect(part.state.inputRaw).toBeUndefined()
    expect(part.state.input).toEqual({ path: 'a' })
    expect(part.state.status).toBe('running')
  })

  it('参数增量带 lastInputAt（写入类的增长停滞基准）', () => {
    expect(findStreamingToolInput(writeStreamingMessages(T0 + 7000), MID)).toEqual({
      callID: CALL,
      tool: 'Write',
      startedAt: T0,
      lastInputAt: T0 + 7000,
    })
  })

  it('同一消息里前面的工具已完成、后面的在流：取在流的那个', () => {
    let msgs = applyStreamEvent(
      streamingMessages(),
      ev({ kind: 'tool_call', toolCallId: CALL, input: { path: 'a' } }, T0 + 5),
      MID,
    ).messages
    msgs = applyStreamEvent(
      msgs,
      ev({ kind: 'tool_input_start', toolCallId: 'call_2', toolName: 'Write' }, T0 + 9000),
      MID,
    ).messages
    expect(findStreamingToolInput(msgs, MID)).toEqual({ callID: 'call_2', tool: 'Write', startedAt: T0 + 9000, lastInputAt: T0 + 9000 })
  })

  it('没有流式消息 / 找不到消息 → null', () => {
    expect(findStreamingToolInput(streamingMessages(), null)).toBeNull()
    expect(findStreamingToolInput(streamingMessages(), 'msg_other')).toBeNull()
  })

  it('part 没有起点时间 → null（无从计时，宁可不提示）', () => {
    const msgs = streamingMessages()
    const part = msgs[0].parts[0] as ToolPart
    msgs[0].parts = [{ ...part, state: { ...part.state, time: undefined } }]
    expect(findStreamingToolInput(msgs, MID)).toBeNull()
  })
})

describe('提示条', () => {
  it(`不满 ${TOOL_INPUT_STALL_MS / 1000} 秒不渲染`, () => {
    setStateWith(streamingMessages())
    const { container } = renderBanner()
    expect(banner(container)).toBeNull()
  })

  it(`满 ${TOOL_INPUT_STALL_MS / 1000} 秒渲染：文案含工具名与秒数，秒数随 tick 跳动`, () => {
    setStateWith(streamingMessages())
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(banner(container)).not.toBeNull()
    expect(screen.getByRole('note').textContent).toContain(TOOL_LABEL)
    expect(screen.getByRole('note').textContent).not.toContain(TOOL)
    expect(screen.getByRole('note').textContent).toContain(`${TOOL_INPUT_STALL_MS / 1000} 秒`)

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByRole('note').textContent).toContain(`${TOOL_INPUT_STALL_MS / 1000 + 2} 秒`)
  })

  it('停止本轮 → store.stopStreaming（发 stop）', () => {
    setStateWith(streamingMessages())
    renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(sendToJavaMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '停止本轮' }))
    expect(sendToJavaMock).toHaveBeenCalledTimes(1)
    expect(sendToJavaMock.mock.calls[0][0]).toEqual({ op: 'stop', sessionId: SID, taskIds: undefined })
  })

  it('参数流结束（tool_call 到达）→ 消失', () => {
    setStateWith(streamingMessages())
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(banner(container)).not.toBeNull()

    setStateWith(
      applyStreamEvent(
        useStore.getState().messages,
        ev({ kind: 'tool_call', toolCallId: CALL, input: { path: 'a' } }, T0 + TOOL_INPUT_STALL_MS),
        MID,
      ).messages,
    )
    expect(banner(container)).toBeNull()
  })

  it('写入类工具：持续增长超过阈值不提示，停滞满阈值才提示（没有新增内容）', () => {
    // 参数流已持续 5 分钟，但 10 秒前还有新增 = 正常写大文件
    vi.setSystemTime(new Date(T0 + 300_000))
    setStateWith(writeStreamingMessages(T0 + 290_000))
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(banner(container)).toBeNull()

    // 增量停止满 120 秒 → 疑似卡住，走写入类专属文案
    act(() => {
      vi.advanceTimersByTime(110_000)
    })
    expect(banner(container)).not.toBeNull()
    expect(screen.getByRole('note').textContent).toContain('没有新增内容')
  })

  it('写入类工具：完成（started 带 input）后消失', () => {
    vi.setSystemTime(new Date(T0 + 300_000))
    setStateWith(writeStreamingMessages(T0 + 290_000))
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(110_000)
    })
    expect(banner(container)).not.toBeNull()

    setStateWith(
      applyStreamEvent(
        useStore.getState().messages,
        {
          ...ev({}),
          type: 'tool.updated',
          payload: { kind: 'started', toolCallId: CALL, toolName: 'Write', input: { file_path: 'a' }, startedAt: T0 + 400_000 },
        },
        MID,
      ).messages,
    )
    expect(banner(container)).toBeNull()
  })

  it('回合不再流式 → 消失', () => {
    setStateWith(streamingMessages())
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(banner(container)).not.toBeNull()

    setStateWith(useStore.getState().messages, false)
    expect(banner(container)).toBeNull()
  })

  it('断网重试丢弃尾部（streamRecovery.updated）→ 残留参数流占位 part 清掉，横幅消失', () => {
    act(() => {
      useStore.setState({ currentSessionId: SID, messages: [], streaming: false, streamingMessageId: null })
    })
    renderBanner()
    act(() => {
      streamBatchHandler!(SID, [
        { type: 'turn.started', seq: 0, sessionId: SID, turnId: 'turn_1', timestamp: T0, payload: { messageId: MID } },
        ev({ kind: 'tool_input_start', toolCallId: CALL, toolName: 'Bash' }),
        ev({ kind: 'tool_input_delta', toolCallId: CALL, delta: '{"command":"git st' }, T0 + 1),
      ])
    })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.getByRole('note').textContent).toContain('运行命令')

    // CLI 重试前发尾丢弃：被丢弃尝试的参数流占位 part 清掉，横幅即时消失
    act(() => {
      streamBatchHandler!(SID, [
        {
          type: 'streamRecovery.updated',
          seq: 2,
          sessionId: SID,
          turnId: 'turn_1',
          timestamp: T0 + 2000,
          payload: {
            assistantMessageId: MID,
            discardedReasoningBytes: 0,
            discardedTextBytes: 0,
            discardedToolCallIds: [],
          },
        },
        ev({ kind: 'reasoning_delta', delta: 'retry' }, T0 + 3000),
      ])
    })
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('旧尝试残留的参数流 part 后面已有新内容 → 不当在途，横幅不渲染', () => {
    let msgs = streamingMessages()
    msgs = applyStreamEvent(
      msgs,
      ev({ kind: 'reasoning_delta', delta: 'newer content' }, T0 + TOOL_INPUT_STALL_MS + 5000),
      MID,
    ).messages
    setStateWith(msgs)
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(banner(container)).toBeNull()
  })

  it('没有参数流的普通回合 → 不渲染', () => {
    let msgs = applyStreamEvent(
      baseMessages(),
      ev({ kind: 'tool_call', toolCallId: CALL, toolName: TOOL, input: { path: 'a' } }),
      MID,
    ).messages
    msgs = applyStreamEvent(
      msgs,
      { ...ev({}), type: 'tool.updated', payload: { kind: 'started', toolCallId: CALL, toolName: TOOL } },
      MID,
    ).messages
    setStateWith(msgs)
    const { container } = renderBanner()
    act(() => {
      vi.advanceTimersByTime(TOOL_INPUT_STALL_MS * 3)
    })
    expect(banner(container)).toBeNull()
  })

  it(`真实事件通道：turn.started + 参数流经 onStreamBatch 进 store → 满 ${TOOL_INPUT_STALL_MS / 1000} 秒出现，tool_call 到达后消失`, () => {
    act(() => {
      // 清掉上一用例的残留（本用例不手摆 messages，靠事件流从零建立；
      // 残留同 id 消息会让 tool_input_start 命中已有 part 而不新建）
      useStore.setState({
        currentSessionId: SID,
        messages: [],
        streaming: false,
        streamingMessageId: null,
      })
    })
    renderBanner()
    // 走 store 的批量入口（不手摆 messages/streamingMessageId）：与线上一致由 turn.started
    // 建 assistant 壳、tool_input_start 建工具 part，起点取事件的到达时刻
    act(() => {
      streamBatchHandler!(SID, [
        { type: 'turn.started', seq: 0, sessionId: SID, turnId: 'turn_1', timestamp: T0, payload: { messageId: MID } },
        ev({ kind: 'tool_input_start', toolCallId: CALL, toolName: TOOL }),
        ev({ kind: 'tool_input_delta', toolCallId: CALL, delta: '{"path":"a"}' }, T0 + 1),
      ])
    })
    expect(useStore.getState().streaming).toBe(true)
    expect(useStore.getState().streamingMessageId).toBe(MID)
    expect(screen.queryByRole('note')).toBeNull()

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.getByRole('note').textContent).toContain(TOOL_LABEL)

    act(() => {
      streamBatchHandler!(SID, [
        ev({ kind: 'tool_call', toolCallId: CALL, input: { path: 'a' } }, T0 + TOOL_INPUT_STALL_MS),
      ])
    })
    expect(screen.queryByRole('note')).toBeNull()
  })
})
