/**
 * 浏览器标签页认领指引（认领/交还成功后输入框内的调试引导）：
 *
 * 认领成功后把 browser-use:control-browser 技能 chip + 指引文案插到输入框最前，
 * 让 AI 知道要用该技能调试已认领标签页；后续认领/交还原地更新数量与浏览器名，
 * 全部交还且用户未改模板时移除。本文件收口纯推导（claims → 数量/浏览器短名/文案 key）
 * 与 DOM 插入/更新/移除，store 与 InputBox 共用同一份语义，便于单测。
 */

import { brandFromBrowserName } from '@/utils/browserTool'
import { hasAnyInlineChip, insertSkillChipAtCursor } from '@/utils/inlineFileTags'
import type { BrowserSessionClaim } from '@/types/messages'

/** 认领指引引用的技能名（browser-use 官方插件 control-browser 技能） */
export const BROWSER_CLAIM_GUIDE_SKILL = 'browser-use:control-browser'

export type BrowserClaimGuideAction = 'claim' | 'release'

/** 认领/交还成功回执产生的指引信号（seq 单调递增驱动 InputBox 同步，含 count=0 的释放） */
export interface BrowserClaimGuideSignal {
  seq: number
  /** 当前会话已认领标签页总数 */
  count: number
  /** 浏览器短名（Chrome / Edge；多浏览器以 " / " 连接；未知回退原始名或 Chromium） */
  browserLabel: string
  /** 本次信号来源：认领时允许在无有效指引的情况下前置新指引，交还不覆盖用户改动 */
  action: BrowserClaimGuideAction
}

/** 已插入指引的 DOM 引用（用于原地更新/移除） */
export interface BrowserClaimGuideDomRef {
  chip: HTMLElement
  textNode: Text
  /** 上次插入的模板文案（前缀匹配基准，容忍用户在模板后补写的内容） */
  template: string
}

export interface BrowserClaimGuideConnection {
  browserId: string
  browserName?: string
}

const CHROME_LABEL = 'Chrome'
const EDGE_LABEL = 'Edge'
/** 无 browserName 可回退时的中性短名（与设置页 connection 兜底一致，避免空串致双空格） */
const FALLBACK_BROWSER_LABEL = 'Chromium'

/** 原始 browserName → 展示短名：已知品牌归一 Chrome/Edge，其余保留 trim 后原名（空则 null） */
function shortBrowserLabel(raw?: string | null): string | null {
  const brand = brandFromBrowserName(raw)
  if (brand === 'edge') return EDGE_LABEL
  if (brand === 'chrome') return CHROME_LABEL
  const trimmed = (raw ?? '').trim()
  return trimmed || null
}

/** 多浏览器标签排序稳定：Chrome、Edge 固定在前，其余按字母序 */
function sortBrowserLabels(labels: string[]): string[] {
  const rank = (label: string) => (label === CHROME_LABEL ? 0 : label === EDGE_LABEL ? 1 : 2)
  return [...labels].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/**
 * 由已认领标签推导指引数量与浏览器短名。
 * 优先以 browserSessionStatus.claims 为准；为空时回退 extensionClaims 有效条目
 * （browserId → tabId），均按 browserId+tabId 去重。
 */
export function deriveBrowserClaimGuide(
  claims: Array<Pick<BrowserSessionClaim, 'browserId' | 'browserName' | 'tabId'>> | null | undefined,
  connections?: BrowserClaimGuideConnection[] | null,
  fallbackClaims?: Record<string, string | undefined> | null,
): { count: number; browserLabel: string } {
  const connectionName = (browserId?: string) =>
    browserId ? connections?.find((c) => c.browserId === browserId)?.browserName : undefined
  const seen = new Set<string>()
  const entries: Array<{ browserName?: string }> = []
  for (const c of claims ?? []) {
    const tabId = c.tabId
    if (!tabId) continue
    const browserId = c.browserId ?? ''
    const key = `${browserId}\u0000${tabId}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({
      browserName: c.browserName?.trim() || connectionName(browserId)?.trim() || undefined,
    })
  }
  if (entries.length === 0 && fallbackClaims) {
    for (const [browserId, tabId] of Object.entries(fallbackClaims)) {
      if (!browserId || !tabId) continue
      const key = `${browserId}\u0000${tabId}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ browserName: connectionName(browserId)?.trim() || undefined })
    }
  }
  const count = entries.length
  if (count === 0) return { count: 0, browserLabel: '' }
  const labels: string[] = []
  for (const e of entries) {
    const label = shortBrowserLabel(e.browserName) ?? FALLBACK_BROWSER_LABEL
    if (!labels.includes(label)) labels.push(label)
  }
  return { count, browserLabel: sortBrowserLabels(labels).join(' / ') }
}

