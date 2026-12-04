/**
 * 宠物子系统纯逻辑测试：图集格式/清单校验/动画状态机/ZIP 读取/配置归一。
 * 渲染与 IndexedDB 不在这里测（需要 JCEF/浏览器环境，走 dev server 验收）。
 */
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { PetAnimator } from '@/pet/animator'
import {
  PET_ATLAS_H_V1,
  PET_ATLAS_H_V2,
  petAtlasVersion,
  petGeometry,
  petLookFrame,
  parsePetManifest,
  sniffPetImage,
} from '@/pet/atlas'
import { defaultRoster, emptyRoster, normalizePetConfig } from '@/pet/petConfig'
import { PetZipError, readPetZip } from '@/pet/zip'
import { mascotNativeGeometry } from '@/pet/mascot/engine'

const enc = new TextEncoder()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

interface ZipFileInput {
  name: string
  data: Uint8Array
  method?: 0 | 8
  flags?: number
  badCrc?: boolean
}

function buildZip(files: ZipFileInput[]): ArrayBuffer {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const method = f.method ?? 0
    const comp = method === 8 ? new Uint8Array(deflateRawSync(Buffer.from(f.data))) : f.data
    const crc = f.badCrc ? (crc32(f.data) ^ 1) >>> 0 : crc32(f.data)
    const local = new Uint8Array(30 + name.length + comp.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, f.flags ?? 0, true)
    lv.setUint16(8, method, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, comp.length, true)
    lv.setUint32(22, f.data.length, true)
    lv.setUint16(26, name.length, true)
    local.set(name, 30)
    local.set(comp, 30 + name.length)
    locals.push(local)

    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, f.flags ?? 0, true)
    cv.setUint16(10, method, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, comp.length, true)
    cv.setUint32(24, f.data.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    central.set(name, 46)
    centrals.push(central)
    offset += local.length
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + eocd.length)
  let p = 0
  for (const c of locals) {
    out.set(c, p)
    p += c.length
  }
  for (const c of centrals) {
    out.set(c, p)
    p += c.length
  }
  out.set(eocd, p)
  return out.buffer
}

function pngBytes(width: number, height: number, animated = false): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = new Uint8Array(25)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, 13)
  ihdr.set(enc.encode('IHDR'), 4)
  dv.setUint32(8, width)
  dv.setUint32(12, height)
  const parts = [sig, ihdr]
  if (animated) {
    const actl = new Uint8Array(16)
    new DataView(actl.buffer).setUint32(0, 8)
    actl.set(enc.encode('acTL'), 4)
    parts.push(actl)
  }
  const iend = new Uint8Array(12)
  iend.set(enc.encode('IEND'), 4)
  parts.push(iend)
  const total = parts.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(total)
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}

function webpBytes(width: number, height: number, animated = false): Uint8Array {
  const vp8x = new Uint8Array(8 + 10)
  vp8x.set(enc.encode('VP8X'), 0)
  new DataView(vp8x.buffer).setUint32(4, 10, true)
  vp8x[8] = animated ? 0x02 : 0
  const wm1 = width - 1
  const hm1 = height - 1
  vp8x[12] = wm1 & 0xff
  vp8x[13] = (wm1 >> 8) & 0xff
  vp8x[14] = (wm1 >> 16) & 0xff
  vp8x[15] = hm1 & 0xff
  vp8x[16] = (hm1 >> 8) & 0xff
  vp8x[17] = (hm1 >> 16) & 0xff
  const riff = new Uint8Array(12)
  riff.set(enc.encode('RIFF'), 0)
  new DataView(riff.buffer).setUint32(4, 4 + vp8x.length, true)
  riff.set(enc.encode('WEBP'), 8)
  const out = new Uint8Array(riff.length + vp8x.length)
  out.set(riff, 0)
  out.set(vp8x, riff.length)
  return out
}

