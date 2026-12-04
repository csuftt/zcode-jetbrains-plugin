/**
 * 停靠在输入卡上沿的像素宠物占位：输入区据此在状态卡与输入卡之间给宠物让出站位，
 * 免得宠物站上去挡住「进程 / 任务 / 文件」卡片。
 */
import { useEffect, useState } from 'react'
import { onPetConfigChange, readPetConfig } from './petConfig'
import type { PetConfig } from './types'

/** 滑块百分比 → 档位（与引擎 zuPetSpriteGeometry / zuMascotNativeGeometry 同口径） */
export function petScaleLevel(scalePercent: number): number {
  const pct = Number.isFinite(scalePercent) && scalePercent > 0 ? scalePercent : 100
  return Math.min(9, Math.max(3, Math.round((pct * 6) / 100)))
}

/** 停靠在输入卡上沿时返回档位（3~9）；没开宠物 / 自由停放 / 台上没宠物返回 0 */
export function petDockLevel(cfg: PetConfig): number {
  if (!cfg.enabled || cfg.placement !== 'composer') return 0
  const anyNative = Object.values(cfg.roster).some(Boolean)
  if (!anyNative && cfg.enabledPacks.length === 0) return 0
  return petScaleLevel(cfg.scalePercent)
}

/**
 * 要在原有间距之外多让的高度。100% 档原生画布高 44.8px（上游 56 × 基准 0.8），是最高的站位；
 * 输入区原本卡片上方已有 16px（状态卡下边距 8 + 调高手柄 8），补足到能容下整只宠物再留 4px。
 */
export function petDockClearance(level: number): number {
  if (level <= 0) return 0
  return Math.max(0, Math.round(44.8 * (level / 6)) - 12)
}

export function usePetDockClearance(): number {
  const [level, setLevel] = useState(() => petDockLevel(readPetConfig()))
  useEffect(() => onPetConfigChange(() => setLevel(petDockLevel(readPetConfig()))), [])
  return petDockClearance(level)
}
