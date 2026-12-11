/**
 * 延迟切换合成卡生命周期复现测试（2026-09-14 用户实测现象排查）：
 * 「对话过程中切换模型，对话完成后，主界面的切换文案会被实时流刷掉，
 *   排队消息也会顶掉切换文案，回合结束后会正常渲染出来」
 *
 * 完整时序复现（真实事件顺序）：
 *   1. 回合 N 流式中用户切模型 → modelSetPending（挂起）
 *   2. turn.completed → streaming=false → flushQueue 自动发出排队消息
 *      （sendMessage 乐观插入用户消息 → waitForModelSwitchSettled 等 modelSet）
 *   3. modelSet（延迟补发落定）→ 合成卡插入【观察点1】
 *   4. 500ms 后 send 发出 → turn.started → 新回合 streaming=true
 *   5. 过期快照重拉响应到达（streaming 中）→ 被守卫丢弃，卡应保留【观察点2】
 *   6. 新回合结束 → 重拉快照（marker 已随 send 落库）→ 真身接管、合成卡摘除【观察点3】
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const storage = new Map<string, string>()
const lsMock = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => { storage.clear() },
}
vi.stubGlobal('localStorage', lsMock)
vi.stubGlobal('window', { localStorage: lsMock, dispatchEvent: () => {}, __ZCODE_KVSTORE__: null })

let streamEventHandler: ((sid: string, event: unknown) => void) | null = null
let messageHandler: ((msg: unknown) => void) | null = null
const sentRequests: Array<Record<string, unknown>> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: (fn: (sid: string, event: unknown) => void) => { streamEventHandler = fn },
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import { useStore } from '@/store/useStore'
import type { ZCodeMessage } from '@/types/messages'

const SID = 'sess_card_1'
const GLM = { modelId: 'GLM-5.3', providerId: 'builtin:bigmodel-coding-plan' }
const FLASH = { modelId: 'GLM-5.3-Flash', providerId: 'builtin:bigmodel-coding-plan' }

function pushEvent(type: string, payload: Record<string, unknown> = {}, turnId = 'turn_n'): void {
  streamEventHandler!(SID, {
    type, seq: 100, sessionId: SID, turnId, timestamp: Date.now(), payload,
  })
}

function pushResponse(msg: Record<string, unknown>): void {
  messageHandler!(msg)
}

/** 轮 N 的 assistant 消息（带 turnId 锚，模拟已完成回合） */
function assistantMsg(id: string, turnId: string): ZCodeMessage {
  return {
    info: { role: 'assistant', id, sessionID: SID, time: { created: 1, completed: 2 }, anchor: { turnId } },
    parts: [{ type: 'text', text: `回复-${id}` }],
  }
}

function syntheticCards(): ZCodeMessage[] {
  return useStore.getState().messages.filter((m) => String(m.info.id ?? '').startsWith('synthetic-model-change-'))
}

