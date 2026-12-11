/**
 * 消息实际执行的模型 id（显示用）。
 *
 * 三种形态并存（各来源实测）：
 * - v1 legacy：扁平 `modelID`（大写 D）
 * - v2 流式事件 / db 存储：扁平 `modelId`（小写驼峰，3.18.0 字段改名）
 * - RPC 投影（v4 message-mapper，冷恢复重拉）：嵌套 `model: { providerId, modelId }`
 *   ——2026-12-11 直连实测：session/messages 应答的 assistant info 只有嵌套 model，
 *   扁平字段缺失。只读扁平会让冷恢复后气泡模型标签/选择器回退名全部消失
 *   （实时流有标签、重开会话标签丢失的现象根因）。
 */
export function messageModelId(
  info: { modelID?: string; modelId?: string; model?: { modelID?: string; modelId?: string } } | null | undefined,
): string | undefined {
  if (!info) return undefined
  return info.modelID ?? info.modelId ?? info.model?.modelID ?? info.model?.modelId
}