describe('atlas 格式', () => {
  it('只按尺寸识别 V1/V2', () => {
    expect(petAtlasVersion(1536, PET_ATLAS_H_V1)).toBe(1)
    expect(petAtlasVersion(1536, PET_ATLAS_H_V2)).toBe(2)
    expect(petAtlasVersion(1536, 2000)).toBeNull()
  })

  it('几何与缩放', () => {
    const g = petGeometry(100)
    expect(g.width).toBe(72)
    expect(g.height).toBe(78)
    expect(g.anchorY).toBe(68)
    const big = petGeometry(150)
    expect(big.width).toBe(108)
    expect(big.scale).toBeCloseTo(9 / 16)
    expect(petGeometry(1).scale).toBeCloseTo(3 / 16)
  })

  it('16 向环视扇区（上行 8、下行 8）', () => {
    expect(petLookFrame(0, -10)).toEqual({ row: 9, col: 0 })
    expect(petLookFrame(10, -10)).toEqual({ row: 9, col: 2 })
    expect(petLookFrame(10, 10)).toEqual({ row: 9, col: 6 })
    expect(petLookFrame(0, 0)).toBeNull()
  })

  it('PNG/WebP 头嗅探与动画位', () => {
    const png = sniffPetImage(pngBytes(1536, 2288))
    expect(png).toEqual({ format: 'png', width: 1536, height: 2288, animated: false })
    expect(sniffPetImage(pngBytes(1536, 2288, true))?.animated).toBe(true)
    const webp = sniffPetImage(webpBytes(1536, 1872))
    expect(webp).toEqual({ format: 'webp', width: 1536, height: 1872, animated: false })
    expect(sniffPetImage(webpBytes(1536, 2288, true))?.animated).toBe(true)
    expect(sniffPetImage(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('pet.json 校验', () => {
  const valid = JSON.stringify({
    id: 'boba',
    displayName: 'Boba',
    description: 'demo',
    spritesheetPath: 'spritesheet.webp',
    spriteVersionNumber: 2,
  })

  it('接受合法清单', () => {
    const r = parsePetManifest(valid, { width: 1536, height: 2288 })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.manifest.id).toBe('boba')
  })

  it('版本与尺寸对账', () => {
    const r = parsePetManifest(valid, { width: 1536, height: 1872 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('manifest_atlas_mismatch')
  })

  it('本地导入缺版本的 V2 允许规范化', () => {
    const noVer = JSON.stringify({ id: 'boba', displayName: 'Boba', spritesheetPath: 'spritesheet.webp' })
    const r = parsePetManifest(noVer, { width: 1536, height: 2288, allowLegacyV2: true })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.manifest.spriteVersionNumber).toBe(2)
      expect(r.warnings).toContain('legacy_v2_normalized')
    }
    const strict = parsePetManifest(noVer, { width: 1536, height: 2288 })
    expect(strict.ok).toBe(false)
  })

  it('拒绝未知键、坏 id 与不安全图集名', () => {
    expect(parsePetManifest(JSON.stringify({ ...JSON.parse(valid), evil: 1 }))).toMatchObject({ ok: false, error: 'unknown_manifest_key' })
    expect(parsePetManifest(JSON.stringify({ ...JSON.parse(valid), id: '../x' }))).toMatchObject({ ok: false, error: 'manifest_bad_field' })
    expect(parsePetManifest(JSON.stringify({ ...JSON.parse(valid), spritesheetPath: '../../x.png' }))).toMatchObject({ ok: false, error: 'unsafe_sheet_path' })
  })
})

describe('宠物动画状态机', () => {
  it('基底姿态与一次性庆祝', () => {
    const a = new PetAnimator({ version: 2 })
    expect(a.tick(0)).toEqual({ row: 0, col: 0 })
    a.setBase('running', 0)
    expect(a.tick(0).row).toBe(7)
    a.success('t1', 100)
    expect(a.tick(100)).toEqual({ row: 8, col: 0 })
    expect(a.tick(2000).row).toBe(7)
    // 同一回合不重复庆祝
    a.success('t1', 2100)
    expect(a.tick(2100).row).toBe(7)
  })

  it('悬停 300ms 挥手且冷却 4s', () => {
    const a = new PetAnimator({ version: 2 })
    a.hover(true, 0)
    expect(a.tick(299).row).toBe(0)
    expect(a.tick(400).row).toBe(3)
    a.hover(true, 1000)
    expect(a.tick(1200).row).not.toBe(3)
  })

  it('拖拽方向与松手回落', () => {
    const a = new PetAnimator({ version: 2 })
    a.dragStart(0)
    a.dragMove(20, 0, 10)
    expect(a.tick(10).row).toBe(1)
    a.dragMove(-40, 0, 20)
    expect(a.tick(20).row).toBe(2)
    a.dragEnd(30)
    expect(a.tick(30).row).toBe(0)
  })

  it('V2 环视、V1 降级、打盹冻结与减少动态', () => {
    const a = new PetAnimator({ version: 2 })
    a.pointerGaze(10, -10, 0)
    expect(a.tick(0).row).toBeGreaterThanOrEqual(9)
    const v1 = new PetAnimator({ version: 1 })
    v1.pointerGaze(10, -10, 0)
    expect(v1.tick(0).row).toBe(0)
    const frozen = new PetAnimator({ version: 2 })
    frozen.setBase('running', 0)
    frozen.setFrozen(true)
    expect(frozen.tick(10_000)).toEqual({ row: 7, col: 0 })
    const reduced = new PetAnimator({ version: 2, reduced: true })
    reduced.setBase('waiting', 0)
    expect(reduced.tick(10_000)).toEqual({ row: 6, col: 0 })
  })
})

describe('ZIP 读取', () => {
  const manifest = JSON.stringify({ id: 'boba', displayName: 'Boba', spritesheetPath: 'spritesheet.png', spriteVersionNumber: 1 })

  it('根目录两文件（store/deflate）', async () => {
    for (const method of [0, 8] as const) {
      const buf = buildZip([
        { name: 'pet.json', data: enc.encode(manifest), method },
        { name: 'spritesheet.png', data: pngBytes(1536, 1872), method },
      ])
      const r = await readPetZip(buf)
      expect(r.manifestText).toContain('Boba')
      expect(r.atlasName).toBe('spritesheet.png')
      expect(sniffPetImage(r.atlas)?.width).toBe(1536)
    }
  })

  it('单一顶层目录布局', async () => {
    const buf = buildZip([
      { name: 'boba/pet.json', data: enc.encode(manifest) },
      { name: 'boba/spritesheet.png', data: pngBytes(1536, 1872) },
    ])
    const r = await readPetZip(buf)
    expect(r.atlasName).toBe('spritesheet.png')
  })

  it('拒绝多余文件、跨目录资源与不安全路径', async () => {
    await expect(
      readPetZip(
        buildZip([
          { name: 'pet.json', data: enc.encode(manifest) },
          { name: 'spritesheet.png', data: pngBytes(1536, 1872) },
          { name: 'README.txt', data: enc.encode('hi') },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'extra_entries' })
    await expect(
      readPetZip(
        buildZip([
          { name: 'a/pet.json', data: enc.encode(manifest) },
          { name: 'b/spritesheet.png', data: pngBytes(1536, 1872) },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'bad_layout' })
    await expect(
      readPetZip(
        buildZip([
          { name: '../pet.json', data: enc.encode(manifest) },
          { name: 'spritesheet.png', data: pngBytes(1536, 1872) },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'unsafe_path' })
  })

  it('拒绝加密、CRC 不符与非 ZIP', async () => {
    await expect(
      readPetZip(
        buildZip([
          { name: 'pet.json', data: enc.encode(manifest), flags: 1 },
          { name: 'spritesheet.png', data: pngBytes(1536, 1872) },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'encrypted' })
    await expect(
      readPetZip(
        buildZip([
          { name: 'pet.json', data: enc.encode(manifest), badCrc: true },
          { name: 'spritesheet.png', data: pngBytes(1536, 1872) },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'crc_mismatch' })
    await expect(readPetZip(new Uint8Array([1, 2, 3, 4]).buffer)).rejects.toBeInstanceOf(PetZipError)
  })
})

describe('宠物配置归一', () => {
  it('默认值与夹取', () => {
    const cfg = normalizePetConfig({ scalePercent: 999, enabledPacks: ['a', 'a', 'b'], freePositions: { a: { nx: -1, ny: 2 } } })
    expect(cfg.scalePercent).toBe(150)
    expect(cfg.enabledPacks).toEqual(['a', 'b'])
    expect(cfg.freePositions.a).toEqual({ nx: 0, ny: 1 })
  })

  it('显式空舞台不被默认宠物覆盖', () => {
    expect(normalizePetConfig({ enabledPacks: [] }).enabledPacks).toEqual([])
  })

  it('最多 16 只', () => {
    const list = Array.from({ length: 20 }, (_, i) => `p${i}`)
    expect(normalizePetConfig({ enabledPacks: list }).enabledPacks).toHaveLength(16)
  })

  it('阵容默认仅 GLM；旧配置带图集包时不额外加原生物种', () => {
    expect(normalizePetConfig({}).roster).toEqual(defaultRoster())
    expect(normalizePetConfig({ enabledPacks: ['builtin-zbot'] }).roster).toEqual(emptyRoster())
    expect(normalizePetConfig({ roster: { glm: true, mini: true } }).roster).toEqual({
      ...emptyRoster(),
      glm: true,
      mini: true,
    })
  })
})

describe('原生物种随「大小」档位缩放', () => {
  it('100% 档是上游基准的 0.8：125% 缩放下每格正好整数物理像素（原生 3、迷你 2）', () => {
    expect(mascotNativeGeometry(false, 100, 1.25)).toEqual({ n: 3, w: 57.6, h: 44.8, bw: 72, bh: 56, ratio: 1.25 })
    expect(mascotNativeGeometry(true, 100, 1.25)).toEqual({ n: 2, w: 32, h: 28.8, bw: 40, bh: 36, ratio: 1.25 })
  })

  it('其他缩放/档位下按物理像素对齐：每格整数像素，CSS 尺寸 × DPR = 画布像素', () => {
    for (const [isMini, pct, dpr, n, bw, bh] of [
      [false, 66, 1.25, 2, 48, 37],
      [false, 130, 1.25, 4, 96, 75],
      [false, 150, 1.25, 5, 120, 93],
      [true, 100, 2, 3, 60, 54],
      [true, 150, 1.25, 3, 60, 54],
    ] as const) {
      const g = mascotNativeGeometry(isMini, pct, dpr)
      expect(g.n).toBe(n)
      expect([g.bw, g.bh]).toEqual([bw, bh])
      expect(g.w * dpr).toBeCloseTo(g.bw, 6)
      expect(g.h * dpr).toBeCloseTo(g.bh, 6)
      expect(g.ratio).toBe(dpr)
    }
  })

  it('相邻两档取整后撞成同一个大小时，偏差大的那档不取整：125% 缩放下 75% 不再与 100% 同大', () => {
    // 75%：一格精确 2.5 物理像素，取整到 3 就和 100% 档一样大 → 保持 1x 画布、尺寸精确
    const g = mascotNativeGeometry(false, 75, 1.25)
    expect(g).toMatchObject({ n: 3, bw: 72, bh: 56, ratio: 0 })
    expect(g.w).toBeCloseTo(48, 6)
    expect(g.h).toBeCloseTo(37.333333, 6)
    // 赢的那档照常对齐
    expect(mascotNativeGeometry(false, 100, 1.25).n).toBe(3)
    // 116% 与 130% 同理；迷你蟹 75% 与 100% 同理；100% 缩放下 100% 档让给正好整数的 75% 档
    expect(mascotNativeGeometry(false, 116, 1.25)).toMatchObject({ n: 3, ratio: 0 })
    expect(mascotNativeGeometry(false, 130, 1.25).n).toBe(4)
    expect(mascotNativeGeometry(true, 75, 1.25)).toMatchObject({ n: 2, ratio: 0 })
    expect(mascotNativeGeometry(true, 100, 1.25).n).toBe(2)
    expect(mascotNativeGeometry(false, 100, 1)).toMatchObject({ n: 3, ratio: 0 })
    expect(mascotNativeGeometry(false, 75, 1).n).toBe(2)
  })

  it('各档宽度严格递增（滑块没有「拖了没反应」的死区），常见缩放比下都成立', () => {
    const levels = [50, 67, 75, 100, 116, 130, 150] // 每个档位 k = 3..9 各取一个
    for (const dpr of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      for (const isMini of [false, true]) {
        const widths = levels.map((pct) => mascotNativeGeometry(isMini, pct, dpr).w)
        for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeGreaterThan(widths[i - 1])
      }
    }
  })

  it('取整偏差超过 25% 就不对齐：保持 1x 画布、尺寸按档位精确走', () => {
    const g = mascotNativeGeometry(false, 50, 1.25)
    expect(g).toMatchObject({ n: 3, bw: 72, bh: 56, ratio: 0 })
    expect(g.w).toBeCloseTo(28.8, 6)
    expect(g.h).toBeCloseTo(22.4, 6)
  })

  it('档位夹在 50%~150%', () => {
    expect(mascotNativeGeometry(false, 10, 1).w).toBe(mascotNativeGeometry(false, 50, 1).w)
    expect(mascotNativeGeometry(false, 500, 1).w).toBe(mascotNativeGeometry(false, 150, 1).w)
  })
})