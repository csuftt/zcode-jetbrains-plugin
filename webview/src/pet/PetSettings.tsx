/**
 * 设置 → 宠物（移植版）。
 *
 * 阵容/摆件/行为配置写入 persist kv；导入的 Codex 宠物包走 IndexedDB。
 * 原生六种像素伙伴由引擎程序化绘制，卡片预览直接调引擎的 drawMascotPreview。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MASCOT_HABITATS,
  drawMascotAt,
  mascotHabitatName,
  mascotSpeciesName,
  drawMascotPreview,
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
import { importPetZipFile, loadPackThumb, loadPetPacks, removePetPack } from './packs'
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

const PREVIEW_POSES: { key: string; pose: string }[] = [
  { key: 'idle', pose: 'idle' },
  { key: 'look', pose: 'idle-look' },
  { key: 'wave', pose: 'idle-wave' },
  { key: 'laptop', pose: 'idle-laptop' },
  { key: 'walk', pose: 'walk' },
  { key: 'think', pose: 'thinking' },
  { key: 'typing', pose: 'typing' },
  { key: 'building', pose: 'building' },
  { key: 'music', pose: 'music' },
  { key: 'success', pose: 'success' },
]

/** 当前阵容的全状态预览：按 x 偏移画多只，点按钮切换姿态 */
function RosterPreview({ roster }: { roster: PetRoster }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLCanvasElement>(null)
  const [pose, setPose] = useState('idle')
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.width = 360
    canvas.height = 64
    const kinds: string[] = []
    if (roster.glm) kinds.push('glm')
    if (roster.clawd) kinds.push('clawd')
    if (roster.cat) kinds.push('cat')
    if (roster.dragon) kinds.push('dragon')
    if (roster.whale) kinds.push('whale')
    if (roster.mini) kinds.push('cowboy')
    const list = kinds.slice(0, 5)
    let tick = 0
    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      list.forEach((kind, i) => {
        drawMascotAt(canvas, kind, pose, tick + i, 10 + i * 70, 4, false)
      })
      tick++
    }
    draw()
    const timer = window.setInterval(draw, 120)
    return () => window.clearInterval(timer)
  }, [roster, pose])
  return (
    <div className="pet-preview">
      <canvas ref={ref} className="pet-preview__canvas" aria-hidden="true" />
      <div className="pet-preview__actions">
        {PREVIEW_POSES.map((p) => (
          <button
            key={p.key}
            type="button"
            className={`pet-btn${pose === p.pose ? ' on' : ''}`}
            onClick={() => setPose(p.pose)}
          >
            {t(`settings.behavior.petPreview.${p.key}`)}
          </button>
        ))}
      </div>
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
    sizePetCanvas(canvas, 44, 48, window.devicePixelRatio || 1)
    paintWholeBitmap(canvas, bitmap)
  }, [bitmap, pack.key])
  return <canvas ref={ref} className="pet-thumb" aria-hidden="true" />
}

export function PetSettings() {
  const { t, i18n } = useTranslation()
  const lang = i18n.resolvedLanguage || i18n.language || 'zh'
  const [config, setConfig] = useState<PetConfig>(readPetConfig)
  const [packs, setPacks] = useState<PetPack[]>([])
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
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
    } else if (cfg.enabledPacks.length >= PET_MAX_VISIBLE) {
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
        cfg.enabledPacks.includes(res.pack.key) || cfg.enabledPacks.length >= PET_MAX_VISIBLE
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

  const enabledCount = config.enabledPacks.length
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
            <span className="pet-library__count">
              {t('settings.behavior.petLibrary.count', { count: nativeCount + enabledCount, max: PET_MAX_VISIBLE })}
            </span>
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
          </div>
          <RosterPreview roster={config.roster} />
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
            <span className="pet-library__count">
              {t('settings.behavior.petLibrary.count', { count: enabledCount, max: PET_MAX_VISIBLE })}
            </span>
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
