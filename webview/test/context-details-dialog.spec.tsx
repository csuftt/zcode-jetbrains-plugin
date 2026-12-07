/**
 * 上下文明细弹窗测试：概览/压缩记录/逐轮三个 tab、空态、Esc 关闭。
 *
 * 数据全部注入 store（不依赖 Kotlin）：构成估算、会话累计、压缩 part 聚合、逐轮表。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: vi.fn(),
  isInJcef: () => false,
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ContextDetailsDialog } from '@/components/ContextDetailsDialog'
import type { TurnUsageData, ZCodeMessage } from '@/types/messages'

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
    streaming: false,
    currentModel: { providerId: 'p', modelId: 'GLM-5' } as never,
  })
})

afterEach(() => {
  cleanup()
  useStore.setState({ messages: [], turnUsage: null, sessionUsage: null, sessionDebug: null, contextUsage: null, contextBreakdown: null })
})

const renderDialog = () => {
  const onClose = vi.fn()
  render(<ContextDetailsDialog sessionId="s1" onClose={onClose} />)
  return onClose
}

describe('概览', () => {
  it('显示用量、构成、缓存、Token 拆分与会话累计', () => {
    renderDialog()
    expect(screen.getByRole('heading', { name: '上下文明细' })).toBeTruthy()
    expect(screen.getByText(/25\.0%/)).toBeTruthy()
    expect(screen.getByText('构成明细')).toBeTruthy()
    expect(screen.getByText('本会话平均')).toBeTruthy()
    expect(screen.getByText('85.7%')).toBeTruthy()
    expect(screen.getByText('Token 拆分')).toBeTruthy()
    expect(screen.getByText('会话累计')).toBeTruthy()
    expect(screen.getByText('总 Token')).toBeTruthy()
  })

  it('点击构成行展开说明与建议', () => {
    renderDialog()
    const rows = document.querySelectorAll('.ctx-detail__cat-row')
    expect(rows.length).toBeGreaterThan(0)
    fireEvent.click(rows[0])
    expect(document.querySelector('.ctx-detail__cat-info')?.textContent).toContain('对话正文')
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

describe('逐轮', () => {
  it('显示逐轮表、TTFT/耗时/TPS/错误状态', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '逐轮' }))
    expect(screen.getByText('逐轮用量')).toBeTruthy()
    expect(screen.getByText('900ms')).toBeTruthy()
    expect(screen.getByText('完成')).toBeTruthy()
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.getByText('unknown_error')).toBeTruthy()
    expect(screen.getByText('300.0 tok/s')).toBeTruthy() // 3000 / 10s
  })

  it('无记录且流式中显示提示', () => {
    useStore.setState({ turnUsage: { sessionId: 's1', turns: [] }, turnUsageLoading: false, streaming: true })
    renderDialog()
    fireEvent.click(screen.getByRole('tab', { name: '逐轮' }))
    expect(screen.getByText(/结束后才会出现在这里/)).toBeTruthy()
  })
})

describe('关闭', () => {
  it('Esc 触发 onClose', () => {
    const onClose = renderDialog()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})