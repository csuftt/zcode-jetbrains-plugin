/**
 * 宠物动画状态机（移植自参考实现的语义，独立重写）。
 *
 * 优先级（高 → 低）：隐藏/减少动态 > 拖拽 > 一次性成功庆祝 > 悬停打招呼 > 基底姿态 > 环视 > 待机。
 * 帧推进按单调时间；落后时按整循环快进，不逐帧追赶。一次性动作播完回基底。
 */
import { PET_ROWS, petLookFrame } from './atlas'
import type { PetAnimName, PetAtlasVersion, PetBase, PetFrame } from './types'

const SUCCESS_TURNS_MAX = 256

export class PetAnimator {
  version: PetAtlasVersion
  reduced: boolean
  radius: number
  base: PetBase = 'idle'
  name: PetAnimName = 'idle'
  idx = 0
  next = 0
  once = false
  /** 拖拽中到达的成功：松手且同轮有效时才补播 */
  pending: { turn: string; pose: 'review' } | null = null
  drag = false
  gaze: PetFrame | null = null
  /** 悬停计时起点；null = 未悬停 */
  entered: number | null = null
  cooldown = 0
  lastMove = 0
  ax = 0
  ay = 0
  turn: string | null = null
  hidden = false
  /** 空闲打盹：冻结在基底首帧（Zzz 由舞台层画） */
  frozen = false
  private seen: string[] = []
  private seenMap: Record<string, true> = {}

  constructor(opts: { version: PetAtlasVersion; reduced?: boolean; radius?: number }) {
    this.version = opts.version === 1 ? 1 : 2
    this.reduced = !!opts.reduced
    const radius = Number(opts.radius)
    this.radius = Math.min(500, Math.max(100, Number.isFinite(radius) && radius > 0 ? radius : 220))
  }

  private turnValid(turn: string | null): turn is string {
    return turn != null && turn !== ''
  }

  private turnSeen(turn: string): boolean {
    return !!this.seenMap[turn]
  }

  private turnRemember(turn: string): void {
    if (this.seenMap[turn]) return
    this.seenMap[turn] = true
    this.seen.push(turn)
    if (this.seen.length > SUCCESS_TURNS_MAX) {
      const drop = this.seen.shift()
      if (drop) delete this.seenMap[drop]
    }
  }

  private enter(name: PetAnimName, now: number, once = false): void {
    this.name = name
    this.idx = 0
    this.next = now + PET_ROWS[name].durations[0]
    this.once = once
    this.gaze = null
  }

  setBase(base: PetBase, now: number): void {
    if (this.base === base) return
    this.base = base
    this.entered = null
    this.gaze = null
    if (this.hidden || this.reduced) return
    if (this.drag) return
    if (this.once && this.name === 'review') return
    this.enter(base, now)
  }

  /** 新回合成功：同一 turnKey 只庆祝一次；拖拽中延后到松手 */
  success(turnKey: string | null, now: number): void {
    if (!this.turnValid(turnKey) || this.turnSeen(turnKey)) return
    this.turn = turnKey
    this.turnRemember(turnKey)
    if (this.hidden || this.reduced) return
    if (this.drag) {
      this.pending = { turn: turnKey, pose: 'review' }
      return
    }
    this.enter('review', now, true)
  }

  hover(inside: boolean, now: number): void {
    if (!inside) {
      this.entered = null
      return
    }
    if (
      !this.hidden &&
      !this.reduced &&
      !this.drag &&
      !this.once &&
      (this.base === 'idle' || this.base === 'running') &&
      now >= this.cooldown &&
      this.entered === null
    ) {
      this.entered = now
    }
  }

  pointerGaze(dx: number, dy: number, now: number): void {
    void now
    const dist = Math.sqrt(dx * dx + dy * dy)
    if (
      !Number.isFinite(dist) ||
      this.version !== 2 ||
      this.reduced ||
      this.hidden ||
      this.drag ||
      this.once ||
      this.frozen ||
      this.name !== 'idle' ||
      this.base !== 'idle' ||
      dist < 8
    ) {
      this.gaze = null
      return
    }
    this.gaze = dist <= (this.gaze ? this.radius + 50 : this.radius) ? petLookFrame(dx, dy) : null
  }

