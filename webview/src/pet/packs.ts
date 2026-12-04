/**
 * 宠物素材库：内置包 + 本地导入包的存储与图集加载。
 *
 * 本地包存 IndexedDB（图集是二进制，localStorage 放不下；JCEF 站点数据随 IDE 保留），
 * 配置只存 key。内置包走 Vite 资源 URL（单文件降级模式下由构建内联为 data URL）。
 */
import zbotUrl from '@/assets/pets/zbot-v2.webp'
import gooeyUrl from '@/assets/pets/gooey-v2.webp'
import { PET_CELL_H, PET_CELL_W, imageMatchesSheetSize, parsePetManifest, sheetExtensionMatches, sniffPetImage } from './atlas'
import { PET_PACKS_EVENT } from './petConfig'
import type { PetAtlasVersion, PetPack, PetPackMeta } from './types'
import { PetZipError, readPetZip, toArrayBuffer } from './zip'

const BUILTIN_PACKS: PetPack[] = [
  {
    key: 'builtin-zbot',
    id: 'zbot',
    displayName: 'ZBot',
    description: 'A pixel robot with a Z on its chest screen and a status lamp on the antenna.',
    source: 'builtin',
    version: 2,
    atlasName: 'zbot-v2.webp',
    addedAt: 0,
    url: zbotUrl,
    pixelSize: 4,
  },
  {
    key: 'builtin-gooey',
    id: 'gooey',
    displayName: 'Gooey',
    description: 'A pixel app window that walked out of the ZC-GUI icon.',
    source: 'builtin',
    version: 2,
    atlasName: 'gooey-v2.webp',
    addedAt: 0,
    url: gooeyUrl,
    pixelSize: 4,
  },
]

export const PET_MAX_PACKS = 50
export const PET_MAX_TOTAL_BYTES = 128 * 1024 * 1024
export const PET_MAX_ZIP_BYTES = 16 * 1024 * 1024

interface LocalPackRecord extends PetPackMeta {
  blob: Blob
}

const DB_NAME = 'zcode-pet-assets'
const DB_VERSION = 1
const STORE = 'packs'

/** jsdom / 无 IndexedDB 环境的兜底（仅本次内存） */
const memoryStore = new Map<string, LocalPackRecord>()
let dbPromise: Promise<IDBDatabase> | null = null

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase> {
  if (!hasIdb()) return Promise.reject(new Error('no_idb'))
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('idb_open_failed'))
      req.onblocked = () => reject(new Error('idb_blocked'))
    })
  }
  return dbPromise
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('idb_request_failed'))
  })
}

async function listRecords(): Promise<LocalPackRecord[]> {
  if (!hasIdb()) return [...memoryStore.values()]
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, 'readonly')
    const all = await idbRequest(tx.objectStore(STORE).getAll() as IDBRequest<LocalPackRecord[]>)
    if (memoryStore.size === 0) return all
    const byKey = new Map(all.map((r) => [r.key, r]))
    for (const [k, v] of memoryStore) if (!byKey.has(k)) byKey.set(k, v)
    return [...byKey.values()]
  } catch {
    return [...memoryStore.values()]
  }
}

async function putRecord(record: LocalPackRecord): Promise<void> {
  if (!hasIdb()) {
    memoryStore.set(record.key, record)
    return
  }
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, 'readwrite')
    await idbRequest(tx.objectStore(STORE).put(record) as IDBRequest<IDBValidKey>)
    memoryStore.delete(record.key)
  } catch {
    // IndexedDB 不可用：退回内存态，本次会话可用
    memoryStore.set(record.key, record)
  }
}

async function deleteRecord(key: string): Promise<void> {
  memoryStore.delete(key)
  if (!hasIdb()) return
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, 'readwrite')
    await idbRequest(tx.objectStore(STORE).delete(key) as IDBRequest<undefined>)
  } catch {
    /* 同上 */
  }
}

function metaOf(record: LocalPackRecord): PetPackMeta {
  return {
    key: record.key,
    id: record.id,
    displayName: record.displayName,
    description: record.description,
    source: record.source,
    version: record.version,
    atlasName: record.atlasName,
    addedAt: record.addedAt,
  }
}

