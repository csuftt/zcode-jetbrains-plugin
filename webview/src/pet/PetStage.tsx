/**
 * 像素伙伴舞台（移植版）。
 *
 * 渲染/物理/动作全部交给 mascot/engine.ts（上游 MIT 引擎）；本组件只负责：
 * - 把宿主元素固定定位到输入卡上，上沿跟着状态卡走（引擎舞台落在宿主上沿：状态卡展开时
 *   站在卡顶，折叠时滑回输入卡上沿）；站位里有 worktree 待命条时左沿收到它右沿之外，
 *   舞台跟着变窄，宠物不挡它
 * - 输入卡不可见（切到设置 / 历史页）时收起舞台：宿主藏起，并给 body 挂 pet-concealed——
 *   自由停放的舞台是引擎直接挂 body 的，不随会话列一起隐藏，靠这个类收起
 * - 把 persist 配置投影成引擎的 state/zuPetClient，并在变更后 sync
 * - 把会话状态映射成引擎相位（typing/building/compacting/success/error）；终态姿态播放期间的
 *   相位变化延后到播完再推
 * - 右键菜单（宠物：宠物设置/隐藏这一只/全员休息；摆件：宠物设置/隐藏摆件）；导入入口只留在设置页
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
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
import { petDockLevel, petHostBox, type PetDockBox } from './dock'
import { onPetConfigChange, readPetConfig, writePetConfig } from './petConfig'
import { standbyBarVisible } from '@/utils/worktreeSource'
import type { PetConfig } from './types'
import '../styles/pet.less'

/** 站位里的 worktree 待命条（折叠时在输入区、展开时渲染进状态卡），宠物不让到它上头 */
const PET_KEEP_OUT_SEL = '.worktree-standby-bar--pet-dock, .worktree-standby-bar--pet-panel'

/** 会话视图不可见时挂在 body 上的类：pet.less 据此收起自由停放舞台 */
const PET_CONCEAL_CLASS = 'pet-concealed'

interface Props {
  /**
   * 输入卡片元素：宿主覆盖「状态卡上沿到输入卡底」的矩形（状态卡折叠时就是卡片本身的矩形）；
   * 站位里有 worktree 待命条时左沿收到它右沿之外。卡片不可见 = 离开了会话视图，舞台整个收起
   */
  cardRef: RefObject<HTMLElement | null>
}

/** 换落脚点时的滑行时长：状态卡折叠时宠物顺势落下、展开时升上去，不瞬移 */
const PET_DOCK_GLIDE_MS = 240

/** 被右键的对象：kind = 原生物种 id（glm/…/mini）、图集包 key（builtin-… / local-…）或昼夜摆件（habitat） */
interface MenuTarget {
  kind: string
  name: string
}

/** 菜单项里的宠物名限长（导入包的名字可能很长，菜单保持紧凑） */
function clipName(name: string): string {
  return name.length > 12 ? name.slice(0, 12) + '…' : name
}

/**
 * 待命条里要让开的内容范围：折叠时整条在输入区里撑满一行，宠物要让的是里面的按钮，
 * 不是条的整个矩形。按看得见的直接子节点取并集，一个都没有就返回 null。
 */
function keepOutRect(bar: HTMLElement): DOMRect | null {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const child of bar.children) {
    if (!(child instanceof HTMLElement)) continue
    const r = child.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    left = Math.min(left, r.left)
    top = Math.min(top, r.top)
    right = Math.max(right, r.right)
    bottom = Math.max(bottom, r.bottom)
  }
  return right > left ? new DOMRect(left, top, right - left, bottom - top) : null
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

/**
 * 会话状态 → 引擎相位，优先级从高到低；都不是就是空闲（''）。只看当前标签页自己的状态。
 */
