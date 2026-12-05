/**
 * 设置 → 像素宠物（移植版）。
 *
 * 阵容/摆件/行为配置写入 persist kv；导入的 Codex 宠物包走 IndexedDB。
 * 原生六种像素伙伴由引擎程序化绘制：卡片缩略图直接调引擎的 drawMascotPreview，
 * 「全状态实时预览」挂引擎自带的预览舞台（与正式舞台同一套绘制）。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MASCOT_HABITATS,
  drawMascotPreview,
  mascotHabitatName,
  mascotMountPreview,
  mascotPreviewRelayout,
  mascotSpeciesName,
  mascotStopPreview,
  mascotSync,
} from './mascot/engine'
import {
  PET_MAX_VISIBLE,
  PET_PACKS_EVENT,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  onPetConfigChange,
  readPetConfig,
  writePetConfig,
} from './petConfig'
import { petImportErrorKey } from './petErrors'
import {
  builtinPetPacks,
  enabledPacksOnStage,
  importPetZipFile,
  loadPackThumb,
  loadPetPacks,
  removePetPack,
} from './packs'
import { pickPetZipViaBridge } from './petZipPicker'
import { paintWholeBitmap, sizePetCanvas } from './render'
import type { PetConfig, PetPack, PetRoster } from './types'
import { SettingToggle } from '@/components/SettingToggle'
import '../styles/basic-settings.less'
import '../styles/pet-settings.less'

const SPECIES: { key: keyof PetRoster; kind: string }[] = [
  { key: 'glm', kind: 'glm' },
  { key: 'clawd', kind: 'clawd' },
  { key: 'cat', kind: 'cat' },
  { key: 'dragon', kind: 'dragon' },
  { key: 'whale', kind: 'whale' },
  { key: 'mini', kind: 'cowboy' },
]

const PRESETS: Record<string, PetRoster> = {
  duo: { glm: false, clawd: true, cat: true, dragon: false, whale: false, mini: false },
  quad: { glm: false, clawd: true, cat: true, dragon: true, whale: true, mini: false },
  quadCrabs: { glm: false, clawd: true, cat: true, dragon: true, whale: true, mini: true },
  fiveCrabs: { glm: true, clawd: true, cat: true, dragon: true, whale: true, mini: true },
}

function SpeciesPreview({ kind }: { kind: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.width = 72
    canvas.height = 56
    let tick = 0
    const draw = () => drawMascotPreview(canvas, kind, 'idle', tick++)
    draw()
    const timer = window.setInterval(draw, 600)
    return () => window.clearInterval(timer)
  }, [kind])
  return <canvas ref={ref} className="pet-species-card__canvas" aria-hidden="true" />
}

/** 上游同款的 30 个预览姿态（引擎 data-pose 原值） */
const PREVIEW_POSES = [
  'idle',
  'idle-look',
  'idle-wave',
  'idle-laptop',
  'walk',
  'thinking',
  'typing',
  'building',
  'compacting',
  'music',
  'conducting',
  'happy',
  'glmCode',
  'chroma',
  'dragonFlame',
  'chaseDot',
  'angry',
  'slashPlan',
  'slashLearnBulb',
  'slashTeam',
  'peek',
  'notification',
  'error',
  'sleeping',
  'waking',
  'poke-left',
  'poke-right',
  'tickle',
  'drag',
  'squash',
]

/** 姿态 → 文案键（沿用首批键名，未列出的同名） */
const POSE_LABEL_KEY: Record<string, string> = {
  'idle-look': 'look',
  'idle-wave': 'wave',
  'idle-laptop': 'laptop',
  thinking: 'think',
  happy: 'success',
  'poke-left': 'pokeLeft',
  'poke-right': 'pokeRight',
}

/** 引擎初始落位参数（与 zuMascotCreateActor 同口径）：主位从右往左按 58px 一档，迷你小蟹角占左侧一簇 */
const PREVIEW_SLOT_GAP = 58
const PREVIEW_ACTOR_W = 72
const PREVIEW_STAGE_PAD = 36
const PREVIEW_MINI_ZONE = 172
/** 非迷你原生伙伴在主排的档位（引擎固定顺序，与是否启用无关） */
const NATIVE_SLOTS: [keyof PetRoster, number][] = [
  ['cat', 0],
  ['clawd', 1],
  ['dragon', 2],
  ['whale', 3],
  ['glm', 4],
]

