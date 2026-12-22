/**
 * 完成轮折叠回归测试（MessageBubble AssistantBubble + TurnProcessBar，2026-08-29）
 *
 * 行为（对齐官方客户端）：
 *   - 非流式的完整轮默认折叠：只渲染最终结论（最后一个 text part），执行过程不进 DOM
 *   - 折叠栏在结论上方（用户消息之后）：「执行过程 · 思考 N 次 · N 个工具 · 耗时」概览条，
 *     点击展开/收起；展开后折叠栏仍在顶部，随时可收起
 *   - 「自动折叠执行过程」设置（默认开，utils/turnCollapseConfig）：关 → 轮次默认
 *     完整展开，仍可点折叠栏手动收起；手动点击意图优先于设置
 *   - searchActive（搜索面板打开）→ 强制展开，保 TreeWalker 扫到/定位到过程文本
 *   - 不折叠情形：流式中 / 无 text 结论（纯工具轮）
 *   - 结论之后挂的收尾动作（总结后再调的工具/思考，含被停止回合的尾部 tool）：
 *     不阻断折叠——折的是结论之前的过程，尾部单元保留在结论之后渲染，折叠栏计数只含结论前过程
 *   - step-start/step-finish 边界标记不构成过程内容
 *
 * 工具卡过程存在性以 .tool-card DOM 计数判定（ToolCallCard 渲染的是
 * 工具名+摘要，不透出 state.title 原文，文本断言会误伤）。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  // setPersisted → scheduleKvFlush 首行调 isInJcef()，缺导出会 TypeError
  isInJcef: () => false,
  onMessage: () => () => {},
}))

import '@/i18n/config'
import { MessageBubble } from '@/components/MessageBubble'
import { readTurnCollapseConfig } from '@/utils/turnCollapseConfig'
import type { ZCodeMessage, MessagePart, ToolPart } from '@/types/messages'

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

function assistantMsg(parts: MessagePart[], completed = true): ZCodeMessage {
  const created = 1787283860314
  return {
    info: {
      id: 'm_a1',
      sessionID: 's1',
      role: 'assistant',
      // 流式中的真实消息无 completed（turn 未结束）
      time: completed ? { created, completed: created + 633_000 } : { created },
    },
    parts,
  }
}

const CONCLUSION = '最终结论：任务已完成'
const MID_TEXT = '中间过程解说文本'

function processBar(): HTMLElement {
  return document.querySelector('.msg__process-bar') as HTMLElement
}

describe('完成轮折叠', () => {
  /** 此环境 jsdom 的 window.localStorage 是无方法的空壳对象，装内存实现供 persist 通道用 */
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

  /** 当前渲染树里的工具卡数量（0 = 过程未进 DOM）*/
  function toolCardCount(): number {
    return document.querySelectorAll('.msg--assistant .tool-card').length
  }

  it('完成轮默认折叠：折叠栏在结论上方，概览含工具数与耗时', () => {
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }])} />)
    const bar = processBar()
    expect(bar).toBeTruthy()
    // 折叠态 chevron-right
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    // 概览：1 个工具 + 10 分 33 秒（completed - created）
    expect(bar.textContent).toContain('1 个工具')
    expect(bar.textContent).toContain('10')
    // 折叠栏在结论文本之前（用户消息后 → 结论前，官方位置）
    expect(document.querySelector('.msg__content')!.textContent!.indexOf('执行过程'))
      .toBeLessThan(document.querySelector('.msg__content')!.textContent!.indexOf(CONCLUSION))
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    expect(toolCardCount()).toBe(0)
  })

  it('点击折叠栏展开过程，再点收起；展开后折叠栏仍在顶部', () => {
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }])} />)
    fireEvent.click(processBar())
    expect(toolCardCount()).toBeGreaterThan(0)
    // 展开态 chevron-down + 折叠栏仍存在（顶部收起入口）
    expect(processBar().querySelector('.codicon-chevron-down')).toBeTruthy()
    fireEvent.click(processBar())
    expect(toolCardCount()).toBe(0)
    // 结论始终在 DOM
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
  })

  it('概览计数：思考与工具分别统计', () => {
    render(<MessageBubble message={assistantMsg([
      { type: 'reasoning', text: '想一想' },
      toolPart('t1'),
      toolPart('t2', 'Bash'),
      { type: 'text', text: CONCLUSION },
    ])} />)
    const bar = processBar()
    expect(bar.textContent).toContain('思考 1 次')
    expect(bar.textContent).toContain('2 个工具')
  })

  it('设置关闭自动折叠：轮次默认完整展开，点折叠栏仍可手动收起', () => {
    memStore.set('zcode.turnCollapse.config', JSON.stringify({ autoCollapse: false }))
    // 组件读同一 persist 通道（内存 localStorage），直写即可（readTurnCollapseConfig 无缓存）
    expect(readTurnCollapseConfig().autoCollapse).toBe(false)
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }])} />)
    expect(toolCardCount()).toBeGreaterThan(0)
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    // 折叠栏仍在：手动收起入口
    expect(processBar().querySelector('.codicon-chevron-down')).toBeTruthy()
    fireEvent.click(processBar())
    expect(toolCardCount()).toBe(0)
    fireEvent.click(processBar())
    expect(toolCardCount()).toBeGreaterThan(0)
  })

  it('手动点击意图优先于设置：关自动折叠后先收起再展开，来回切换一致', () => {
    memStore.set('zcode.turnCollapse.config', JSON.stringify({ autoCollapse: false }))
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }])} />)
    fireEvent.click(processBar())
    expect(toolCardCount()).toBe(0)
    // 结论始终在 DOM
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
  })

  it('searchActive 强制展开：过程进 DOM，保搜索 TreeWalker 可扫', () => {
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }])} searchActive />)
    expect(toolCardCount()).toBeGreaterThan(0)
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
  })

  it('流式消息不折叠：无折叠栏、全渲染（显示工作中）', () => {
    render(<MessageBubble message={assistantMsg([toolPart('t1'), { type: 'text', text: CONCLUSION }], false)} streaming />)
    expect(processBar()).toBeNull()
    expect(toolCardCount()).toBeGreaterThan(0)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/工作中/)).toBeTruthy()
  })

  it('纯工具无结论（text 缺失）：最新轮默认展开，可手动折叠/展开', () => {
    render(<MessageBubble message={assistantMsg([toolPart('t1')])} />)
    const bar = processBar()
    expect(bar).toBeTruthy()
    expect(bar.querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(bar.textContent).toContain('1 个工具')
    expect(toolCardCount()).toBe(1)
    fireEvent.click(bar)
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(toolCardCount()).toBe(0)
    fireEvent.click(bar)
    expect(toolCardCount()).toBe(1)
  })

  it('纯思考无正文的旧轮段（autoExpandNoConclusion=false）：默认折叠进执行过程栏', () => {
    render(
      <MessageBubble
        message={assistantMsg([{ type: 'reasoning', text: '只有思考过程，没有正文' }])}
        autoExpandNoConclusion={false}
      />,
    )
    const bar = processBar()
    expect(bar).toBeTruthy()
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(bar.textContent).toContain('思考 1 次')
    expect(screen.queryByText('只有思考过程，没有正文')).toBeNull()
    fireEvent.click(bar)
    expect(screen.getByText('只有思考过程，没有正文')).toBeTruthy()
  })

  it('结论后挂收尾动作（总结后再调工具）：折前面的过程，尾部工具保留在结论后', () => {
    render(<MessageBubble message={assistantMsg([
      toolPart('t1'),
      { type: 'text', text: CONCLUSION },
      toolPart('t2', 'mcp__node_repl__js'),
    ])} />)
    // 折叠栏出现（此前的「无干净结论不折叠」规则已放宽）
    expect(processBar()).toBeTruthy()
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    // 过程折进折叠栏（t1 不在 DOM），尾部收尾工具保留可见（t2 在结论后）
    expect(toolCardCount()).toBe(1)
    // 概览只统计结论之前的过程（1 个工具，不含尾部收尾）
    expect(processBar().textContent).toContain('1 个工具')
    // 尾部工具卡在结论之后（content 的最后一个可见子块）
    // 注：划词引用（conversation selections）给每个 part 单元包了一层
    // display:contents 标记 div（零布局影响），扁平化后按可见子块断言
    const flattenVisible = (parent: Element): Element[] =>
      [...parent.children].flatMap((el) => (el.style.display === 'contents' ? flattenVisible(el) : [el]))
    const contentChildren = flattenVisible(document.querySelector('.msg__content')!).filter(
      (el) => el.classList.contains('tool-card') || el.textContent!.includes(CONCLUSION),
    )
    expect(contentChildren.length).toBe(2)
    expect(contentChildren[0].textContent).toContain(CONCLUSION)
    expect(contentChildren[1].classList.contains('tool-card')).toBe(true)
  })

  it('被停止的回合同样折叠：折过程、半截结论当结论展示，尾部未完工具保留', () => {
    render(<MessageBubble message={assistantMsg([
      { type: 'reasoning', text: '想一想' },
      { type: 'text', text: MID_TEXT },
      toolPart('t1'),
    ])} />)
    expect(processBar()).toBeTruthy()
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(1)
  })

  it('step 边界标记不构成过程内容：标记夹结论 = 无过程可折叠', () => {
    render(<MessageBubble message={assistantMsg([
      { type: 'step-start' },
      { type: 'text', text: CONCLUSION },
      { type: 'step-finish', reason: 'stop', cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0 } },
    ])} />)
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    expect(processBar()).toBeNull()
  })

  it('多段过程折叠后只留最后结论：中间 text 不进 DOM，展开后全部可见', () => {
    render(<MessageBubble message={assistantMsg([
      { type: 'step-start' },
      toolPart('t1'),
      { type: 'text', text: MID_TEXT },
      { type: 'step-finish', reason: 'tool-calls', cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0 } },
      toolPart('t2', 'Bash'),
      { type: 'text', text: CONCLUSION },
    ])} />)
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    expect(screen.queryByText(MID_TEXT)).toBeNull()
    expect(toolCardCount()).toBe(0)
    fireEvent.click(processBar())
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(2)
  })

  // ==== 无结论态：默认保留进展，手动折叠仍收起全部过程 ====
  // 引导或中断会使当前助手段封口，真结论可能在后续消息中，也可能尚未生成。

  it('结论位之后过程成片（3 个工具 > 容忍数）：历史无结论段默认展开，可手动整折', () => {
    render(<MessageBubble message={assistantMsg([
      { type: 'reasoning', text: '想一想' },
      { type: 'text', text: MID_TEXT },
      toolPart('t1'),
      toolPart('t2', 'Bash'),
      toolPart('t3', 'Grep'),
    ])} />)
    const bar = processBar()
    expect(bar).toBeTruthy()
    expect(bar.querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(3)
    // 概览统计全部过程（含 text 之后的工具与思考）
    expect(bar.textContent).toContain('思考 1 次')
    expect(bar.textContent).toContain('3 个工具')
    // 手动整折仍可隐藏进度说明和全部工具，再次展开还原
    fireEvent.click(bar)
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(screen.queryByText(MID_TEXT)).toBeNull()
    expect(toolCardCount()).toBe(0)
    fireEvent.click(bar)
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(3)
  })

  it('较早轮次无结论段 autoExpandNoConclusion=false：默认折叠，仍可手动展开/收起', () => {
    render(
      <MessageBubble
        message={assistantMsg([
          { type: 'text', text: MID_TEXT },
          toolPart('t1'),
          toolPart('t2', 'Bash'),
          toolPart('t3', 'Grep'),
        ])}
        autoExpandNoConclusion={false}
      />,
    )
    const bar = processBar()
    expect(bar.querySelector('.codicon-chevron-right')).toBeTruthy()
    expect(screen.queryByText(MID_TEXT)).toBeNull()
    expect(toolCardCount()).toBe(0)
    fireEvent.click(bar)
    expect(bar.querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(3)
    fireEvent.click(bar)
    expect(screen.queryByText(MID_TEXT)).toBeNull()
  })

  it('引导或中断使流式助手段封口时，进度正文和工具保持可见', () => {
    const parts: MessagePart[] = [
      { type: 'text', text: MID_TEXT },
      toolPart('t1'),
      toolPart('t2', 'Bash'),
      toolPart('t3', 'Grep'),
    ]
    const { rerender } = render(<MessageBubble message={assistantMsg(parts, false)} streaming />)
    expect(processBar()).toBeNull()
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(3)

    rerender(<MessageBubble message={assistantMsg(parts)} />)
    expect(processBar().querySelector('.codicon-chevron-down')).toBeTruthy()
    expect(screen.getByText(MID_TEXT)).toBeTruthy()
    expect(toolCardCount()).toBe(3)
  })

  it('结论后挂 2 个收尾工具在容忍数内：保持正常折叠（结论外露 + 尾部保留）', () => {
    render(<MessageBubble message={assistantMsg([
      toolPart('t1'),
      { type: 'text', text: CONCLUSION },
      toolPart('t2', 'Bash'),
      toolPart('t3', 'Grep'),
    ])} />)
    expect(processBar()).toBeTruthy()
    expect(screen.getByText(CONCLUSION)).toBeTruthy()
    expect(toolCardCount()).toBe(2)
    // 概览只统计结论之前（1 个工具），尾部不计
    expect(processBar().textContent).toContain('1 个工具')
  })
})
