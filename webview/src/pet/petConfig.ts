/**
 * 宠物配置（persist kv 通道；key 必须以 zcode. 开头）。
 *
 * 读取方（舞台/设置页）在 KV 水合、storage 事件与同页写入事件后重读；
 * 默认开启一只内置宠物——不想看时设置页一键「全员休息」。
 */
import { KV_DISABLED_EVENT, KV_HYDRATED_EVENT, getPersisted, setPersisted } from '@/utils/persist'
import type { PetConfig, PetFreePosition, PetPlacement, PetRoster } from './types'

export const PET_CONFIG_KEY = 'zcode.pet.config'
export const PET_CONFIG_EVENT = 'zcode:pet-config'
export const PET_PACKS_EVENT = 'zcode:pet-packs'
export const PET_MAX_VISIBLE = 16
export const PET_SCALE_MIN = 50
export const PET_SCALE_MAX = 150
export const PET_RADIUS_MIN = 80
export const PET_RADIUS_MAX = 600
export const PET_HABITAT_MAX = 10

/** 0.4.9 换形象：旧内置包键迁移到新宠物，保住用户的启用状态与拖拽位置 */
export const PET_LEGACY_PACK_KEYS: Record<string, string> = {
  'builtin-zbot': 'builtin-pane',
  'builtin-gooey': 'builtin-zippy',
}

/** 默认阵容：仅 GLM 小智（对齐上游新用户默认；其余物种在设置页自选）*/
export function defaultRoster(): PetRoster {
  return { glm: true, clawd: false, cat: false, dragon: false, whale: false, mini: false }
}

export function emptyRoster(): PetRoster {
  return { glm: false, clawd: false, cat: false, dragon: false, whale: false, mini: false }
}

export function defaultPetConfig(): PetConfig {
  return {
    enabled: true,
    placement: 'composer',
    scalePercent: 100,
    lookEnabled: true,
    hoverEnabled: true,
    enabledPacks: [],
    freePositions: {},
    roster: defaultRoster(),
    habitat: true,
    habitatIdx: -1,
    radius: 220,
  }
}

function normalizeRoster(v: unknown): PetRoster {
  if (!v || typeof v !== 'object') return defaultRoster()
  const o = v as Record<string, unknown>
  const b = (k: keyof PetRoster) => o[k] === true
  return { glm: b('glm'), clawd: b('clawd'), cat: b('cat'), dragon: b('dragon'), whale: b('whale'), mini: b('mini') }
}

function normalizePosition(v: unknown): PetFreePosition | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const nx = Number(o.nx)
  const ny = Number(o.ny)
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null
  return { nx: Math.min(1, Math.max(0, nx)), ny: Math.min(1, Math.max(0, ny)) }
}

export function normalizePetConfig(raw: unknown): PetConfig {
  const base = defaultPetConfig()
  if (!raw || typeof raw !== 'object') return base
  const o = raw as Record<string, unknown>
  const placement: PetPlacement = o.placement === 'free' ? 'free' : 'composer'
  const scale = Number(o.scalePercent)
  const enabledPacks = Array.isArray(o.enabledPacks)
    ? [...new Set(o.enabledPacks
        .filter((k): k is string => typeof k === 'string' && k.length > 0)
        .map((k) => PET_LEGACY_PACK_KEYS[k] ?? k))].slice(0, PET_MAX_VISIBLE)
    : base.enabledPacks
  // 旧配置没有 roster：已有图集宠物时保持原样（不额外加原生物种），否则用默认阵容
  const roster =
    o.roster && typeof o.roster === 'object'
      ? normalizeRoster(o.roster)
      : enabledPacks.length > 0
        ? emptyRoster()
        : defaultRoster()
  const radius = Number(o.radius)
  const habitatIdx = Number(o.habitatIdx)
  const freePositions: Record<string, PetFreePosition> = {}
  if (o.freePositions && typeof o.freePositions === 'object' && !Array.isArray(o.freePositions)) {
    for (const [k, v] of Object.entries(o.freePositions as Record<string, unknown>)) {
      const p = normalizePosition(v)
      if (p && typeof k === 'string' && k.length > 0) {
        const key = PET_LEGACY_PACK_KEYS[k] ?? k
        if (!freePositions[key]) freePositions[key] = p
      }
    }
  }
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : base.enabled,
    placement,
    scalePercent: Number.isFinite(scale) ? Math.min(PET_SCALE_MAX, Math.max(PET_SCALE_MIN, Math.round(scale))) : base.scalePercent,
    lookEnabled: typeof o.lookEnabled === 'boolean' ? o.lookEnabled : base.lookEnabled,
    hoverEnabled: typeof o.hoverEnabled === 'boolean' ? o.hoverEnabled : base.hoverEnabled,
    enabledPacks,
    freePositions: Object.fromEntries(Object.entries(freePositions).slice(0, 64)),
    roster,
    habitat: typeof o.habitat === 'boolean' ? o.habitat : base.habitat,
    habitatIdx: Number.isFinite(habitatIdx)
      ? Math.min(PET_HABITAT_MAX, Math.max(-1, Math.round(habitatIdx)))
      : base.habitatIdx,
    radius: Number.isFinite(radius) ? Math.min(PET_RADIUS_MAX, Math.max(PET_RADIUS_MIN, Math.round(radius))) : base.radius,
  }
}

export function readPetConfig(): PetConfig {
  try {
    const raw = getPersisted(PET_CONFIG_KEY)
    return raw ? normalizePetConfig(JSON.parse(raw)) : defaultPetConfig()
  } catch {
    return defaultPetConfig()
  }
}

export function writePetConfig(config: PetConfig): void {
  const normalized = normalizePetConfig(config)
  try {
    setPersisted(PET_CONFIG_KEY, JSON.stringify(normalized))
  } catch {
    /* localStorage 不可用：配置只在本次内存态生效 */
  }
  try {
    window.dispatchEvent(new CustomEvent<PetConfig>(PET_CONFIG_EVENT, { detail: normalized }))
  } catch {
    /* 事件派发失败不影响写入 */
  }
}

/** 订阅配置变化：同页写入、别页写入（storage）与 KV 水合完成都会触发回调 */
export function onPetConfigChange(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key == null || e.key === PET_CONFIG_KEY) cb()
  }
  const onHydrated = () => cb()
  window.addEventListener(PET_CONFIG_EVENT, cb)
  window.addEventListener('storage', onStorage)
  window.addEventListener(KV_HYDRATED_EVENT, onHydrated)
  window.addEventListener(KV_DISABLED_EVENT, onHydrated)
  return () => {
    window.removeEventListener(PET_CONFIG_EVENT, cb)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(KV_HYDRATED_EVENT, onHydrated)
    window.removeEventListener(KV_DISABLED_EVENT, onHydrated)
  }
}