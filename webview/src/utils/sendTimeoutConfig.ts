/**
 * 「发送确认超时」配置（插件自有配置，issue#58：用户问 10s 超时能否设置）
 *
 * session/send 请求级超时（秒）。超时≠未送达——请求已写入 app-server stdin，服务端
 * 可能只是忙窗口/大历史冷载入而迟到处理；超时按未知态保留落位哨兵继续确认，不当失败
 * 退回队列（退回后回合结束 flushQueue 会重发同一条）。默认 30s，可调 10–120s。
 * 存储走 persist kv 通道（key=zcode.sendTimeout.config）：localStorage 即时生效 +
 * 去抖回存 IDE PropertiesComponent；读取方 = Kotlin handleSend（发送时取值）。
 */
import { getPersisted, setPersisted } from './persist'

export interface SendTimeoutConfig {
  /** 发送确认超时（秒），钳在 [10, 120] */
  timeoutSeconds: number
}

const KEY = 'zcode.sendTimeout.config'

export const SEND_TIMEOUT_SECONDS_MIN = 10
export const SEND_TIMEOUT_SECONDS_MAX = 120
export const DEFAULT_SEND_TIMEOUT_SECONDS = 30

export const DEFAULT_SEND_TIMEOUT_CONFIG: SendTimeoutConfig = {
  timeoutSeconds: DEFAULT_SEND_TIMEOUT_SECONDS,
}

export function clampSendTimeoutSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SEND_TIMEOUT_SECONDS
  return Math.min(SEND_TIMEOUT_SECONDS_MAX, Math.max(SEND_TIMEOUT_SECONDS_MIN, Math.round(value)))
}

export function readSendTimeoutConfig(): SendTimeoutConfig {
  const raw = getPersisted(KEY)
  if (!raw) return { ...DEFAULT_SEND_TIMEOUT_CONFIG }
  try {
    const obj = JSON.parse(raw) as Partial<SendTimeoutConfig>
    return {
      timeoutSeconds: typeof obj.timeoutSeconds === 'number'
        ? clampSendTimeoutSeconds(obj.timeoutSeconds)
        : DEFAULT_SEND_TIMEOUT_SECONDS,
    }
  } catch {
    return { ...DEFAULT_SEND_TIMEOUT_CONFIG }
  }
}

export function writeSendTimeoutConfig(config: SendTimeoutConfig): void {
  setPersisted(KEY, JSON.stringify(config))
}