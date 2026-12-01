/**
 * 助手消息 footer token 标注（每轮输入/输出）。
 * 只验展示口径：info.tokens 存在时出现 "{{input}} in · {{output}} out"，
 * title 带完整输入/输出/缓存/思考明细；无 tokens 的旧消息不显示。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { MessageBubble } from '@/components/MessageBubble'
import type { ZCodeMessage } from '@/types/messages'

const withTokens: ZCodeMessage = {
  info: {
    id: 'm1',
    sessionID: 's1',
    role: 'assistant',
    time: { created: 1, completed: 2 },
    tokens: { total: 1334, input: 1200, output: 134, reasoning: 12, cache: { read: 800, write: 0 } },
  },
  parts: [{ type: 'text', text: 'ok' }],
}

const withoutTokens: ZCodeMessage = {
  info: { id: 'm2', sessionID: 's1', role: 'assistant', time: { created: 1, completed: 2 } },
  parts: [{ type: 'text', text: 'ok' }],
}

afterEach(cleanup)

describe('助手消息 footer token', () => {
  it('有 tokens 时显示紧凑输入/输出，title 带完整明细', () => {
    render(<MessageBubble message={withTokens} />)
    const el = screen.getByText('1.2k in · 134 out')
    expect(el).toBeTruthy()
    expect(el.getAttribute('title')).toContain('1,200')
    expect(el.getAttribute('title')).toContain('134')
    expect(el.getAttribute('title')).toContain('800')
    expect(el.getAttribute('title')).toContain('12')
  })

  it('无 tokens 时不渲染（老消息/历史窗口外）', () => {
    render(<MessageBubble message={withoutTokens} />)
    expect(screen.queryByText(/in · .* out/)).toBeNull()
  })
})