/**
 * 模型流断网重试的尾部丢弃测试（streamRecovery.updated）
 *
 * 2026-12-18 真机：模型流生成工具参数时断网（ECONNREFUSED），CLI 自动重试继续回合。
 * 失败尝试发的 tool_input_start/delta 建立的 pending 工具 part 永远等不到 started/result，
 * 且失败尝试的 reasoning 段若不清会与重试输出粘连——黄色「工具参数还没结束」横幅挂到
 * 405 秒还不消失。CLI 发的 streamRecovery.updated（tail discarded，payload 带
 * discardedReasoningBytes/discardedTextBytes/discardedToolCallIds）是权威收口信号。
 *
 * 覆盖：
 *   1. tail discarded 剥掉尾部参数流占位工具 part 与失败尝试的 reasoning/text 段，
 *      保留之前已提交的工具 part；重试输出从新段开始
 *   2. 通知卡保留、不被连带删掉
 *   3. 非 tail-discarded 的 streamRecovery.updated（Started/RetryStarted 等）不改消息
 *   4. 判定层兜底：前面残留 inputRaw 的旧工具 part 后面已有新内容 → 不算参数流在途
 */

import { describe, it, expect } from 'vitest'
import { applyStreamEvent } from '@/utils/streamReducer'
import { findStreamingToolInput } from '@/utils/toolInputStall'
import type { NotificationPart, StreamEvent, ToolPart, ZCodeMessage } from '@/types/messages'

const SID = 'sess_1'
const MID = 'msg_1'
const T0 = 1797582600000

function ev(type: string, payload: Record<string, unknown>, timestamp = T0): StreamEvent {
  return { type, seq: 1, sessionId: SID, turnId: 'turn_1', timestamp, payload } as StreamEvent
}

function apply(msgs: ZCodeMessage[], event: StreamEvent): ZCodeMessage[] {
  return applyStreamEvent(msgs, event, MID).messages
}

/** 已提交的一段：turn 开始 → 工具参数流 → tool_call 解析 → started → result */
function committedToolMessages(): ZCodeMessage[] {
  let msgs: ZCodeMessage[] = [{
    info: { role: 'assistant', id: MID, sessionID: SID, time: { created: T0 - 10 } },
    parts: [],
  } as ZCodeMessage]
  msgs = apply(msgs, ev('model.streaming', { kind: 'tool_input_start', toolCallId: 'call_ok', toolName: 'Bash' }))
  msgs = apply(msgs, ev('model.streaming', { kind: 'tool_input_delta', toolCallId: 'call_ok', delta: '{"command":"ls"}' }))
  msgs = apply(msgs, ev('model.streaming', { kind: 'tool_call', toolCallId: 'call_ok', input: { command: 'ls' } }))
  msgs = apply(msgs, ev('tool.updated', { kind: 'started', toolCallId: 'call_ok', toolName: 'Bash', input: { command: 'ls' } }))
  msgs = apply(msgs, ev('tool.updated', { kind: 'result', toolCallId: 'call_ok', toolName: 'Bash', result: { success: true, content: 'ok' } }))
  return msgs
}

/** 失败尝试：流了思考 + 参数流占位（pending、只有 inputRaw） */
function withAbandonedAttempt(msgs: ZCodeMessage[]): ZCodeMessage[] {
  let out = apply(msgs, ev('model.streaming', { kind: 'reasoning_delta', delta: 'failed attempt reasoning' }, T0))
  out = apply(out, ev('model.streaming', { kind: 'tool_input_start', toolCallId: 'call_dead', toolName: 'Bash' }, T0 + 10))
  out = apply(out, ev('model.streaming', { kind: 'tool_input_delta', toolCallId: 'call_dead', delta: '{"command":"git st' }, T0 + 20))
  return out
}

const tailDiscarded = (extra: Record<string, unknown> = {}) => ev('streamRecovery.updated', {
  attemptId: MID,
  anchorId: `${MID}:previous-message-anchor`,
  assistantMessageId: MID,
  discardedReasoningBytes: 26,
  discardedTextBytes: 0,
  discardedToolCallIds: [],
  ...extra,
})

