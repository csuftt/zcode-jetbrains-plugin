/**
 * 「始终显示 GLM 用量」配置（插件自有配置，persist kv 通道）
 *
 * 悬浮窗 GLM 额度区默认按渠道判定（bigmodel 系才显示/拉取，monitor API 按 Key
 * 所属账号返回套餐）。路由网关等第三方渠道实际走 GLM 时看不到额度——开启本开关
 * 后跳过渠道判定：无论当前渠道是什么，只要实际拿到额度窗口数据就显示；查询失败/
 * 无窗口数据/仅加载中整块不显示（不塞错误占位，2026-12-17）。默认关闭。存储走 persist kv 通道（key=zcode.glmQuotaDisplay.
 * config）：localStorage 即时生效 + 去抖回存 IDE PropertiesComponent；读取方 =
 * ContextRing（渲染/预取，调用时取值）+ store 额度轮询（每 tick 取值），无消息往返。
 */
import { getPersisted, setPersisted } from './persist'

export interface GlmQuotaDisplayConfig {
  /** 非 bigmodel 渠道也显示 GLM 套餐用量（默认关闭）*/
  alwaysShow: boolean
}

const KEY = 'zcode.glmQuotaDisplay.config'

export const DEFAULT_GLM_QUOTA_DISPLAY_CONFIG: GlmQuotaDisplayConfig = {
  alwaysShow: false,
}

export function readGlmQuotaDisplayConfig(): GlmQuotaDisplayConfig {
  const raw = getPersisted(KEY)
  if (!raw) return { ...DEFAULT_GLM_QUOTA_DISPLAY_CONFIG }
  try {
    const obj = JSON.parse(raw) as Partial<GlmQuotaDisplayConfig>
    return {
      alwaysShow: obj.alwaysShow === true,
    }
  } catch {
    return { ...DEFAULT_GLM_QUOTA_DISPLAY_CONFIG }
  }
}

export function writeGlmQuotaDisplayConfig(config: GlmQuotaDisplayConfig): void {
  setPersisted(KEY, JSON.stringify(config))
}