beforeEach(() => {
  vi.useFakeTimers()
  storage.clear()
  sentRequests.length = 0
  useStore.getState().init()
  sentRequests.length = 0
  useStore.setState({
    connectionStatus: 'mock',
    currentSessionId: SID,
    currentWorkspacePath: 'G:\\mock',
    messages: [assistantMsg('a_turn_n', 'turn_n')],
    streaming: true,
    streamingMessageId: 'stream_x',
    waitingSince: null,
    compacting: false,
    // 排队消息一条（回合 N 中用户 Enter 入队）
    queuedMessages: [{ text: '排队的问题' } as never],
    subagentActivities: [],
    subagents: [],
    childSessionKeys: {},
    sessions: [{ sessionId: SID, title: 't', status: 'idle', mode: 'yolo', workspacePath: 'G:\\mock', workspaceKey: 'G:\\mock', createdAt: 1, updatedAt: 1 }],
    provisionalTitles: {},
    currentModel: { ...GLM },
    models: [
      { ...GLM, label: 'GLM-5.3' },
      { ...FLASH, label: 'GLM-5.3-Flash' },
    ],
    modelAppliedSessions: new Map(),
    modelAckSessions: new Set(),
    modelSwitchInFlightAt: null,
    modelPendingSwitch: null,
    modelSwitchPrevModel: null,
    syntheticModelChanges: {},
    lastNotice: null,
    lastError: null,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('延迟切换合成卡生命周期（排队消息场景）', () => {
  it('回合结束 flush → modelSet 插卡 → 新回合过期快照不顶卡 → 真身接管', async () => {
    // 1. 回合 N 中切模型 → setModel 请求发出
    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    expect(sentRequests.filter((r) => r.op === 'setModel').length).toBe(1)

    // 2. Java 挂起回执：回滚选中态 + 挂起标记
    pushResponse({ op: 'modelSetPending', sessionId: SID, ...FLASH })
    let st = useStore.getState()
    expect(st.modelPendingSwitch?.modelId).toBe(FLASH.modelId)
    expect(st.currentModel).toEqual(GLM) // 回滚显示
    expect(st.streaming).toBe(true) // 回合仍在跑

    // 3. 回合 N 结束：streaming=false → flushQueue 自动发出排队消息
    //    （sendMessage 乐观插入用户消息 + 乐观转圈 streaming=true，
    //     waitForModelSwitchSettled 等 modelSet 期间 UI 已呈流式态）
    pushEvent('turn.completed', {}, 'turn_n')
    st = useStore.getState()
    expect(st.queuedMessages).toEqual([]) // 已出队
    // 乐观用户消息已插入 + sendMessage 乐观转圈（补发 RPC 往返期间 streaming=true）
    expect(st.messages.some((m) => m.info.role === 'user' && String(m.info.id).startsWith('local_u_'))).toBe(true)
    expect(st.streaming).toBe(true)
    // send 还没发出（等 modelSet + 500ms）
    expect(sentRequests.filter((r) => r.op === 'send').length).toBe(0)

    // 4. modelSet（延迟补发落定）到达【观察点1】：streaming=true（sendMessage 乐观
    //    转圈）但本轮乐观 user 消息是消息流尾部——卡应插到它前面（与落库位置一致）
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    st = useStore.getState()
    const cards1 = syntheticCards()
    expect(cards1.length).toBe(1) // 卡必须插上（修复前：streaming 守卫整段跳过）
    expect(st.syntheticModelChanges[SID]?.length).toBe(1)
    expect(st.currentModel).toEqual(FLASH)
    // 卡紧贴在本轮乐观用户消息之前（=服务端 marker 落库位置：切换后第一条新消息之前）
    const lastIdx = st.messages.length - 1
    expect(String(st.messages[lastIdx].info.id).startsWith('local_u_')).toBe(true)
    expect(String(st.messages[lastIdx - 1].info.id).startsWith('synthetic-model-change-')).toBe(true)

    // 5. waitForModelSwitchSettled：modelSet 已清挂起 → 100ms tick + 500ms 缓冲后 send
    await vi.advanceTimersByTimeAsync(700)
    expect(sentRequests.filter((r) => r.op === 'send').length).toBe(1)

    // 6. 新回合 N+1 开始
    pushEvent('turn.started', { messageId: 'u_n1', input: '排队的问题' }, 'turn_n1')
    st = useStore.getState()
    expect(st.streaming).toBe(true)
    expect(syntheticCards().length).toBe(1) // 卡仍在

    // 7. N+1 流式期间过期快照到达（无 marker——marker 随 send 落库，但这条是
    //    turn.completed 触发的 300ms 延迟重拉，晚于新回合开跑）【观察点2】
    pushResponse({
      op: 'messages',
      sessionId: SID,
      workspacePath: 'G:\\mock',
      messages: [
        assistantMsg('a_turn_n', 'turn_n'),
        { info: { role: 'user', id: 'u_n1', sessionID: SID, time: { created: 10 } }, parts: [{ type: 'text', text: '排队的问题' }] },
      ],
    })
    st = useStore.getState()
    expect(st.streaming).toBe(true) // 快照被守卫丢弃
    expect(syntheticCards().length).toBe(1) // 卡应保留（被丢弃=不被整包替换）
    expect(st.messages.length).toBeGreaterThan(2) // 流式壳等本地状态未被动

    // 8. N+1 结束 → 300ms 后重拉
    pushEvent('turn.completed', {}, 'turn_n1')
    expect(useStore.getState().streaming).toBe(false)
    vi.advanceTimersByTime(300)
    expect(sentRequests.some((r) => r.op === 'messages')).toBe(true)

    // 9. 权威快照（marker 已落库）【观察点3】：真身接管，合成卡摘除
    pushResponse({
      op: 'messages',
      sessionId: SID,
      workspacePath: 'G:\\mock',
      messages: [
        assistantMsg('a_turn_n', 'turn_n'),
        { // 服务端真身 marker（切换在下一条 user 消息前）
          info: { role: 'assistant', id: 'mk_1', sessionID: SID, time: { created: 11 } },
          parts: [{ type: 'timeline', timelineType: 'model_change', fromModel: { modelId: GLM.modelId, providerID: GLM.providerId }, toModel: { modelId: FLASH.modelId, providerID: FLASH.providerId } }],
        },
        { info: { role: 'user', id: 'u_n1', sessionID: SID, time: { created: 12 } }, parts: [{ type: 'text', text: '排队的问题' }] },
        assistantMsg('a_turn_n1', 'turn_n1'),
      ],
    })
    st = useStore.getState()
    expect(syntheticCards().length).toBe(0) // 合成卡摘除
    expect(st.syntheticModelChanges[SID] ?? []).toEqual([])
    // 真身 marker 在（渲染显示面）
    const markerVisible = st.messages.some((m) =>
      (m.parts ?? []).some((p) => p.type === 'timeline' && p.timelineType === 'model_change'),
    )
    expect(markerVisible).toBe(true)
  })

  it('无排队消息：回合结束 modelSet 插卡 → 下一次 send 前后卡保持 → 真身接管', () => {
    // 初始无排队消息
    useStore.setState({ queuedMessages: [] })

    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSetPending', sessionId: SID, ...FLASH })

    // 回合结束（无排队消息 → 不 flush）
    pushEvent('turn.completed', {}, 'turn_n')
    expect(useStore.getState().streaming).toBe(false)
    expect(sentRequests.filter((r) => r.op === 'send').length).toBe(0)

    // modelSet 到达 → 插卡
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    expect(syntheticCards().length).toBe(1)

    // 回合结束触发的 300ms 重拉（快照无 marker——marker 未落库）→ 接管补挂
    vi.advanceTimersByTime(300)
    expect(sentRequests.some((r) => r.op === 'messages')).toBe(true)
    pushResponse({
      op: 'messages',
      sessionId: SID,
      workspacePath: 'G:\\mock',
      messages: [assistantMsg('a_turn_n', 'turn_n')], // 快照无 marker
    })
    expect(syntheticCards().length).toBe(1) // 接管补挂，卡保持

    // 用户手动发消息 → send 落库 marker → 本回合结束重拉后真身接管
    useStore.getState().sendMessage('下一个问题')
    pushEvent('turn.started', { messageId: 'u_n2', input: '下一个问题' }, 'turn_n2')
    expect(useStore.getState().streaming).toBe(true)
    expect(syntheticCards().length).toBe(1)

    pushEvent('turn.completed', {}, 'turn_n2')
    vi.advanceTimersByTime(300)
    pushResponse({
      op: 'messages',
      sessionId: SID,
      workspacePath: 'G:\\mock',
      messages: [
        assistantMsg('a_turn_n', 'turn_n'),
        { // N+2 的 send 落库的 marker
          info: { role: 'assistant', id: 'mk_2', sessionID: SID, time: { created: 20 } },
          parts: [{ type: 'timeline', timelineType: 'model_change', fromModel: { modelId: GLM.modelId, providerID: GLM.providerId }, toModel: { modelId: FLASH.modelId, providerID: FLASH.providerId } }],
        },
        { info: { role: 'user', id: 'u_n2', sessionID: SID, time: { created: 21 } }, parts: [{ type: 'text', text: '下一个问题' }] },
        assistantMsg('a_turn_n2', 'turn_n2'),
      ],
    })
    expect(syntheticCards().length).toBe(0)
    const markerVisible = useStore.getState().messages.some((m) =>
      (m.parts ?? []).some((p) => p.type === 'timeline' && p.timelineType === 'model_change'),
    )
    expect(markerVisible).toBe(true)
  })
})

/**
 * CLI 4.2.0 起主会话 setModel 不再落库 model_change marker（真身接管永不发生，
 * 2026-12-09 db.sqlite + zcode.cjs 4.2.0.11320 取证）：合成卡带锚点，回合结束
 * 整包重拉后按锚回插原位，不再「补挂回尾部」漂在对话末尾。
 */
describe('合成卡锚定回插（4.2.0 无真身场景）', () => {
  function idsOf(): string[] {
    return useStore.getState().messages.map((m) => String(m.info.id ?? ''))
  }

  function userMsg(id: string, text: string): ZCodeMessage {
    return { info: { role: 'user', id, sessionID: SID, time: { created: 10 } }, parts: [{ type: 'text', text }] }
  }

  /** 同轮 step 行（带 step-start + parentMessageId，重拉会被合并成一条，id 取首段）*/
  function stepMsg(id: string, parent: string): ZCodeMessage {
    return {
      info: { role: 'assistant', id, sessionID: SID, time: { created: 1, completed: 2 }, parentMessageId: parent },
      parts: [{ type: 'step-start' }],
    } as unknown as ZCodeMessage
  }

  it('无真身 marker：多轮重拉后卡始终按锚回插原位，不漂到对话末尾', () => {
    useStore.setState({ streaming: false, queuedMessages: [], messages: [assistantMsg('a1', 'turn_0')] })

    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    expect(syntheticCards().length).toBe(1)
    const part = syntheticCards()[0].parts.find((p) => p.type === 'timeline') as { anchorMessageId?: string }
    expect(part.anchorMessageId).toBe('a1')

    // 第一轮结束重拉：快照无 marker（4.2.0 现实）
    useStore.getState().sendMessage('q1')
    pushEvent('turn.started', { messageId: 'u1', input: 'q1' }, 'turn_1')
    pushEvent('turn.completed', {}, 'turn_1')
    vi.advanceTimersByTime(300)
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [assistantMsg('a1', 'turn_0'), userMsg('u1', 'q1'), assistantMsg('a2', 'turn_0')],
    })
    let ids = idsOf()
    expect(ids).toEqual(['a1', expect.stringMatching(/^synthetic-model-change-/), 'u1', 'a2'])

    // 第二轮结束后再重拉：卡仍在 a1 之后（原位），不漂到尾部
    useStore.getState().sendMessage('q2')
    pushEvent('turn.started', { messageId: 'u2', input: 'q2' }, 'turn_2')
    pushEvent('turn.completed', {}, 'turn_2')
    vi.advanceTimersByTime(300)
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        assistantMsg('a1', 'turn_0'), userMsg('u1', 'q1'), assistantMsg('a2', 'turn_0'),
        userMsg('u2', 'q2'), assistantMsg('a3', 'turn_0'),
      ],
    })
    ids = idsOf()
    expect(ids[0]).toBe('a1')
    expect(ids[1]).toMatch(/^synthetic-model-change-/)
    expect(ids[2]).toBe('u1')
    expect(ids[ids.length - 1]).toBe('a3')
    expect(useStore.getState().syntheticModelChanges[SID]?.length).toBe(1)
  })

  it('锚消息被快照裁掉（压缩/裁剪）：卡退回尾部兜底，不丢卡', () => {
    useStore.setState({ streaming: false, queuedMessages: [], messages: [assistantMsg('a1', 'turn_0')] })
    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    expect(syntheticCards().length).toBe(1)

    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [userMsg('u1', 'q1'), assistantMsg('a2', 'turn_0')], // a1 已不在快照里
    })
    const ids = idsOf()
    expect(ids[ids.length - 1]).toMatch(/^synthetic-model-change-/) // 退回尾部
    expect(useStore.getState().syntheticModelChanges[SID]?.length).toBe(1) // 未丢
  })

  it('连续切换折叠：换卡继承旧卡锚点', () => {
    useStore.setState({ streaming: false, queuedMessages: [], messages: [assistantMsg('a1', 'turn_0')] })
    const DEEPSEEK = { modelId: 'deepseek-v4', providerId: 'builtin:qianfan' }
    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    useStore.getState().setModel(DEEPSEEK.modelId, DEEPSEEK.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...DEEPSEEK })

    const cards = syntheticCards()
    expect(cards.length).toBe(1) // 折叠成一张
    const part = cards[0].parts.find((p) => p.type === 'timeline') as { anchorMessageId?: string; fromModel?: { modelId?: string } }
    expect(part.anchorMessageId).toBe('a1') // 继承旧卡锚点
    expect(part.fromModel?.modelId).toBe(GLM.modelId) // from 锚定链条起点
    expect(idsOf()).toEqual(['a1', expect.stringMatching(/^synthetic-model-change-/)])
  })

  it('空会话建卡（无锚）：重拉回插到消息流最前', () => {
    useStore.setState({ streaming: false, queuedMessages: [], messages: [] })
    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    expect(idsOf().length).toBe(1)

    useStore.getState().sendMessage('q1')
    pushEvent('turn.started', { messageId: 'u1', input: 'q1' }, 'turn_1')
    pushEvent('turn.completed', {}, 'turn_1')
    vi.advanceTimersByTime(300)
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [userMsg('u1', 'q1'), assistantMsg('a1', 'turn_0')],
    })
    const ids = idsOf()
    expect(ids[0]).toMatch(/^synthetic-model-change-/)
    expect(ids[1]).toBe('u1')
    expect(ids[2]).toBe('a1')
  })

  it('多 step 轮：锚回退到组键 run 首行，重拉合并后锚仍命中', () => {
    // 活跃消息里同轮两条 step 行（未合并的流式后形态）
    useStore.setState({
      streaming: false,
      queuedMessages: [],
      messages: [userMsg('u0', '第一问'), stepMsg('s1', 'u0'), stepMsg('s2', 'u0')],
    })
    useStore.getState().setModel(FLASH.modelId, FLASH.providerId)
    pushResponse({ op: 'modelSet', sessionId: SID, ...FLASH })
    const part = syntheticCards()[0].parts.find((p) => p.type === 'timeline') as { anchorMessageId?: string }
    expect(part.anchorMessageId).toBe('s1') // 回退到 run 首行（合并后 id=首段）

    // 重拉：同轮两行被合并为一条（id=首段 s1），锚仍命中，卡紧跟整轮回答行
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [userMsg('u0', '第一问'), stepMsg('s1', 'u0'), stepMsg('s2', 'u0'), userMsg('u1', 'q1'), assistantMsg('a1', 'turn_0')],
    })
    const ids = idsOf()
    expect(ids).toEqual(['u0', 's1', expect.stringMatching(/^synthetic-model-change-/), 'u1', 'a1'])
  })
})

