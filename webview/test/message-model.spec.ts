/**
 * 消息执行模型字段三形态归一（2026-12-11 缺陷：模型切换后重开会话，
 * 气泡模型标签/输入框回退名消失）。
 *
 * 根因：RPC 冷恢复投影（v4 message-mapper）的 assistant info 只有嵌套
 * `model: {providerId, modelId}`，前端多处只读扁平 modelID/modelId → 全空。
 * 直连 session/messages 实测（12-11）：assistant n=146 全部只带嵌套形态。
 */
import { describe, it, expect } from 'vitest'
import { messageModelId } from '@/utils/messageModel'
import { transcriptModel } from '@/utils/parseStatus'
import type { ZCodeMessage } from '@/types/messages'

describe('messageModelId：三形态归一', () => {
  it('v1 扁平大写 modelID 优先', () => {
    expect(messageModelId({ modelID: 'GLM-5.3' })).toBe('GLM-5.3')
  })
  it('v2 扁平小写 modelId', () => {
    expect(messageModelId({ modelId: 'deepseek-v4.1-flash' })).toBe('deepseek-v4.1-flash')
  })
  it('RPC 投影嵌套 model{}（冷恢复重拉形态）', () => {
    expect(messageModelId({ model: { providerId: '0f3034ce', modelId: 'deepseek-v4.1-flash' } }))
      .toBe('deepseek-v4.1-flash')
  })
  it('嵌套大写（user 消息老形态）', () => {
    expect(messageModelId({ model: { providerID: 'p', modelID: 'GLM-5.3' } })).toBe('GLM-5.3')
  })
  it('扁平优先于嵌套（实时流与投影并存时取实时值）', () => {
    expect(messageModelId({ modelId: 'a', model: { modelId: 'b' } })).toBe('a')
  })
  it('全空返回 undefined', () => {
    expect(messageModelId({})).toBeUndefined()
    expect(messageModelId(null)).toBeUndefined()
  })
})

describe('transcriptModel：子代理转录走归一', () => {
  const assistant = (info: Record<string, unknown>): ZCodeMessage => ({
    info: { id: 'm', sessionID: 's', role: 'assistant', time: { created: 1 }, ...info } as never,
    parts: [],
  })

  it('嵌套 model{} 的转录（冷恢复）也能取到实际执行模型', () => {
    expect(transcriptModel([
      assistant({ model: { providerId: 'p', modelId: 'GLM-5.3' } }),
      assistant({ model: { providerId: 'p', modelId: 'deepseek-v4.1-flash' } }),
    ])).toBe('deepseek-v4.1-flash')
  })

  it('混合形态取最后一条有值的', () => {
    expect(transcriptModel([
      assistant({ modelID: 'GLM-5.3' }),
      assistant({ modelId: 'Qwen-3' }),
      assistant({}),
    ])).toBe('Qwen-3')
  })
})