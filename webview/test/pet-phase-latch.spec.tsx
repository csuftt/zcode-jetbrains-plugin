/**
 * 回合终态播放期间会话状态又变了：庆祝 / 失败姿态照常播完，播完立刻跟上当时的会话状态。
 *
 * 触发场景：排队消息在回合结束时自动发出，下一回合在终态锁存的 2.6 秒内就开始。原先相位副作用
 * 那一次被锁存挡掉，定时器到点又无条件清成空闲，之后 streaming 整轮不再变化、没人再推 typing，
 * 宠物空闲一分钟后就打盹；锁存期间切会话也同理带着旧姿态不动。
 * 引擎 mock 掉，只盯推给引擎的相位序列。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { createRef } from 'react'

const engine = vi.hoisted(() => ({
  notify: vi.fn(),
  boot: vi.fn(),
  sync: vi.fn(),
  dispose: vi.fn(),
}))
vi.mock('@/pet/mascot/engine', () => ({
  setupMascotEngine: vi.fn(),
  mascotBoot: engine.boot,
  mascotSync: engine.sync,
  mascotDispose: engine.dispose,
  mascotNotify: (...args: unknown[]) => engine.notify(...args),
}))
vi.mock('@/pet/mascot/petClient', () => ({
  createMascotPetClient: () => ({
    get: () => ({
      probed: true,
      config: { placement: 'composer', scalePercent: 100, radius: 220, lookEnabled: true, hoverEnabled: true, freePositions: {} },
      packages: [],
    }),
    enabledKeys: () => [],
    loadAsset: (_k: string, _s: string, cb: (r: { ok: boolean; error?: string }) => void) => cb({ ok: false, error: 'missing_pack' }),
    setConfig: (_p: unknown, cb: () => void) => cb(),
    subscribe: () => () => {},
    probe: () => {},
    dispose: () => {},
    refresh: async () => {},
  }),
}))
vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => '',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: () => {},
}))

import '@/i18n/config'
import { PetStage, petPhaseOf } from '@/pet/PetStage'
import { useStore } from '@/store/useStore'

const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
    key: (i: number) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size },
    clear: () => storage.clear(),
  },
})

/** 挂载那次不带相位，滤掉 */
const calls = () => engine.notify.mock.calls.filter((c) => c[1] !== undefined) as Array<[unknown, string, { sid?: string } | undefined]>
const phases = () => calls().map((c) => c[1])

function mount() {
  const cardRef = createRef<HTMLDivElement>()
  return render(
    <>
      <div className="chat-input-box" ref={cardRef} />
      <PetStage cardRef={cardRef} />
    </>,
  )
}

/** 回合成功结束：同一拍 streaming 落下、终态落地 */
function endTurn(turnId: string) {
  act(() => {
    useStore.setState({ streaming: false, lastTurnOutcome: { sessionId: 's1', turnId, kind: 'success', at: 1 } })
  })
}

beforeEach(() => {
  storage.clear()
  engine.notify.mockClear()
  vi.useFakeTimers()
  useStore.setState({ currentSessionId: 's1', streaming: false, compacting: false, lastTurnOutcome: null })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('回合终态播放期间会话状态又变了', () => {
  it('下一回合在庆祝期间开跑：庆祝照常播完，播完推 typing 而不是清成空闲', () => {
    mount()
    act(() => { useStore.setState({ streaming: true }) })
    expect(phases().at(-1)).toBe('typing')

    endTurn('t1')
    expect(phases().at(-1)).toBe('success')

    // 0.5 秒后排队消息的下一回合开跑（锁存期内）
    act(() => { vi.advanceTimersByTime(500) })
    act(() => { useStore.setState({ streaming: true }) })
    expect(phases().at(-1)).toBe('success')

    // 庆祝时长走完：streaming 仍是 true，宠物该去敲码
    act(() => { vi.advanceTimersByTime(3000) })
    expect(phases().at(-1)).toBe('typing')
  })

  it('没有新回合：庆祝播完回到空闲，且只推一次', () => {
    mount()
    act(() => { useStore.setState({ streaming: true }) })
    endTurn('t1')
    expect(phases().at(-1)).toBe('success')

    act(() => { vi.advanceTimersByTime(2500) })
    expect(phases().at(-1)).toBe('success')
    act(() => { vi.advanceTimersByTime(1000) })
    // 挂载先推一次空闲；庆祝播完只补一次空闲
    expect(phases()).toEqual(['', 'typing', '', 'success', ''])
  })

  it('庆祝期间切到别的会话：播完推的是新会话此刻的状态，不带旧姿态卡住', () => {
    mount()
    act(() => { useStore.setState({ streaming: true }) })
    endTurn('t1')

    // 锁存期内切会话：那边正在生成
    act(() => { vi.advanceTimersByTime(800) })
    act(() => { useStore.setState({ currentSessionId: 's2', streaming: true, lastTurnOutcome: null }) })
    expect(phases().at(-1)).toBe('success')

    act(() => { vi.advanceTimersByTime(3000) })
    expect(calls().at(-1)?.[1]).toBe('typing')
    expect(calls().at(-1)?.[2]?.sid).toBe('s2')
  })

  it('失败姿态同理：3 秒播完跟上当前状态', () => {
    mount()
    act(() => { useStore.setState({ streaming: true }) })
    act(() => {
      useStore.setState({ streaming: false, lastTurnOutcome: { sessionId: 's1', turnId: 't1', kind: 'failed', at: 1 } })
    })
    expect(phases().at(-1)).toBe('error')

    act(() => { vi.advanceTimersByTime(1000) })
    act(() => { useStore.setState({ streaming: true }) })
    act(() => { vi.advanceTimersByTime(2500) })
    expect(phases().at(-1)).toBe('typing')
  })

  it('舞台卸载后不再补推（锁存期内的延后定时器一并清掉）', () => {
    const utils = mount()
    act(() => { useStore.setState({ streaming: true }) })
    endTurn('t1')
    act(() => { useStore.setState({ streaming: true }) })
    const before = engine.notify.mock.calls.length

    utils.unmount()
    act(() => { vi.advanceTimersByTime(6000) })
    expect(engine.notify.mock.calls.length).toBe(before)
  })
})

describe('会话状态 → 相位', () => {
  const base = useStore.getState()
  const of = (patch: Partial<typeof base>) => petPhaseOf({ ...base, ...patch })

  it('优先级：等确认 > 压缩 > 生成 > 后台任务 > 空闲', () => {
    const running = { endedAt: null as string | null }
    expect(of({})).toBe('')
    expect(of({ backgroundTasks: { a: running } as never })).toBe('building')
    expect(of({ streaming: true, backgroundTasks: { a: running } as never })).toBe('typing')
    expect(of({ streaming: true, compacting: true })).toBe('compacting')
    expect(of({ streaming: true, compacting: true, askUser: {} as never })).toBe('thinking')
  })

  it('任一等待确认的形态都算思考；后台任务都结束了不算建设', () => {
    for (const key of ['askUser', 'exitPlanApproval', 'permissionRequest', 'askUserPendingActive'] as const) {
      expect(of({ [key]: key === 'askUserPendingActive' ? true : ({} as never) })).toBe('thinking')
    }
    expect(of({ backgroundTasks: { a: { endedAt: '2026-12-07T00:00:00Z' }, b: { endedAt: 1 } } as never })).toBe('')
  })
})
