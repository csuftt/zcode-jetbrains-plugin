/**
 * 停靠的像素宠物让位。
 *
 * 宠物停在状态卡（进程/任务/文件）上沿：站位让在状态卡上方，宠物站到卡顶，不再夹在
 * 状态卡与输入卡之间；状态卡折叠时落回输入卡上沿，站位改由输入区让（两处只让一处、等高）。
 * 站位里有 worktree 待命条时舞台左沿收到它右沿之外，宠物不挡它。
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { onPetConfigChange, readPetConfig } from './petConfig'
import type { PetConfig } from './types'

/** 滑块百分比 → 档位（与引擎 zuPetSpriteGeometry / zuMascotNativeGeometry 同口径） */
export function petScaleLevel(scalePercent: number): number {
  const pct = Number.isFinite(scalePercent) && scalePercent > 0 ? scalePercent : 100
  return Math.min(9, Math.max(3, Math.round((pct * 6) / 100)))
}

/** 停靠着时返回档位（3~9）；没开宠物 / 自由停放 / 台上没宠物返回 0 */
export function petDockLevel(cfg: PetConfig): number {
  if (!cfg.enabled || cfg.placement !== 'composer') return 0
  const anyNative = Object.values(cfg.roster).some(Boolean)
  if (!anyNative && cfg.enabledPacks.length === 0) return 0
  return petScaleLevel(cfg.scalePercent)
}

/** 整只宠物的高度再留 4px 余量：100% 档原生画布高 44.8px（上游 56 × 基准 0.8），是最高的站位 */
function petHeadroom(level: number): number {
  return Math.round(44.8 * (level / 6)) + 4
}

/**
 * 站在输入卡上沿时（状态卡折叠）调高手柄的上边距：输入卡上方原有 16px（状态卡下边距 8 + 调高手柄 8），
 * 补足到整只宠物加 4px 余量——宠物头顶不探进消息区。
 */
export function petDockClearance(level: number): number {
  return level <= 0 ? 0 : petHeadroom(level) - 16
}

/**
 * 站在状态卡上沿时状态卡上方要让的高度：和折叠后站在输入卡上时等高（折叠前后宠物栏一样高，
 * 以折叠后为准）。折叠后的留白 = 输入卡上方原有 18px（分隔线 1 + 输入区内边距 9 + 调高手柄 8）
 * + 手柄上边距；状态卡上面没有这些既有间距，整段都在这里让。
 */
export function petDockPanelClearance(level: number): number {
  return level <= 0 ? 0 : petDockClearance(level) + 18
}

/**
 * 待命条也在站位里时（宠物站在状态卡上沿，worktree 待命条渲染进卡上方的站位）：宠物小、站位容不下
 * 整条待命条就抬到容得下。折叠时待命条在输入区里让位，结构上自然就是这个数（原有 18 + 整条 30），
 * 两态同一口径——待命条在站位里的位置不随折叠变。没停靠（0）不抬：宠物关了待命条回输入区自己的行。
 */
export function petDockBandClearance(panelClearance: number, withStandbyBar: boolean): number {
  if (panelClearance <= 0) return 0
  return withStandbyBar ? Math.max(panelClearance, 48) : panelClearance
}

export interface PetDockBox {
  left: number
  top: number
  width: number
  height: number
}

/** 站位里的待命条和最近一只宠物之间留的空 */
export const PET_KEEP_OUT_GAP = 8
/** 给待命条让位后舞台至少还这么宽：待命条太宽、面板太窄时就不让了，宁可挤着 */
const PET_STAGE_MIN_WIDTH = 120

/**
 * 宠物宿主该覆盖的矩形（引擎舞台落在宿主上沿）：宠物停靠且状态卡渲染着时上沿取状态卡、
 * 下沿仍是输入卡底，左右随输入卡；其余情况就是输入卡本身的矩形。
 * avoid = 站位里要避开的 worktree 待命条：宿主左沿收到它右沿之外（再留一点空），舞台跟着
 * 变窄——引擎的落位、漫步、拖拽都以舞台为界，宠物就到不了待命条上头。
 */
