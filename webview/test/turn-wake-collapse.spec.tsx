/**
 * 缺陷JB 回归：通知唤醒补充回复不把原回合结论折入执行过程
 *
 * 真实会话形态（2026-12-21）：
 *   17:47 原回合最终回复 finish=stop（2420 字符主结论）
 *   18:07 子代理完成通知 metadata.inputPresentation=task_notification（属旧 turn）
 *   18:07 wake 轮补充回复（新 turnId，parent=通知 id，finish=stop，短补充）
 *
 * 期望：仍一个视觉轮组/一个执行过程栏；折叠时按 wake 分界保留每个回合的有效
 * 结论（原序），各段思考/工具/通知合并收进过程栏；展开恢复原始时序。
 * task_notification_steer 不分界；缺标记只在可靠 turn/parent 证据下兼容；
 * 证据不足保持既有同轮语义；内联 NotificationPart 与历史独立通知等价。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { MessageBubble } from '@/components/MessageBubble'
import type { ZCodeMessage, MessagePart, ToolPart, NotificationPart } from '@/types/messages'

const CREATED = 1787283860314
const LONG_CONCLUSION = '原回合正式结论：' + '长'.repeat(2410)
const SHORT_SUPPLEMENT = '唤醒补充：后台验收完成，无新增改动。'

function toolPart(callID: string, tool = 'Read'): ToolPart {
  return {
    type: 'tool',
    callID,
    tool,
    state: {
      status: 'completed',
      title: `工具卡片${callID}`,
      input: { filePath: `f-${callID}.ts` },
      output: `工具输出内容${callID}`,
    },
  }
}

function assistantMsg(
  id: string,
  parts: MessagePart[],
  extraInfo: Partial<ZCodeMessage['info']> = {},
  created = CREATED,
): ZCodeMessage {
  return {
    info: {
      id,
      sessionID: 's1',
      role: 'assistant',
      time: { created, completed: created + 60_000 },
      ...extraInfo,
    },
    parts,
  }
}

function notificationMsg(
  id: string,
  inputPresentation: string | undefined,
  title: string,
  extraInfo: Partial<ZCodeMessage['info']> = {},
  taskId = 'agent_1',
): ZCodeMessage {
  return {
    info: {
      id,
      sessionID: 's1',
      role: 'user',
      synthetic: true,
      source: 'background_task',
      semantics: { origin: 'agent_runtime', kind: 'background_notification' },
      time: { created: CREATED + 100 },
      ...(inputPresentation ? { metadata: { inputPresentation } } : {}),
      ...extraInfo,
    },
    parts: [
      {
        type: 'text',
        text:
          `<task-notification><task-id>${taskId}</task-id><status>completed</status>`
          + `<summary>Agent general-purpose task &quot;${title}&quot; completed.</summary>`
          + `<result>制作完成</result></task-notification>`,
      },
    ],
  }
}

function notificationPart(message: ZCodeMessage): NotificationPart {
  return { type: 'notification', message }
}

const processBar = () => document.querySelector('.msg__process-bar') as HTMLElement | null
const toolCards = () => document.querySelectorAll('.msg--assistant .tool-card')
const notifCards = () => document.querySelectorAll('.msg--assistant .notif-card')
const wakeTriggers = () => document.querySelectorAll('.msg__wake-trigger')
const contentText = () => document.querySelector('.msg__content')?.textContent ?? ''

function expectTextOrder(parts: string[]): void {
  const text = contentText()
  let last = -1
  for (const part of parts) {
    const idx = text.indexOf(part)
    expect(idx, `missing/out-of-order text: ${part}`).toBeGreaterThan(last)
    last = idx
  }
}

describe('缺陷JB：wake 分界折叠保留各回合结论', () => {
  const memStore = new Map<string, string>()
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = () => {}
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
        setItem: (k: string, v: string) => void memStore.set(k, String(v)),
        removeItem: (k: string) => void memStore.delete(k),
        clear: () => void memStore.clear(),
      },
    })
    memStore.clear()
  })
  afterEach(cleanup)

  it('实际 wake 形态：长主结论 + 短补充折叠态都在（原序），过程合并到一个栏', () => {
    const n = notificationMsg('n_wake_a', 'task_notification', '唤醒摘要甲')
    const a1 = assistantMsg(
      'm_old_a',
      [
        { type: 'reasoning', text: '先梳理任务' },
        toolPart('t1'),
        toolPart('t2', 'Bash'),
        { type: 'text', text: LONG_CONCLUSION },
      ],
      { anchor: { turnId: 'turn_old_a' } },
    )
    const a2 = assistantMsg(
      'm_wake_a',
      [{ type: 'text', text: SHORT_SUPPLEMENT }],
      { anchor: { turnId: 'turn_wake_a' }, parentMessageId: n.info.id },
      CREATED + 1200_000,
    )
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    expect(document.querySelectorAll('.msg--assistant')).toHaveLength(1)
    expect(document.querySelectorAll('.msg__process-bar')).toHaveLength(1)
    const bar = processBar()!
    expect(bar.textContent).toContain('思考 1 次')
    expect(bar.textContent).toContain('2 个工具')
    // 折叠态：两段有效结论都在（原序），过程/通知不进 DOM；wake 结论前有来源分隔线
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('子代理 · 唤醒摘要甲')
    expect(contentText().indexOf('执行过程')).toBeLessThan(contentText().indexOf(LONG_CONCLUSION))
    expectTextOrder([LONG_CONCLUSION, '子代理 · 唤醒摘要甲', SHORT_SUPPLEMENT])

    // 展开恢复原始时序：过程 → 主结论 → 通知卡 → 短补充（分隔线只在折叠态出现）
    fireEvent.click(bar)
    expect(toolCards()).toHaveLength(2)
    expect(notifCards()).toHaveLength(1)
    expect(wakeTriggers()).toHaveLength(0)
    expectTextOrder([LONG_CONCLUSION, '唤醒摘要甲', SHORT_SUPPLEMENT])

    // 再收起回到两结论原序
    fireEvent.click(processBar()!)
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(1)
    expectTextOrder([LONG_CONCLUSION, '子代理 · 唤醒摘要甲', SHORT_SUPPLEMENT])
  })

  it('连续多 wake：每段结论按原序保留，过程计数跨段聚合', () => {
    const n1 = notificationMsg('n_wake_b1', 'task_notification', '通知乙一')
    const a1 = assistantMsg('m_b1', [toolPart('b1'), { type: 'text', text: '结论一' }], {
      anchor: { turnId: 'turn_b1' },
    })
    const a2 = assistantMsg(
      'm_b2',
      [toolPart('b2'), { type: 'text', text: '补充二' }],
      { anchor: { turnId: 'turn_b2' }, parentMessageId: n1.info.id },
    )
    const n2 = notificationMsg('n_wake_b2', 'task_notification', '通知乙二')
    const a3 = assistantMsg(
      'm_b3',
      [{ type: 'text', text: '补充三' }],
      { anchor: { turnId: 'turn_b3' }, parentMessageId: n2.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[n1, a2, n2, a3]} />)

    expect(document.querySelectorAll('.msg__process-bar')).toHaveLength(1)
    expect(processBar()!.textContent).toContain('2 个工具')
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(2)
    expectTextOrder(['结论一', '子代理 · 通知乙一', '补充二', '子代理 · 通知乙二', '补充三'])

    fireEvent.click(processBar()!)
    expect(toolCards()).toHaveLength(2)
    expect(notifCards()).toHaveLength(2)
    expect(wakeTriggers()).toHaveLength(0)
    expectTextOrder(['结论一', '通知乙一', '补充二', '通知乙二', '补充三'])
  })

  it('wake 续条执行大量工具也可折起：结论保留，工具计入同一过程栏', () => {
    const n = notificationMsg('n_wake_c', 'task_notification', '通知丙')
    const a1 = assistantMsg(
      'm_c1',
      [toolPart('c0'), { type: 'text', text: '原始交付结论' }],
      { anchor: { turnId: 'turn_c1' } },
    )
    const a2 = assistantMsg(
      'm_c2',
      [
        { type: 'reasoning', text: '复验唤醒后的改动' },
        toolPart('c1'),
        toolPart('c2', 'Bash'),
        toolPart('c3', 'Grep'),
        { type: 'text', text: '唤醒复验结论' },
      ],
      { anchor: { turnId: 'turn_c2' }, parentMessageId: n.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    const bar = processBar()!
    expect(bar.textContent).toContain('思考 1 次')
    expect(bar.textContent).toContain('4 个工具')
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('子代理 · 通知丙')
    expectTextOrder(['原始交付结论', '子代理 · 通知丙', '唤醒复验结论'])

    fireEvent.click(bar)
    expect(toolCards()).toHaveLength(4)
    expect(notifCards()).toHaveLength(1)
    expect(wakeTriggers()).toHaveLength(0)
    expectTextOrder(['原始交付结论', '通知丙', '唤醒复验结论'])
  })

  it('wake 段尾部过程 >2 仍按普通规则整折（进度说明不冒充结论）', () => {
    const n = notificationMsg('n_wake_c2', 'task_notification', '通知丙二')
    const a1 = assistantMsg('m_c21', [{ type: 'text', text: '原回合有效结论' }], {
      anchor: { turnId: 'turn_c21' },
    })
    const a2 = assistantMsg(
      'm_c22',
      [
        { type: 'text', text: '唤醒后的进度说明' },
        toolPart('d1'),
        toolPart('d2', 'Bash'),
        toolPart('d3', 'Grep'),
      ],
      { anchor: { turnId: 'turn_c22' }, parentMessageId: n.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    expect(processBar()!.textContent).toContain('3 个工具')
    expect(contentText()).toContain('原回合有效结论')
    expect(contentText()).not.toContain('唤醒后的进度说明')
    // 该唤醒段无可见结论（整段折入过程栏），不单独出孤立来源分隔线
    expect(wakeTriggers()).toHaveLength(0)
    expect(toolCards()).toHaveLength(0)
    fireEvent.click(processBar()!)
    expect(contentText()).toContain('唤醒后的进度说明')
    expect(toolCards()).toHaveLength(3)
    expect(wakeTriggers()).toHaveLength(0)
  })

  it('整个 wake 组无可见结论时默认展开，仍可手动整体折叠', () => {
    const n = notificationMsg('n_wake_no_conclusion', 'task_notification', '通知新')
    const a1 = assistantMsg('m_no_conclusion_1', [
      { type: 'text', text: '首段进度说明' },
      toolPart('nc1'),
      toolPart('nc2', 'Bash'),
      toolPart('nc3', 'Grep'),
    ], { anchor: { turnId: 'turn_nc1' } })
    const a2 = assistantMsg('m_no_conclusion_2', [toolPart('nc4')], {
      anchor: { turnId: 'turn_nc2' }, parentMessageId: n.info.id,
    })
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    const bar = processBar()!
    expect(bar.querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(bar.textContent).toContain('4 个工具')
    expect(contentText()).toContain('首段进度说明')
    expect(toolCards()).toHaveLength(4)
    expect(notifCards()).toHaveLength(1)
    fireEvent.click(bar)
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(contentText()).not.toContain('首段进度说明')
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(0)
    fireEvent.click(bar)
    expect(contentText()).toContain('首段进度说明')
    expect(toolCards()).toHaveLength(4)
    expect(notifCards()).toHaveLength(1)
  })

  it('task_notification_steer 不分界：保持同轮只留最后结论语义', () => {
    const n = notificationMsg('n_steer_d', 'task_notification_steer', '引导通知丁')
    const a1 = assistantMsg(
      'm_d1',
      [toolPart('d1'), { type: 'text', text: '旧回合主结论' }],
      { anchor: { turnId: 'turn_d' } },
    )
    const a2 = assistantMsg(
      'm_d2',
      [toolPart('d2'), { type: 'text', text: '同轮最终结论' }],
      { anchor: { turnId: 'turn_d' } },
    )
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    expect(processBar()!.textContent).toContain('2 个工具')
    expect(contentText()).toContain('同轮最终结论')
    expect(contentText()).not.toContain('旧回合主结论')
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    expect(wakeTriggers()).toHaveLength(0)

    fireEvent.click(processBar()!)
    expect(toolCards()).toHaveLength(2)
    expect(notifCards()).toHaveLength(1)
    expectTextOrder(['旧回合主结论', '引导通知丁', '同轮最终结论'])
  })

  it('内联 NotificationPart 与历史独立通知等价', () => {
    // 历史独立通知表示
    const nHist = notificationMsg('n_eq_hist', 'task_notification', '等价通知')
    const a1 = assistantMsg(
      'm_eq_hist_old',
      [toolPart('eq1'), { type: 'text', text: LONG_CONCLUSION }],
      { anchor: { turnId: 'turn_eq_old' } },
    )
    const a2 = assistantMsg(
      'm_eq_hist_wake',
      [{ type: 'text', text: SHORT_SUPPLEMENT }],
      { anchor: { turnId: 'turn_eq_wake' }, parentMessageId: nHist.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[nHist, a2]} />)
    expect(processBar()!.textContent).toContain('1 个工具')
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('子代理 · 等价通知')
    expectTextOrder([LONG_CONCLUSION, '子代理 · 等价通知', SHORT_SUPPLEMENT])
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    fireEvent.click(processBar()!)
    expect(toolCards()).toHaveLength(1)
    expect(notifCards()).toHaveLength(1)
    expect(wakeTriggers()).toHaveLength(0)
    expectTextOrder([LONG_CONCLUSION, '等价通知', SHORT_SUPPLEMENT])
    cleanup()

    // 内联 NotificationPart 表示（同一条 assistant parts 内）
    const nInline = notificationMsg('n_eq_inline', 'task_notification', '等价通知')
    const inlineMsg = assistantMsg(
      'm_eq_inline',
      [
        toolPart('eq1'),
        { type: 'text', text: LONG_CONCLUSION },
        notificationPart(nInline),
        { type: 'text', text: SHORT_SUPPLEMENT },
      ],
      { anchor: { turnId: 'turn_eq_old' } },
    )
    render(<MessageBubble message={inlineMsg} />)
    expect(processBar()!.textContent).toContain('1 个工具')
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('子代理 · 等价通知')
    expectTextOrder([LONG_CONCLUSION, '子代理 · 等价通知', SHORT_SUPPLEMENT])
    expect(toolCards()).toHaveLength(0)
    expect(notifCards()).toHaveLength(0)
    fireEvent.click(processBar()!)
    expect(toolCards()).toHaveLength(1)
    expect(notifCards()).toHaveLength(1)
    expect(wakeTriggers()).toHaveLength(0)
    expectTextOrder([LONG_CONCLUSION, '等价通知', SHORT_SUPPLEMENT])
  })

  it('触发来源分隔线按通知类型显示后台命令/后台任务文案', () => {
    // 后台命令：task-id exec_ 前缀
    const nBash = notificationMsg('n_wake_bash', 'task_notification', '巡检脚本', {}, 'exec_1')
    const a1 = assistantMsg('m_bash_old', [toolPart('bs1'), { type: 'text', text: '原结论' }], {
      anchor: { turnId: 'turn_bash_old' },
    })
    const a2 = assistantMsg(
      'm_bash_wake',
      [{ type: 'text', text: '脚本巡检完成，无异常。' }],
      { anchor: { turnId: 'turn_bash_wake' }, parentMessageId: nBash.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[nBash, a2]} />)
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('后台命令 · 巡检脚本')
    expectTextOrder(['原结论', '后台命令 · 巡检脚本', '脚本巡检完成，无异常。'])
    cleanup()

    // 中性后台任务：task-id 非 agent_/exec_ 前缀，summary 非 Agent 开头
    const nBg = notificationMsg('n_wake_bg', 'task_notification', '缓存清理', {}, 'task_1')
    nBg.parts = [{
      type: 'text',
      text: '<task-notification><task-id>task_1</task-id><status>completed</status>'
        + '<summary>Background task &quot;缓存清理&quot; completed.</summary>'
        + '<result>ok</result></task-notification>',
    }]
    const b1 = assistantMsg('m_bg_old', [toolPart('bg1'), { type: 'text', text: '原结论二' }], {
      anchor: { turnId: 'turn_bg_old' },
    })
    const b2 = assistantMsg(
      'm_bg_wake',
      [{ type: 'text', text: '缓存清理说明。' }],
      { anchor: { turnId: 'turn_bg_wake' }, parentMessageId: nBg.info.id },
    )
    render(<MessageBubble message={b1} absorbed={[nBg, b2]} />)
    expect(wakeTriggers()).toHaveLength(1)
    expect(wakeTriggers()[0].textContent).toContain('后台任务 · 缓存清理')
  })

  it('旧标记缺失但 parent=通知 id / 独立 turnId 可兼容 wake 分界', () => {
    // parent 证据
    const nParent = notificationMsg('n_fb_parent', undefined, '旧协议通知甲')
    const a1 = assistantMsg(
      'm_fb1_old',
      [toolPart('fb1'), { type: 'text', text: LONG_CONCLUSION }],
      { anchor: { turnId: 'turn_fb1_old' } },
    )
    const a2 = assistantMsg(
      'm_fb1_wake',
      [{ type: 'text', text: SHORT_SUPPLEMENT }],
      { parentMessageId: nParent.info.id },
    )
    render(<MessageBubble message={a1} absorbed={[nParent, a2]} />)
    expect(processBar()!.textContent).toContain('1 个工具')
    expectTextOrder([LONG_CONCLUSION, SHORT_SUPPLEMENT])
    cleanup()

    // 独立 turnId 证据
    const nTurn = notificationMsg('n_fb_turn', undefined, '旧协议通知乙')
    const b1 = assistantMsg(
      'm_fb2_old',
      [toolPart('fb2'), { type: 'text', text: LONG_CONCLUSION }],
      { anchor: { turnId: 'turn_fb2_old' } },
    )
    const b2 = assistantMsg(
      'm_fb2_wake',
      [{ type: 'text', text: SHORT_SUPPLEMENT }],
      { anchor: { turnId: 'turn_fb2_wake' } },
    )
    render(<MessageBubble message={b1} absorbed={[nTurn, b2]} />)
    expectTextOrder([LONG_CONCLUSION, SHORT_SUPPLEMENT])
  })

  it('证据不足保持既有语义：不猜 wake，旧结论照旧随过程收起', () => {
    const n = notificationMsg('n_unknown', undefined, '未知通知')
    const a1 = assistantMsg(
      'm_unknown_old',
      [toolPart('u1'), { type: 'text', text: LONG_CONCLUSION }],
      { anchor: { turnId: 'turn_same' } },
    )
    const a2 = assistantMsg(
      'm_unknown_next',
      [{ type: 'text', text: SHORT_SUPPLEMENT }],
      { anchor: { turnId: 'turn_same' } },
    )
    render(<MessageBubble message={a1} absorbed={[n, a2]} />)

    expect(processBar()!.textContent).toContain('1 个工具')
    expect(contentText()).toContain(SHORT_SUPPLEMENT)
    expect(contentText()).not.toContain(LONG_CONCLUSION)
    expect(toolCards()).toHaveLength(0)
    fireEvent.click(processBar()!)
    expect(contentText()).toContain(LONG_CONCLUSION)
    expect(contentText()).toContain('未知通知')
  })

  it('内联未知通知不因外部前驱 assistant turn 不同误判 wake', () => {
    const n = notificationMsg('n_inline_unknown', undefined, '内联未知通知')
    const a1 = assistantMsg(
      'm_inline_prev',
      [toolPart('iu1'), { type: 'text', text: LONG_CONCLUSION }],
      { anchor: { turnId: 'turn_prev' } },
    )
    // 当前消息 turn 不同，但内联通知自身无 marker/parent 证据：不得借外部 a1 判 wake
    const a2 = assistantMsg(
      'm_inline_cur',
      [notificationPart(n), { type: 'text', text: SHORT_SUPPLEMENT }],
      { anchor: { turnId: 'turn_cur' } },
    )
    render(<MessageBubble message={a1} absorbed={[a2]} />)

    expect(contentText()).toContain(SHORT_SUPPLEMENT)
    expect(contentText()).not.toContain(LONG_CONCLUSION)
    fireEvent.click(processBar()!)
    expect(contentText()).toContain(LONG_CONCLUSION)
    expectTextOrder([LONG_CONCLUSION, '内联未知通知', SHORT_SUPPLEMENT])
  })

  it('内联缺标记但当前壳 parent=通知 id：可靠公共证据仍识别 wake', () => {
    const n = notificationMsg('n_inline_parent', undefined, '内联旧协议通知')
    const inlineMsg = assistantMsg(
      'm_inline_wake',
      [
        { type: 'text', text: LONG_CONCLUSION },
        notificationPart(n),
        { type: 'text', text: SHORT_SUPPLEMENT },
      ],
      { parentMessageId: n.info.id },
    )
    render(<MessageBubble message={inlineMsg} />)

    expectTextOrder([LONG_CONCLUSION, SHORT_SUPPLEMENT])
    fireEvent.click(processBar()!)
    expectTextOrder([LONG_CONCLUSION, '内联旧协议通知', SHORT_SUPPLEMENT])
  })
})