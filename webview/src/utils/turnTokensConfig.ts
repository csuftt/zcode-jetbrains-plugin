/**
 * 「每轮 token 标注」开关（插件自有配置，默认开启）
 *
 * 控制 assistant 消息 footer 是否显示本轮 input/output token；缓存读/思考明细在
 * title 里。走 persist kv 通道（key=zcode.turnTokens.config）：localStorage 即时
 * 生效 + 去抖回存 IDE PropertiesComponent。每轮 tok/s 不在消息 payload 里
 * （只有 session/debug 的请求级 TPS），仍由 ContextRing 弹层展示。
 */
import { getPersisted, setPersisted } from './persist'

export interface TurnTokensConfig {
  enabled: boolean
}

const KEY = 'zcode.turnTokens.config'

export const DEFAULT_TURN_TOKENS_CONFIG: TurnTokensConfig = {
  enabled: true,
}

export function readTurnTokensConfig(): TurnTokensConfig {
  const raw = getPersisted(KEY)
  if (!raw) return { ...DEFAULT_TURN_TOKENS_CONFIG }
  try {
    const obj = JSON.parse(raw) as Partial<TurnTokensConfig>
    return { enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_TURN_TOKENS_CONFIG.enabled }
  } catch {
    return { ...DEFAULT_TURN_TOKENS_CONFIG }
  }
}

export function writeTurnTokensConfig(config: TurnTokensConfig): void {
  setPersisted(KEY, JSON.stringify(config))
}
