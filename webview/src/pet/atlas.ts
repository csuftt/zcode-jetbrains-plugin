/**
 * Codex 宠物图集格式：常量、几何、清单校验与图片头嗅探。
 *
 * 图集规格（与社区 Codex 宠物 / awesome-codex-pet / Petdex 互通）：
 *   - 画布 1536 宽、8 列，格 192×208
 *   - V1 = 1536×1872（9 行），V2 = 1536×2288（11 行，追加两行 16 向环视）
 *   - 行序：idle / 右跑 / 左跑 / 挥手 / 跳跃 / 失败 / 等待 / 工作 / 庆祝 / 环视 0-7 / 环视 8-15
 *   - 脚底锚点 (100,182)，缩放 k/16（k = clamp(round(pct*6/100), 3, 9)），画布 12k×13k
 *
 * 帧时长表与环视分扇区逻辑参考 kimi-code-monitor（MIT）的动画常量并重写；
 * 本仓库不包含任何第三方宠物素材，内置宠物为程序化自绘原创图。
 */
import type { PetAnimName, PetAtlasVersion, PetFrame, PetManifest } from './types'

export const PET_CELL_W = 192
export const PET_CELL_H = 208
export const PET_ATLAS_W = 1536
export const PET_ATLAS_H_V1 = 1872
export const PET_ATLAS_H_V2 = 2288

/** 标准九行帧表；时长（ms）与社区画廊一致，idle 用官方低干扰降速 */
export const PET_ROWS: Record<PetAnimName, { row: number; durations: number[] }> = {
  idle: { row: 0, durations: [1680, 660, 660, 840, 840, 1920] },
  'running-right': { row: 1, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  'running-left': { row: 2, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  waving: { row: 3, durations: [140, 140, 140, 280] },
  jumping: { row: 4, durations: [140, 140, 140, 140, 280] },
  failed: { row: 5, durations: [140, 140, 140, 140, 140, 140, 140, 240] },
  waiting: { row: 6, durations: [150, 150, 150, 150, 150, 260] },
  running: { row: 7, durations: [120, 120, 120, 120, 120, 220] },
  review: { row: 8, durations: [150, 150, 150, 150, 150, 280] },
}

/** 脚底锚点（源坐标）与静态不透明包围盒（命中区/地面间距；运行时无需逐帧扫描） */
export const PET_ANCHOR_X = 100
export const PET_ANCHOR_Y = 182
export const PET_STATIC_BOUNDS = { x0: 26, y0: 22, x1: 172, y1: 182 }

/** 图集版本只由尺寸判定，其余一律拒绝（不静默猜测） */
export function petAtlasVersion(width: number, height: number): PetAtlasVersion | null {
  if (width === PET_ATLAS_W && height === PET_ATLAS_H_V1) return 1
  if (width === PET_ATLAS_W && height === PET_ATLAS_H_V2) return 2
  return null
}

/** 环视扇区：n=0 向上，顺时针每 22.5° 一格；n<8 落第 9 行，否则第 10 行 */
export function petLookFrame(dx: number, dy: number): PetFrame | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return null
  const n = Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360 / 22.5) % 16
  return { row: 9 + Math.floor(n / 8), col: n % 8 }
}

export interface PetGeometry {
  /** 显示缩放（k/16） */
  scale: number
  /** 画布显示尺寸（CSS px） */
  width: number
  height: number
  /** 脚底锚点在画布内的偏移 */
  anchorX: number
  anchorY: number
  /** 命中区（相对画布左上角） */
  hit: { x: number; y: number; w: number; h: number }
}

