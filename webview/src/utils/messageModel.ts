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

/**
 * 消息模型选择（含供应商）：冷恢复重建切换卡（缺陷IV）用。供应商用于区分同名
 * 模型跨渠道切换（A@p1 → A@p2 是真切换）；缺失返回 null（不参与变化推演，
 * 老数据/乐观气泡没有该字段）。
 */
export function messageModelSelection(
  info:
    | {
        modelID?: string
        modelId?: string
        providerID?: string
        providerId?: string
        model?: {
          modelID?: string
          modelId?: string
          providerID?: string
          providerId?: string
        }
      }
    | null
    | undefined,
): { modelId: string; providerId: string } | null {
  const modelId = messageModelId(info)
  if (!info || !modelId) return null
  const providerId = info.providerID ?? info.providerId ?? info.model?.providerID ?? info.model?.providerId ?? ''
  return { modelId, providerId }
}

/** 切换事实键（from→to，含供应商维度）：跨来源（服务端 marker/合成卡/重建卡）去重用 */
export function modelChangeKey(
  from: { modelId?: string; modelID?: string; providerId?: string; providerID?: string } | null | undefined,
  to: { modelId?: string; modelID?: string; providerId?: string; providerID?: string } | null | undefined,
): string {
  const sel = (
    m: { modelId?: string; modelID?: string; providerId?: string; providerID?: string } | null | undefined,
  ): string =>
    m ? `${m.providerId ?? m.providerID ?? ''}/${m.modelId ?? m.modelID ?? ''}` : ''
  return `${sel(from)}→${sel(to)}`
}