/** 内置 + 本地包列表（本地包带 blob；按内置优先、导入时间升序） */
export async function loadPetPacks(): Promise<PetPack[]> {
  const locals = (await listRecords())
    .filter((r) => r && r.blob instanceof Blob)
    .sort((a, b) => a.addedAt - b.addedAt)
  return [...BUILTIN_PACKS, ...locals]
}

/* ============================ 导入 ============================ */

export interface PetImportSuccess {
  ok: true
  pack: PetPackMeta
  replaced: boolean
  warnings: string[]
}

export interface PetImportFailure {
  ok: false
  error: string
}

export type PetImportResult = PetImportSuccess | PetImportFailure

/**
 * ZIP → 校验 → 入库。返回的错误码由设置页翻译成文案；
 * 同名（local-<id>）包再次导入视为替换（会覆盖图集，保留 key）。
 */
export async function importPetZipFile(file: File): Promise<PetImportResult> {
  if (file.size <= 0) return { ok: false, error: 'empty' }
  if (file.size > PET_MAX_ZIP_BYTES) return { ok: false, error: 'too_large' }
  let zip
  try {
    zip = await readPetZip(await file.arrayBuffer())
  } catch (e) {
    return { ok: false, error: e instanceof PetZipError ? e.code : 'bad_zip' }
  }
  const info = sniffPetImage(zip.atlas)
  if (!info) return { ok: false, error: 'bad_image' }
  if (info.animated) return { ok: false, error: 'animated_image' }
  if (!sheetExtensionMatches(zip.atlasName, info.format)) return { ok: false, error: 'format_mismatch' }
  const parsed = parsePetManifest(zip.manifestText, {
    width: info.width,
    height: info.height,
    allowLegacyV2: true,
  })
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const manifest = parsed.manifest
  if (!sheetExtensionMatches(manifest.spritesheetPath, info.format)) return { ok: false, error: 'format_mismatch' }
  if (!imageMatchesSheetSize(info.width, info.height, manifest.spriteVersionNumber ?? 1)) {
    return { ok: false, error: 'manifest_atlas_mismatch' }
  }
  const mime = info.format === 'png' ? 'image/png' : 'image/webp'
  const blob = new Blob([toArrayBuffer(zip.atlas)], { type: mime })
  // 真实解码一次，防"头对但解不开"的坏图
  try {
    const bmp = await createImageBitmap(blob)
    const okSize = bmp.width === info.width && bmp.height === info.height
    bmp.close()
    if (!okSize) return { ok: false, error: 'bad_image' }
  } catch {
    return { ok: false, error: 'bad_image' }
  }

  const key = `local-${manifest.id}`
  const existing = await listRecords()
  const old = existing.find((r) => r.key === key)
  if (!old && existing.length >= PET_MAX_PACKS) return { ok: false, error: 'limit' }
  const total = existing.reduce((sum, r) => sum + (r.key === key ? 0 : r.blob.size), 0)
  if (total + blob.size > PET_MAX_TOTAL_BYTES) return { ok: false, error: 'space' }

  const record: LocalPackRecord = {
    key,
    id: manifest.id,
    displayName: manifest.displayName,
    description: manifest.description,
    source: 'local',
    version: (manifest.spriteVersionNumber ?? 1) as PetAtlasVersion,
    atlasName: zip.atlasName,
    addedAt: Date.now(),
    blob,
  }
  await putRecord(record)
  dropPackBitmap(key)
  try {
    window.dispatchEvent(new CustomEvent(PET_PACKS_EVENT))
  } catch {
    /* 事件失败不影响入库 */
  }
  return { ok: true, pack: metaOf(record), replaced: !!old, warnings: parsed.warnings }
}

/** 删除本地包（内置包不可删） */
export async function removePetPack(key: string): Promise<void> {
  if (key.startsWith('builtin-')) return
  await deleteRecord(key)
  dropPackBitmap(key)
  try {
    window.dispatchEvent(new CustomEvent(PET_PACKS_EVENT))
  } catch {
    /* 事件失败不影响删除 */
  }
}

/* ============================ 图集解码缓存 ============================ */

