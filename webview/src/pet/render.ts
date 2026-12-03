/**
 * 宠物画布绘制：像素素材关闭平滑、整数定位；画布 backing store 按 DPR 放大。
 */
import { PET_CELL_H, PET_CELL_W } from './atlas'
import type { PetFrame } from './types'

export function sizePetCanvas(canvas: HTMLCanvasElement, width: number, height: number, dpr: number): void {
  const bw = Math.max(1, Math.round(width * dpr))
  const bh = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== bw) canvas.width = bw
  if (canvas.height !== bh) canvas.height = bh
  if (canvas.style.width !== `${width}px`) canvas.style.width = `${width}px`
  if (canvas.style.height !== `${height}px`) canvas.style.height = `${height}px`
}

export function paintPetFrame(canvas: HTMLCanvasElement, bitmap: ImageBitmap, frame: PetFrame): boolean {
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  try {
    const sx = frame.col * PET_CELL_W
    const sy = frame.row * PET_CELL_H
    if (sx < 0 || sy < 0 || sx + PET_CELL_W > bitmap.width || sy + PET_CELL_H > bitmap.height) {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      return false
    }
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, sx, sy, PET_CELL_W, PET_CELL_H, 0, 0, canvas.width, canvas.height)
    return true
  } catch {
    // 底图被替换/关闭的瞬间（素材热更新）跳过这一帧，下一拍用新图重绘
    return false
  }
}

/** 缩略图：bitmap 已是裁好的单帧小图，直接铺满画布 */
export function paintWholeBitmap(canvas: HTMLCanvasElement, bitmap: ImageBitmap): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
}