describe('streamRecovery.updated（tail discarded）', () => {
  it('剥掉尾部参数流占位工具 part 与失败尝试的 reasoning 段，保留已提交工具', () => {
    const msgs = withAbandonedAttempt(committedToolMessages())
    // 前提：残留 part 确实会被横幅判定命中（复现真机 405 秒横幅）
    expect(findStreamingToolInput(msgs, MID)?.callID).toBe('call_dead')

    const out = apply(msgs, tailDiscarded())
    const parts = out[0].parts
    expect(parts.map((p) => p.type)).toEqual(['tool'])
    const tool = parts[0] as ToolPart
    expect(tool.callID).toBe('call_ok')
    expect(tool.state.status).toBe('completed')
    expect(findStreamingToolInput(out, MID)).toBeNull()
  })

  it('重试输出从新段开始，不与被丢弃的旧思考粘连', () => {
    let msgs = withAbandonedAttempt(committedToolMessages())
    msgs = apply(msgs, tailDiscarded())
    msgs = apply(msgs, ev('model.streaming', { kind: 'reasoning_delta', delta: 'retry reasoning' }, T0 + 2000))
    const reasoning = msgs[0].parts.filter((p) => p.type === 'reasoning')
    expect(reasoning).toHaveLength(1)
    expect((reasoning[0] as { text: string }).text).toBe('retry reasoning')
  })

  it('尾部正文段与参数流占位一起丢弃', () => {
    let msgs = committedToolMessages()
    msgs = apply(msgs, ev('model.streaming', { kind: 'text_delta', delta: 'partial answer' }, T0))
    msgs = apply(msgs, ev('model.streaming', { kind: 'tool_input_start', toolCallId: 'call_dead', toolName: 'Bash' }, T0 + 10))
    const out = apply(msgs, tailDiscarded({ discardedTextBytes: 14 }))
    expect(out[0].parts.map((p) => p.type)).toEqual(['tool'])
  })

  it('注入的通知卡保留，不被连带剥掉', () => {
    let msgs = withAbandonedAttempt(committedToolMessages())
    const note: NotificationPart = {
      type: 'notification',
      message: {
        info: { role: 'user', id: 'notif_1', sessionID: SID, time: { created: T0 + 30 } },
        parts: [{ type: 'text', text: 'notification text' }],
      } as unknown as ZCodeMessage,
    }
    msgs = [{ ...msgs[0], parts: [...msgs[0].parts, note] }]
    const out = apply(msgs, tailDiscarded())
    expect(out[0].parts.map((p) => p.type)).toEqual(['tool', 'notification'])
  })

  it('非 tail-discarded 的 streamRecovery.updated（RetryStarted 等）不改消息', () => {
    const msgs = withAbandonedAttempt(committedToolMessages())
    const out = apply(msgs, ev('streamRecovery.updated', {
      attemptId: MID,
      anchorId: `${MID}:previous-message-anchor`,
      retryNumber: 1,
      maxRetries: 10,
      streamMode: 'sse',
    }))
    expect(out).toBe(msgs)
    expect(out[0].parts).toBe(msgs[0].parts)
  })

  it('没有流式消息时不改消息', () => {
    const msgs = withAbandonedAttempt(committedToolMessages())
    const out = applyStreamEvent(msgs, tailDiscarded(), null)
    expect(out.messages).toBe(msgs)
  })
})

describe('判定层兜底：残留旧 part 不再算参数流在途', () => {
  it('残留参数流工具 part 之后又出现了新的思考/正文段 → null', () => {
    const msgs = withAbandonedAttempt(committedToolMessages())
    const withNewer = apply(msgs, ev('model.streaming', { kind: 'reasoning_delta', delta: 'newer content' }, T0 + 5000))
    expect(findStreamingToolInput(withNewer, MID)).toBeNull()
  })

  it('残留参数流工具 part 之后又开始了新的工具参数流 → 取末尾那个', () => {
    const msgs = withAbandonedAttempt(committedToolMessages())
    let next = apply(msgs, ev('model.streaming', { kind: 'tool_input_start', toolCallId: 'call_new', toolName: 'Bash' }, T0 + 5000))
    next = apply(next, ev('model.streaming', { kind: 'tool_input_delta', toolCallId: 'call_new', delta: '{"command":"pwd"}' }, T0 + 5010))
    expect(findStreamingToolInput(next, MID)?.callID).toBe('call_new')
  })

  it('末尾只有通知卡时仍能找到在流的参数工具 part', () => {
    let msgs = committedToolMessages()
    msgs = apply(msgs, ev('model.streaming', { kind: 'tool_input_start', toolCallId: 'call_live', toolName: 'Bash' }, T0))
    msgs = apply(msgs, ev('model.streaming', { kind: 'tool_input_delta', toolCallId: 'call_live', delta: '{"command":"x"' }, T0 + 10))
    const note: NotificationPart = {
      type: 'notification',
      message: {
        info: { role: 'user', id: 'notif_2', sessionID: SID, time: { created: T0 + 20 } },
        parts: [],
      } as unknown as ZCodeMessage,
    }
    msgs = [{ ...msgs[0], parts: [...msgs[0].parts, note] }]
    expect(findStreamingToolInput(msgs, MID)?.callID).toBe('call_live')
  })
})
