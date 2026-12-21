/**
 * 历史会话列表：绑定外部浏览器调试的会话显示徽标（后端 browserExtensionClaimedSessions 数据源）。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'

const sent: { op: string; [k: string]: unknown }[] = []
vi.mock('@/ipc/bridge', () => ({
  sendToJava: (req: { op: string }) => {
    sent.push(req)
  },
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { HistoryView } from '@/components/HistoryView'
import { useStore, handleResponse } from '@/store/useStore'
import type { SessionInfo } from '@/types/messages'

function session(id: string, title: string): SessionInfo {
  return {
    sessionId: id,
    title,
    status: 'idle',
    mode: 'yolo',
    workspacePath: 'G:/mock',
    createdAt: 1,
    updatedAt: 1,
  }
}

describe('历史列表浏览器调试徽标', () => {
  beforeEach(() => {
    sent.length = 0
    useStore.setState({ browserClaimedSessionIds: [] })
  })
  afterEach(cleanup)

  it('请求并归约 claimed sessions，仅命中会话显示浏览器调试徽标', async () => {
    useStore.setState({ browserClaimedSessionIds: ['sess_bound'] })
    render(
      <HistoryView
        sessions={[session('sess_bound', '绑定浏览器的会话'), session('sess_plain', '普通会话')]}
        archivedSessions={[]}
        archivedLoading={false}
        currentSessionId={null}
        onLocate={vi.fn().mockResolvedValue(false)}
        onLoadOpenTabs={vi.fn().mockResolvedValue([])}
        onOpenNewTab={vi.fn()}
        onSelect={vi.fn()}
        onBack={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onDeleteArchived={vi.fn()}
        onTogglePin={vi.fn()}
        pinnedSessionIds={[]}
        unreadSessionIds={[]}
        onRefresh={vi.fn()}
        onLoadArchived={vi.fn()}
      />,
    )
    expect(sent.some((m) => m.op === 'browserExtensionClaimedSessions')).toBe(true)
    await waitFor(() => expect(screen.getByText('浏览器调试')).toBeTruthy())
    const boundItem = screen.getByText('绑定浏览器的会话').closest('li')!
    const plainItem = screen.getByText('普通会话').closest('li')!
    expect(boundItem.querySelector('.session-item__browser-badge')).toBeTruthy()
    expect(plainItem.querySelector('.session-item__browser-badge')).toBeNull()

    handleResponse(
      { op: 'browserExtensionClaimedSessions', sessionIds: ['sess_bound', 'sess_new'] } as never,
      useStore.setState as never,
      useStore.getState,
    )
    expect(useStore.getState().browserClaimedSessionIds).toEqual(['sess_bound', 'sess_new'])
  })
})
