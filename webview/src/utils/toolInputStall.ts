/**
 * 工具参数流「停不下来」的判定
 *
 * 模型生成工具参数（model.streaming 的 tool_input_* 流）偶尔会陷入循环：推理和正文都正常
 * 结束，参数却一直往外吐、tool 调用永远不来——CLI 发不出工具调用，界面上只是转圈
 * （2026-11-25 GLM-5.3-Flash 实测四次：54~306 秒、8253~34389 段 delta；同日 209 个正常请求
 * 参数流最多 3286 段、整次最长 120 秒且含推理）。
 *
 * 两种判定口径：
 *   - 普通工具只认时间：同一个工具调用的参数连续生成满 TOOL_INPUT_STALL_MS 就提示。
 *   - 文件写入类（Write/Edit/MultiEdit/NotebookEdit）按「增长停滞」：参数正文按行累加，
 *     写大文件连续吐二十分钟是正常工作量，不能按持续时长报；只要还在吐新内容就不提示，
 *     连续 TOOL_INPUT_STALL_MS 没有新增才提示（2026-12-07 真机：7000+ 行写入 23 分钟）。
 *
 * 停不停由用户决定，不自动停止。
 */
import type { ZCodeMessage } from '@/types/messages'

/** 阈值取 120 秒：正常参数流整次最长也到过 120 秒（含推理），给足余量。 */
export const TOOL_INPUT_STALL_MS = 120_000

/** 文件写入类工具名（与 ToolCallCard / ContextDetailsDialog 的写工具口径一致）。
 *  这类工具参数值就是整份文件正文，生成过程按行累加，长参数流属正常。 */
const WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

export function isWriteTool(tool: string): boolean {
  return WRITE_TOOLS.has(tool)
}

export interface StreamingToolInput {
  callID: string
  /** 卡片上显示的工具名 */
  tool: string
  /** 参数流起点：tool_input_start 的到达时刻（tool_call 到达后才被服务端 startedAt 覆盖） */
  startedAt: number
  /** 最近一次参数增量的到达时刻；没有增量时等于 startedAt（写入类的停滞基准） */
  lastInputAt: number
}

/**
 * 正在流式生成参数的那个工具调用（inputRaw 还在累积、工具还没被调度的 part；同一时刻只会有一个）。
 * 没有则 null；part 没有起点时间就无从计时，同样返回 null（宁可不提示）。
 */
export function findStreamingToolInput(
  messages: ZCodeMessage[],
  streamingMessageId: string | null,
): StreamingToolInput | null {
  if (!streamingMessageId) return null
  const msg = messages.find((m) => m.info.id === streamingMessageId)
  if (!msg) return null
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]
    if (part.type !== 'tool') continue
    // 参数已解析成对象（tool_call/scheduled/started/result 带来）或工具已在执行/已结束，
    // 都说明参数流早已结束——此时 inputRaw 可能仍留着给工具卡渲染，不能当「在途」信号。
    // （v4 流 mapToolCall 没有 tool_call 收尾：inputStreaming 之后直接发 started，
    //  inputRaw 会残留到工具完成之后，曾导致写完后横幅一直挂着、秒数涨到 1401 秒）
    if (part.state.input !== undefined || part.state.status !== 'pending') continue
    if (part.state.inputRaw === undefined) continue
    const startedAt = part.state.time?.start
    if (typeof startedAt !== 'number') return null
    return {
      callID: part.callID,
      tool: part.state.title || part.tool,
      startedAt,
      lastInputAt: part.state.lastInputAt ?? startedAt,
    }
  }
  return null
}