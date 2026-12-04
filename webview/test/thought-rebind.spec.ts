/**
 * 思考深度冷启动补绑定回归（restore_unbound 竞态）
 *
 * 背景（idea.log 2026-12-04 21:22 实锤）：IDE 重启后 app-server 冷恢复会话，模型选择
 * 校验撞上「Registry 已就绪、账号权益未解析」窗口被置空（session.model_selection.
 * restore_unbound / provider-not-found），此后 settings.thoughtLevel 恒空且不自愈：
 *   - send 只绑执行面，不回绑注册表运行时选择
 *   - applyModelIfReady 同值守卫（显示模型==记忆模型即视为落定）拦掉补发
 *   - 轮末兜底重拉读到的还是空级别集
 * 下拉按「模型不支持思考」分支隐藏，且 setThoughtLevel 若强行下发会 -32603。
 *
 * 修复：settings 空级别集 + 当前模型已知 → 补发同值 setModel（rebind=true，Java 对
 * 该标记放行同值短路真下发），走既有 modelSet→500ms→loadSettings 权威重建链；
 * 显示先按 zcode.thoughtLevelInfo 按模型缓存兜底；每会话限 3 次、回合中不发；
 * rebind 失败（modelSetFailed reason=thoughtRebind）静默收场，不得误删会话模型记忆。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---- mock localStorage（node 环境无实现）----
const storage = new Map<string, string>()
const lsMock = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
}
vi.stubGlobal('localStorage', lsMock)
vi.stubGlobal('window', { localStorage: lsMock, dispatchEvent: () => {}, __ZCODE_KVSTORE__: null })

// ---- mock 桥接层：捕获 sendToJava，手动注入事件/响应 ----
let messageHandler: ((msg: unknown) => void) | null = null
const sentRequests: Array<Record<string, unknown>> = []

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: (req: Record<string, unknown>) => { sentRequests.push(req) },
}))

import { useStore, resetThoughtRebindAttemptsForTest } from '@/store/useStore'

const SID = 'sess_rebind_1'
const GLM = { modelId: 'GLM-5.4', providerId: 'account:plan' }
const GLM_LEVELS = {
  enabled: true,
  available: [{ label: 'low', value: 'low' }, { label: 'high', value: 'high' }, { label: 'max', value: 'max' }],
  current: 'max',
  defaultLevel: 'max',
}
const EMPTY_LEVELS = { enabled: false, available: [] }

function pushResponse(msg: Record<string, unknown>): void {
  messageHandler!(msg)
}

function sentOps(): string[] {
  return sentRequests.map((r) => r.op as string)
}

function rebindOps(): Array<Record<string, unknown>> {
  return sentRequests.filter((r) => r.op === 'setModel' && r.rebind === true)
}

function lastOp(op: string): Record<string, unknown> | undefined {
  return [...sentRequests].reverse().find((r) => r.op === op)
}

/** 预置空闲会话：当前模型 GLM + 会话记忆同模型；可选按模型缓存 */
function resetIdle(opts: { withCache: boolean; streaming?: boolean }): void {
  useStore.setState({
    connectionStatus: 'mock',
    currentSessionId: SID,
    currentWorkspacePath: 'G:\\mock',
    currentModel: { ...GLM },
    creatingSession: false,
    pendingFirstMessage: null,
    messages: [],
    loadingMessages: false,
    streaming: opts.streaming ?? false,
    streamingMessageId: null,
    waitingSince: null,
    queuedMessages: [],
    compacting: false,
    sessions: [],
    provisionalTitles: {},
    lastError: null,
    lastNotice: null,
    thoughtLevel: null,
    currentMode: null,
    thoughtLevelAppliedForSession: null,
    modelAppliedSessions: new Map<string, number>(),
    modelAckSessions: new Set<string>(),
    createdSessionIds: new Set<string>(),
    modelSwitchInFlightAt: null,
    modelSwitchPrevModel: null,
    modelPendingSwitch: null,
    pendingThoughtLevel: null,
    models: [{ providerId: GLM.providerId, providerName: '个人套餐', modelId: GLM.modelId, modelName: GLM.modelId }],
  })
  storage.set('zcode.thoughtLevel', 'max')
  storage.set('zcode.modelMemory', JSON.stringify({ [SID]: { ...GLM, t: 1 } }))
  if (opts.withCache) {
    storage.set(`zcode.thoughtLevelInfo.${GLM.modelId}`, JSON.stringify({
      enabled: true,
      available: GLM_LEVELS.available,
      defaultLevel: GLM_LEVELS.defaultLevel,
    }))
  } else {
    storage.delete(`zcode.thoughtLevelInfo.${GLM.modelId}`)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  storage.clear()
  sentRequests.length = 0
  resetThoughtRebindAttemptsForTest()
  useStore.getState().init() // 注册桥接回调（onMessage）
  sentRequests.length = 0 // 清掉 init 触发的 listSessions/listModels
})