/** 当前阵容在预览里排一排所需的舞台宽度；超出容器时整舞台等比缩小，保证全部可见 */
function previewStageWidth(config: PetConfig): number {
  const r = config.roster
  let nextIdx = 0
  let maxSlot = -1
  for (const [key, slot] of NATIVE_SLOTS) {
    if (!r[key]) continue
    nextIdx++
    maxSlot = Math.max(maxSlot, slot)
  }
  let mini = r.mini
  if (mini) nextIdx += 3
  if (maxSlot < 0 && !mini) {
    // 没有原生伙伴时引擎展示样例阵容 quad_crabs（四宠 + 三蟹），图集宠物排在其后
    maxSlot = 3
    mini = true
    nextIdx = 7
  }
  for (let j = 0; j < config.enabledPacks.length; j++) maxSlot = Math.max(maxSlot, nextIdx++)
  return (
    PREVIEW_STAGE_PAD +
    PREVIEW_ACTOR_W +
    PREVIEW_SLOT_GAP * Math.max(0, maxSlot) +
    (mini ? PREVIEW_MINI_ZONE : 0)
  )
}

/**
 * 全状态实时预览：挂引擎自带的预览舞台（原生阵容 + 已启用图集宠物 + 昼夜摆件），
 * 可轻戳/拖拽叠塔；阵容、摆件、尺寸变化由引擎按指纹自动重建。
 */
function StagePreview({ pose, config }: { pose: string; config: PetConfig }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(0)

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const update = () => setBoxW(Math.round(box.clientWidth))
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(box)
    return () => ro?.disconnect()
  }, [])

  // 首次挂载与换姿态都走 MountPreview（同一容器只换姿态并复位戳/痒等临时状态）
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    try {
      mascotMountPreview(el, pose)
    } catch (e) {
      console.error('[pet] preview mount failed', e)
    }
  }, [pose])

  // 配置变化兜底同步（正式舞台常驻时它的订阅先到并已更新引擎 state）
  useEffect(
    () =>
      onPetConfigChange(() => {
        try {
          mascotSync()
        } catch {
          /* 引擎未就绪 */
        }
      }),
    [],
  )

  // 舞台宽度随阵容/容器变化：提交后按新宽度重排
  const need = previewStageWidth(config)
  const laidOutRef = useRef<{ need: number; boxW: number } | null>(null)
  useEffect(() => {
    const prev = laidOutRef.current
    laidOutRef.current = { need, boxW }
    if (!prev || (prev.need === need && prev.boxW === boxW)) return
    try {
      mascotPreviewRelayout()
      mascotSync()
    } catch {
      /* 引擎未就绪 */
    }
  }, [need, boxW])

  useEffect(() => () => mascotStopPreview(), [])

  const scale = boxW > 0 && need > boxW ? boxW / need : 1
  return (
    <div ref={boxRef} className="pet-preview-stage">
      <div
        ref={stageRef}
        className="pet-preview-stage__inner"
        style={scale < 1 ? { width: need, transform: `scale(${scale})` } : undefined}
      />
    </div>
  )
}

function PetThumb({ pack }: { pack: PetPack }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  useEffect(() => {
    let alive = true
    setBitmap(null)
    loadPackThumb(pack)
      .then((b) => {
        if (alive) setBitmap(b)
      })
      .catch(() => {
        /* 缩略图失败留空 */
      })
    return () => {
      alive = false
    }
  }, [pack.key, pack.addedAt])
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !bitmap) return
    // 缩略图已按不透明区域裁切并等比缩放，画布尺寸跟随位图（不拉伸）
    sizePetCanvas(canvas, bitmap.width, bitmap.height, window.devicePixelRatio || 1)
    paintWholeBitmap(canvas, bitmap)
  }, [bitmap, pack.key])
  return <canvas ref={ref} className="pet-thumb" aria-hidden="true" />
}