/** 文案 key 选择：1 个走 single，≥2 个走 multi（count=0 时仅用于判断移除，不取文案） */
export function claimGuideI18nKey(
  count: number,
): 'browser.claimGuide.single' | 'browser.claimGuide.multi' {
  return count >= 2 ? 'browser.claimGuide.multi' : 'browser.claimGuide.single'
}

/** 指引是否仍可用：chip 与文本节点都在当前编辑器内，且文本仍以上次模板为前缀 */
export function isBrowserClaimGuideUsable(
  el: HTMLElement,
  ref: BrowserClaimGuideDomRef | null,
): ref is BrowserClaimGuideDomRef {
  return (
    !!ref &&
    ref.chip.isConnected &&
    ref.textNode.isConnected &&
    el.contains(ref.chip) &&
    el.contains(ref.textNode) &&
    (ref.textNode.nodeValue ?? '').startsWith(ref.template)
  )
}

export interface BrowserClaimGuideSkill {
  name: string
  path?: string
  description?: string
}

/**
 * 在编辑器最前插入认领指引：技能 chip + 间隔空格 + 模板文案。
 * 空输入框：光标停在模板末尾（冒号后）；已有草稿：原内容保留在文案后，光标移到编辑器末尾。
 * 仅 focus=true（立即可见态认领）聚焦编辑器；隐藏视图冲刷不抢焦点。
 */
export function insertBrowserClaimGuideAtFront(
  el: HTMLElement,
  template: string,
  skill: BrowserClaimGuideSkill | undefined,
  opts: { focus: boolean },
): BrowserClaimGuideDomRef | null {
  const hadContent = !!el.textContent?.trim() || hasAnyInlineChip(el)
  const sel = window.getSelection()
  // 先把选区钉到编辑器最前：insertSkillChipAtCursor 按选区插入，缺失选区会退化到末尾追加
  const startRange = document.createRange()
  startRange.selectNodeContents(el)
  startRange.collapse(true)
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(startRange)
  }
  const chip = insertSkillChipAtCursor(
    el,
    skill?.name ?? BROWSER_CLAIM_GUIDE_SKILL,
    skill?.path,
    skill?.description,
    { focus: opts.focus },
  )
  if (!chip) return null
  const textNode = document.createTextNode(template)
  const spacer = chip.nextSibling
  const parent = chip.parentNode ?? el
  // 插在 insertSkillChipAtCursor 生成的尾随空格之后，保持 chip + 空格 + 文案 顺序
  if (spacer && spacer.parentNode === parent) parent.insertBefore(textNode, spacer.nextSibling)
  else parent.insertBefore(textNode, chip.nextSibling)
  if (opts.focus) {
    const activeSel = window.getSelection()
    if (activeSel) {
      const caret = document.createRange()
      if (hadContent) {
        caret.selectNodeContents(el)
        caret.collapse(false)
      } else {
        caret.setStart(textNode, template.length)
        caret.collapse(true)
      }
      activeSel.removeAllRanges()
      activeSel.addRange(caret)
    }
  }
  return { chip, textNode, template }
}

/**
 * 原地更新指引模板前缀，保留用户在冒号后补写的内容。
 * @returns 更新后的用户补写后缀；模板已被改动（不再是前缀）时返回 null
 */
export function updateBrowserClaimGuideText(
  ref: BrowserClaimGuideDomRef,
  nextTemplate: string,
): string | null {
  const value = ref.textNode.nodeValue ?? ''
  if (!value.startsWith(ref.template)) return null
  const suffix = value.slice(ref.template.length)
  ref.textNode.nodeValue = nextTemplate + suffix
  ref.template = nextTemplate
  return suffix
}

/**
 * 移除指引 chip 与模板前缀（模板后用户补写的内容保留），清理 chip 后的间隔空格；
 * 模板已被改动时返回 false 不做任何处理。
 */
export function removeBrowserClaimGuide(el: HTMLElement, ref: BrowserClaimGuideDomRef): boolean {
  const value = ref.textNode.nodeValue ?? ''
  if (!value.startsWith(ref.template)) return false
  const suffix = value.slice(ref.template.length)
  const spacer = ref.chip.nextSibling
  const pairedSpacer =
    !!spacer &&
    spacer.nodeType === Node.TEXT_NODE &&
    spacer.textContent === ' ' &&
    spacer.nextSibling === ref.textNode
  ref.chip.remove()
  if (pairedSpacer) spacer.remove()
  if (suffix) ref.textNode.nodeValue = suffix
  else ref.textNode.remove()
  // 编辑器已无有效内容（无文本、无内联 chip）时清空残留空白节点，保持空态干净
  if (!el.textContent?.trim() && !hasAnyInlineChip(el)) el.textContent = ''
  return true
}