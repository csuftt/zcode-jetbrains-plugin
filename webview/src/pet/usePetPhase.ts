/**
 * 会话状态 → 宠物基底姿态。
 *
 * thinking/typing/building/compacting/subagent 都归为 running（有回合在跑就是工作姿态）；
 * 等待提问/审批/权限 → waiting；失败回合 → failed；其余 idle。
 */
import { useStore } from '@/store/useStore'
import type { PetBase, PetTurnOutcome } from './types'

export interface PetPhase {
  base: PetBase
  outcome: PetTurnOutcome | null
}

export function usePetPhase(): PetPhase {
  const streaming = useStore((s) => s.streaming)
  const compacting = useStore((s) => s.compacting)
  const waiting = useStore(
    (s) => !!(s.askUser || s.exitPlanApproval || s.permissionRequest || s.askUserPendingActive),
  )
  const bgRunning = useStore((s) => Object.values(s.backgroundTasks).some((t) => !t.endedAt))
  const outcome = useStore((s) => s.lastTurnOutcome)
  const sessionId = useStore((s) => s.currentSessionId)

  let base: PetBase = 'idle'
  if (waiting) base = 'waiting'
  else if (streaming || compacting || bgRunning) base = 'running'
  else if (outcome && outcome.sessionId === sessionId && outcome.kind === 'failed') base = 'failed'
  return { base, outcome }
}