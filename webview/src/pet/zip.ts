/**
 * 本地宠物 ZIP 读取（零依赖，只信 central directory）。
 *
 * 安全边界（与素材库规格对齐）：
 *   - 只收单包（manifest + 图集两个文件），拒绝 zip64 / 加密 / 非常规压缩方法 / 路径穿越 / 符号链接
 *   - 限制条目数、单条与总解压体积、压缩比；CRC 与声明大小逐项核对
 *   - 只解压目标两个条目，多余文件（含 __MACOSX）直接拒绝
 *
 * 解压用浏览器原生 DecompressionStream('deflate-raw')（JCEF Chromium ≥103）。
 * 不支持时给出明确错误，不做静默降级。
 */

export interface PetZipContent {
  manifestText: string
  manifestName: string
  atlas: Uint8Array
  atlasName: string
}

export class PetZipError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.name = 'PetZipError'
    this.code = code
  }
}

const ZIP_MAX_BYTES = 16 * 1024 * 1024
const ZIP_MAX_ENTRIES = 128
const ZIP_MAX_TOTAL_UNCOMPRESSED = 32 * 1024 * 1024
const ZIP_MAX_ENTRY_UNCOMPRESSED = 16 * 1024 * 1024
const ZIP_MAX_RATIO = 100

const MANIFEST_NAMES = new Set(['pet.json', 'petjson.json', 'petjson-v2.json'])
const ATLAS_NAMES = new Set(['spritesheet.webp', 'spritesheet.png', 'sprite.webp', 'sprite-v2.webp'])

interface CentralEntry {
  name: string
  flags: number
  method: number
  crc: number
  compSize: number
  uncompSize: number
  localOffset: number
  externalAttrs: number
  versionMadeBy: number
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function ascii(bytes: Uint8Array, offset: number, len: number): string {
  let s = ''
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[offset + i] ?? 0)
  return s
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true)
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true)
}

function findEocd(bytes: Uint8Array, view: DataView): number {
  const start = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= start; i--) {
    if (u32(view, i) === 0x06054b50) return i
  }
  return -1
}

function parseCentralDirectory(bytes: Uint8Array, view: DataView): CentralEntry[] {
  const eocd = findEocd(bytes, view)
  if (eocd < 0) throw new PetZipError('bad_zip')
  const disk = u16(view, eocd + 4)
  const cdDisk = u16(view, eocd + 6)
  const total = u16(view, eocd + 10)
  const cdSize = u32(view, eocd + 12)
  const cdOffset = u32(view, eocd + 16)
  if (disk !== 0 || cdDisk !== 0) throw new PetZipError('bad_zip')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new PetZipError('zip64')
  if (total > ZIP_MAX_ENTRIES) throw new PetZipError('too_many_entries')
  if (cdOffset + cdSize > bytes.length) throw new PetZipError('bad_zip')

  const decoder = new TextDecoder('utf-8', { fatal: false })
  const entries: CentralEntry[] = []
  const names = new Set<string>()
  let pos = cdOffset
  let totalUncompressed = 0
  for (let i = 0; i < total; i++) {
    if (pos + 46 > bytes.length || u32(view, pos) !== 0x02014b50) throw new PetZipError('bad_zip')
    const versionMadeBy = u16(view, pos + 4)
    const flags = u16(view, pos + 8)
    const method = u16(view, pos + 10)
    const crc = u32(view, pos + 16)
    const compSize = u32(view, pos + 20)
    const uncompSize = u32(view, pos + 24)
    const nameLen = u16(view, pos + 28)
    const extraLen = u16(view, pos + 30)
    const commentLen = u16(view, pos + 32)
    const externalAttrs = u32(view, pos + 38)
    const localOffset = u32(view, pos + 42)
    if (pos + 46 + nameLen + extraLen + commentLen > bytes.length) throw new PetZipError('bad_zip')
    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen
    if (flags & 0x1) throw new PetZipError('encrypted')
    if (method !== 0 && method !== 8) throw new PetZipError('unsupported_method')
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new PetZipError('zip64')
    // ZIP64 扩展字段出现即拒绝（extra 里逐字段扫，越界即停）
    const extraStart = pos - extraLen - commentLen
    const extraEnd = pos - commentLen
    for (let e = extraStart; e + 4 <= extraEnd; ) {
      const id = u16(view, e)
      const sz = u16(view, e + 2)
      if (id === 0x0001) throw new PetZipError('zip64')
      if (sz > extraEnd - e - 4) break
      e += 4 + sz
    }
    const name = rawName.replace(/\\/g, '/')
    if (!name || name.endsWith('/')) continue
    if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new PetZipError('unsafe_path')
    if (name.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) throw new PetZipError('unsafe_path')
    if (name.startsWith('__MACOSX/') || name === '.DS_Store' || name.endsWith('/.DS_Store')) continue
    const fold = name.toLowerCase()
    if (names.has(fold)) throw new PetZipError('duplicate_entry')
    names.add(fold)
    if ((versionMadeBy >> 8) === 3 && ((externalAttrs >>> 16) & 0xf000) === 0xa000) throw new PetZipError('symlink')
    if (uncompSize > ZIP_MAX_ENTRY_UNCOMPRESSED) throw new PetZipError('too_large')
    totalUncompressed += uncompSize
    if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED) throw new PetZipError('too_large')
    if (uncompSize > 0 && compSize * ZIP_MAX_RATIO < uncompSize) throw new PetZipError('bad_ratio')
    if (localOffset >= bytes.length) throw new PetZipError('bad_zip')
    entries.push({ name, flags, method, crc, compSize, uncompSize, localOffset, externalAttrs, versionMadeBy })
  }
  return entries
}