export function petHostBox(
  card: PetDockBox,
  panel: PetDockBox | null,
  avoid: PetDockBox | null = null,
): PetDockBox {
  const base = !panel
    ? card
    : { left: card.left, top: panel.top, width: card.width, height: card.top + card.height - panel.top }
  if (!avoid) return base
  const room = Math.max(0, base.width - PET_STAGE_MIN_WIDTH)
  const inset = Math.min(Math.max(0, avoid.left + avoid.width - base.left + PET_KEEP_OUT_GAP), room)
  if (!inset) return base
  return { left: base.left + inset, top: base.top, width: base.width - inset, height: base.height }
}

/**
 * 最后一条消息的底部分隔线是否还露在宠物站位顶上那条线的上方：list = 消息滚动区的可见矩形，
 * lastMsgBottom = 最后一条消息的下沿（没有消息传 null），lineTop = 站位顶上分隔线的位置。
 * 露着就轮到站位顶上的线隐藏（两条线挨着重复）；滚到看不见、还没有消息时返回 false。
 */
export function replyDividerAbove(list: PetDockBox | null, lastMsgBottom: number | null, lineTop: number): boolean {
  if (!list || lastMsgBottom == null) return false
  return lastMsgBottom >= list.top && lastMsgBottom <= Math.min(list.top + list.height, lineTop)
}

/**
 * 宠物站位顶上那条分隔线要不要显示的判据，量到「回复的底部分隔线还在上方」就返回 true（active 才量）。
 * lineRef 是线的锚点元素，lineLift 是线在锚点上沿之上多高：折叠时线就是输入区自己的顶线（0），
 * 展开时线在状态卡上方的站位顶上（等于让出的站位高度）。锚点只在挂载那一刻抓一次——锚点可能
 * 整个不渲染的组件（状态卡折叠时），active 必须连带「锚点在不在」，否则重新渲染后量的是旧节点。
 * 滚动、聊天列里任何 DOM 变化（流式追加、消息区重建、输入框变高）、窗口缩放都会重量，一帧最多量一次。
 */
export function useReplyDividerAbove(
  lineRef: RefObject<HTMLElement | null>,
  active: boolean,
  lineLift = 0,
): boolean {
  const [above, setAbove] = useState(false)
  useLayoutEffect(() => {
    if (!active) return
    const anchor = lineRef.current
    // 锚点（输入区 / 状态卡）和消息区同在聊天列里，是列的直接子节点
    const column = anchor?.parentElement ?? null
    if (!anchor || !column) return
    let frame = 0
    let last: boolean | null = null
    const measure = () => {
      frame = 0
      const list = column.querySelector('.messages-container')
      const lr = list?.getBoundingClientRect()
      // 消息流里的最后一条消息：根节点 .msg，底部分隔线画在它身上
      let bottom: number | null = null
      const inner = list?.querySelector('.chat-view__inner')
      if (inner) {
        for (let i = inner.children.length - 1; i >= 0; i--) {
          const el = inner.children[i]
          if (el.classList.contains('msg')) {
            bottom = el.getBoundingClientRect().bottom
            break
          }
        }
      }
      const next = replyDividerAbove(
        lr && lr.height > 0 ? lr : null,
        bottom,
        anchor.getBoundingClientRect().top - lineLift,
      )
      if (next !== last) {
        last = next
        setAbove(next)
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    const mo = new MutationObserver(schedule)
    mo.observe(column, { childList: true, subtree: true, characterData: true, attributes: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    ro?.observe(anchor)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      mo.disconnect()
      ro?.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
    }
  }, [lineRef, active, lineLift])
  return active ? above : false
}

export function usePetDockLevel(): number {
  const [level, setLevel] = useState(() => petDockLevel(readPetConfig()))
  useEffect(() => onPetConfigChange(() => setLevel(petDockLevel(readPetConfig()))), [])
  return level
}
