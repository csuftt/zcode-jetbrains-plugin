/**
 * 子代理状态判定（utils/subagentStatus，issue #59 抽出共用）：
 * 子代理卡片与完成轮折叠栏徽标同源，防降级语义保持不变。
 */
import { describe, it, expect } from 'vitest'
import { countRunningSubagents, hasRunningSubagents, hasRunningSubagentsForSession, isAgentToolName, subagentStatusFor } from '@/utils/subagentStatus'
import type { SubagentStatusSources } from '@/utils/subagentStatus'

const sources = (over: Partial<SubagentStatusSources> = {}): SubagentStatusSources => ({
  subagents: [],
  agents: [],
  subagentActivities: [],
  ...over,
})

describe('isAgentToolName', () => {
  it('Agent/Task/subagent 是子代理调用，其余不是', () => {
    expect(isAgentToolName('Agent')).toBe(true)
    expect(isAgentToolName('Task')).toBe(true)
    expect(isAgentToolName('subagent')).toBe(true)
    expect(isAgentToolName('Bash')).toBe(false)
    expect(isAgentToolName(undefined)).toBe(false)
  })
})

describe('subagentStatusFor', () => {
  it('三个数据源都没有 → 空串', () => {
    expect(subagentStatusFor(sources(), 'c1')).toBe('')
  })

  it('RPC 权威列表报 running → running', () => {
    expect(
      subagentStatusFor(sources({ subagents: [{ childSessionId: 's1', toolCallId: 'c1', status: 'running' }] }), 'c1'),
    ).toBe('running')
  })

  it('本地活动/合并结果已终态时不被过期的 RPC running 盖回（防降级）', () => {
    const rpcRunning = [{ childSessionId: 's1', toolCallId: 'c1', status: 'running' }]
    expect(
      subagentStatusFor(
        sources({ subagents: rpcRunning, agents: [{ description: 'd', status: 'completed', callID: 'c1' }] }),
        'c1',
      ),
    ).toBe('completed')
    // 流式活动的 failed 在 mergeAgentItems 归一成 error 进 agents；单独的原始活动只有
    // completed/error 算终态（与子代理卡片原判定一致）
    expect(
      subagentStatusFor(
        sources({ subagents: rpcRunning, subagentActivities: [{ key: 'c1', status: 'completed', tools: [], lastUpdate: 1 }] }),
        'c1',
      ),
    ).toBe('completed')
    expect(
      subagentStatusFor(
        sources({ subagents: rpcRunning, agents: [{ description: 'd', status: 'error', callID: 'c1' }] }),
        'c1',
      ),
    ).toBe('error')
  })

  it('本地只有流式 running 时沿用 RPC 状态', () => {
    expect(
      subagentStatusFor(
        sources({
          subagents: [{ childSessionId: 's1', toolCallId: 'c1', status: 'completed' }],
          subagentActivities: [{ key: 'c1', status: 'running', tools: [], lastUpdate: 1 }],
        }),
        'c1',
      ),
    ).toBe('completed')
  })
})

describe('countRunningSubagents', () => {
  const running = (id: string) => ({ childSessionId: `s-${id}`, toolCallId: id, status: 'running' })
  const ended = (id: string) => ({ childSessionId: `s-${id}`, toolCallId: id, status: 'completed' })

  it('只数仍在运行的', () => {
    const s = sources({ subagents: [running('c1'), running('c2'), ended('c3')] })
    expect(countRunningSubagents(s, ['c1', 'c2', 'c3'])).toBe(2)
  })

  it('列表为空恒为 0（不看 store）', () => {
    const s = sources({ subagents: [running('c1')] })
    expect(countRunningSubagents(s, [])).toBe(0)
  })

  it('全部结束 → 0', () => {
    const s = sources({ subagents: [ended('c1'), ended('c2')] })
    expect(countRunningSubagents(s, ['c1', 'c2'])).toBe(0)
  })
})

describe('hasRunningSubagentsForSession（标签 ● 保持推送判定）', () => {
  it('agents 有 running/pending 或活动 running → true', () => {
    expect(hasRunningSubagentsForSession(sources())).toBe(false)
    expect(
      hasRunningSubagentsForSession(
        sources({ agents: [{ description: 'd', status: 'running', callID: 'c1' }] }),
      ),
    ).toBe(true)
    expect(
      hasRunningSubagentsForSession(
        sources({ agents: [{ description: 'd', status: 'pending', callID: 'c1' }] }),
      ),
    ).toBe(true)
    expect(
      hasRunningSubagentsForSession(
        sources({ subagentActivities: [{ key: 'c1', status: 'running', tools: [], lastUpdate: 1 }] }),
      ),
    ).toBe(true)
  })

  it('全部终态 → false', () => {
    expect(
      hasRunningSubagentsForSession(
        sources({
          agents: [{ description: 'd', status: 'completed', callID: 'c1' }],
          subagentActivities: [{ key: 'c1', status: 'completed', tools: [], lastUpdate: 1 }],
        }),
      ),
    ).toBe(false)
    expect(hasRunningSubagents(sources())).toBe(false)
  })

  it('backgroundWorks 投影当前会话有 running subagent → true（别的会话/非 subagent 不算）', () => {
    const works = {
      sid_a: [{ kind: 'subagent', status: 'running' }],
      sid_b: [{ kind: 'bash', status: 'running' }],
    }
    expect(
      hasRunningSubagentsForSession({ ...sources(), currentSessionId: 'sid_a', backgroundWorksBySession: works }),
    ).toBe(true)
    expect(
      hasRunningSubagentsForSession({ ...sources(), currentSessionId: 'sid_b', backgroundWorksBySession: works }),
    ).toBe(false)
    expect(
      hasRunningSubagentsForSession({ ...sources(), currentSessionId: 'sid_c', backgroundWorksBySession: works }),
    ).toBe(false)
  })
})
