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
import { defaultPetConfig, defaultRoster, emptyRoster, normalizePetConfig } from '@/pet/petConfig'
import {
  petDockBandClearance,
  petDockClearance,
  petDockLevel,
  petDockPanelClearance,
  petHostBox,
  replyDividerAbove,
} from '@/pet/dock'
import { builtinPetPacks, enabledPacksOnStage } from '@/pet/packs'
import { PetZipError, readPetZip } from '@/pet/zip'
import {
  mascotNativeGeometry,
  mascotSpriteForm,
  mascotSpriteSymbolBody,
  mascotSpriteSymbols,
} from '@/pet/mascot/engine'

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

  it('旧内置包键迁移到新宠物（0.4.9 换形象）', () => {
    const cfg = normalizePetConfig({
      enabledPacks: ['builtin-zbot', 'builtin-gooey'],
      freePositions: { 'builtin-zbot': { nx: 0.5, ny: 0.5 } },
    })
    expect(cfg.enabledPacks).toEqual(['builtin-pane', 'builtin-zippy'])
    expect(cfg.freePositions['builtin-pane']).toEqual({ nx: 0.5, ny: 0.5 })
    expect(cfg.freePositions['builtin-zbot']).toBeUndefined()
  })

  it('阵容默认仅 GLM；旧配置带图集包时不额外加原生物种', () => {
    expect(normalizePetConfig({}).roster).toEqual(defaultRoster())
    expect(normalizePetConfig({ enabledPacks: ['builtin-pane'] }).roster).toEqual(emptyRoster())
    expect(normalizePetConfig({ roster: { glm: true, mini: true } }).roster).toEqual({
      ...emptyRoster(),
      glm: true,
      mini: true,
    })
  })
})

