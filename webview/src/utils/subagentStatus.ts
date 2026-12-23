import type { AgentItem, SubagentActivity, SubagentInfo } from '@/types/messages'

/** Agent/Task 工具名（子代理调用）*/
export function isAgentToolName(tool: string | undefined): boolean {
  return tool === 'Agent' || tool === 'Task' || tool === 'subagent'
}

/** 子代理状态判定所需的三张表（store 字段子集，便于纯函数测试）*/
export interface SubagentStatusSources {
  subagents: SubagentInfo[]
  agents: AgentItem[]
  subagentActivities: SubagentActivity[]
}

/**
 * 单个子代理的状态（子代理卡片与完成轮折叠栏徽标共用）。
 * 三个数据源：session/subagents RPC（权威列表）、agents（消息合并结果）、
 * subagentActivities（流式实时聚合）。
 */
export function subagentStatusFor(s: SubagentStatusSources, callID: string): string {
  const info = s.subagents.find((x) => x.toolCallId === callID)
  const item = s.agents.find((a) => a.callID === callID)
  const act = s.subagentActivities.find((a) => a.key === callID)
  // 防降级（同 mergeAgentItems）：本地活动/合并结果已终态时，不被过期的
  // RPC running 盖回——轮询自停后 RPC 缓存可能永远停在 running
  //（2026-08-20 前台代理实测：卡片转圈到回合结束的根源）
  const local = String(item?.status ?? act?.status ?? '')
  if (local === 'completed' || local === 'error') return local
  return String(info?.status ?? local)
}

/** 一组子代理调用里仍在运行（后台执行中）的个数；callIDs 为空恒为 0 */
export function countRunningSubagents(s: SubagentStatusSources, callIDs: readonly string[]): number {
  if (callIDs.length === 0) return 0
  let n = 0
  for (const id of callIDs) {
    if (subagentStatusFor(s, id) === 'running') n++
  }
  return n
}

/**
 * 当前会话是否有仍在运行的子代理（标签栏 ● 保持判定，与折叠栏徽标/状态栏同源）：
 * agents 是消息 + 流式活动 + session/subagents RPC 的合并结果（含防降级），
 * pending=已调度未启动同样算在跑；activities 兜底覆盖合并前的瞬态窗口。
 */
export function hasRunningSubagents(s: SubagentStatusSources): boolean {
  return (
    s.agents.some((a) => a.status === 'running' || a.status === 'pending') ||
    s.subagentActivities.some((a) => a.status === 'running')
  )
}

/** 含会话上下文/后台工作投影的运行中子代理判定数据源子集 */
export interface RunningSubagentSessionSources extends SubagentStatusSources {
  currentSessionId?: string | null
  backgroundWorksBySession?: Record<string, ReadonlyArray<{ kind: string; status: string }> | undefined>
}

/**
 * 当前会话是否有运行中的子代理（标签栏 ● 推送数据源）：除 agents/activities 外，
 * 还认 v4 backgroundWorks 投影里 status=running 的 subagent 条目（后台代理权威状态机，
 * 后台子代理启动即返回后主回合早已结束，靠它兜住标签 ● 不提前熄灭）。
 */
export function hasRunningSubagentsForSession(s: RunningSubagentSessionSources): boolean {
  if (hasRunningSubagents(s)) return true
  const sid = s.currentSessionId
  const works = sid ? s.backgroundWorksBySession?.[sid] : undefined
  return works?.some((w) => w.kind === 'subagent' && w.status === 'running') ?? false
}