/** Uint8Array → 独立 ArrayBuffer（Blob/DecompressionStream 的类型要求） */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(out).set(bytes)
  return out
}

async function extractEntry(bytes: Uint8Array, view: DataView, entry: CentralEntry): Promise<Uint8Array> {
  const at = entry.localOffset
  if (at + 30 > bytes.length || u32(view, at) !== 0x04034b50) throw new PetZipError('bad_zip')
  // local 与 central 的名称/方法必须一致（防重叠条目）
  const localFlags = u16(view, at + 6)
  const localMethod = u16(view, at + 8)
  if ((localFlags & 0x1) !== (entry.flags & 0x1) || localMethod !== entry.method) throw new PetZipError('bad_zip')
  const nameLen = u16(view, at + 26)
  const extraLen = u16(view, at + 28)
  const start = at + 30 + nameLen + extraLen
  if (start + entry.compSize > bytes.length) throw new PetZipError('bad_zip')
  // local 与 central 的文件名必须一致（防重叠/别名条目）
  const localName = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(at + 30, at + 30 + nameLen))
    .replace(/\\/g, '/')
  if (localName !== entry.name) throw new PetZipError('bad_zip')
  const compressed = bytes.subarray(start, start + entry.compSize)
  let out: Uint8Array
  if (entry.method === 0) {
    if (compressed.length !== entry.uncompSize) throw new PetZipError('size_mismatch')
    out = compressed
  } else {
    if (typeof DecompressionStream === 'undefined') throw new PetZipError('unsupported_deflate')
    try {
      const stream = new Blob([toArrayBuffer(compressed)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      out = new Uint8Array(await new Response(stream).arrayBuffer())
    } catch {
      throw new PetZipError('bad_deflate')
    }
  }
  if (out.length !== entry.uncompSize) throw new PetZipError('size_mismatch')
  if (crc32(out) !== entry.crc) throw new PetZipError('crc_mismatch')
  return out
}

function dirname(name: string): string {
  const idx = name.lastIndexOf('/')
  return idx < 0 ? '' : name.slice(0, idx)
}

function basename(name: string): string {
  const idx = name.lastIndexOf('/')
  return idx < 0 ? name : name.slice(idx + 1)
}

/** 读 ZIP → manifest 文本 + 图集字节；布局只接受根目录或单一顶层目录 */
export async function readPetZip(buffer: ArrayBuffer): Promise<PetZipContent> {
  if (buffer.byteLength > ZIP_MAX_BYTES) throw new PetZipError('too_large')
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const entries = parseCentralDirectory(bytes, view)
  const manifests = entries.filter((e) => MANIFEST_NAMES.has(basename(e.name)))
  const atlases = entries.filter((e) => ATLAS_NAMES.has(basename(e.name)))
  if (manifests.length !== 1 || atlases.length !== 1) throw new PetZipError('bad_layout')
  if (entries.length !== 2) throw new PetZipError('extra_entries')
  const man = manifests[0]
  const atlas = atlases[0]
  if (dirname(man.name) !== dirname(atlas.name)) throw new PetZipError('bad_layout')
  const [manifestBytes, atlasBytes] = await Promise.all([
    extractEntry(bytes, view, man),
    extractEntry(bytes, view, atlas),
  ])
  return {
    manifestText: new TextDecoder('utf-8', { fatal: false }).decode(manifestBytes),
    manifestName: basename(man.name),
    atlas: atlasBytes,
    atlasName: basename(atlas.name),
  }
}

/** 诊断用：判断字节是否是 ZIP（导入入口的早退） */
export function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && ascii(bytes, 0, 4) === 'PK\u0003\u0004'
}