export function petGeometry(scalePercent: number): PetGeometry {
  const pct = Number.isFinite(scalePercent) && scalePercent > 0 ? scalePercent : 100
  const k = Math.min(9, Math.max(3, Math.round((pct * 6) / 100)))
  const scale = k / 16
  return {
    scale,
    width: Math.round(PET_CELL_W * scale),
    height: Math.round(PET_CELL_H * scale),
    anchorX: Math.round(PET_ANCHOR_X * scale),
    anchorY: Math.round(PET_ANCHOR_Y * scale),
    hit: {
      x: Math.round(PET_STATIC_BOUNDS.x0 * scale),
      y: Math.round(PET_STATIC_BOUNDS.y0 * scale),
      w: Math.round((PET_STATIC_BOUNDS.x1 - PET_STATIC_BOUNDS.x0) * scale),
      h: Math.round((PET_STATIC_BOUNDS.y1 - PET_STATIC_BOUNDS.y0) * scale),
    },
  }
}

/* ============================ 清单校验 ============================ */

const MANIFEST_KEYS = new Set(['id', 'pet_id', 'displayName', 'display_name', 'description', 'spritesheetPath', 'spriteVersionNumber'])
const SHEET_NAMES = new Set(['spritesheet.webp', 'spritesheet.png', 'sprite.webp'])
const RESERVED_ID = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export interface ManifestParseFailure {
  ok: false
  error: string
}

export interface ManifestParseSuccess {
  ok: true
  manifest: PetManifest
  warnings: string[]
}

export type ManifestParseResult = ManifestParseSuccess | ManifestParseFailure

/** 宠物 id 规则：小写字母/数字/连字符，NFKC 不变形，拒绝 Windows 保留名与前缀段 */
export function isSafePetId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length < 1 || id.length > 128) return false
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id.endsWith('-')) return false
  if (id.normalize('NFKC') !== id) return false
  if (RESERVED_ID.test(id)) return false
  const dd = id.indexOf('--')
  if (dd > 0 && RESERVED_ID.test(id.slice(0, dd))) return false
  return true
}

/**
 * 解析并校验收到的 pet.json。
 * opts.width/height 已知时对账声明版本；本地导入缺版本的 V2 允许规范化（allowLegacyV2）。
 */
export function parsePetManifest(
  text: string,
  opts: { width?: number; height?: number; allowLegacyV2?: boolean } = {},
): ManifestParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'bad_json' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'manifest_not_object' }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return { ok: false, error: 'proto_key' }
    if (!MANIFEST_KEYS.has(key)) return { ok: false, error: 'unknown_manifest_key' }
  }
  const ids = [obj.id, obj.pet_id].filter((v) => v != null)
  if (ids.length === 2 && ids[0] !== ids[1]) return { ok: false, error: 'manifest_conflict' }
  const id = ids[0]
  if (!isSafePetId(id)) return { ok: false, error: 'manifest_bad_field' }
  const displayName = obj.displayName ?? obj.display_name
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 96) {
    return { ok: false, error: 'manifest_bad_field' }
  }
  let description: string | undefined
  if (obj.description != null) {
    if (typeof obj.description !== 'string' || obj.description.length > 1024) return { ok: false, error: 'manifest_bad_field' }
    description = obj.description
  }
  const sheet = obj.spritesheetPath == null ? 'spritesheet.webp' : obj.spritesheetPath
  if (typeof sheet !== 'string' || !SHEET_NAMES.has(sheet)) return { ok: false, error: 'unsafe_sheet_path' }
  let version = obj.spriteVersionNumber
  if (version !== undefined && version !== 1 && version !== 2) return { ok: false, error: 'bad_sprite_version' }
  const warnings: string[] = []
  if (opts.width != null && opts.height != null) {
    const actual = petAtlasVersion(opts.width, opts.height)
    if (!actual) return { ok: false, error: 'bad_atlas' }
    if (version === undefined && actual === 2 && opts.allowLegacyV2) {
      version = 2
      warnings.push('legacy_v2_normalized')
    }
    if ((version === undefined ? 1 : version) !== actual) return { ok: false, error: 'manifest_atlas_mismatch' }
  }
  return {
    ok: true,
    manifest: {
      id,
      displayName: displayName.trim(),
      description,
      spritesheetPath: sheet,
      spriteVersionNumber: (version === undefined ? 1 : version) as PetAtlasVersion,
    },
    warnings,
  }
}

