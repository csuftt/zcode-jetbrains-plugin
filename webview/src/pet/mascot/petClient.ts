/**
 * 像素伙伴引擎的宠物库客户端（移植缝）。
 *
 * 上游引擎通过 zuPetClient 读取第三方宠物清单/素材/配置；这里把我们的
 * IndexedDB 宠物库（packs.ts）与 persist 配置（petConfig.ts）投影成同一形状。
 * 内置 Pane/Zippy 与用户导入包都作为 sprite 条目出现在引擎的「我的宠物」里。
 */
import type { PetConfig, PetPack } from '../types'
import { PET_CONFIG_EVENT, PET_PACKS_EVENT, readPetConfig, writePetConfig } from '../petConfig'
import { builtinPetPacks, enabledPacksOnStage, loadPackBlob, loadPetPacks } from '../packs'

export interface MascotPetPackage {
  key: string
  displayName: string
  format: 1 | 2
  atlas: { sha256: string }
  /** 内置包声明的像素粒度（源像素）；引擎据此按设备像素对齐渲染 */
  pixelSize?: number
  /** idle 行闭眼帧序号（打盹停帧用，见 PetPack.blinkCol） */
  blinkCol?: number
  /** 符号层定位基准（见 PetPack.symbolHead） */
  symbolHead?: { cx: number; earY: number }
  /** 形变动作专用帧（见 PetPack.poseFrames） */
  poseFrames?: { dangle?: [number, number][]; wake?: [number, number][]; squash?: [number, number] }
  /** 纸笔 / 锤子的落点（见 PetPack.workSpot） */
  workSpot?: { x: number; y: number; dir: -1 | 1; quillLift?: number }
}

export interface MascotPetSnapshot {
  probed: boolean
  config: {
    placement: PetConfig['placement']
    scalePercent: number
    radius: number
    lookEnabled: boolean
    hoverEnabled: boolean
    freePositions: PetConfig['freePositions']
  }
  packages: MascotPetPackage[]
}

type Subscriber = (msg: { kind: string }) => void

export interface MascotPetClient {
  get: () => MascotPetSnapshot
  enabledKeys: () => string[]
  loadAsset: (
    key: string,
    sha: string,
    cb: (res: { ok: boolean; blob?: Blob; error?: string }) => void,
  ) => void
  setConfig: (patch: { freePositions?: PetConfig['freePositions'] }, cb: () => void) => void
  subscribe: (cb: Subscriber) => () => void
  probe: () => void
  dispose: () => void
  refresh: () => Promise<void>
}

function toPackage(pack: PetPack): MascotPetPackage {
  return {
    key: pack.key,
    displayName: pack.displayName,
    format: pack.version,
    // 引擎用 sha 做解码缓存键；我们的包按 key 唯一，给个稳定伪 sha 即可
    atlas: { sha256: `pack-${pack.key}` },
    ...(pack.pixelSize ? { pixelSize: pack.pixelSize } : {}),
    ...(typeof pack.blinkCol === 'number' ? { blinkCol: pack.blinkCol } : {}),
    ...(pack.symbolHead ? { symbolHead: pack.symbolHead } : {}),
    ...(pack.poseFrames ? { poseFrames: pack.poseFrames } : {}),
    ...(pack.workSpot ? { workSpot: pack.workSpot } : {}),
  }
}

export function createMascotPetClient(): MascotPetClient {
  let packs: PetPack[] = builtinPetPacks()
  const subs = new Set<Subscriber>()
  const notify = (kind: string) => {
    for (const cb of subs) {
      try {
        cb({ kind })
      } catch {
        /* 单个订阅者异常不影响其它 */
      }
    }
  }

  const refresh = async () => {
    try {
      packs = await loadPetPacks()
    } catch {
      /* 库读取失败：保留内置包 */
    }
  }

  const client: MascotPetClient = {
    get: () => {
      const cfg = readPetConfig()
      return {
        probed: true,
        config: {
          placement: cfg.placement,
          scalePercent: cfg.scalePercent,
          radius: cfg.radius,
          lookEnabled: cfg.lookEnabled,
          hoverEnabled: cfg.hoverEnabled,
          freePositions: cfg.freePositions,
        },
        packages: packs.map(toPackage),
      }
    },
    enabledKeys: () => enabledPacksOnStage(readPetConfig().enabledPacks, packs),
    loadAsset: (key, _sha, cb) => {
      const pack = packs.find((p) => p.key === key)
      if (!pack) {
        cb({ ok: false, error: 'missing_pack' })
        return
      }
      loadPackBlob(pack)
        .then((blob) => cb({ ok: true, blob }))
        .catch(() => cb({ ok: false, error: 'io_error' }))
    },
    setConfig: (patch, cb) => {
      const cfg = readPetConfig()
      writePetConfig({ ...cfg, ...patch })
      cb()
    },
    subscribe: (cb) => {
      subs.add(cb)
      const onConfig = () => notify('config')
      const onPacks = () => {
        void refresh().then(() => notify('config'))
      }
      window.addEventListener(PET_CONFIG_EVENT, onConfig)
      window.addEventListener(PET_PACKS_EVENT, onPacks)
      return () => {
        subs.delete(cb)
        window.removeEventListener(PET_CONFIG_EVENT, onConfig)
        window.removeEventListener(PET_PACKS_EVENT, onPacks)
      }
    },
    probe: () => {},
    dispose: () => {
      subs.clear()
    },
    refresh,
  }

  void refresh().then(() => notify('config'))
  return client
}