export function petPhaseOf(
  s: ReturnType<typeof useStore.getState>,
): '' | 'thinking' | 'compacting' | 'typing' | 'building' {
  if (s.askUser || s.exitPlanApproval || s.permissionRequest || s.askUserPendingActive) return 'thinking'
  if (s.compacting) return 'compacting'
  if (s.streaming) return 'typing'
  if (Object.values(s.backgroundTasks).some((task) => !task.endedAt)) return 'building'
  return ''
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
  // 终态播放期间被挡下的相位，等播完补推用的定时器
  const followUpTimerRef = useRef<number | null>(null)

  const sessionId = useStore((s) => s.currentSessionId)
  // 相位本身变了才重渲染（逐项状态变了但相位没变的不惊动）
  const phase = useStore(petPhaseOf)
  const outcome = useStore((s) => s.lastTurnOutcome)
  // 待命条进出站位时要重新量宿主（它出现 / 消失的那一次提交就得上跟）
  const standbyBar = useStore(standbyBarVisible)

  const showNotice = (text: string) => {
    if (noticeTimerRef.current != null) window.clearTimeout(noticeTimerRef.current)
    const until = Date.now() + 4200
    setNotice({ text, until })
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice((cur) => (cur && cur.until <= Date.now() ? null : cur))
    }, 4400)
  }

  /* ---------------- 宿主定位：落在状态卡上沿，状态卡折叠则落回输入卡上沿 ---------------- */

  useEffect(() => {
    const card = cardRef.current
    // 宠物停靠着才去站状态卡（站位也只在停靠时才让）；没停靠一律贴输入卡
    let docked = petDockLevel(readPetConfig()) > 0
    // 上一次的落脚点：换了才滑过去，滚动、缩放窗口这些照旧直接贴上
    let anchor: 'panel' | 'card' | null = null
    let lastTop = 0
    let frame = 0
    // 状态卡与输入区同在聊天列里，是列的直接子节点
    const column = card?.closest('.input-area')?.parentElement ?? null
    // 站位里的待命条：盯着它的内容（开关带出说明按钮、创建中 / 失败换一行都会改宽度），变了就重量宿主
    let barEl: HTMLElement | null = null
    let barMo: MutationObserver | null = null
    const reducedMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const stopGlide = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
    }

    /** 量这一次该覆盖的矩形；输入卡不可见（离开了会话视图）时藏起宿主并返回 null */
    const measure = (): { box: PetDockBox; onPanel: boolean } | null => {
      const host = hostRef.current
      if (!card || !host) return null
      const cr = card.getBoundingClientRect()
      const visible = cr.width > 2 && cr.height > 2 && document.visibilityState !== 'hidden'
      host.style.display = visible ? 'block' : 'none'
      document.body.classList.toggle(PET_CONCEAL_CLASS, !visible)
      if (!visible) return null
      const panel = docked ? column?.querySelector('.status-panel') : null
      const pr = panel?.getBoundingClientRect()
      const onPanel = !!pr && pr.width > 2 && pr.height > 2
      // 站位里的待命条：宿主左沿收到它右沿之外，宠物不挡它；换了一条就改盯新的
      const bar = docked ? (column?.querySelector<HTMLElement>(PET_KEEP_OUT_SEL) ?? null) : null
      if (bar !== barEl) {
        barMo?.disconnect()
        barEl = bar
        if (bar) barMo?.observe(bar, { childList: true, subtree: true, characterData: true })
      }
      return { box: petHostBox(cr, onPanel ? pr : null, bar ? keepOutRect(bar) : null), onPanel }
    }

    const apply = (box: PetDockBox, top: number) => {
      const host = hostRef.current
      if (!host) return
      lastTop = top
      host.style.transform = `translate3d(${Math.round(box.left)}px, ${Math.round(top)}px, 0)`
      host.style.width = `${Math.round(box.width)}px`
      // 下沿钉在输入卡底：滑行途中高度跟着上沿变
      host.style.height = `${Math.round(box.top + box.height - top)}px`
    }

    // 换落脚点时从原地滑过去；目标每帧重量——开关宠物时状态卡上方的站位带着过渡在变，宠物得贴着它走
    const glide = () => {
      const from = lastTop
      const start = performance.now()
      const step = (now: number) => {
        frame = 0
        const m = measure()
        if (!m) {
          anchor = null
          return
        }
        const p = Math.min(1, (now - start) / PET_DOCK_GLIDE_MS)
        apply(m.box, from + (m.box.top - from) * (1 - Math.pow(1 - p, 3)))
        if (p < 1) frame = requestAnimationFrame(step)
        else anchor = m.onPanel ? 'panel' : 'card'
      }
      frame = requestAnimationFrame(step)
    }

    const update = () => {
      const m = measure()
      if (!m) {
        anchor = null
        stopGlide()
        return
      }
      if (frame) return // 滑行中逐帧自己跟，别的触发不来抢
      const next = m.onPanel ? 'panel' : 'card'
      if (anchor && anchor !== next && !reducedMotion) {
        glide()
        return
      }
      anchor = next
      apply(m.box, m.box.top)
    }
    update()
    const ro = typeof ResizeObserver !== 'undefined' && card ? new ResizeObserver(update) : null
    if (ro && card) ro.observe(card)
    barMo = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null
    // 状态卡折叠/展开、额度横幅这类提示条出现，都会挪动状态卡相对输入卡的位置：聊天列直接子节点一变就重量
    const mo = typeof MutationObserver !== 'undefined' && column ? new MutationObserver(update) : null
    if (mo && column) mo.observe(column, { childList: true })
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const timer = window.setInterval(update, 500)
    const offConfig = onPetConfigChange(() => {
      docked = petDockLevel(readPetConfig()) > 0
      update()
    })
    return () => {
      stopGlide()
      offConfig()
      document.body.classList.remove(PET_CONCEAL_CLASS)
      ro?.disconnect()
      barMo?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      window.clearInterval(timer)
    }
    // 待命条进出站位（待命 ↔ 会话）也重量：它不在了就不必再让
  }, [cardRef, standbyBar])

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
      window.clearTimeout(followUpTimerRef.current ?? undefined)
      mascotDispose()
      client.dispose()
      clientRef.current = null
    }
    // 只在挂载时建引擎；配置变化走上面的订阅
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------------- 会话相位 → 引擎姿态 ---------------- */

  // 相位的唯一出口：按此刻的会话状态取相位推给引擎。终态姿态（庆祝 / 失败）播放期间不推，
  // 记一笔等播完再推——庆祝不被新回合打断，播完立刻跟上当前状态。原先定时器到点无条件清成
  // 空闲：下一回合在庆祝期间开跑（排队消息就是这样）时，相位那一次被锁存挡掉、之后整轮没人再推，
  // 宠物空闲一分钟后就打盹；庆祝期间切会话同理，带着旧姿态不动
  const pushPhase = useCallback(() => {
    const remain = terminalUntilRef.current - Date.now()
    if (remain > 0) {
      if (followUpTimerRef.current == null) {
        // 终态定时器先把锁存清掉，这边晚一拍跟上
        followUpTimerRef.current = window.setTimeout(() => {
          followUpTimerRef.current = null
          pushPhase()
        }, remain + 30)
      }
      return
    }
    const s = useStore.getState()
    mascotNotify(hostRef.current, petPhaseOf(s), { sid: s.currentSessionId ?? undefined })
  }, [])

  useEffect(pushPhase, [pushPhase, phase, sessionId])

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
    // 播完按当时的会话状态取相位（下一回合可能已经在跑），不无条件清成空闲
    const timer = window.setTimeout(() => {
      terminalUntilRef.current = 0
      pushPhase()
    }, outcome.kind === 'success' ? 2600 : 3000)
    return () => window.clearTimeout(timer)
  }, [outcome, sessionId, pushPhase])

  /* ---------------- 右键菜单动作 ---------------- */

  // 导入入口只留在 设置 → 像素宠物（低频操作，不占右键菜单）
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
