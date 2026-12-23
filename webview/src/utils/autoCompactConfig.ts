/**
 * 「上下文阈值自动压缩」配置（插件自有配置，与 ZCode 客户端 setting.json 不同源）
 *
 * 开启后，上下文占比达到阈值（当前模型窗口的百分比）就自动压缩一次；
 * 默认关闭。官方运行时的自动压缩阈值写死为「窗口 − 输出预留 − 13K」（1M 窗口约
 * 95 万才触发）且没有任何配置入口，这里是插件侧的补充触发。存储走 persist kv 通道
 * （key=zcode.autoCompact.config）：localStorage 即时生效 + 去抖回存 IDE
 * PropertiesComponent；读取方 = store 回合结束善后处 / 流式用量轮询处（调用时取值）。
 *
 * 触发时机 mode：
 * - turnEnd（默认）：只等回合结束再判阈值，不打断进行中的回合；
 * - immediate（实时强制）：回合进行中用量达到阈值就结束当前回合 → 立即压缩 →
 *   压缩完成后自动发一条续跑消息。官方运行时在前置模型请求里内部判定阈值、没有
 *   可注入的协议口；v4 compact 在回合进行中只会排队等回合结束，所以插件侧只能
 *   先中断当前回合再压缩（语义与中断确认见 store 的强制压缩状态机）。
 */
import { getPersisted, setPersisted } from './persist'

export type AutoCompactMode = 'turnEnd' | 'immediate'

export interface AutoCompactConfig {
  /** 开关（默认关闭）*/
  enabled: boolean
  /** 阈值：当前模型窗口的百分比，钳在 [10, 90] */
  thresholdPercent: number
  /** 触发时机（默认回合结束）*/
  mode: AutoCompactMode
}

const KEY = 'zcode.autoCompact.config'

export const AUTO_COMPACT_PERCENT_MIN = 10
export const AUTO_COMPACT_PERCENT_MAX = 90
export const DEFAULT_AUTO_COMPACT_PERCENT = 60
export const DEFAULT_AUTO_COMPACT_MODE: AutoCompactMode = 'turnEnd'

export const DEFAULT_AUTO_COMPACT_CONFIG: AutoCompactConfig = {
  enabled: false,
  thresholdPercent: DEFAULT_AUTO_COMPACT_PERCENT,
  mode: DEFAULT_AUTO_COMPACT_MODE,
}

export function clampAutoCompactPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AUTO_COMPACT_PERCENT
  return Math.min(AUTO_COMPACT_PERCENT_MAX, Math.max(AUTO_COMPACT_PERCENT_MIN, Math.round(value)))
}

export function readAutoCompactConfig(): AutoCompactConfig {
  const raw = getPersisted(KEY)
  if (!raw) return { ...DEFAULT_AUTO_COMPACT_CONFIG }
  try {
    const obj = JSON.parse(raw) as Partial<AutoCompactConfig>
    return {
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AUTO_COMPACT_CONFIG.enabled,
      thresholdPercent: typeof obj.thresholdPercent === 'number'
        ? clampAutoCompactPercent(obj.thresholdPercent)
        : DEFAULT_AUTO_COMPACT_PERCENT,
      mode: obj.mode === 'immediate' ? 'immediate' : DEFAULT_AUTO_COMPACT_MODE,
    }
  } catch {
    return { ...DEFAULT_AUTO_COMPACT_CONFIG }
  }
}

export function writeAutoCompactConfig(config: AutoCompactConfig): void {
  setPersisted(KEY, JSON.stringify(config))
}