  clearGaze(): void {
    this.gaze = null
  }

  dragStart(now: number): void {
    if (this.hidden || this.drag) return
    this.drag = true
    this.pending = null
    this.entered = null
    this.gaze = null
    this.ax = 0
    this.ay = 0
    this.lastMove = now
    this.enter('idle', now)
  }

  /** 拖拽方向磁滞：12px 累积阈值，横竖比大小定方向 */
  dragMove(dx: number, dy: number, now: number): void {
    if (!this.drag || this.hidden || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    this.lastMove = now
    if (this.reduced) return
    this.ax += dx
    this.ay += dy
    if (Math.max(Math.abs(this.ax), Math.abs(this.ay)) < 12) return
    const name: PetAnimName =
      Math.abs(this.ax) >= Math.abs(this.ay)
        ? this.ax > 0
          ? 'running-right'
          : 'running-left'
        : this.ay < 0
          ? 'waving'
          : 'jumping'
    this.ax = 0
    this.ay = 0
    if (this.name !== name) this.enter(name, now)
  }

  dragEnd(now: number, opts?: { cancel?: boolean }): void {
    if (!this.drag) return
    this.drag = false
    const pending = this.pending
    this.pending = null
    const cancelled = !!opts?.cancel
    const review = !cancelled && !this.hidden && !this.reduced && !!pending && pending.turn === this.turn && this.base === 'idle'
    this.enter(review ? 'review' : this.base, now, review)
  }

  /** 轻戳：挥手一次（冷却不拦手动点击） */
  poke(now: number): void {
    if (this.hidden || this.reduced || this.drag) return
    this.entered = null
    this.enter('waving', now, true)
  }

  /** 连点挠痒：庆祝动作一次 */
  tickle(now: number): void {
    if (this.hidden || this.reduced || this.drag) return
    this.entered = null
    this.enter('review', now, true)
  }

  setReduced(v: boolean, now: number): void {
    if (this.reduced === v) return
    this.reduced = v
    this.entered = null
    this.pending = null
    this.enter(this.drag ? 'idle' : this.base, now)
  }

  setHidden(v: boolean, now: number): void {
    if (this.hidden === v) return
    this.hidden = v
    this.entered = null
    this.pending = null
    if (v) this.dragEnd(now, { cancel: true })
    this.enter(this.base, now)
  }

  setFrozen(v: boolean): void {
    this.frozen = v
  }

  /** 当前帧；state 变化返回新对象，未变可自行去重 */
  tick(now: number): PetFrame {
    if (this.frozen) return { row: PET_ROWS[this.base].row, col: 0 }
    if (this.hidden) return { row: 0, col: 0 }
    if (this.reduced) return { row: PET_ROWS[this.base].row, col: 0 }
    // 悬停 300ms → 挥手一次（4s 冷却；点击/拖拽会先清 entered）
    if (
      !this.drag &&
      this.entered !== null &&
      now - this.entered >= 300 &&
      now >= this.cooldown &&
      !this.once &&
      (this.base === 'idle' || this.base === 'running')
    ) {
      this.entered = null
      this.cooldown = now + 4000
      this.enter('waving', now, true)
    }
    // 拖拽停止 250ms 定格待机
    if (this.drag && now - this.lastMove >= 250 && this.name !== 'idle') this.enter('idle', now)
    if (this.gaze) return this.gaze
    if (!this.next) this.next = now + PET_ROWS[this.name].durations[0]
    if (now >= this.next) {
      const durations = PET_ROWS[this.name].durations
      if (!this.once) {
        let period = 0
        for (const d of durations) period += d
        if (now - this.next >= period) this.next += Math.floor((now - this.next) / period) * period
      }
      let steps = 0
      while (now >= this.next && steps++ <= durations.length) {
        if (this.idx + 1 >= durations.length) {
          if (this.once) {
            this.enter(this.base, now)
            break
          }
          this.idx = 0
        } else {
          this.idx++
        }
        this.next += durations[this.idx]
      }
    }
    return { row: PET_ROWS[this.name].row, col: this.idx }
  }
}