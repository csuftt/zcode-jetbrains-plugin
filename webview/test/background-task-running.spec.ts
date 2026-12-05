/**
 * 后台命令运行计数（完成轮折叠栏徽标用）：与状态面板「任务」tab 同口径——
 * 投影 ∪ 转录重建按 workId 归并（投影优先）、resultPending 按已投递的完成通知升级；
 * 只数 running（跑完待投递不算运行中）。
 */
import { describe, it, expect } from 'vitest'
import { countRunningBashTasks, type BackgroundTaskStatusSources } from '@/utils/backgroundTask'
import type { BackgroundWorkSummary } from '@/types/messages'

const W1 = 'exec_11111111-1111-4111-8111-111111111111'
const W2 = 'exec_22222222-2222-4222-8222-222222222222'

const work = (workId: string, status: BackgroundWorkSummary['status']): BackgroundWorkSummary => ({
  workId,
  kind: 'bash',
  title: 'npm test',
  status,
  startedAt: 1,
})

const base = (over: Partial<BackgroundTaskStatusSources> = {}): BackgroundTaskStatusSources => ({
  currentSessionId: 's1',
  backgroundWorksBySession: {},
  backgroundWorksFromTranscript: [],
  deliveredWorkStatuses: new Map(),
  ...over,
})

describe('countRunningBashTasks', () => {
  it('workIds 为空恒为 0（不去归并状态表）', () => {
    expect(countRunningBashTasks(base({ backgroundWorksBySession: { s1: [work(W1, 'running')] } }), [])).toBe(0)
  })

  it('投影里 running 的计数，resultPending / ended / failed 不算', () => {
    const s = base({ backgroundWorksBySession: { s1: [work(W1, 'running'), work(W2, 'resultPending')] } })
    expect(countRunningBashTasks(s, [W1])).toBe(1)
    expect(countRunningBashTasks(s, [W2])).toBe(0)
    expect(countRunningBashTasks(s, [W1, W2, 'exec_33333333-3333-4333-8333-333333333333'])).toBe(1)
  })

  it('只看当前会话的投影', () => {
    const s = base({ backgroundWorksBySession: { 's-other': [work(W1, 'running')] } })
    expect(countRunningBashTasks(s, [W1])).toBe(0)
    expect(countRunningBashTasks({ ...s, currentSessionId: null }, [W1])).toBe(0)
  })

  it('转录重建条目恒为 ended，不计数；重启后投影消失即视为没在跑', () => {
    const s = base({ backgroundWorksFromTranscript: [work(W1, 'ended')] })
    expect(countRunningBashTasks(s, [W1])).toBe(0)
  })

  it('投影 resultPending 且转录已见完成通知 → 不算；投影 running 不被投递状态改写', () => {
    const s = base({
      backgroundWorksBySession: { s1: [work(W1, 'resultPending'), work(W2, 'running')] },
      deliveredWorkStatuses: new Map([
        [W1, 'ended'],
        [W2, 'ended'],
      ]),
    })
    expect(countRunningBashTasks(s, [W1, W2])).toBe(1)
  })
})
