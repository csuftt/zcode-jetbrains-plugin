/**
 * 像素伙伴舞台（移植版）。
 *
 * 渲染/物理/动作全部交给 mascot/engine.ts（上游 MIT 引擎）；本组件只负责：
 * - 把宿主元素固定定位到输入卡上（引擎舞台挂在宿主内、落在卡片上沿）
 * - 把 persist 配置投影成引擎的 state/zuPetClient，并在变更后 sync
 * - 把会话状态映射成引擎相位（typing/building/compacting/success/error）
 * - 右键菜单（宠物：宠物设置/隐藏这一只/全员休息；摆件：宠物设置/隐藏摆件）；导入入口只留在设置页
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import {
  mascotBoot,
  mascotDispose,
  mascotNotify,
  mascotSync,
  setupMascotEngine,
  type MascotCtx,
} from './mascot/engine'
import { createMascotPetClient, type MascotPetClient } from './mascot/petClient'
import { onPetConfigChange, readPetConfig, writePetConfig } from './petConfig'
import type { PetConfig } from './types'
import '../styles/pet.less'

interface Props {
  /** 输入卡片元素：宿主覆盖其矩形，引擎舞台落在卡片上沿 */
  cardRef: RefObject<HTMLElement | null>
}

/** 被右键的对象：kind = 原生物种 id（glm/…/mini）、图集包 key（builtin-… / local-…）或昼夜摆件（habitat） */
interface MenuTarget {
  kind: string
  name: string
}

/** 菜单项里的宠物名限长（导入包的名字可能很长，菜单保持紧凑） */
function clipName(name: string): string {
  return name.length > 12 ? name.slice(0, 12) + '…' : name
}

interface MascotState {
  mascotRoster: { g: number; c: number; k: number; d: number; w: number; m: number }
  mascotMode: string
  mascotEnabled: number
  mascotHabitat: number
  mascotHabIdx: number
  lang: string
}

function buildMascotState(cfg: PetConfig): MascotState {
  const r = cfg.roster
  const on = cfg.enabled
  return {
    mascotRoster: {
      g: on && r.glm ? 1 : 0,
      c: on && r.clawd ? 1 : 0,
      k: on && r.cat ? 1 : 0,
      d: on && r.dragon ? 1 : 0,
      w: on && r.whale ? 1 : 0,
      m: on && r.mini ? 1 : 0,
    },
    mascotMode: 'custom',
    mascotEnabled: on ? 1 : 0,
    mascotHabitat: cfg.habitat ? 1 : 0,
    mascotHabIdx: cfg.habitatIdx,
    lang: 'zh',
  }
}