export function PetSettings() {
  const { t, i18n } = useTranslation()
  const lang = i18n.resolvedLanguage || i18n.language || 'zh'
  const [config, setConfig] = useState<PetConfig>(readPetConfig)
  // 先拿内置包垫底：本地包在 IndexedDB 里，读回来之前内置包的 key 也要能对上号
  const [packs, setPacks] = useState<PetPack[]>(builtinPetPacks)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [pose, setPose] = useState('idle')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => onPetConfigChange(() => setConfig(readPetConfig())), [])

  useEffect(() => {
    let alive = true
    const reload = () => {
      loadPetPacks()
        .then((list) => {
          if (alive) setPacks(list)
        })
        .catch(() => {
          /* 库读取失败：只显示内置包 */
        })
    }
    reload()
    window.addEventListener(PET_PACKS_EVENT, reload)
    return () => {
      alive = false
      window.removeEventListener(PET_PACKS_EVENT, reload)
    }
  }, [])

  const update = (patch: Partial<PetConfig>) => {
    const next = { ...readPetConfig(), ...patch }
    writePetConfig(next)
    setConfig(next)
  }

  const toggleSpecies = (key: keyof PetRoster) => {
    const roster = { ...config.roster }
    roster[key] = !roster[key]
    update({ roster, enabled: true })
  }

  const applyPreset = (name: keyof typeof PRESETS) => {
    update({ roster: { ...PRESETS[name] }, enabled: true })
  }

  const togglePack = (key: string) => {
    const cfg = readPetConfig()
    if (cfg.enabledPacks.includes(key)) {
      writePetConfig({ ...cfg, enabledPacks: cfg.enabledPacks.filter((k) => k !== key) })
    } else if (enabledPacksOnStage(cfg.enabledPacks, packs).length >= PET_MAX_VISIBLE) {
      setError(t('settings.behavior.petLibrary.maxReached', { max: PET_MAX_VISIBLE }))
      return
    } else {
      writePetConfig({ ...cfg, enabled: true, enabledPacks: [...cfg.enabledPacks, key] })
    }
    setConfig(readPetConfig())
  }

  const onRemove = async (key: string) => {
    if (confirmRemove !== key) {
      setConfirmRemove(key)
      window.setTimeout(() => setConfirmRemove((cur) => (cur === key ? null : cur)), 3000)
      return
    }
    setConfirmRemove(null)
    await removePetPack(key)
    const cfg = readPetConfig()
    const freePositions = { ...cfg.freePositions }
    delete freePositions[key]
    writePetConfig({ ...cfg, enabledPacks: cfg.enabledPacks.filter((k) => k !== key), freePositions })
    setConfig(readPetConfig())
    setPacks(await loadPetPacks())
  }

  const onZip = async (file: File | undefined) => {
    if (!file) return
    setImporting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await importPetZipFile(file)
      if (!res.ok) {
        setError(t(petImportErrorKey(res.error)))
        return
      }
      setPacks(await loadPetPacks())
      const cfg = readPetConfig()
      const enabledPacks =
        cfg.enabledPacks.includes(res.pack.key) ||
        enabledPacksOnStage(cfg.enabledPacks, packs).length >= PET_MAX_VISIBLE
          ? cfg.enabledPacks
          : [...cfg.enabledPacks, res.pack.key]
      writePetConfig({ ...cfg, enabled: true, enabledPacks })
      setConfig(readPetConfig())
      setNotice(
        res.replaced
          ? t('input.pet.importReplaced', { name: res.pack.displayName })
          : t('input.pet.importOk', { name: res.pack.displayName }),
      )
    } catch {
      setError(t(petImportErrorKey('unknown')))
    } finally {
      setImporting(false)
    }
  }

  const pickAndImport = async () => {
    setError(null)
    setNotice(null)
    const picked = await pickPetZipViaBridge()
    if (picked.kind === 'file') {
      await onZip(picked.file)
      return
    }
    if (picked.kind === 'cancelled') return
    if (picked.kind === 'unsupported') {
      fileRef.current?.click()
      return
    }
    setError(t(petImportErrorKey(picked.error)))
  }

  // 上场数只算舞台上确实有的包：配置里可能留着已下架的内置包、素材被清掉的本地包（同舞台的口径）
  const enabledCount = enabledPacksOnStage(config.enabledPacks, packs).length
  // 迷你小蟹角在舞台上展开为牛仔/墨镜/巫师三个变体，计数按 3 只
  const nativeCount =
    (config.roster.glm ? 1 : 0) +
    (config.roster.clawd ? 1 : 0) +
    (config.roster.cat ? 1 : 0) +
    (config.roster.dragon ? 1 : 0) +
    (config.roster.whale ? 1 : 0) +
    (config.roster.mini ? 3 : 0)

  return (
    <div className="basic-settings pet-settings">
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.petTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-squirrel"
          title={t('settings.behavior.petEnabled.title')}
          desc={t('settings.behavior.petEnabled.desc')}
          on={config.enabled}
          onToggle={() => update({ enabled: !config.enabled })}
          onHint={t('settings.behavior.petEnabled.offHint')}
          offHint={t('settings.behavior.petEnabled.onHint')}
        />
        {config.enabled && (
          <>
            <div className="pet-field">
              <span className="basic-settings__field-label">{t('settings.behavior.petPlacement.label')}</span>
              <div className="pet-seg" role="group" aria-label={t('settings.behavior.petPlacement.label')}>
                <button
                  type="button"
                  className={config.placement === 'composer' ? 'on' : ''}
                  onClick={() => update({ placement: 'composer' })}
                >
                  {t('settings.behavior.petPlacement.composer')}
                </button>
                <button
                  type="button"
                  className={config.placement === 'free' ? 'on' : ''}
                  onClick={() => update({ placement: 'free' })}
                >
                  {t('settings.behavior.petPlacement.free')}
                </button>
              </div>
            </div>
            <div className="pet-field">
              <span className="basic-settings__field-label">{t('settings.behavior.petScale.label')}</span>
              <input
                type="range"
                className="pet-range"
                min={PET_SCALE_MIN}
                max={PET_SCALE_MAX}
                step={5}
                value={config.scalePercent}
                onChange={(e) => update({ scalePercent: Number(e.target.value) })}
              />
              <span className="pet-scale-value">{config.scalePercent}%</span>
            </div>
            <div className="pet-check-row">
              <label className="pet-check">
                <input
                  type="checkbox"
                  checked={config.hoverEnabled}
                  onChange={(e) => update({ hoverEnabled: e.target.checked })}
                />
                <span>{t('settings.behavior.petHover.title')}</span>
              </label>
              <label className="pet-check">
                <input
                  type="checkbox"
                  checked={config.lookEnabled}
                  onChange={(e) => update({ lookEnabled: e.target.checked })}
                />
                <span>{t('settings.behavior.petLook.title')}</span>
              </label>
            </div>
            <small className="basic-settings__hint">
              <span className="codicon codicon-info" />
              <span>{t('settings.behavior.petHover.desc')}</span>
            </small>
          </>
        )}
      </section>

      {config.enabled && (
        <section className="basic-settings__section">
          <div className="basic-settings__field-header">
            <span className="basic-settings__field-label">{t('settings.behavior.petSpecies.title')}</span>
          </div>
          <div className="pet-presets">
            {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((name) => (
              <button key={name} type="button" className="pet-btn" onClick={() => applyPreset(name)}>
                {t(`settings.behavior.petPresets.${name}`)}
              </button>
            ))}
            <button type="button" className="pet-btn" onClick={() => update({ enabled: false })}>
              {t('settings.behavior.petPresets.off')}
            </button>
          </div>
          <div className="pet-species-grid">
            {SPECIES.map((s) => {
              const on = config.roster[s.key]
              return (
                <button
                  key={s.key}
                  type="button"
                  className={`pet-species-card${on ? ' on' : ''}`}
                  onClick={() => toggleSpecies(s.key)}
                >
                  <SpeciesPreview kind={s.kind} />
                  <span className="pet-species-card__name">{mascotSpeciesName(s.kind, lang)}</span>
                  <span className="pet-species-card__pill">
                    {on ? t('settings.behavior.petSpecies.on') : t('settings.behavior.petSpecies.off')}
                  </span>
                </button>
              )
            })}
          </div>
          <small className="basic-settings__hint">
            <span className="codicon codicon-info" />
            <span>{t('settings.behavior.petSpecies.hint')}</span>
          </small>
        </section>
      )}

      {config.enabled && (
        <section className="basic-settings__section">
          <div className="basic-settings__field-header">
            <span className="basic-settings__field-label">{t('settings.behavior.petPreview.title')}</span>
            {/* 上场数跟着预览舞台走：台上几只，下面这块舞台就是几只 */}
            <span className="pet-library__count">
              {t('settings.behavior.petLibrary.count', { count: nativeCount + enabledCount, max: PET_MAX_VISIBLE })}
            </span>
          </div>
          <StagePreview pose={pose} config={config} />
          <div className="pet-preview__actions">
            {PREVIEW_POSES.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={pose === p}
                className={`pet-btn${pose === p ? ' on' : ''}`}
                onClick={() => setPose(p)}
              >
                {t(`settings.behavior.petPreview.${POSE_LABEL_KEY[p] ?? p}`)}
              </button>
            ))}
          </div>
          <small className="basic-settings__hint">
            <span className="codicon codicon-info" />
            <span>{t('settings.behavior.petPreview.hint')}</span>
          </small>
        </section>
      )}

      {config.enabled && (
        <section className="basic-settings__section">
          <div className="basic-settings__field-header">
            <span className="basic-settings__field-label">{t('settings.behavior.petHabitat.title')}</span>
          </div>
          <SettingToggle
            icon="codicon-lightbulb"
            title={t('settings.behavior.petHabitat.title')}
            desc={t('settings.behavior.petHabitat.hint')}
            on={config.habitat}
            onToggle={() => update({ habitat: !config.habitat })}
            onHint={t('settings.behavior.petHabitat.title')}
            offHint={t('settings.behavior.petHabitat.title')}
          />
          {config.habitat && (
            <div className="pet-field">
              <span className="basic-settings__field-label">{t('settings.behavior.petHabitat.style')}</span>
              <select
                className="basic-settings__select pet-habitat-select"
                value={config.habitatIdx}
                onChange={(e) => update({ habitatIdx: Number(e.target.value) })}
              >
                <option value={-1}>{t('settings.behavior.petHabitat.auto')}</option>
                {MASCOT_HABITATS.map((mode, idx) => (
                  <option key={mode} value={idx}>
                    {mascotHabitatName(mode, lang)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </section>
      )}

      {config.enabled && (
        <section className="basic-settings__section">
          <div className="basic-settings__field-header">
            <span className="basic-settings__field-label">{t('settings.behavior.petLibrary.title')}</span>
          </div>
          <div className="pet-library__list">
            {packs.map((pack) => {
              const on = config.enabledPacks.includes(pack.key)
              const builtinDescKey = `settings.behavior.petBuiltin.${pack.id}`
              const desc =
                pack.source === 'builtin' && i18n.exists(builtinDescKey)
                  ? t(builtinDescKey)
                  : pack.description
              return (
                <div className={`pet-pack${on ? ' on' : ''}`} key={pack.key}>
                  <PetThumb pack={pack} />
                  <div className="pet-pack__meta">
                    <div className="pet-pack__name">
                      {pack.displayName}
                      <span className={`pet-pack__badge ${pack.source}`}>
                        {pack.source === 'builtin'
                          ? t('settings.behavior.petLibrary.builtin')
                          : t('settings.behavior.petLibrary.local')}
                      </span>
                    </div>
                    {desc ? <div className="pet-pack__desc">{desc}</div> : null}
                  </div>
                  {pack.source === 'local' && (
                    <button
                      type="button"
                      className={`pet-pack__remove${confirmRemove === pack.key ? ' confirm' : ''}`}
                      title={
                        confirmRemove === pack.key
                          ? t('settings.behavior.petLibrary.removeConfirm')
                          : t('settings.behavior.petLibrary.remove')
                      }
                      onClick={() => void onRemove(pack.key)}
                    >
                      <span className="codicon codicon-trash" />
                    </button>
                  )}
                  <button
                    type="button"
                    className={`pet-pack__switch${on ? ' on' : ''}`}
                    title={on ? t('settings.behavior.petLibrary.disable') : t('settings.behavior.petLibrary.enable')}
                    onClick={() => togglePack(pack.key)}
                  >
                    <span className="pet-pack__knob" />
                  </button>
                </div>
              )
            })}
          </div>

          <div className="pet-actions">
            <button
              type="button"
              className="pet-btn"
              disabled={importing}
              onClick={() => void pickAndImport()}
            >
              <span className={`codicon ${importing ? 'codicon-loading spin' : 'codicon-cloud-upload'}`} />
              {importing ? t('settings.behavior.petLibrary.importing') : t('settings.behavior.petLibrary.import')}
            </button>
            <button type="button" className="pet-btn" onClick={() => update({ freePositions: {} })}>
              <span className="codicon codicon-pin" />
              {t('settings.behavior.petLibrary.reset')}
            </button>
            <button type="button" className="pet-btn" onClick={() => update({ enabled: false })}>
              <span className="codicon codicon-moon" />
              {t('settings.behavior.petLibrary.rest')}
            </button>
          </div>
          {error && <div className="pet-error">{error}</div>}
          {notice && <div className="pet-ok">{notice}</div>}
          <small className="basic-settings__hint">
            <span className="codicon codicon-info" />
            <span>{t('settings.behavior.petLibrary.hint')}</span>
          </small>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              void onZip(f)
            }}
          />
        </section>
      )}
    </div>
  )
}