const bitmapCache = new Map<string, Promise<ImageBitmap>>()
const thumbCache = new Map<string, Promise<ImageBitmap>>()

export async function loadPackBlob(pack: PetPack): Promise<Blob> {
  if (pack.blob instanceof Blob) return pack.blob
  if (pack.url) {
    const res = await fetch(pack.url)
    if (!res.ok) throw new Error('asset_fetch_failed')
    return await res.blob()
  }
  throw new Error('asset_missing')
}

/** 解码后按 key 缓存（舞台与缩略图共用；删除包时释放） */
export function loadPackBitmap(pack: PetPack): Promise<ImageBitmap> {
  const cached = bitmapCache.get(pack.key)
  if (cached) return cached
  const p = (async () => {
    const blob = await loadPackBlob(pack)
    return await createImageBitmap(blob)
  })()
  bitmapCache.set(pack.key, p)
  p.catch(() => bitmapCache.delete(pack.key))
  return p
}

export function dropPackBitmap(key: string): void {
  const p = bitmapCache.get(key)
  bitmapCache.delete(key)
  if (p) p.then((bmp) => bmp.close()).catch(() => {})
  const t = thumbCache.get(key)
  thumbCache.delete(key)
  if (t) t.then((bmp) => bmp.close()).catch(() => {})
}

/** idle 首帧的不透明包围盒（图集里宠物四周留白多少不一，缩略图按它裁切）；环境缺失或读像素失败返回 null */
function idleOpaqueBounds(bmp: ImageBitmap): { x: number; y: number; w: number; h: number } | null {
  const cv = document.createElement('canvas')
  cv.width = PET_CELL_W
  cv.height = PET_CELL_H
  const ctx = cv.getContext('2d')
  if (!ctx) return null
  try {
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, PET_CELL_W, PET_CELL_H)
    ctx.drawImage(bmp, 0, 0, PET_CELL_W, PET_CELL_H, 0, 0, PET_CELL_W, PET_CELL_H)
    const data = ctx.getImageData(0, 0, PET_CELL_W, PET_CELL_H).data
    let x0 = PET_CELL_W
    let y0 = PET_CELL_H
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < PET_CELL_H; y++) {
      for (let x = 0; x < PET_CELL_W; x++) {
        if (data[(y * PET_CELL_W + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    return x1 < x0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
  } catch {
    return null
  }
}

const THUMB_MAX_W = 44
const THUMB_MAX_H = 48

/**
 * 设置页缩略图：只取 idle 首帧，按不透明包围盒裁切后等比缩到 44×48 以内（像素风不插值）。
 * 扫描用的 idle 格用完即释放、不保留整图解码（整库缩略图不占内存）；裁切失败退回整格。
 */
export function loadPackThumb(pack: PetPack): Promise<ImageBitmap> {
  const cached = thumbCache.get(pack.key)
  if (cached) return cached
  const p = (async () => {
    const blob = await loadPackBlob(pack)
    const cell = await createImageBitmap(blob, 0, 0, PET_CELL_W, PET_CELL_H)
    let b: { x: number; y: number; w: number; h: number } | null = null
    try {
      b = idleOpaqueBounds(cell)
    } finally {
      cell.close()
    }
    if (!b) {
      return await createImageBitmap(blob, 0, 0, PET_CELL_W, PET_CELL_H, {
        resizeWidth: THUMB_MAX_W,
        resizeHeight: THUMB_MAX_H,
        resizeQuality: 'pixelated',
      })
    }
    const ratio = Math.min(THUMB_MAX_W / b.w, THUMB_MAX_H / b.h)
    return await createImageBitmap(blob, b.x, b.y, b.w, b.h, {
      resizeWidth: Math.max(1, Math.round(b.w * ratio)),
      resizeHeight: Math.max(1, Math.round(b.h * ratio)),
      resizeQuality: 'pixelated',
    })
  })()
  thumbCache.set(pack.key, p)
  p.catch(() => thumbCache.delete(pack.key))
  return p
}

/** 给设置页缩略图用：内核解锁内置包列表（不读 IDB） */
export function builtinPetPacks(): PetPack[] {
  return BUILTIN_PACKS.slice()
}