/**
 * 冷恢复重建切换卡（缺陷IV，2026-12-11）：
 * CLI 4.2.0 主会话 setModel 不落 model_change marker，切换卡（合成卡）是内存态。
 * 服务端唯一痕迹是消息自身的模型选择（RPC 投影 info.model{providerId,modelId}）——
 * 重开会话时按消息轴模型变化点推导切换事实补卡。
 */
describe('冷恢复重建切换卡（4.2.0 无 marker 来源）', () => {
  const GLM_SEL = { providerId: 'builtin:bigmodel-coding-plan', modelId: 'GLM-5.3' }
  const QIANFAN = { providerId: 'b153372e-11b4-4822-87bb-173c820f0bb0', modelId: 'deepseek-v4.1-flash-1017' }
  const QIANWEN = { providerId: '0f3034ce-905e-44a6-869e', modelId: 'deepseek-v4.1-flash' }

  function msgWithModel(id: string, role: 'user' | 'assistant', sel: { providerId: string; modelId: string }): ZCodeMessage {
    return {
      info: { role, id, sessionID: SID, time: { created: 1 }, model: { ...sel } } as never,
      parts: [{ type: 'text', text: `${role}-${id}` }],
    }
  }

  function rebuiltCards(): ZCodeMessage[] {
    return useStore.getState().messages.filter((m) => String(m.info.id ?? '').startsWith('rebuilt-model-change-'))
  }

  function markerParts(): Array<{ from?: string; to?: string }> {
    return useStore.getState().messages.flatMap((m) =>
      (m.parts ?? [])
        .filter((p) => p.type === 'timeline' && p.timelineType === 'model_change')
        .map((p) => ({ from: (p as { fromModel?: { modelId?: string } }).fromModel?.modelId, to: (p as { toModel?: { modelId?: string } }).toModel?.modelId })),
    )
  }

  it('消息轴模型变化 → 重建切换卡，位置在变化消息之前（含 user 消息证据）', () => {
    useStore.setState({ streaming: false, loadingMessages: true, messages: [], currentModel: null })
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        msgWithModel('u0', 'user', GLM_SEL),
        msgWithModel('a0', 'assistant', GLM_SEL),
        msgWithModel('u1', 'user', QIANFAN),   // 切换千帆后发的消息
        msgWithModel('a1', 'assistant', QIANFAN),
        msgWithModel('u2', 'user', QIANWEN),   // 切换千问后发的消息
        msgWithModel('a2', 'assistant', QIANWEN),
      ],
    })
    const ids = useStore.getState().messages.map((m) => String(m.info.id))
    // 两张重建卡：GLM→千帆（在 u1 前）、千帆→千问（在 u2 前）
    expect(ids).toEqual([
      'u0', 'a0', expect.stringMatching(/^rebuilt-model-change-/), 'u1',
      'a1', expect.stringMatching(/^rebuilt-model-change-/), 'u2', 'a2',
    ])
    const marks = markerParts()
    expect(marks).toEqual([
      { from: 'GLM-5.3', to: 'deepseek-v4.1-flash-1017' },
      { from: 'deepseek-v4.1-flash-1017', to: 'deepseek-v4.1-flash' },
    ])
  })

  it('服务端已有同 from→to 的 marker：不重复插重建卡', () => {
    useStore.setState({ streaming: false, loadingMessages: true, messages: [], currentModel: null })
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        msgWithModel('u0', 'user', GLM_SEL),
        msgWithModel('a0', 'assistant', GLM_SEL),
        { // 旧 CLI 落库的真身 marker（GLM→千帆）
          info: { role: 'assistant', id: 'mk_1', sessionID: SID, time: { created: 5 } },
          parts: [{ type: 'timeline', timelineType: 'model_change', fromModel: { modelId: GLM_SEL.modelId, providerID: GLM_SEL.providerId }, toModel: { modelId: QIANFAN.modelId, providerID: QIANFAN.providerId } }],
        },
        msgWithModel('u1', 'user', QIANFAN),
        msgWithModel('a1', 'assistant', QIANFAN),
      ],
    })
    expect(rebuiltCards().length).toBe(0) // marker 已覆盖，不双卡
    expect(markerParts().length).toBe(1)
  })

  it('实时合成卡已覆盖的切换：重建跳过，不双卡', () => {
    useStore.setState({ streaming: false, loadingMessages: true, messages: [], currentModel: null })
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        msgWithModel('u0', 'user', GLM_SEL),
        msgWithModel('a0', 'assistant', GLM_SEL),
        // 实时切换合成卡（GLM→千帆，暂存补挂中）
        {
          info: { role: 'assistant', id: 'synthetic-model-change-111', sessionID: SID, time: { created: 6 } },
          parts: [{ type: 'timeline', timelineType: 'model_change', anchorMessageId: 'a0', fromModel: { modelId: GLM_SEL.modelId, providerID: GLM_SEL.providerId }, toModel: { modelId: QIANFAN.modelId, providerID: QIANFAN.providerId } }],
        },
        msgWithModel('u1', 'user', QIANFAN),
      ],
    })
    expect(rebuiltCards().length).toBe(0)
    expect(useStore.getState().messages.filter((m) => String(m.info.id).startsWith('synthetic-model-change-')).length).toBe(1)
  })

  it('无模型字段的消息不打断推演（跳过并保持 prev）', () => {
    useStore.setState({ streaming: false, loadingMessages: true, messages: [], currentModel: null })
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        msgWithModel('u0', 'user', GLM_SEL),
        { info: { role: 'user', id: 'u_no_model', sessionID: SID, time: { created: 2 } }, parts: [{ type: 'text', text: '老数据无模型' }] },
        msgWithModel('u1', 'user', QIANFAN),
      ],
    })
    expect(rebuiltCards().length).toBe(1)
    expect(markerParts()).toEqual([{ from: 'GLM-5.3', to: 'deepseek-v4.1-flash-1017' }])
  })

  it('同名模型跨供应商变化也重建卡（供应商维度参与判等）', () => {
    useStore.setState({ streaming: false, loadingMessages: true, messages: [], currentModel: null })
    const sameModelOtherProvider = { providerId: 'f4d8c89d-7c78-4223-bac7-8d29213c3590', modelId: QIANWEN.modelId }
    pushResponse({
      op: 'messages', sessionId: SID, workspacePath: 'G:\\mock',
      messages: [
        msgWithModel('u0', 'user', QIANWEN),
        msgWithModel('u1', 'user', sameModelOtherProvider),
      ],
    })
    expect(rebuiltCards().length).toBe(1)
  })
})