describe('原生物种随「大小」档位缩放', () => {
  it('100% 档是上游基准的 0.8：125% 缩放下每格正好整数物理像素（原生 3、迷你 2）', () => {
    expect(mascotNativeGeometry(false, 100, 1.25)).toEqual({
      n: 3,
      w: 57.6,
      h: 44.8,
      bw: 72,
      bh: 56,
      ratio: 1.25,
      effPx: 3,
    })
    expect(mascotNativeGeometry(true, 100, 1.25)).toEqual({
      n: 2,
      w: 32,
      h: 28.8,
      bw: 40,
      bh: 36,
      ratio: 1.25,
      effPx: 2,
    })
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
      expect(g.effPx).toBe(n)
    }
  })

  it('相邻两档取整后撞成同一个大小时，偏差大的那档不取整：125% 缩放下 75% 不再与 100% 同大', () => {
    // 75%：一格精确 2.5 物理像素，取整到 3 就和 100% 档一样大 → 保持 1x 画布、尺寸精确
    const g = mascotNativeGeometry(false, 75, 1.25)
    expect(g).toMatchObject({ n: 3, bw: 72, bh: 56, ratio: 0 })
    expect(g.w).toBeCloseTo(48, 6)
    expect(g.h).toBeCloseTo(37.333333, 6)
    // 未对齐时每格是 CSS 尺寸 × DPR / 24 的非整数设备像素（图集宠物的符号按它定格子大小）
    expect(g.effPx).toBeCloseTo((48 * 1.25) / 24, 6)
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

describe('图集宠物的符号层与原生同源', () => {
  // 道具帧带 at（工位落点），头上叠的符号只带 lift
  const count = (pose: string, tick: number) => mascotSpriteSymbols(pose, tick).length
  const sparks = (pose: string, tick: number) =>
    mascotSpriteSymbols(pose, tick).filter((s) => !(s as { at?: unknown }).at).length
  const frameKey = (pose: string, tick: number) =>
    mascotSpriteSymbols(pose, tick)[0]?.f.rows.join('/')

  it('打字/建设/抱本的加号只在 节拍 % 4 === 0 那一拍出现：四只错开序号时轮流传', () => {
    for (const pose of ['typing', 'building', 'idle-laptop'] as const) {
      for (let tick = -4; tick < 24; tick++) expect(sparks(pose, tick)).toBe(tick % 4 === 0 ? 1 : 0)
      // 宿主按「全局节拍 + 宠物序号」取拍：任一拍，序号 0~3 的四只里恰好一只亮
      for (let tick = 0; tick < 16; tick++)
        expect([0, 1, 2, 3].filter((idx) => sparks(pose, tick + idx) === 1)).toHaveLength(1)
    }
    // 来新消息是常亮
    for (let tick = 0; tick < 8; tick++) expect(count('notification', tick)).toBe(1)
  })

  it('托腮思考的省略号逐拍左右移，打盹的大 Z 小 Z 每 5 拍换一次', () => {
    const dots = (tick: number) => mascotSpriteSymbols('thinking', tick)[0]?.f.ox
    for (let tick = 0; tick < 12; tick++) expect(count('thinking', tick)).toBe(1)
    expect(new Set([0, 1, 2, 3].map(dots)).size).toBe(4)
    expect(dots(1)).toBe(dots(0)! + 1)
    expect(frameKey('sleeping', 0)).toBe(frameKey('sleeping', 4))
    expect(frameKey('sleeping', 0)).not.toBe(frameKey('sleeping', 5))
    expect(frameKey('sleeping', 5)).toBe(frameKey('sleeping', 9))
    expect(frameKey('sleeping', 10)).toBe(frameKey('sleeping', 0))
  })

  it('符号动作接管身体：生气踩朝左的跑步行（头留在符号这一侧）、追激光扑跳、打盹闭眼', () => {
    expect(mascotSpriteSymbolBody('angry')).toBe('running-left')
    expect(mascotSpriteSymbolBody('chaseDot')).toBe('jumping')
    expect(mascotSpriteSymbolBody('sleeping')).toBe('sleep')
    expect(mascotSpriteSymbolBody('tickle')).toBe('review')
    expect(mascotSpriteSymbolBody('thinking')).toBe('')
    expect(mascotSpriteSymbolBody('typing')).toBe('')
  })

  it('身子会跳起来的动作把符号抬高，不撞耳朵', () => {
    expect(mascotSpriteSymbols('chaseDot', 0)[1]?.lift).toBe(3)
    expect(mascotSpriteSymbols('happy', 0)[0]?.lift).toBe(2)
    expect(mascotSpriteSymbols('tickle', 0)[0]?.lift).toBe(2)
    expect(mascotSpriteSymbols('notification', 0)[0]?.lift ?? 0).toBe(0)
  })

  it('打字/抱本 = 纸 + 鹅毛笔（同原生非 GLM 物种），建设 = 横躺在工位上的锤子；落点取包声明的工位', () => {
    const pane = { workSpot: { x: 66, y: 184, dir: -1 as const, quillLift: 2 }, symbolHead: { cx: 72.5, earY: 103 } }
    const sheet = (pose: string, tick: number, pkg = pane) => mascotSpriteSymbols(pose, tick, pkg, 4)
    // 纸居中落在工位、底边贴地；笔在纸靠远端的那半边，逐拍挪一格、朝左的宠物笔尖朝右下
    const [paper, quill] = sheet('typing', 0)
    expect(paper?.at).toEqual([66, 184])
    expect(quill?.at).toEqual([66 - 1.5 * 4, 184 - 2 * 4])
    expect(quill?.flip).toBe(true)
    expect(sheet('typing', 1)[1]?.at).toEqual([66 - 2.5 * 4, 184 - 4])
    // 加号只在 % 4 === 0 那一拍叠上来
    expect(sheet('typing', 0)).toHaveLength(3)
    expect(sheet('typing', 1)).toHaveLength(2)
    expect(sheet('idle-laptop', 4)).toHaveLength(3)
    // 没声明工位的包：头部中心正前方 3.5 格、脚底线
    expect(mascotSpriteSymbols('typing', 1, { symbolHead: { cx: 100, earY: 104 } }, 4)[0]?.at).toEqual([114, 184])
    // 锤子：前两拍贴地、后两拍抬 2 格；柄朝着宠物（朝左 = 锤头在左）
    const [down] = sheet('building', 0)
    const [up] = sheet('building', 2)
    expect(down?.at).toEqual([66, 184])
    expect(up?.at).toEqual([66, 176])
    expect(down?.f.rows).toEqual(['kk..', 'kk..', 'kkll', '.c..'])
    expect(sheet('building', 0, { workSpot: { x: 100, y: 184, dir: 1 } })[0]?.f.rows).toEqual([
      '..kk', '..kk', 'llkk', '..c.',
    ])
    expect(sheet('building', 0)).toHaveLength(2)
    expect(sheet('building', 1)).toHaveLength(1)
  })

  it('内置包的声明自洽：形变专用帧落在常规动作没占的格，符号基准在头顶、纸笔落在身前', () => {
    const packs = builtinPetPacks()
    expect(packs.map((p) => p.key)).toEqual(['builtin-pane', 'builtin-zippy', 'builtin-pelican'])
    // 常规动作各占几格跟着引擎的帧表：idle 行 6 格、waving 行 4 格，这两行剩下的才能放专用帧
    const free = new Set(['0,6', '0,7', '3,4', '3,6', '3,7'])
    for (const pack of packs) {
      const pf = pack.poseFrames!
      const cells = [...(pf.dangle ?? []), ...(pf.wake ?? []), ...(pf.squash ? [pf.squash] : [])]
      expect(cells.length).toBeGreaterThan(0)
      for (const [row, col] of cells) expect(free.has(`${row},${col}`)).toBe(true)
      expect(pack.pixelSize).toBe(4)
      expect(pack.blinkCol).toBeLessThan(6)
    }
    const pelican = packs[2]
    // idle 首帧的不透明包围盒是 (44,102)-(154,184)：头顶在第 102 行，头在正中第 91 列
    expect(pelican.symbolHead).toEqual({ cx: 91, earY: 102 })
    expect(pelican.workSpot).toEqual({ x: 40, y: 184, dir: -1, quillLift: 2 })
    // 纸（6 格宽）落在 x 22..58，不压前轮（左缘 62）；笔尖朝右下、落在纸上
    const [pelPaper, pelQuill] = mascotSpriteSymbols('typing', 0, pelican, 6)
    expect(pelPaper?.at).toEqual([40, 184])
    expect(pelQuill?.at).toEqual([31, 172])
    expect(pelQuill?.flip).toBe(true)

    const zippy = packs[1]
    // idle 首帧的不透明包围盒是 (54,98)-(140,184)：呆毛顶在第 98 行，头在正中第 94 列
    expect(zippy.symbolHead).toEqual({ cx: 94, earY: 98 })
    expect(zippy.workSpot).toEqual({ x: 63, y: 184, dir: -1 })
    // 纸落在身前 x 48..78（喙尖底下、脚前面）；鹅毛笔按默认离地 5 格立着，顶在 y 136，正好挨着喙尖底下
    const [paper, quill] = mascotSpriteSymbols('typing', 0, zippy, 6)
    expect(paper?.at).toEqual([63, 184])
    expect(quill?.at).toEqual([54, 154])
    expect(quill?.flip).toBe(true)
  })

  it('上场数只算素材库里还在的包：配置里留着已下架的内置包、素材被清掉的本地包也不多算', () => {
    const packs = builtinPetPacks()
    // 最早的内置包 builtin-momo 早已下架、没有后继映射，装过早期验证包的配置里还留着它
    expect(
      enabledPacksOnStage(['builtin-momo', 'builtin-pane', 'builtin-zippy', 'builtin-pelican'], packs),
    ).toEqual(['builtin-pane', 'builtin-zippy', 'builtin-pelican'])
    expect(enabledPacksOnStage(['local-gone', 'builtin-pane'], packs)).toEqual(['builtin-pane'])
    expect(enabledPacksOnStage([], packs)).toEqual([])
  })
})

describe('图集宠物的形变层', () => {
  // 内置包：144x156 的画布，脚底线 184*0.75 = 138
  const pkg = {
    symbolHead: { cx: 72.5, earY: 103 },
    poseFrames: { dangle: [[0, 6], [0, 7]], wake: [[3, 6], [3, 7]], squash: [3, 4] },
  }
  const actor = (over: Record<string, unknown> = {}) => ({
    cv: { width: 144, height: 156 },
    entry: { pkg },
    ...over,
  })

  it('平时不变形', () => {
    expect(mascotSpriteForm(actor(), null, 1000, false, '')).toBeNull()
  })

  it('落地压扁：有专用帧就整段时间停在那帧（同原生换一帧压扁姿势），结束后复原', () => {
    const a = actor({ squashUntil: 2000 })
    expect(mascotSpriteForm(a, null, 1000, false, '')).toMatchObject({ cell: [3, 4], kx: 1, ky: 1 })
    expect(mascotSpriteForm(a, null, 1900, false, '')?.cell).toEqual([3, 4])
    expect(mascotSpriteForm(a, null, 2000, false, '')).toBeNull()
    // 静态帧不算动效：减少动态效果时照常显示
    expect(mascotSpriteForm(a, null, 1200, true, '')?.cell).toEqual([3, 4])
  })

  it('没声明专用帧的包：一落地压到最扁，沿脚底线回弹、微微拉长后归位', () => {
    const a = actor({ squashUntil: 2000, entry: { pkg: { symbolHead: { cx: 72.5, earY: 103 } } } })
    const squash = (since: number) => mascotSpriteForm(a, null, 1000 + since, false, '')
    const k0 = squash(0)?.ky ?? 1
    expect(k0).toBeLessThan(0.7) // 最扁
    expect(squash(0)?.ay).toBe(138) // 以脚底线为轴
    const heights = [0, 100, 200, 300, 400].map((ms) => squash(ms)?.ky ?? 1)
    expect(heights[1]).toBeGreaterThan(heights[0])
    expect(heights[2]).toBeGreaterThan(1) // 回弹时比原来高一点
    expect(heights[3]).toBeGreaterThan(1)
    expect(heights[4]).toBeCloseTo(1, 2)
    // 减少动态效果时不压
    const still = actor({ squashUntil: 2000, entry: { pkg: { symbolHead: { cx: 72.5, earY: 103 } } } })
    expect(mascotSpriteForm(still, null, 1300, true, '')).toMatchObject({ kx: 1, ky: 1 })
  })

  it('探头偷看：身子压扁下沉，沿脚底线裁掉下面，眼睛往上看', () => {
    const f = mascotSpriteForm(actor(), null, 1000, false, 'peek')
    expect(f?.clipY).toBe(138)
    expect(f?.ky).toBeLessThan(1)
    expect(f?.kx).toBeGreaterThan(1)
    // 耳尖到脚底的 62% 那条线，变换后正好落在脚底线上
    const ear = 103 * 0.75
    const cut = ear + 0.62 * (187 * 0.75 - ear)
    expect(138 + (cut - 138) * (f?.ky ?? 1) + (f?.ty ?? 0)).toBeCloseTo(138, 6)
    expect(f?.ty).toBeGreaterThan(0)
    // 打盹时不探头；同时落地时探头优先（同原生：拖拽 > 探头 > 落地 > 睡醒）
    expect(mascotSpriteForm(actor(), { sleep: true }, 1000, false, 'peek')).toBeNull()
    // 身子固定用环视行的「往上看」那一帧（V2 图集有环视行；V1 没有，沿用当前动画帧）
    expect(mascotSpriteForm(actor({ adapter: { version: 2 } }), null, 1000, false, 'peek')?.cell).toEqual([
      9, 0,
    ])
    expect(mascotSpriteForm(actor({ adapter: { version: 1 } }), null, 1000, false, 'peek')?.cell).toBeNull()
    expect(mascotSpriteForm(actor({ squashUntil: 5000 }), null, 1000, false, 'peek')?.key).toBe('p')
    expect(mascotSpriteForm(actor({ squashUntil: 5000, wakeUntil: 6000 }), null, 1000, false, '')?.cell).toEqual([
      3, 4,
    ])
  })

  it('拎起悬空晃：取包声明的专用帧逐格轮换，绕耳尖左右摆；拖拽和飞行都算', () => {
    const a = actor({ dragging: true })
    const f0 = mascotSpriteForm(a, null, 0, false, '')
    const f1 = mascotSpriteForm(a, null, 120, false, '')
    const f2 = mascotSpriteForm(a, null, 700, false, '')
    expect(f0?.cell).toEqual([0, 6])
    expect(f1?.cell).toEqual([0, 7])
    expect(f0?.ay).toBe(103 * 0.75)
    expect(f0?.rot).toBe(0)
    expect(f1?.rot).toBeGreaterThan(0)
    expect(f2?.rot).toBeCloseTo(0, 6) // 700ms 摆一个来回
    // 预览里拎起（animator.drag）、抛掷飞行（flying）同样走悬空帧
    expect(mascotSpriteForm(actor(), { drag: true }, 0, false, '')?.cell).toEqual([0, 6])
    expect(mascotSpriteForm(actor({ flying: true }), null, 120, false, '')?.cell).toEqual([0, 7])
    // 减少动态效果：停在第一帧，不摆
    const still = mascotSpriteForm(a, null, 120, true, '')
    expect(still?.cell).toEqual([0, 6])
    expect(still?.rot).toBe(0)
    // 没声明专用帧的包不变形
    expect(mascotSpriteForm(actor({ dragging: true, entry: { pkg: {} } }), null, 0, false, '')).toBeNull()
  })

  it('睡醒伸懒腰：专用帧逐格轮换 + 以脚底为轴先拉长再收回，960ms 后结束', () => {
    const a = actor({ wakeUntil: 1960 })
    expect(mascotSpriteForm(a, null, 1000, false, '')?.cell).toEqual([3, 6])
    expect(mascotSpriteForm(a, null, 1220, false, '')?.cell).toEqual([3, 7])
    expect(mascotSpriteForm(a, null, 1480, false, '')?.ky).toBeGreaterThan(1) // 中段拉得最长
    expect(mascotSpriteForm(a, null, 1960, false, '')).toBeNull()
    expect(mascotSpriteForm(a, null, 1480, true, '')?.ky).toBe(1)
    // 被拎起来时优先悬空
    expect(mascotSpriteForm(actor({ dragging: true, wakeUntil: 5000 }), null, 1000, false, '')?.cell).toEqual([0, 6])
  })
})

describe('宠物站位', () => {
  it('停在状态卡上沿：站位让在状态卡上方，和折叠后站在输入卡上时等高（折叠前后宠物栏一样高）', () => {
    const level = petDockLevel(defaultPetConfig())
    expect(level).toBe(6)
    // 折叠后落在输入卡上沿：输入卡上方原有 16px（状态卡下边距 8 + 调高手柄 8），补足到整只宠物加 4px 余量
    expect(petDockClearance(level)).toBe(33)
    // 状态卡上方 = 折叠后的整段留白：输入卡上方原有 18px（分隔线 1 + 内边距 9 + 手柄 8）+ 手柄上边距
    expect(petDockPanelClearance(level)).toBe(51)
    for (let l = 3; l <= 9; l++) {
      expect(16 + petDockClearance(l)).toBe(Math.round((44.8 * l) / 6) + 4)
      expect(petDockPanelClearance(l)).toBe(18 + petDockClearance(l))
    }
    // 没停靠（关着 / 自由停放 / 台上没宠物）两处都不让
    const base = defaultPetConfig()
    expect(petDockPanelClearance(petDockLevel({ ...base, enabled: false }))).toBe(0)
    expect(petDockClearance(petDockLevel({ ...base, placement: 'free' }))).toBe(0)
    expect(petDockClearance(petDockLevel({ ...base, roster: emptyRoster() }))).toBe(0)
  })

  it('待命条也在站位里时：站位容不下整条就抬到容得下，够高就不动；没停靠不抬', () => {
    // 100% 档站位 51 本来就容得下（待命条在站位顶下 13~39）
    expect(petDockBandClearance(51, true)).toBe(51)
    expect(petDockBandClearance(51, false)).toBe(51)
    // 50% / 67% / 83% 档站位 28 / 36 / 43：抬到 48 = 折叠时最小档让完待命条的整段留白（原有 18 + 整条 30）
    for (const c of [28, 36, 43]) {
      expect(petDockBandClearance(c, true)).toBe(48)
      expect(petDockBandClearance(c, false)).toBe(c)
    }
    // 宠物关了 / 自由停放：没有站位，待命条回输入区自己的行，这里不抬
    expect(petDockBandClearance(0, true)).toBe(0)
  })

  it('回复的底部分隔线露在输入区分隔线上方才让位：滚出消息区可见范围、还没消息、被横幅顶下去都不算', () => {
    // 消息滚动区可见 0~500，滚到底时最后一条消息离底边 24px（消息区底边距），输入区的线就在滚动区下沿
    const list = { left: 0, top: 0, width: 600, height: 500 }
    expect(replyDividerAbove(list, 476, 500)).toBe(true)
    expect(replyDividerAbove(list, 500, 500)).toBe(true) // 底线正好贴着滚动区下沿，还看得见
    // 往上滚：最后一条消息的下沿被滚动区裁掉
    expect(replyDividerAbove(list, 520, 500)).toBe(false)
    // 还没有消息
    expect(replyDividerAbove(list, null, 500)).toBe(false)
    expect(replyDividerAbove(null, 476, 500)).toBe(false)
    // 滚动区和输入区之间夹着横幅：线在 530，但消息下沿 510 早已被滚动区（到 500 为止）裁掉
    expect(replyDividerAbove(list, 510, 530)).toBe(false)
    expect(replyDividerAbove(list, 476, 530)).toBe(true)
    // 最后一条消息整条滚到滚动区上方之外
    expect(replyDividerAbove(list, -5, 500)).toBe(false)
  })

  it('宿主矩形：状态卡渲染着时上沿取状态卡、下沿仍是输入卡底、左右随输入卡；没有状态卡就是输入卡本身', () => {
    const card = { left: 8, top: 700, width: 684, height: 120 }
    expect(petHostBox(card, null)).toEqual(card)
    expect(petHostBox(card, { left: 20, top: 646, width: 660, height: 29 })).toEqual({
      left: 8,
      top: 646,
      width: 684,
      height: 174,
    })
  })

  it('站位里有待命条：宿主左沿收到它右沿之外再留 8px，宠物到不了它上头；舞台至少还留 120 宽', () => {
    const card = { left: 8, top: 700, width: 684, height: 120 }
    const panel = { left: 20, top: 646, width: 660, height: 29 }
    // 待命条右沿 100：左沿 108，其余不变（折叠、展开都一样）
    const bar = { left: 18, top: 672, width: 82, height: 26 }
    expect(petHostBox(card, null, bar)).toEqual({ left: 108, top: 700, width: 584, height: 120 })
    expect(petHostBox(card, panel, bar)).toEqual({ left: 108, top: 646, width: 584, height: 174 })
    // 待命条太宽（失败态三个按钮）：不让到舞台没了的地步
    expect(petHostBox(card, null, { left: 18, top: 672, width: 640, height: 26 })).toEqual({
      left: 572,
      top: 700,
      width: 120,
      height: 120,
    })
    // 待命条右沿在宿主左沿之左：不用让
    expect(petHostBox(card, null, { left: -50, top: 672, width: 40, height: 26 })).toEqual(card)
  })
})