describe('冷启动补绑定', () => {
  it('空级别集：补发 rebind setModel，显示按缓存兜底；落定后权威级别集接管', () => {
    resetIdle({ withCache: true })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })

    // 同值 setModel 带补绑定标记（Java 侧放行同值短路真下发）
    expect(lastOp('setModel')).toMatchObject({ sessionId: SID, modelId: GLM.modelId, providerId: GLM.providerId, rebind: true })
    // 显示用缓存兜住（无 current——缓存无会话态），思考深度不消失
    const st = useStore.getState()
    expect(st.thoughtLevel?.available.map((a) => a.value)).toEqual(['low', 'high', 'max'])
    expect(st.thoughtLevel?.current).toBeUndefined()
    // 未绑定态不发档位（-32603 防线）
    expect(sentOps()).not.toContain('setThoughtLevel')

    // 落定（modelSet）→ 500ms 重拉 → 权威级别集接管
    pushResponse({ op: 'modelSet', sessionId: SID, ...GLM })
    vi.advanceTimersByTime(600)
    expect(sentOps()).toContain('getSettings')
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...GLM_LEVELS } })

    const st2 = useStore.getState()
    expect(st2.thoughtLevel?.current).toBe('max')
    expect(st2.thoughtLevel?.available).toHaveLength(3)
    // saved=max 与服务端 current=max 一致 → 不重复下发
    expect(sentOps()).not.toContain('setThoughtLevel')
  })

  it('无缓存：照样补绑定，显示维持空级别集（下拉隐藏）等待权威重建', () => {
    resetIdle({ withCache: false })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })

    expect(rebindOps()).toHaveLength(1)
    expect(useStore.getState().thoughtLevel?.enabled).toBe(false)
    expect(sentOps()).not.toContain('setThoughtLevel')
  })

  it('限次：连续空应答最多补发 3 次', () => {
    resetIdle({ withCache: false })
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(6_000) // 跨过 modelSwitchInFlightAt 5s 窗口
      pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    }
    expect(rebindOps()).toHaveLength(3)
    vi.advanceTimersByTime(6_000)
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    expect(rebindOps()).toHaveLength(3) // 封顶不再发
  })

  it('回合中不补发（防幽灵「本轮结束后生效」横幅），缓存兜底显示照常', () => {
    resetIdle({ withCache: true, streaming: true })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })

    expect(rebindOps()).toHaveLength(0)
    expect(useStore.getState().thoughtLevel?.available).toHaveLength(3)
  })
})

/** 末条 assistant 带模型字段的消息快照（applyMessagesSnapshot 据此推断当前模型）。
 *  withProvider=false 时缺 providerId：模型清单就绪前推断不出（provider 要靠清单反查）*/
function snapshotWithModel(withProvider = true): Array<Record<string, unknown>> {
  return [
    {
      info: {
        role: 'assistant',
        id: 'srv_a_1',
        sessionID: SID,
        time: { created: 1_700_000_000_000 },
        modelId: GLM.modelId,
        ...(withProvider ? { providerId: GLM.providerId } : {}),
      },
      parts: [{ type: 'text', text: 'done' }],
    },
  ]
}

/** 无会话级模型记忆的会话（如分叉会话）：切入时当前模型未知，等消息快照推断 */
function resetModelUnknown(opts: { withCache: boolean }): void {
  resetIdle({ withCache: opts.withCache })
  storage.set('zcode.modelMemory', '{}')
  useStore.setState({ currentModel: null, loadingMessages: true })
}

