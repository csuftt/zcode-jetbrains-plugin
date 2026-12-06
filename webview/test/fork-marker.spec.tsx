/**
 * 分叉标记与分叉入口测试（2026-09-05，B2 回退体系一期；同日迭代：入口移至 assistant
 * 回复 footer「已工作」行 + ConfirmDialog 二次确认）
 *
 * 协议事实（diag-fork2.py 实测）：session/fork 的新会话里，服务端插一条 assistant
 * 空消息，唯一 part 是 timeline（timelineType=session_fork，带 parentSessionId/
 * targetMessageId）；另有 synthetic fork_notice 用户消息（uiVisibility=hidden）由
 * isHiddenSyntheticMessage 既有过滤隐藏，不进消息流。
 *
 * 入口定案（用户反馈）：fork 锚点是已完成的回复（保留到该回复含），入口在 assistant
 * 消息 footer 行；user 消息无分叉按钮；点击走 ConfirmDialog 二次确认防误点。
 *
 * 覆盖：
 * 1. session_fork timeline part → 专卡渲染（git-branch 图标 + 「已从父会话分叉」）
 * 2. synthetic fork_notice 用户消息判隐藏（isHiddenSyntheticMessage）
 * 3. assistant 完成回复：footer 有分叉按钮 → 点击弹确认 → 确认后 forkBusy 置位
 * 4. 流式中/乐观 assistant 消息：无分叉按钮
 * 5. user 消息：无分叉按钮（入口不在用户消息上）
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: vi.fn(),
}))

import '@/i18n/config'
import { sendToJava } from '@/ipc/bridge'
import { MessageBubble } from '@/components/MessageBubble'
import { isHiddenSyntheticMessage } from '@/utils/parseNotification'
import { getPersisted } from '@/utils/persist'
import { useStore, handleResponse, peekSessionTitle } from '@/store/useStore'
import type { ZCodeMessage } from '@/types/messages'

// Map 桩（非空实现）：分叉自动命名走 persist 通道，断言要能读回写入的标题
const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
    clear: () => storage.clear(), get length() { return storage.size }, key: () => null,
  },
  configurable: true,
  writable: true,
})

const SID = 'sess_fork_ui'
const PARENT = 'sess_parent_12345678'

// diag-fork2.py ① 抓包同构：fork 新会话快照里的分叉标记消息
const forkSeparator: ZCodeMessage = {
  info: {
    role: 'assistant', time: { created: 10, completed: 10 }, id: 'msg_fork_marker', sessionID: SID,
    semantics: { origin: 'system', kind: 'timeline_event' } as never,
  },
  parts: [{
    type: 'timeline', timelineType: 'session_fork', display: 'separator', status: 'completed',
    parentSessionId: PARENT, targetMessageId: 'msg_target_b', restoredFileCount: 0,
    id: 'part_fork_timeline', messageID: 'msg_fork_marker',
  } as never],
}
const forkNotice: ZCodeMessage = {
  info: {
    role: 'user', time: { created: 11 }, id: 'msg_fork_notice', sessionID: SID,
    synthetic: true, source: 'fork', visibility: 'model-only',
  },
  parts: [{ type: 'text', text: 'This session was forked from a previous session message.' }],
}
const danglingUser: ZCodeMessage = {
  info: { role: 'user', time: { created: 9 }, id: 'msg_target_b', sessionID: SID },
  parts: [{ type: 'text', text: '只回复 B' }],
}
// 已完成的 assistant 回复（分叉锚点）
const completedReply: ZCodeMessage = {
  info: {
    role: 'assistant', time: { created: 20, completed: 21 }, id: 'msg_reply_b', sessionID: SID,
    tokens: { input: 100, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
  },
  parts: [{ type: 'text', text: 'B' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  storage.clear()
  useStore.getState().init()
  // 守卫用例留下的拦截态一并复位：streamingMessageId/editReplay 非空会让后续
  // forkFromMessage 被消息级守卫拦下（不发请求）
  useStore.setState({
    currentSessionId: SID, streaming: false, streamingMessageId: null, forkBusy: false, editReplay: null,
  })
})
afterEach(cleanup)

describe('分叉标记渲染', () => {
  it('session_fork timeline part 渲染专卡（不走中性兜底）', () => {
    const r = render(<MessageBubble message={forkSeparator} />)
    expect(r.container.querySelector('.codicon-git-branch')).not.toBeNull()
    expect(r.container.textContent).toContain('已从父会话分叉')
    expect(r.container.textContent).not.toContain('时间线事件')
  })

  it('synthetic fork_notice 消息判隐藏（isHiddenSyntheticMessage，store 管线应用）', () => {
    expect(isHiddenSyntheticMessage(forkNotice.info)).toBe(true)
    // 对照：真实用户消息不被隐藏
    expect(isHiddenSyntheticMessage(danglingUser.info)).toBe(false)
  })
})

describe('分叉入口（assistant 回复 footer）', () => {
  it('完成的回复 footer 有分叉按钮；点击弹分叉菜单，选当前目录分叉后弹确认，确认后 forkBusy 置位', () => {
    const r = render(<MessageBubble message={completedReply} />)
    const forkBtn = r.container.querySelector('.msg__footer-fork') as HTMLButtonElement
    expect(forkBtn).not.toBeNull()
    expect(useStore.getState().forkBusy).toBe(false)
    // 0.4.6 分叉菜单（对齐桌面端）：点按钮先弹菜单（非 git 仓库门控默认 supported=true 缓存
    // 未就绪时只有 here 项——worktreeStandby 缺省 null，toWorktree 项隐藏）
    fireEvent.click(forkBtn)
    const menuItems = Array.from(document.body.querySelectorAll('.fork-menu__item')) as HTMLButtonElement[]
    expect(menuItems.length).toBeGreaterThanOrEqual(1)
    expect(r.container.querySelector('.modal-overlay')).toBeNull()
    expect(useStore.getState().forkBusy).toBe(false)
    // 选「在当前目录分叉」→ 二次确认弹窗
    const hereItem = menuItems.find((b) => b.textContent?.includes('在当前目录分叉')) as HTMLButtonElement
    expect(hereItem).toBeDefined()
    fireEvent.click(hereItem)
    expect(r.container.querySelector('.modal-overlay')).not.toBeNull()
    expect(useStore.getState().forkBusy).toBe(false)
    // 确认 → forkFromMessage('here') → forkBusy 置位（sendToJava 已 mock）
    const confirmBtn = Array.from(r.container.querySelectorAll('.modal-actions .modal-btn'))
      .find((b) => b.textContent === '分叉') as HTMLButtonElement
    expect(confirmBtn).toBeDefined()
    fireEvent.click(confirmBtn)
    expect(useStore.getState().forkBusy).toBe(true)
    const sent = (sendToJava as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as {
      worktreeIntent?: string
    }
    expect(sent?.worktreeIntent).toBe('here')
  })

  it('分叉菜单：worktree 门控开启时含「新 worktree 中分叉」项，选择后 intent=new', () => {
    useStore.setState({
      worktreeStandby: { supported: true, gitOk: true },
      worktreeMetaBySession: {
        [SID]: {
          sourceWorkspace: 'G:/repo', cwd: 'C:/wt', worktreeRoot: 'C:/wt',
          bucket: 'ab12', startRef: 'HEAD', startSha: 'abc', origin: 'plugin',
        },
      },
    })
    const r = render(<MessageBubble message={completedReply} />)
    fireEvent.click(r.container.querySelector('.msg__footer-fork') as HTMLButtonElement)
    const items = Array.from(document.body.querySelectorAll('.fork-menu__item')) as HTMLButtonElement[]
    // worktree 会话：第一项文案切「在当前 worktree 中分叉」，第二项=新 worktree
    expect(items.some((b) => b.textContent?.includes('在当前 worktree 中分叉'))).toBe(true)
    const newItem = items.find((b) => b.textContent?.includes('在新 worktree 中分叉')) as HTMLButtonElement
    expect(newItem).toBeDefined()
    fireEvent.click(newItem)
    // 确认框文案切 worktree 专属
    expect(r.container.textContent).toContain('托管 worktree')
    const confirmBtn = Array.from(r.container.querySelectorAll('.modal-actions .modal-btn'))
      .find((b) => b.textContent === '分叉') as HTMLButtonElement
    fireEvent.click(confirmBtn)
    const sent = (sendToJava as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as {
      worktreeIntent?: string
    }
    expect(sent?.worktreeIntent).toBe('new')
  })

  it('backdrop 点击关闭分叉菜单', () => {
    const r = render(<MessageBubble message={completedReply} />)
    fireEvent.click(r.container.querySelector('.msg__footer-fork') as HTMLButtonElement)
    expect(document.body.querySelector('.fork-menu')).not.toBeNull()
    fireEvent.click(document.body.querySelector('.fork-menu-backdrop') as HTMLElement)
    expect(document.body.querySelector('.fork-menu')).toBeNull()
  })

  it('流式中的回复无分叉按钮', () => {
    const r = render(<MessageBubble message={completedReply} streaming />)
    expect(r.container.querySelector('.msg__footer-fork')).toBeNull()
  })

  it('乐观 assistant 消息（stream_local_/local_ 前缀）无分叉按钮', () => {
    const local: ZCodeMessage = {
      info: { role: 'assistant', time: { created: 30, completed: 31 }, id: 'stream_local_1', sessionID: SID },
      parts: [{ type: 'text', text: '乐观' }],
    }
    const r = render(<MessageBubble message={local} />)
    expect(r.container.querySelector('.msg__footer-fork')).toBeNull()
  })

  it('user 消息无分叉按钮（入口不在用户消息上）', () => {
    const r = render(<MessageBubble message={danglingUser} editable />)
    expect(r.container.querySelector('.codicon-git-branch')).toBeNull()
  })

  it('forkSupported=false（老 CLI 无 v4 面）隐藏分叉入口', () => {
    useStore.setState({ forkSupported: false })
    const r = render(<MessageBubble message={completedReply} />)
    expect(r.container.querySelector('.msg__footer-fork')).toBeNull()
  })
})

describe('守卫消息级（diag-fork29 定案：回合中历史轮可分叉）', () => {
  it('会话 streaming 中，历史完成回复的分叉仍放行（store 消息级守卫）', () => {
    useStore.setState({ streaming: true, streamingMessageId: 'msg_reply_other' })
    useStore.getState().forkFromMessage(SID, 'msg_reply_b')
    expect(useStore.getState().forkBusy).toBe(true)
  })

  it('目标消息本身在流式 → 拒绝并提示（双保险兜底）', () => {
    useStore.setState({ streaming: true, streamingMessageId: 'msg_reply_b' })
    useStore.getState().forkFromMessage(SID, 'msg_reply_b')
    expect(useStore.getState().forkBusy).toBe(false)
    expect(useStore.getState().lastError).toContain('无法分叉')
  })

  it('编辑重放期 → 拒绝（rewind 截断历史中，分叉目标可能被截）', () => {
    useStore.setState({ streaming: false, editReplay: { targetMsgId: 'msg_x', text: 'x', rewound: true } })
    useStore.getState().forkFromMessage(SID, 'msg_reply_b')
    expect(useStore.getState().forkBusy).toBe(false)
  })
})

describe('历史列表 fork 会话徽标', () => {
  it('sessionKind=fork 的列表条目渲染分支图标徽标', async () => {
    const { SessionItem } = await import('@/components/SessionItem')
    const s = {
      sessionId: 'sess_fork_1', title: 'Fork of 调研', status: 'idle', mode: 'build',
      workspacePath: 'G:\mock', createdAt: 1, updatedAt: 2, sessionKind: 'fork',
    }
    const r = render(<SessionItem session={s as never} active={false} onSelect={() => {}} />)
    const badge = r.container.querySelector('.session-item__fork-badge')
    expect(badge).not.toBeNull()
    expect(badge!.classList.contains('codicon-git-branch')).toBe(true)
  })

  it('goalTarget 会话渲染 target 图标徽标（可与 fork 并存）', async () => {
    const { SessionItem } = await import('@/components/SessionItem')
    const base = {
      sessionId: 'sess_goal_1', title: '目标会话', status: 'idle', mode: 'build',
      workspacePath: 'G:\mock', createdAt: 1, updatedAt: 2,
    }
    const g = render(<SessionItem session={{ ...base, goalTarget: true } as never} active={false} onSelect={() => {}} />)
    const gb = g.container.querySelector('.session-item__fork-badge.codicon-target')
    expect(gb).not.toBeNull()
    const fg = render(<SessionItem session={{ ...base, sessionKind: 'fork', goalTarget: true } as never} active={false} onSelect={() => {}} />)
    expect(fg.container.querySelector('.codicon-git-branch')).not.toBeNull()
    expect(fg.container.querySelector('.codicon-target')).not.toBeNull()
  })

  it('普通会话（无 sessionKind）不渲染徽标', async () => {
    const { SessionItem } = await import('@/components/SessionItem')
    const s = {
      sessionId: 'sess_normal', title: '普通会话', status: 'idle', mode: 'build',
      workspacePath: 'G:\mock', createdAt: 1, updatedAt: 2,
    }
    const r = render(<SessionItem session={s as never} active={false} onSelect={() => {}} />)
    expect(r.container.querySelector('.session-item__fork-badge')).toBeNull()
  })
})

describe('分叉落位归属目录（2026-11-14 真机反馈；缺陷IP）', () => {
  /** 收集 sendToJava 收到的指定 op 请求 */
  function requestsOf(op: string) {
    return (sendToJava as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((r) => r.op === op)
  }
  const gotoRequests = () => requestsOf('gotoSession')
  const forkRequests = () => requestsOf('forkSession')
  const sessionInfo = (sessionId: string, title: string, workspacePath: string) => ({
    sessionId, title, workspacePath, status: 'idle', mode: 'build', createdAt: 1, updatedAt: 2,
  })

  it('worktree 分叉落位源工作区：gotoSession 带 meta.sourceWorkspace 而非 worktree cwd', () => {
    // worktree 路径不在目录 chips 列表：落它=「匿名目录」scope（历史页单条、色块无主）
    useStore.setState({
      projectPath: 'G:/AI-Agent/suiteng-ai-agent',
      activeWorkspacePath: 'G:/AI-Agent/suiteng-ai-agent',
      currentSessionId: 'sess_wt_parent',
      sessions: [],
      forkBusy: true,
    })
    handleResponse({
      op: 'sessionForked',
      forkedSessionId: 'sess_fork_new_wt',
      workspace: 'C:/Users/Administrator/.zcode/worktrees/df9a/suiteng-ai-agent',
      worktree: {
        sourceWorkspace: 'G:/AI-Agent/suiteng-ai-agent',
        cwd: 'C:/Users/Administrator/.zcode/worktrees/df9a/suiteng-ai-agent',
        worktreeRoot: 'C:/Users/Administrator/.zcode/worktrees/df9a/suiteng-ai-agent',
        bucket: 'df9a', startRef: 'master', startSha: '26199ca', origin: 'plugin',
      },
    } as never, useStore.setState, useStore.getState)
    const goto = gotoRequests()
    expect(goto.length).toBeGreaterThan(0)
    expect(goto.at(-1)?.sessionId).toBe('sess_fork_new_wt')
    expect(goto.at(-1)?.workspacePath).toBe('G:/AI-Agent/suiteng-ai-agent')
    // meta 乐观登记（新标签 ⎇ chip 立即可用）
    expect(useStore.getState().worktreeMetaBySession['sess_fork_new_wt']?.bucket).toBe('df9a')
    expect(useStore.getState().forkBusy).toBe(false)
  })

  it('当前目录分叉：落位取父会话所在目录，不随标签 chips 切到的目录', () => {
    // 缺陷IP 真机：chips 切到别的目录后分叉，新标签按那个目录首拉列表，里面没有
    // fork 会话 → 空会话标签；fork 会话其实建在父会话目录下（服务端继承 directory）
    useStore.setState({
      projectPath: 'G:/mock',
      activeWorkspacePath: 'E:/chips-switched',
      currentSessionId: 'sess_plain',
      currentWorkspacePath: 'G:/repo/idea-plugin',
      sessions: [sessionInfo('sess_other', '别的目录的会话', 'E:/chips-switched')] as never,
      forkBusy: true,
    })
    handleResponse({
      op: 'sessionForked', forkedSessionId: 'sess_fork_plain', parentSessionId: 'sess_plain',
    } as never, useStore.setState, useStore.getState)
    const goto = gotoRequests()
    expect(goto.length).toBeGreaterThan(0)
    expect(goto.at(-1)?.sessionId).toBe('sess_fork_plain')
    expect(goto.at(-1)?.workspacePath).toBe('G:/repo/idea-plugin')
  })

  it('父会话目录未知（currentWorkspacePath 空）：回落发起标签落位目录', () => {
    useStore.setState({
      projectPath: 'G:/mock',
      activeWorkspacePath: 'E:/work/other',
      currentSessionId: 'sess_plain',
      currentWorkspacePath: '',
      sessions: [],
      forkBusy: true,
    })
    handleResponse({ op: 'sessionForked', forkedSessionId: 'sess_fork_plain' } as never,
      useStore.setState, useStore.getState)
    const goto = gotoRequests()
    expect(goto.length).toBeGreaterThan(0)
    expect(goto.at(-1)?.workspacePath).toBe('E:/work/other')
  })

  it('分叉请求的父目录兜底取父会话所在目录（新 worktree 分叉定位父执行根）', () => {
    useStore.setState({
      projectPath: 'G:/mock',
      activeWorkspacePath: 'E:/chips-switched',
      currentSessionId: 'sess_plain',
      currentWorkspacePath: 'G:/repo/idea-plugin',
    })
    useStore.getState().forkFromMessage('sess_plain', 'msg_reply_b', 'new')
    const req = forkRequests().at(-1)
    expect(req?.worktreeIntent).toBe('new')
    expect(req?.workspacePath).toBe('G:/repo/idea-plugin')
  })

  it('chips 切到别的目录后父会话不在列表：命名用跨目录标题缓存兜底，不退化成「Fork」', () => {
    // 父会话先在本目录列表出现过（喂入跨目录标题缓存），随后 chips 切走、列表被替换
    handleResponse({
      op: 'listSessions',
      sessions: [sessionInfo('sess_parent_cached', '关于60#是否需询问用户', 'G:/repo/idea-plugin')],
    } as never, useStore.setState, useStore.getState)
    expect(peekSessionTitle('sess_parent_cached')).toBe('关于60#是否需询问用户')
    useStore.setState({
      activeWorkspacePath: 'E:/chips-switched',
      currentSessionId: 'sess_parent_cached',
      currentWorkspacePath: 'G:/repo/idea-plugin',
      sessions: [],
      forkBusy: true,
    })
    handleResponse({
      op: 'sessionForked', forkedSessionId: 'sess_fork_named', parentSessionId: 'sess_parent_cached',
    } as never, useStore.setState, useStore.getState)
    expect(getPersisted('zcode.sessionTitle.sess_fork_named')).toBe('Fork of 关于60#是否需询问用户')
  })

  it('父会话在列表时命名取列表标题（列表优先于缓存）', () => {
    useStore.setState({
      activeWorkspacePath: 'G:/repo/idea-plugin',
      currentSessionId: 'sess_parent_listed',
      currentWorkspacePath: 'G:/repo/idea-plugin',
      sessions: [sessionInfo('sess_parent_listed', '列表里的标题', 'G:/repo/idea-plugin')] as never,
      forkBusy: true,
    })
    handleResponse({
      op: 'sessionForked', forkedSessionId: 'sess_fork_listed', parentSessionId: 'sess_parent_listed',
    } as never, useStore.setState, useStore.getState)
    expect(getPersisted('zcode.sessionTitle.sess_fork_listed')).toBe('Fork of 列表里的标题')
  })
})