export function PetStage({ cardRef }: Props) {
  const { t } = useTranslation()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const clientRef = useRef<MascotPetClient | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; target: MenuTarget | null } | null>(null)
  const [notice, setNotice] = useState<{ text: string; until: number } | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const terminalUntilRef = useRef(0)
  const handledOutcomeRef = useRef<string | null>(null)

  const sessionId = useStore((s) => s.currentSessionId)
  const streaming = useStore((s) => s.streaming)
  const compacting = useStore((s) => s.compacting)
  const waiting = useStore(
    (s) => !!(s.askUser || s.exitPlanApproval || s.permissionRequest || s.askUserPendingActive),
  )
  const bgRunning = useStore((s) => Object.values(s.backgroundTasks).some((task) => !task.endedAt))
  const outcome = useStore((s) => s.lastTurnOutcome)

  const showNotice = (text: string) => {
    if (noticeTimerRef.current != null) window.clearTimeout(noticeTimerRef.current)
    const until = Date.now() + 4200
    setNotice({ text, until })
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice((cur) => (cur && cur.until <= Date.now() ? null : cur))
    }, 4400)
  }

  /* ---------------- 宿主定位：覆盖输入卡矩形 ---------------- */

  useEffect(() => {
    const update = () => {
      const card = cardRef.current
      const host = hostRef.current
      if (!card || !host) return
      const rect = card.getBoundingClientRect()
      const visible = rect.width > 2 && rect.height > 2 && document.visibilityState !== 'hidden'
      host.style.display = visible ? 'block' : 'none'
      if (!visible) return
      host.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`
      host.style.width = `${Math.round(rect.width)}px`
      host.style.height = `${Math.round(rect.height)}px`
    }
    update()
    const card = cardRef.current
    const ro = typeof ResizeObserver !== 'undefined' && card ? new ResizeObserver(update) : null
    if (ro && card) ro.observe(card)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const timer = window.setInterval(update, 500)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      window.clearInterval(timer)
    }
  }, [cardRef])

  /* ---------------- 引擎生命周期与配置同步 ---------------- */

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const client = createMascotPetClient()
    clientRef.current = client
    const state = buildMascotState(readPetConfig())

    const ctx: MascotCtx = {
      state,
      petClient: {
        get: client.get,
        enabledKeys: () => (readPetConfig().enabled ? client.enabledKeys() : []),
        loadAsset: client.loadAsset,
        setConfig: client.setConfig,
        subscribe: client.subscribe,
        probe: client.probe,
      },
      hostOf: () => hostRef.current,
      stale: () => false,
      persist: () => {
        // 引擎只会改摆件档位/总开关派生值；回写这两项，阵容仍以我们的配置为准
        const cfg = readPetConfig()
        writePetConfig({
          ...cfg,
          habitat: state.mascotHabitat === 1,
          habitatIdx: state.mascotHabIdx,
        })
      },
      L: (zh) => zh,
      notice: (msg) => showNotice(msg),
      openMenu: (ev, _rec, target) =>
        setMenu({ x: ev.clientX, y: ev.clientY, target: target ?? null }),
      openSettings: () => window.dispatchEvent(new CustomEvent('zcode:open-settings', { detail: 'pet' })),
      petLibraryEnabled: true,
    }
    setupMascotEngine(ctx)
    try {
      mascotBoot()
      mascotNotify(host, undefined, undefined)
    } catch (e) {
      console.error('[pet] mascot engine boot failed', e)
      setFatal(e instanceof Error ? e.message : String(e))
    }

    const offConfig = onPetConfigChange(() => {
      const next = readPetConfig()
      Object.assign(state, buildMascotState(next))
      try {
        mascotSync()
        mascotNotify(host, undefined, undefined)
      } catch (e) {
        console.error('[pet] mascot sync failed', e)
      }
    })
    return () => {
      offConfig()
      mascotDispose()
      client.dispose()
      clientRef.current = null
    }
    // 只在挂载时建引擎；配置变化走上面的订阅
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------------- 会话相位 → 引擎姿态 ---------------- */

  useEffect(() => {
    if (Date.now() < terminalUntilRef.current) return
    let phase = ''
    if (waiting) phase = 'thinking'
    else if (compacting) phase = 'compacting'
    else if (streaming) phase = 'typing'
    else if (bgRunning) phase = 'building'
    mascotNotify(hostRef.current, phase, { sid: sessionId ?? undefined })
  }, [waiting, compacting, streaming, bgRunning, sessionId])

  useEffect(() => {
    if (!outcome) return
    const key = `${outcome.sessionId}:${outcome.turnId ?? outcome.at}`
    if (handledOutcomeRef.current === key) return
    handledOutcomeRef.current = key
    if (outcome.sessionId !== sessionId) return
    terminalUntilRef.current = Date.now() + (outcome.kind === 'success' ? 2600 : 3000)
    mascotNotify(hostRef.current, outcome.kind === 'success' ? 'success' : 'error', {
      sid: outcome.sessionId,
      turnId: outcome.turnId ?? undefined,
    })
    const timer = window.setTimeout(() => {
      terminalUntilRef.current = 0
      mascotNotify(hostRef.current, '', { sid: sessionId ?? undefined })
    }, outcome.kind === 'success' ? 2600 : 3000)
    return () => window.clearTimeout(timer)
  }, [outcome, sessionId])

  /* ---------------- 右键菜单动作 ---------------- */

  // 导入入口只留在 设置 → 宠物（低频操作，不占右键菜单）
  const openPetSettings = () => {
    setMenu(null)
    window.dispatchEvent(new CustomEvent('zcode:open-settings', { detail: 'pet' }))
  }

  const restAll = () => {
    setMenu(null)
    writePetConfig({ ...readPetConfig(), enabled: false })
  }

  // 只隐藏右键的这一只：原生物种关对应开关，图集宠物从启用列表移除（想再看去设置页点回来）
  const restOne = () => {
    const target = menu?.target
    setMenu(null)
    if (!target) return
    const cfg = readPetConfig()
    if (Object.prototype.hasOwnProperty.call(cfg.roster, target.kind)) {
      const roster: PetConfig['roster'] = { ...cfg.roster, [target.kind]: false }
      writePetConfig({ ...cfg, roster })
    } else {
      writePetConfig({ ...cfg, enabledPacks: cfg.enabledPacks.filter((k) => k !== target.kind) })
    }
  }

  // 摆件右键「隐藏」：关掉设置里的「昼夜像素摆件」开关（想再看去设置页点回来）
  const hideHabitat = () => {
    setMenu(null)
    writePetConfig({ ...readPetConfig(), habitat: false })
  }

  const menuName = menu?.target ? clipName(menu.target.name) : ''
  // 中文「隐藏XXX」：名字以拉丁字母 / 数字开头时前面补一个空格（中西文之间留空，读着不挤）
  const menuHideName = /^[A-Za-z0-9]/.test(menuName) ? ` ${menuName}` : menuName
  const menuIsHabitat = menu?.target?.kind === 'habitat'

  return createPortal(
    <>
      <div className="pet-mascot-host" ref={hostRef} aria-hidden="true" />
      {menu && (
        <>
          <div className="pet-menu-backdrop" onPointerDown={() => setMenu(null)} />
          <div
            className="pet-menu"
            style={{
              left: Math.min(menu.x, Math.max(8, window.innerWidth - 172)),
              top: Math.min(menu.y, Math.max(8, window.innerHeight - 96)),
            }}
            role="menu"
          >
            <button type="button" className="pet-menu__item" onClick={openPetSettings}>
              <span className="codicon codicon-settings-gear" />
              {t('input.pet.menuSettings')}
            </button>
            <div className="pet-menu__sep" />
            {menuIsHabitat && (
              <button type="button" className="pet-menu__item" onClick={hideHabitat}>
                <span className="codicon codicon-eye-closed" />
                {t('input.pet.menuHideHabitat')}
              </button>
            )}
            {menu.target && !menuIsHabitat && (
              <button type="button" className="pet-menu__item" onClick={restOne}>
                <span className="codicon codicon-eye-closed" />
                {t('input.pet.menuHideOne', { name: menuName, hideName: menuHideName })}
              </button>
            )}
            {!menuIsHabitat && (
              <button type="button" className="pet-menu__item" onClick={restAll}>
                <span className="codicon codicon-moon" />
                {t('input.pet.menuRest')}
              </button>
            )}
          </div>
        </>
      )}
      {notice && <div className="pet-notice">{notice.text}</div>}
      {fatal && <div className="pet-error pet-fatal">宠物引擎加载失败：{fatal}</div>}
    </>,
    document.body,
  )
}
