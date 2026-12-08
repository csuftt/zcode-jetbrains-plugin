/**
 * 工具参数流停不下来的派生 hook（提示条渲染的唯一入口）
 *
 * 返回 null = 没有正在流式生成参数的工具调用，或者还没到提示条件。
 * 计时由 useTick 每秒驱动；对 store 只订阅派生出的那一个小对象（useShallow：参数流期间
 * messages 每个 delta 批次都换引用，直接订阅会每批重渲染）。
 *
 * 两种口径（见 utils/toolInputStall）：普通工具按参数流持续时长；写入类按增长停滞。
 */

import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@/store/useStore'
import { useTick } from '@/hooks/useTick'
import { TOOL_INPUT_STALL_MS, findStreamingToolInput, isWriteTool } from '@/utils/toolInputStall'

export interface ToolInputStall {
  tool: string
  /** 参数流已持续的整秒数（普通工具）/ 已停滞的整秒数（写入类）*/
  seconds: number
  /** true = 写入类的「增长停滞」口径，提示文案不同 */
  stalled: boolean
}

export function useToolInputStall(): ToolInputStall | null {
  const cur = useStore(
    useShallow((s) => (s.streaming ? findStreamingToolInput(s.messages, s.streamingMessageId) : null)),
  )
  const now = useTick(cur !== null)
  if (!cur) return null
  // 写入类：参数正文按行累加，写大文件连续吐很久是正常工作量——只要还在吐新内容
  // （lastInputAt 随增量刷新）就不提示，连续 TOOL_INPUT_STALL_MS 没有新增才提示。
  // 普通工具维持「持续满阈值即提示」的原始口径。
  const stalled = isWriteTool(cur.tool)
  const basis = stalled ? cur.lastInputAt : cur.startedAt
  const elapsedMs = now - basis
  if (elapsedMs < TOOL_INPUT_STALL_MS) return null
  return { tool: cur.tool, seconds: Math.floor(elapsedMs / 1000), stalled }
}