/* ============================ 图片头嗅探 ============================ */

export interface PetImageInfo {
  format: 'png' | 'webp'
  width: number
  height: number
  animated: boolean
}

function ascii(bytes: Uint8Array, offset: number, len: number): string {
  let s = ''
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[offset + i] ?? 0)
  return s
}

function u32le(bytes: Uint8Array, o: number): number {
  return ((bytes[o] ?? 0) | ((bytes[o + 1] ?? 0) << 8) | ((bytes[o + 2] ?? 0) << 16) | ((bytes[o + 3] ?? 0) << 24)) >>> 0
}

function u32be(bytes: Uint8Array, o: number): number {
  return (((bytes[o] ?? 0) << 24) | ((bytes[o + 1] ?? 0) << 16) | ((bytes[o + 2] ?? 0) << 8) | (bytes[o + 3] ?? 0)) >>> 0
}

/** 只读文件头，不依赖解码器：宽高必得，动画位单独标记（动画图集一律拒绝） */
export function sniffPetImage(bytes: Uint8Array): PetImageInfo | null {
  if (bytes.length < 24) return null
  // PNG
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') {
    if (u32be(bytes, 8) !== 13 || ascii(bytes, 12, 4) !== 'IHDR') return null
    const width = u32be(bytes, 16)
    const height = u32be(bytes, 20)
    let animated = false
    let pos = 8
    while (pos + 12 <= bytes.length) {
      const len = u32be(bytes, pos)
      const type = ascii(bytes, pos + 4, 4)
      if (type === 'acTL') animated = true
      if (type === 'IEND') break
      if (len > bytes.length - pos - 12) break
      pos += 12 + len
    }
    return { format: 'png', width, height, animated }
  }
  // WebP
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    let pos = 12
    let width = 0
    let height = 0
    let animated = false
    while (pos + 8 <= bytes.length) {
      const fourcc = ascii(bytes, pos, 4)
      const size = u32le(bytes, pos + 4)
      const data = pos + 8
      if (size > bytes.length - data) break
      if (fourcc === 'VP8X') {
        if (size < 10) return null
        const flags = bytes[data] ?? 0
        if (flags & 0x02) animated = true
        width = 1 + ((bytes[data + 4] ?? 0) | ((bytes[data + 5] ?? 0) << 8) | ((bytes[data + 6] ?? 0) << 16))
        height = 1 + ((bytes[data + 7] ?? 0) | ((bytes[data + 8] ?? 0) << 8) | ((bytes[data + 9] ?? 0) << 16))
      } else if (fourcc === 'ANIM' || fourcc === 'ANMF') {
        animated = true
      } else if (fourcc === 'VP8 ' && size >= 10) {
        if (bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) return null
        width = (bytes[data + 6] ?? 0) | ((bytes[data + 7] ?? 0) << 8)
        width &= 0x3fff
        height = (bytes[data + 8] ?? 0) | ((bytes[data + 9] ?? 0) << 8)
        height &= 0x3fff
      } else if (fourcc === 'VP8L' && size >= 5) {
        if (bytes[data] !== 0x2f) return null
        const b0 = bytes[data + 1] ?? 0
        const b1 = bytes[data + 2] ?? 0
        const b2 = bytes[data + 3] ?? 0
        const b3 = bytes[data + 4] ?? 0
        const bits = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
      }
      pos = data + size + (size & 1)
    }
    if (!width || !height) return null
    return { format: 'webp', width, height, animated }
  }
  return null
}

/** 声明文件名与真实格式必须一致（避免 .png 里塞 WebP 的包被静默接受） */
export function sheetExtensionMatches(name: string, format: 'png' | 'webp'): boolean {
  return name.toLowerCase().endsWith('.' + format)
}

/** 图集尺寸与清单声明一致才可入库（备用：解码后二次核对） */
export function imageMatchesSheetSize(width: number, height: number, version: PetAtlasVersion): boolean {
  return petAtlasVersion(width, height) === version
}