describe('设置先到、模型后到（冷恢复时序：settings 先于消息快照落地）', () => {
  it('settings 到达时模型未知 → 不发；快照推断出模型后补发 rebind，显示按缓存兜底', () => {
    resetModelUnknown({ withCache: true })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    // 模型都还不知道：无从补绑定，也读不到按模型的缓存
    expect(rebindOps()).toHaveLength(0)
    expect(useStore.getState().thoughtLevel?.enabled).toBe(false)

    pushResponse({ op: 'messages', sessionId: SID, messages: snapshotWithModel() })

    expect(useStore.getState().currentModel).toMatchObject(GLM)
    expect(rebindOps()).toHaveLength(1)
    expect(rebindOps()[0]).toMatchObject({ sessionId: SID, modelId: GLM.modelId, providerId: GLM.providerId, rebind: true })
    expect(useStore.getState().thoughtLevel?.available.map((a) => a.value)).toEqual(['low', 'high', 'max'])
    expect(sentOps()).not.toContain('setThoughtLevel')

    // 落定（modelSet）→ 500ms 重拉 → 权威级别集接管
    pushResponse({ op: 'modelSet', sessionId: SID, ...GLM })
    vi.advanceTimersByTime(600)
    expect(sentOps()).toContain('getSettings')
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...GLM_LEVELS } })
    expect(useStore.getState().thoughtLevel?.current).toBe('max')
  })

  it('无缓存且快照推断不出模型（清单未就绪）→ 由后到的 models 清单推断后补发', () => {
    resetModelUnknown({ withCache: false })
    useStore.setState({ models: [] })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    pushResponse({ op: 'messages', sessionId: SID, messages: snapshotWithModel(false) })
    expect(useStore.getState().currentModel).toBeNull()
    expect(rebindOps()).toHaveLength(0)

    pushResponse({
      op: 'models',
      models: [{ providerId: GLM.providerId, providerName: '个人套餐', modelId: GLM.modelId, modelName: GLM.modelId }],
    })

    expect(useStore.getState().currentModel).toMatchObject(GLM)
    expect(rebindOps()).toHaveLength(1)
  })

  it('模型在回合中才到位：不补发（防幽灵横幅），缓存级别集先兜住显示', () => {
    resetModelUnknown({ withCache: true })
    useStore.setState({ models: [] })

    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    pushResponse({ op: 'messages', sessionId: SID, messages: snapshotWithModel(false) })
    useStore.setState({ streaming: true })
    pushResponse({
      op: 'models',
      models: [{ providerId: GLM.providerId, providerName: '个人套餐', modelId: GLM.modelId, modelName: GLM.modelId }],
    })

    expect(useStore.getState().currentModel).toMatchObject(GLM)
    expect(rebindOps()).toHaveLength(0)
    expect(useStore.getState().thoughtLevel?.available).toHaveLength(3)
  })

  it('切走再切回：不带上次停留时的结论，以新拉的 settings 为准', () => {
    resetModelUnknown({ withCache: false })
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })

    useStore.getState().selectSession({ sessionId: 'sess_rebind_other' })
    useStore.getState().selectSession({ sessionId: SID })
    expect(useStore.getState().currentModel).toBeNull()

    // 新的 settings 还没回来，仅凭快照推断出模型不得补发
    pushResponse({ op: 'messages', sessionId: SID, messages: snapshotWithModel() })
    expect(useStore.getState().currentModel).toMatchObject(GLM)
    expect(rebindOps()).toHaveLength(0)

    // 新 settings 仍是空级别集 → 此时才补发
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    expect(rebindOps()).toHaveLength(1)
  })
})

describe('rebind 失败静默收场', () => {
  it('modelSetFailed reason=thoughtRebind：不报错、不回滚、不误删会话模型记忆', () => {
    resetIdle({ withCache: true })
    pushResponse({ op: 'settings', sessionId: SID, mode: { current: 'yolo' }, thoughtLevel: { ...EMPTY_LEVELS } })
    expect(rebindOps()).toHaveLength(1)

    pushResponse({
      op: 'modelSetFailed',
      sessionId: SID,
      modelId: GLM.modelId,
      providerId: GLM.providerId,
      message: 'Model switch failed: Provider Registry 中不存在 Model',
      reason: 'thoughtRebind',
    })

    const st = useStore.getState()
    expect(st.lastError).toBeNull()
    expect(st.currentModel).toMatchObject(GLM)
    expect(st.modelSwitchInFlightAt).toBeNull()
    // 会话记忆仍指向目标模型（rebind 无 prev 登记，走通用修复块会被 forgetSessionModel 误删）
    expect(storage.get('zcode.modelMemory')).toContain(GLM.modelId)
  })
})
