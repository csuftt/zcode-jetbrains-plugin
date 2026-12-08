/**
 * 上下文明细弹窗测试：概览/构成/压缩记录/活动/逐轮五页、空态、Esc 关闭。
 *
 * 数据全部注入 store（不依赖 Kotlin）：KPI/模型/耗时/工具聚合、精确构成、压缩 part、
 * 命令/文件活动、逐轮表。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: vi.fn(),
  isInJcef: () => false,
}))

// jsdom 无 IntersectionObserver（轨迹详情锚点轨在锚点≥1 时建 observer 做高亮）
class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ContextDetailsDialog } from '@/components/ContextDetailsDialog'
import type { ContextCompositionData, ContextCompositionV4Data, TurnUsageData, ZCodeMessage } from '@/types/messages'

const USAGE = {
  sessionId: 's1',
  totalTokens: 300000,
  inputTokens: 280000,
  outputTokens: 20000,
  reasoningTokens: 5000,
  cacheCreationTokens: 2000,
  cacheReadTokens: 240000,
  modelRequestCount: 40,
  modelErrorCount: 2,
}

const TURNS: TurnUsageData = {
  sessionId: 's1',
  turns: [
    {
      turnId: 't1',
      status: 'completed',
      startedAt: 1796559000000,
      durationMs: 12000,
      timeToFirstTokenMs: 900,
      modelRequestCount: 5,
      modelRetryCount: 0,
      toolCallCount: 3,
      toolErrorCount: 0,
      inputTokens: 50000,
      outputTokens: 3000,
      reasoningTokens: 600,
      totalTokens: 53000,
      generationOutputTokens: 3000,
      generationMs: 10000,
    },
    {
      turnId: 't2',
      status: 'error',
      startedAt: 1796559100000,
      durationMs: 2000,
      timeToFirstTokenMs: 1200,
      modelRequestCount: 1,
      modelRetryCount: 2,
      toolCallCount: 0,
      toolErrorCount: 1,
      inputTokens: 2000,
      outputTokens: 0,
      totalTokens: 2000,
      errorType: 'unknown_error',
      generationOutputTokens: 0,
      generationMs: 0,
    },
  ],
  models: [
    {
      modelId: 'GLM-5',
      providerId: 'bigmodel',
      requests: 5,
      inputTokens: 50000,
      outputTokens: 3000,
      cacheReadTokens: 42000,
      cacheCreationTokens: 500,
      reasoningTokens: 600,
      errorCount: 0,
      generationOutputTokens: 3000,
      generationMs: 10000,
    },
  ],
  tools: [
    { toolName: 'Read', calls: 4, errors: 0, totalDurationMs: 1200, p50Ms: 200, p95Ms: 500 },
    { toolName: 'Bash', calls: 2, errors: 1, totalDurationMs: 3000, p50Ms: 1500, p95Ms: 2500 },
  ],
  errors: [
    { errorType: 'unknown_error', count: 1 },
    { errorType: 'rate_limited', count: 1 },
  ],
  timing: { ttftMs: 2100, genMs: 12000, toolMs: 4200, totalDurationMs: 14000, avgTtftMs: 1050, tps: 250 },
  totals: { turns: 2, requests: 6, modelErrors: 2, toolCalls: 6, toolErrors: 1 },
}

const COMPOSITION: ContextCompositionData = {
  requestId: 'req_123456789',
  modelId: 'GLM-5',
  inputTokens: 50000,
  systemChars: 4000,
  toolCount: 3,
  tools: [
    { name: 'mcp__browser__snapshot', chars: 8000, group: 'mcp' },
    { name: 'Bash', chars: 2000, group: 'builtin' },
    { name: 'browser_click', chars: 1000, group: 'page' },
  ],
}

const COMPOSITION_V4: ContextCompositionV4Data = {
  sessionId: 's1',
  revision: 3,
  phase: 'request',
  measuredAt: 1796559000000,
  model: { providerId: 'bigmodel', modelId: 'GLM-5', contextWindow: 200000 },
  tokenMethod: 'estimated',
  estimatedTokens: 100000,
  providerInputTokens: 101000,
  providerContextTokens: 102000,
  freeTokens: 100000,
  categories: [
    {
      id: 'messages', tokens: 70000, chars: 280000,
      items: [
        { name: 'user', tokens: 20000 },
        { name: 'assistant', tokens: 30000 },
        { name: 'tool', tokens: 20000 },
      ],
    },
    {
      id: 'system_tool_schemas', tokens: 15000, chars: 60000,
      items: [{ name: 'Bash', tokens: 5000 }, { name: 'Read', tokens: 3000 }],
    },
    {
      id: 'mcp_tool_schemas', tokens: 8000, chars: 32000,
      items: [{ name: 'mcp__browser__snapshot', tokens: 6000 }, { name: 'mcp__knowledge__search', tokens: 2000 }],
    },
    {
      id: 'skills', tokens: 5000, chars: 20000,
      items: [{ name: 'web-gui-tester', tokens: 3000 }, { name: 'skill-creator', tokens: 2000 }],
    },
    {
      id: 'meta_user_context', tokens: 2000, chars: 8000,
      items: [{ name: 'AGENTS.md', tokens: 2000 }],
    },
  ],
}

const TRAJECTORY = {
  sessionId: 's1',
  records: [
    {
      requestId: 'req_123456789',
      startedAt: '2026-12-07T07:00:00.000Z',
      durationMs: 1200,
      model: { modelId: 'GLM-5' },
      request: { messages: [{ role: 'user', parts: [{ kind: 'text', text: '你好' }] }] },
      response: { text: '你好，有什么可以帮你', finishReason: 'stop', usage: { totalTokens: 100 } },
    },
  ],
  sourceFiles: ['C:/Users/me/.zcode/cli/debug/model-io-s1.jsonl'],
  truncated: false,
  totalCount: 1,
}

const MESSAGES: ZCodeMessage[] = [
  {
    info: { id: 'm1', role: 'assistant', time: { created: 1796558800000 } },
    parts: [
      {
        type: 'timeline',
        timelineType: 'context_compaction',
        boundaryId: 'b1',
        preCompactTokenCount: 100000,
        postCompactTokenCount: 98000,
        truePostCompactTokenCount: 20000,
        trigger: 'auto',
        time: { start: 1796558800000 },
      } as never,
      {
        type: 'compaction',
        boundaryId: 'b1',
        auto: true,
        trigger: 'auto',
        compactReason: 'context_limit',
        compactBoundary: {
          boundaryId: 'b1',
          summarizedMessageCount: 120,
          keptMessageCount: 2,
          willRetriggerNextTurn: false,
        },
      } as never,
    ],
  },
  {
    info: { id: 'm2', role: 'assistant', time: { created: 1796558900000 } },
    parts: [
      {
        type: 'tool',
        callID: 'c1',
        tool: 'Bash',
        state: { status: 'completed', input: { command: 'npm test -- --run\n  && echo done\n  && npm run build' }, time: { start: 1796558900000, end: 1796558910000 } },
      } as never,
      {
        type: 'tool',
        callID: 'c2',
        tool: 'Read',
        state: { status: 'completed', input: { file_path: '/tmp/project/src/main.ts' }, time: { start: 1796558910000 } },
      } as never,
      {
        type: 'tool',
        callID: 'c3',
        tool: 'Edit',
        state: { status: 'error', input: { file_path: '/tmp/project/src/main.ts' }, time: { start: 1796558920000 } },
      } as never,
    ],
  },
]

beforeEach(() => {
  useStore.setState({
    contextUsage: { used: 50000, size: 200000, hitRate: 0.8 },
    contextBreakdown: [
      { source: 'messages', chars: 500 },
      { source: 'system_prompt', chars: 200 },
      { source: 'mcp_tool_schemas', chars: 100 },
      { source: 'tool_prompt', chars: 100 },
      { source: 'meta_user_context', chars: 100 },
    ],
    sessionUsage: USAGE,
    sessionDebug: {
      rounds: [],
      cache: { hitRateRequestCount: 10, totalInputTokens: 280000, totalCacheReadTokens: 240000, hitRate: 0.857 },
    },
    messages: MESSAGES,
    turnUsage: TURNS,
    turnUsageLoading: false,
    turnUsageError: null,
    contextComposition: COMPOSITION,
    contextCompositionLoading: false,
    contextCompositionError: null,
    contextCompositionV4: null,
    contextCompositionV4Loading: false,
    contextCompositionV4Error: null,
    contextCompositionV4Unsupported: false,
    trajectory: null,
    trajectoryLoading: false,
    trajectoryError: null,
    streaming: false,
    currentModel: { providerId: 'p', modelId: 'GLM-5' } as never,
  })
})

afterEach(() => {
  cleanup()
  useStore.setState({
    messages: [],
    turnUsage: null,
    sessionUsage: null,
    sessionDebug: null,
    contextUsage: null,
    contextBreakdown: null,
    contextComposition: null,
    contextCompositionV4: null,
    trajectory: null,
  })
})

const renderDialog = () => {
  const onClose = vi.fn()
  render(<ContextDetailsDialog sessionId="s1" onClose={onClose} />)
  return onClose
}

describe('概览', () => {
  it('显示 KPI、用量、Token 拆分、缓存、耗时、模型与会话累计', () => {
    renderDialog()
    expect(screen.getByRole('heading', { name: '上下文明细' })).toBeTruthy()
    for (const label of ['轮次', '模型请求', '工具调用', 'Token 总量', '平均首字']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.getAllByText('缓存命中').length).toBeGreaterThan(0)
    expect(screen.getByText(/25\.0%/)).toBeTruthy()
    expect(screen.getByText('Token 拆分')).toBeTruthy()
    expect(screen.getByText('本会话平均')).toBeTruthy()
    expect(screen.getAllByText('85.7%').length).toBeGreaterThan(0)
    expect(screen.getByText('耗时构成')).toBeTruthy()
    expect(screen.getByText(/TPS 250\.0 tok\/s/)).toBeTruthy()
    expect(screen.getByText('模型明细')).toBeTruthy()
    expect(screen.getByText('300.0 tok/s')).toBeTruthy() // 3000 / 10s
    expect(screen.getByText('会话累计')).toBeTruthy()
  })
})

describe('构成', () => {
  it('7 类构成可展开说明，精确构成显示工具排行', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '构成' }))
    expect(screen.getByText('构成明细')).toBeTruthy()
    const rows = document.querySelectorAll('.ctx-detail__cat-row')
    expect(rows.length).toBeGreaterThan(0)
    fireEvent.click(rows[0])
    expect(document.querySelector('.ctx-detail__cat-info')?.textContent).toContain('对话正文')
    expect(screen.getByText('精确构成（最近一次请求）')).toBeTruthy()
    expect(screen.getByText('mcp__browser__snapshot')).toBeTruthy()
    expect(screen.getByText('MCP')).toBeTruthy()
    expect(screen.getByText('页面')).toBeTruthy()
  })

  it('有 v4 组成时展示细类与条目明细，不再显示 model-io 兜底卡', () => {
    useStore.setState({ contextCompositionV4: COMPOSITION_V4 })
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '构成' }))
    expect(screen.getByText('上下文组成')).toBeTruthy()
    // 细类行独立成卡，标题沿用「构成明细」
    expect(screen.getByText('构成明细')).toBeTruthy()
    expect(screen.getByText('请求实测')).toBeTruthy()
    expect(screen.getByText('对话消息与结果')).toBeTruthy()
    expect(screen.getByText('内置工具定义')).toBeTruthy()
    expect(screen.getByText('MCP 工具定义')).toBeTruthy()
    expect(screen.getByText('技能注入')).toBeTruthy()
    expect(screen.queryByText('精确构成（最近一次请求）')).toBeNull()

    fireEvent.click(screen.getByText('MCP 工具定义').closest('button') as Element)
    expect(screen.getByText('mcp__browser__snapshot')).toBeTruthy()
    expect(screen.getByText('mcp__knowledge__search')).toBeTruthy()
  })
})

describe('压缩记录', () => {
  it('聚合 timeline/compaction 并显示自动/摘要条数/缩减', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '压缩记录' }))
    expect(screen.getByText('压缩次数')).toBeTruthy()
    expect(screen.getByText('自动')).toBeTruthy()
    expect(screen.getByText('摘要 120 条')).toBeTruthy()
    expect(screen.getAllByText('-80.0%').length).toBeGreaterThan(0)
  })
})

describe('活动', () => {
  it('显示命令、文件活动、错误与工具质量', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '活动' }))
    expect(screen.getByText('命令执行')).toBeTruthy()
    expect(screen.getByText('npm test -- --run')).toBeTruthy()
    expect(screen.getByText('文件活动')).toBeTruthy()
    expect(screen.getAllByText('/tmp/project/src/main.ts').length).toBeGreaterThan(0)
    expect(screen.getByText('错误与重试')).toBeTruthy()
    expect(screen.getByText('2 / 6 失败')).toBeTruthy()
    expect(screen.getByText('unknown_error')).toBeTruthy()
    expect(screen.getByText('工具质量')).toBeTruthy()
    expect(screen.getAllByText('Bash').length).toBeGreaterThan(0)
    expect(screen.getByText('P95')).toBeTruthy()
  })

  it('悬浮命令行时展示完整多行命令', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '活动' }))
    const row = screen.getByText('npm test -- --run').closest('.ctx-detail__activity-row')
    expect(row).toBeTruthy()
    fireEvent.mouseEnter(row as Element)
    const tip = document.querySelector('.ctx-detail__tip')
    expect(tip).toBeTruthy()
    expect(tip?.textContent).toContain('echo done')
    expect(tip?.textContent).toContain('npm run build')
    fireEvent.mouseLeave(row as Element)
    expect(document.querySelector('.ctx-detail__tip')).toBeNull()
  })
})

describe('逐轮', () => {
  it('显示逐轮表、TTFT/耗时/TPS/错误状态', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '逐轮' }))
    expect(screen.getByText('逐轮用量')).toBeTruthy()
    expect(screen.getByText('900ms')).toBeTruthy()
    expect(screen.getByText('完成')).toBeTruthy()
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.getByText('unknown_error')).toBeTruthy()
    expect(screen.getByText('300.0 tok/s')).toBeTruthy()
  })

  it('无记录且流式中显示提示', () => {
    useStore.setState({ turnUsage: { sessionId: 's1', turns: [] }, turnUsageLoading: false, streaming: true })
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '逐轮' }))
    expect(screen.getByText(/结束后才会出现在这里/)).toBeTruthy()
  })
})

describe('轨迹', () => {
  it('有 model-io 时出现轨迹页，点行打开详情', () => {
    useStore.setState({ trajectory: TRAJECTORY as never })
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '轨迹' }))
    expect(screen.getByText(/1 次调用/)).toBeTruthy()
    const row = document.querySelector('.traj-row__head')
    expect(row).toBeTruthy()
    fireEvent.click(row as Element)
    expect(screen.getByPlaceholderText(/搜索当前调用的内容/)).toBeTruthy()
  })

  it('没有 model-io 时不显示轨迹页', () => {
    useStore.setState({ contextComposition: null, trajectory: null })
    renderDialog()
    expect(screen.queryByRole('tab', { name: '轨迹' })).toBeNull()
  })
})

describe('关闭', () => {
  it('Esc 触发 onClose', () => {
    const onClose = renderDialog()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})