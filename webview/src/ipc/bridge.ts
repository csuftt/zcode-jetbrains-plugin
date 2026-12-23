/**
 * IPC 桥：React ↔ Java(JCEF) 通信
 *
 * 架构（沿用 Java 端 ZCodeToolWindowPanel.kt 已定义的协议）：
 *   React → Java:  window.sendToJava(jsonStr)  → JBCefJSQuery → handleJsMessage
 *   Java → React:  executeJavaScript("window.zcodeBridge.onMessage(obj)")
 *
 * JCEF 环境检测：
 *   Java 端加载 HTML 时注入 window.__ZCODE_CEF_QUERY__（指向 JBCefJSQuery 动态函数）。
 *   该函数名运行时生成（如 cefQuery_1015760238_1），不能硬编码，
 *   所以 Java 端在注入时把它赋给一个固定全局变量。
 *
 * 开发模式（localhost:5173，无 JCEF）：
 *   走 mock 响应，方便纯前端调试。
 */

import type { JavaRequest, JavaResponse, StreamEvent, EnvStatus, ZCodeMessage, AutoArchiveRecord } from '@/types/messages'

/** 仓库地址（「打开仓库」展示/复制/mock 打开共用；生产 openExternal 由 Java 侧
 *  硬编码常量权威决定，不由前端传参——零注入面，改地址须两侧同步）*/
export const GITHUB_REPO_URL = 'https://github.com/csuftt/zcode-jetbrains-plugin'

// ============ 全局类型声明 ============

declare global {
  interface Window {
    /** Java 注入：JBCefJSQuery 动态函数（发送消息到 Java） */
    __ZCODE_CEF_QUERY__?: (args: {
      request: string
      persistent?: boolean
      onSuccess?: (r: string) => void
      onFailure?: (e: string) => void
    }) => void
    /** 兼容：旧版直接挂到 window 上的 sendToJava（buildInitialHtml 路径） */
    sendToJava?: (msg: unknown) => void
    /** Java → JS 回调入口 */
    zcodeBridge?: { onMessage: (msg: unknown) => void }
    /** Java 启动注入的初始主题 */
    __INITIAL_IDE_THEME__?: 'light' | 'dark'
    /** Java 推送主题变化的回调（阶段 2.6 注册） */
    onIdeThemeChanged?: (isDark: boolean) => void
    /** Java 注入的当前项目 workspacePath（用于 listSessions 过滤） */
    __ZCODE_WORKSPACE__?: string
    /** Java 注入的多标签初始会话 id（标签恢复绑定；空串表示新标签自动建会话） */
    __ZCODE_INITIAL_SESSION__?: string
    /** Java 注入的标签初始目录（多目录会话：绑定会话所属 workspacePath；空串=本项目标签） */
    __ZCODE_TAB_WORKSPACE__?: string
    /** Java 推送环境状态变化的回调（envSave 保存后 IDE 广播多标签同步）*/
    onEnvStatusChanged?: (status: EnvStatus) => void
    /** Java 推送模型 provider 启用/禁用变更的回调（modelToggleProvider 写回后广播多标签同步）*/
    onModelsChanged?: (changes: { providerId: string; enabled: boolean }[]) => void
    /** Java 推送渠道结构变更（增/改/删）的回调（modelProviderSaved 写回后广播，多标签全量重拉模型管理页）*/
    onModelManageChanged?: () => void
  }
}

// ============ 响应监听 ============

type ResponseHandler = (msg: JavaResponse) => void
type StreamHandler = (sessionId: string, event: StreamEvent) => void
type StreamBatchHandler = (sessionId: string, events: StreamEvent[]) => void

const listeners = new Set<ResponseHandler>()
const streamListeners = new Set<StreamHandler>()
const streamBatchListeners = new Set<StreamBatchHandler>()

/**
 * 订阅 Java → JS 的普通响应（listSessions/messages 等）。
 * @returns 取消订阅函数
 */
export function onMessage(handler: ResponseHandler): () => void {
  listeners.add(handler)
  return () => listeners.delete(handler)
}

/**
 * 订阅流式事件（session/event 透传，高频）。
 * 和普通响应分开，避免每个 delta 都经过响应处理逻辑。
 * @returns 取消订阅函数
 */
export function onStreamEvent(handler: StreamHandler): () => void {
  streamListeners.add(handler)
  return () => streamListeners.delete(handler)
}

/**
 * 订阅批量流式事件（Java 端节流合并后的批次，每 16ms 一批）。
 * store 用这个：一次处理整批事件，只 set 一次，避免每个 delta 单独重渲染。
 * @returns 取消订阅函数
 */
export function onStreamBatch(handler: StreamBatchHandler): () => void {
  streamBatchListeners.add(handler)
  return () => streamBatchListeners.delete(handler)
}

/**
 * 初始化 Java → JS 回调入口。
 * 必须在 React mount 前调用一次，把 window.zcodeBridge.onMessage 接上。
 */
// ============ 诊断日志（页面可见，排查流式用）============
export interface DiagEntry { time: string; op: string; detail: string }
const diagLog: DiagEntry[] = []
const diagListeners = new Set<(entries: DiagEntry[]) => void>()

/** 流式通道异常上报（console.error 不被 JCEF 转发，走 __jsLog 进 idea.log）*/
function reportStreamError(channel: string, sessionId: string, type: string, err: unknown) {
  console.error('[bridge] stream listener 抛错', err)
  const w = typeof window === 'undefined' ? undefined : window as unknown as Record<string, unknown>
  if (typeof w?.__ZCODE_CEF_QUERY__ !== 'function' && typeof w?.sendToJava !== 'function') return
  try {
    const text = err instanceof Error ? `${err.name}: ${err.message}\n${String(err.stack ?? '').slice(0, 400)}` : String(err).slice(0, 200)
    sendToJava({ op: '__jsLog', level: 'warn', text: `[stream-err] ${channel} sid=${sessionId.slice(-8)} type=${type} ${text}` })
  } catch { /* 上报不设障 */ }
}

function addDiag(op: string, detail: string) {
  const entry = { time: new Date().toLocaleTimeString(), op, detail }
  diagLog.push(entry)
  if (diagLog.length > 100) diagLog.shift()
  diagListeners.forEach((fn) => fn([...diagLog]))
}

/** 订阅诊断日志变化（App 的诊断面板用）*/
export function onDiagLog(handler: (entries: DiagEntry[]) => void): () => void {
  diagListeners.add(handler)
  return () => diagListeners.delete(handler)
}

export function getDiagLog(): DiagEntry[] {
  return [...diagLog]
}

export function initBridge(): void {
  // 全局异常钩子（子会话实时流停更追查）：console.error 不被 JCEF 转发，
  // 未捕获异常默认无迹可寻——转发到 idea.log（__jsLog 通道）
  if (!(window as unknown as { __zcodeErrHooked?: boolean }).__zcodeErrHooked) {
    ;(window as unknown as { __zcodeErrHooked?: boolean }).__zcodeErrHooked = true
    const report = (label: string, e: unknown) => {
      try {
        const text = e instanceof Error ? `${e.name}: ${e.message}\n${String(e.stack ?? '').slice(0, 500)}` : String(e).slice(0, 300)
        sendToJava({ op: '__jsLog', level: 'warn', text: `[webview-error] ${label} ${text}` })
      } catch { /* 钩子自身不设障 */ }
    }
    window.addEventListener('error', (ev) => report('uncaught', ev.error ?? ev.message))
    window.addEventListener('unhandledrejection', (ev) => report('rejection', ev.reason))
  }
  window.zcodeBridge = {
    onMessage: (raw: unknown) => {
      let msg: JavaResponse
      try {
        msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as JavaResponse
      } catch (e) {
        console.error('[bridge] onMessage 解析失败', e, raw)
        return
      }
      // 诊断：addDiag 进内存环形缓冲（生产保留，getDiagLog 可导出排查流问题）；
      // console 输出仅 dev——JCEF 不转发 console（实测定论），生产打印无落点还白做
      // 每批次的事件类型数组拼接（流式期间每 16ms 一批），用 DEV 分支让构建裁掉
      if (msg.op === 'streamEvent') {
        const kind = 'kind' in msg.event.payload ? msg.event.payload.kind : ''
        addDiag('streamEvent', `${msg.event.type} ${kind}`)
        if (import.meta.env.DEV) console.log('[bridge] ← streamEvent', msg.event.type, kind)
      } else if (msg.op === 'streamBatch') {
        if (import.meta.env.DEV) {
          const types = msg.events.map((e) => e.type + ('kind' in e.payload ? `(${e.payload.kind})` : ''))
          addDiag('streamBatch', `${msg.events.length}条: ${types.slice(0, 5).join(',')}`)
          console.log('[bridge] ← streamBatch', msg.events.length, 'events:', types.join(','))
        } else {
          addDiag('streamBatch', `${msg.events.length}条`)
        }
      } else {
        addDiag(msg.op, '')
        if (import.meta.env.DEV) console.log('[bridge] ←', msg.op)
      }
      // 流式事件走独立通道（单个或批量）
      if (msg.op === 'streamEvent') {
        streamListeners.forEach((fn) => {
          try {
            fn(msg.sessionId, msg.event)
          } catch (err) {
            reportStreamError('streamEvent', msg.sessionId, msg.event.type, err)
          }
        })
        return
      }
      if (msg.op === 'streamBatch') {
        // 批量事件：优先走 batch 通道（store 一次处理整批，只 set 一次）
        if (streamBatchListeners.size > 0) {
          streamBatchListeners.forEach((fn) => {
            try {
              fn(msg.sessionId, msg.events)
            } catch (err) {
              reportStreamError('streamBatch', msg.sessionId, msg.events.map((e) => e.type).slice(0, 5).join(','), err)
            }
          })
        } else {
          // 兜底：没有 batch 监听器时逐个推
          for (const evt of msg.events) {
            streamListeners.forEach((fn) => {
              try { fn(msg.sessionId, evt) } catch (err) { reportStreamError('streamEvent-fallback', msg.sessionId, evt.type, err) }
            })
          }
        }
        return
      }
      // 普通响应
      listeners.forEach((fn) => {
        try {
          fn(msg)
        } catch (err) {
          console.error('[bridge] listener 抛错', err)
        }
      })
    },
  }
}

// ============ 发送（React → Java）============

/**
 * 发请求到 Java 端（通过 JBCefJSQuery）。
 * 在 JCEF 环境调用 window.__ZCODE_CEF_QUERY__；非 JCEF 环境（dev/单测）走 mock。
 */
/**
 * 真机桥曾就绪标记：sendToJava 任一真实通道（CEF_QUERY / window.sendToJava）成立过即置位。
 * JBCefJSQuery 引用在标签重建/插件重载后会失效——此刻注入函数 typeof 仍是 function 但
 * 调用抛错，catch 后若落 mockRespond 会用假数据顶替真数据（实测现象：真机弹
 * 「mock 不支持 op: scheduledList」）。曾见过桥的环境一律不允许再走 mock。
 */
let realBridgeSeen = false

export function sendToJava(req: JavaRequest): void {
  // 优先用 Java 注入的 CEF_QUERY 函数
  if (typeof window.__ZCODE_CEF_QUERY__ === 'function') {
    realBridgeSeen = true
    try {
      window.__ZCODE_CEF_QUERY__({
        request: JSON.stringify(req),
        persistent: false,
        onSuccess: () => {},
        onFailure: (err: string) => console.error('[bridge] CEF_QUERY 失败', err),
      })
      return
    } catch (e) {
      // 桥失效（标签重建/dispose 后旧 query 引用）：不再落 mock，由 realBridgeSeen 守卫丢弃
      console.error('[bridge] __ZCODE_CEF_QUERY__ 调用异常（桥可能已失效）', e)
    }
  }

  // 兼容旧版（buildInitialHtml 路径直接挂 sendToJava）
  if (typeof window.sendToJava === 'function') {
    realBridgeSeen = true
    window.sendToJava(req)
    return
  }

  // 非 JCEF 环境：mock（方便前端独立开发）
  mockRespond(req)
}

/** 外链协议白名单（与 Java 端 handleOpenExternal 同口径）：非 http(s) 一律拒绝，
 *  防 file:/javascript: 等注入面（markdown/搜索结果里的链接不可信）*/
const EXTERNAL_URL_SAFE = /^https?:\/\//i

/**
 * 调系统浏览器打开外部网页（网页工具卡 🌐 按钮、WebSearch 来源条目、markdown 链接点击）。
 * 前端先过协议白名单，Java 侧二次校验后 BrowserUtil.browse。
 */
export function openExternalUrl(url: string): void {
  const trimmed = url.trim()
  if (!EXTERNAL_URL_SAFE.test(trimmed)) return
  sendToJava({ op: 'openExternal', url: trimmed })
}

// ============ 环境检测 ============

/** 是否在 JCEF 环境中（Java 端注入了桥） */
export function isInJcef(): boolean {
  return typeof window.__ZCODE_CEF_QUERY__ === 'function' ||
    typeof window.sendToJava === 'function'
}

/** 当前项目的 workspacePath（Java 注入，mock 模式返回固定值） */
export function getWorkspacePath(): string {
  return window.__ZCODE_WORKSPACE__ ?? ''
}

/** 多标签恢复绑定的初始会话 id（Java 注入；空串/未注入表示走常规恢复逻辑） */
export function getInitialSessionId(): string {
  return window.__ZCODE_INITIAL_SESSION__ ?? ''
}

/** 标签初始目录（多目录会话·Java 注入）：绑定会话所属 workspacePath，boot 首拉列表按它过滤。
 *  空串/未注入 = 本项目标签（回退 getWorkspacePath()，旧标签行为不变） */
export function getTabWorkspacePath(): string {
  return window.__ZCODE_TAB_WORKSPACE__ ?? ''
}

// ============ Mock（纯前端开发用）============

// #longuser 演示开关：send "#longuser" 置位后，messages 响应追加长用户消息
let mockLongUserDemo = false
let mockCompactDemo = false

// zoom mock 基线：模块加载时刻的 dPR（dev 浏览器相对缩放倍率的参照）
const mockDprBaseline = typeof window !== 'undefined' ? window.devicePixelRatio : 1

const mockSessions = [
  {
    sessionId: 'sess_mock_1',
    title: '（mock）计算一加一',
    status: 'idle',
    mode: 'yolo',
    workspacePath: 'G:\\mock',
    workspaceKey: 'G:\\mock',
    createdAt: Date.now() - 3600_000,
    updatedAt: Date.now() - 120_000,
  },
  {
    sessionId: 'sess_mock_2',
    title: '（mock）分析移动端 Bridge 设计',
    status: 'idle',
    mode: 'build',
    workspacePath: 'G:\\mock',
    workspaceKey: 'G:\\mock',
    createdAt: Date.now() - 86400_000,
    updatedAt: Date.now() - 86400_000,
  },
]

// 置顶会话 mock（dev 置顶排序验收用；真实数据源为 tasks-index.sqlite pinned 位）
let mockPinnedSessions: string[] = ['sess_mock_1']

// 后台工作投影 mock（#bgwork 魔法文本灌入；cancel 应答翻转状态后重推事件模拟收敛）
let mockBgWorks: Array<Record<string, unknown>> = []

// 自动归档记录 mock（自动归档 tab 验收用；真实数据源为 Kotlin PropertiesComponent）
const mockArchiveRecords: AutoArchiveRecord[] = [
  {
    ts: Date.now() - 2 * 3600_000,
    mode: 'manual',
    days: 7,
    count: 2,
    sessions: [
      { sessionId: 'sess_mock_aa_1', title: '（mock·自动归档）登录态持久化调研' },
      { sessionId: 'sess_mock_aa_2', title: '（mock·自动归档）构建脚本提速' },
    ],
  },
  {
    ts: Date.now() - 26 * 3600_000,
    mode: 'auto',
    days: 7,
    count: 1,
    sessions: [{ sessionId: 'sess_mock_aa_3', title: '（mock·自动归档）旧版 CLI 兼容垫片清理' }],
  },
]

// 已归档会话 mock（回收站视图验收用）
const mockArchivedSessions = [  {
    sessionId: 'sess_mock_archived_1',
    title: '（mock·已归档）旧版本登录模块重构',
    status: 'idle',
    mode: 'build',
    workspacePath: 'G:\\mock',
    workspaceKey: 'G:\\mock',
    createdAt: Date.now() - 10 * 86400_000,
    updatedAt: Date.now() - 9 * 86400_000,
    archivedAt: Date.now() - 8 * 86400_000,
  },
  {
    sessionId: 'sess_mock_archived_2',
    title: '（mock·已归档）数据库连接池调参',
    status: 'idle',
    mode: 'yolo',
    workspacePath: 'G:\\mock',
    workspaceKey: 'G:\\mock',
    createdAt: Date.now() - 20 * 86400_000,
    updatedAt: Date.now() - 19 * 86400_000,
    archivedAt: Date.now() - 18 * 86400_000,
  },
]

function mockRespond(req: JavaRequest): void {
  // 真机守卫：曾见过真实桥的环境绝不允许回 mock 假数据（桥失效后静默丢弃该请求，
  // 由各功能的既有兜底自愈；上 __jsLog 落 idea.log 便于排查——__jsLog 自身走 sendToJava，
  // 在此守卫下同样被丢弃，故本地 console.warn 保底）
  if (realBridgeSeen) {
    console.warn('[bridge] 真机桥已失效，丢弃请求（不回 mock 假数据）:', req.op)
    return
  }
  console.log('[bridge:mock] 收到请求', req.op)

  // worktree 待命条（0.4.6 dev）：mock 能力态与起点候选
  if (req.op === 'worktreeState') {
    setTimeout(() => {
      listeners.forEach((fn) => fn({ op: 'worktreeState', supported: true, gitOk: true }))
    }, 0)
    return
  }
  // send 文本 "#plan"：模拟 plan 模式下 ExitPlanMode 审批弹窗（验收 PlanApprovalDialog）
  if (req.op === 'send' && req.text.trim() === '#plan') {
    setTimeout(() => {
      listeners.forEach((fn) =>
        fn({
          op: 'exitPlanApproval',
          requestId: `mock_plan_${Date.now()}`,
          plan: '## 实施计划（mock）\n\n1. 第一步：读取配置文件\n2. 第二步：修改 provider 节点\n3. 第三步：验证并提交',
        }),
      )
    }, 300)
    return
  }

  // send 文本 "#fail"：模拟 turn.failed（验收失败回合的顶栏错误提示）
  if (req.op === 'send' && req.text.trim() === '#fail') {
    const turnId = `turn_fail_${Date.now()}`
    const mk = (type: string, payload: Record<string, unknown>) =>
      ({ type, seq: 0, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload })
    setTimeout(() => {
      streamListeners.forEach((fn) => fn(req.sessionId, mk('turn.started', { turnNumber: 1, messageId: `msg_fail_${Date.now()}` }) as unknown as StreamEvent))
    }, 300)
    setTimeout(() => {
      streamListeners.forEach((fn) => fn(req.sessionId, mk('turn.failed', {
        error: { type: 'api_error', code: 'internal_error', message: 'Error code: 500 - {\'error\': {\'message\': \'mock 内部错误\'}}' },
      }) as unknown as StreamEvent))
    }, 900)
    return
  }

  // send 文本 "#quota"：模拟 429 配额超限（stderr 兜底通道 backendError + turn 持续重试不终止，
  // 验收"转圈中顶栏出现配额提示"）
  if (req.op === 'send' && req.text.trim() === '#quota') {
    const turnId = `turn_quota_${Date.now()}`
    setTimeout(() => {
      streamListeners.forEach((fn) => fn(req.sessionId, {
        type: 'turn.started', seq: 0, sessionId: req.sessionId, turnId, timestamp: Date.now(),
        payload: { turnNumber: 1, messageId: `msg_quota_${Date.now()}` },
      } as unknown as StreamEvent))
    }, 300)
    setTimeout(() => {
      listeners.forEach((fn) => fn({
        op: 'backendError',
        statusCode: 429,
        code: 'token_quota_exceeded',
        message: 'Token Plan Person monthly quota limit exceeded',
      }))
    }, 900)
    // 不推 turn.failed：模拟 app-server 对 429 按可重试分类持续退避（转圈不停止）
    return
  }

  // send 文本 "#bgwork"：模拟后台工作投影事件（H7 汇总入口验收：badge 分型计数/面板
  // 列表/状态多样性；真实链路 = v4 帧 state.updated patch.backgroundWorks 合成事件）
  if (req.op === 'send' && req.text.trim() === '#bgwork') {
    mockBgWorks = [
      { workId: 'bgw_bash_1', kind: 'bash', title: 'npm run build（后台）', status: 'running', startedAt: Date.now() - 65_000, cancellable: true, anchorRowId: null },
      { workId: 'bgw_sub_1', kind: 'subagent', title: '代码审查子代理', status: 'running', startedAt: Date.now() - 130_000, cancellable: true, childSessionId: 'sess_subagent_mock_1', anchorRowId: null },
      { workId: 'bgw_wf_1', kind: 'workflow', title: '批量重构工作流', status: 'running', startedAt: Date.now() - 200_000, cancellable: true, anchorRowId: null },
      { workId: 'bgw_bash_0', kind: 'bash', title: '已完成的后台测试', status: 'resultPending', startedAt: Date.now() - 300_000, anchorRowId: null },
    ]
    const works = mockBgWorks
    setTimeout(() => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type: 'backgroundWorks', seq: 0, sessionId: req.sessionId, turnId: null, timestamp: Date.now(), payload: { works } } as unknown as StreamEvent))
    }, 200)
    return
  }

  // send 文本 "#write"：模拟大文件 Write 的工具输入流（tool_input_start/delta → tool_call），
  // 验收"正在写入 + 已生成 N 行"实时累计、尾部预览与完成态衔接
  if (req.op === 'send' && req.text.trim() === '#write') {
    const turnId = `turn_write_${Date.now()}`
    const msgId = `msg_write_${Date.now()}`
    const callId = `call_write_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    const fileContent = `${Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0
        ? `// 第 ${i + 1} 行：示例模块代码（流式写入演示）`
        : `const value${i + 1} = compute(${i + 1}); // 计算第 ${i + 1} 个值`,
    ).join('\n')}\n`
    const fullJson = JSON.stringify({ content: fileContent, file_path: 'src/demo/LargeModule.ts' })
    // 真实行为（[tis] 诊断实测）：delta 被 zcode.cjs 聚合成大块一次性下发，
    // 流式窗口约 1 秒内完成——前端靠渐进揭示回放呈现累计动画
    setTimeout(() => push('turn.started', { turnNumber: 1, messageId: msgId }), 200)
    setTimeout(() => push('model.streaming', { kind: 'tool_input_start', toolCallId: callId, toolName: 'Write' }), 500)
    setTimeout(() => push('model.streaming', { kind: 'tool_input_delta', toolCallId: callId, delta: fullJson }), 1100)
    const doneAt = 2600
    setTimeout(() => push('model.streaming', {
      kind: 'tool_call', toolCallId: callId, toolName: 'Write',
      input: { file_path: 'src/demo/LargeModule.ts', content: fileContent },
    }), doneAt)
    setTimeout(() => push('tool.updated', { kind: 'started', toolCallId: callId, toolName: 'Write', startedAt: Date.now() }), doneAt + 100)
    setTimeout(() => push('tool.updated', {
      kind: 'result', toolCallId: callId, toolName: 'Write',
      result: { success: true, content: '已写入 60 行（mock）' },
    }), doneAt + 400)
    setTimeout(() => push('turn.completed', { response: '大文件写入演示完成' }), doneAt + 600)
    return
  }

  // send 文本 "#batch"：模拟连续两个 Write（diag-batch-write-stream.py 抓包同构序列：
  // 每工具独立 assistantMessageId、第二个工具无 text/reasoning 前导），
  // 验收组卡流式行数累计（第二个工具写入期间组内行应实时累计）
  if (req.op === 'send' && req.text.trim() === '#batch') {
    const turnId = `turn_batch_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    const fileA = `${Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0 ? `// 文件A 第 ${i + 1} 行` : `const a${i + 1} = ${i + 1};`).join('\n')}\n`
    const fileB = `${Array.from({ length: 35 }, (_, i) =>
      i % 2 === 0 ? `// 文件B 第 ${i + 1} 行` : `const b${i + 1} = ${i + 1};`).join('\n')}\n`
    const m1 = `msg_batch_m1_${Date.now()}`
    const m2 = `msg_batch_m2_${Date.now()}`
    const callA = `call_batch_a_${Date.now()}`
    const callB = `call_batch_b_${Date.now()}`
    const streamTool = (msgId: string, callId: string, file: string, path: string, t0: number) => {
      const fullJson = JSON.stringify({ content: file, file_path: path })
      setTimeout(() => push('model.streaming', { kind: 'tool_input_start', toolCallId: callId, toolName: 'Write', assistantMessageId: msgId }), t0)
      // 大块聚合 delta（真实形态）：start 后 0.6s 整块到达
      setTimeout(() => push('model.streaming', { kind: 'tool_input_delta', toolCallId: callId, delta: fullJson, assistantMessageId: msgId }), t0 + 600)
      const done = t0 + 700
      setTimeout(() => push('model.streaming', { kind: 'tool_input_end', toolCallId: callId, assistantMessageId: msgId }), done)
      setTimeout(() => push('model.streaming', {
        kind: 'tool_call', toolCallId: callId, toolName: 'Write', assistantMessageId: msgId,
        input: { file_path: path, content: file },
      }), done + 50)
      setTimeout(() => push('tool.updated', { kind: 'scheduled', toolCallId: callId, toolName: 'Write', inputOmitted: true }), done + 150)
      setTimeout(() => push('tool.updated', { kind: 'started', toolCallId: callId, toolName: 'Write' }), done + 250)
      setTimeout(() => push('tool.updated', {
        kind: 'result', toolCallId: callId,
        result: { success: true, content: 'done (mock)' },
      }), done + 500)
      setTimeout(() => push('tool.updated', { kind: 'batch', toolCallIds: [callId], successCount: 1, errorCount: 0 }), done + 550)
      return done + 600
    }
    setTimeout(() => push('turn.started', { turnNumber: 1, messageId: m1 }), 200)
    // 第一轮：短思考 + 工具A（挂 m1）
    setTimeout(() => push('model.streaming', { kind: 'reasoning_delta', delta: '准备写入文件A。', assistantMessageId: m1 }), 400)
    const tA = 500
    const doneA = streamTool(m1, callA, fileA, 'src/demo/BatchFileA.ts', tA)
    // 第二轮：GLM-5.3 真实序列——工具B前有思考（m2），随后 tool_input_start(m2)；
    // 前端 streamingMessageId 不随 assistantMessageId 切换，全部落同一流式消息
    const tThink = doneA + 100
    setTimeout(() => push('model.streaming', { kind: 'reasoning_delta', delta: '文件A写完，接下来准备文件B的内容，直接连续调用工具。', assistantMessageId: m2 }), tThink)
    setTimeout(() => push('model.streaming', { kind: 'reasoning_delta', delta: '保持两次写入之间无正文输出。', assistantMessageId: m2 }), tThink + 150)
    const doneB = streamTool(m2, callB, fileB, 'src/demo/BatchFileB.ts', doneA + 300)
    setTimeout(() => push('model.streaming', { kind: 'text_delta', delta: '两个文件已写入（mock）。', assistantMessageId: m2 }), doneB + 200)
    setTimeout(() => push('turn.completed', { response: 'ok' }), doneB + 400)
    return
  }

  // send 文本 "#web"：模拟 WebSearch + WebFetch（含 404 错误形态），验收网页工具卡
  //（头部 🌐/📖 按钮、来源链接列表、无链接回退预览、弹窗全文渲染）
  if (req.op === 'send' && req.text.trim() === '#web') {
    const turnId = `turn_web_${Date.now()}`
    const m1 = `msg_web_m1_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    const runTool = (
      msgId: string, callId: string, toolName: string,
      input: Record<string, unknown>, resultContent: string, t0: number,
    ) => {
      const fullJson = JSON.stringify(input)
      setTimeout(() => push('model.streaming', { kind: 'tool_input_start', toolCallId: callId, toolName, assistantMessageId: msgId }), t0)
      setTimeout(() => push('model.streaming', { kind: 'tool_input_delta', toolCallId: callId, delta: fullJson, assistantMessageId: msgId }), t0 + 400)
      setTimeout(() => push('model.streaming', { kind: 'tool_call', toolCallId: callId, toolName, assistantMessageId: msgId, input }), t0 + 700)
      setTimeout(() => push('tool.updated', { kind: 'started', toolCallId: callId, toolName }), t0 + 800)
      setTimeout(() => push('tool.updated', {
        kind: 'result', toolCallId: callId,
        result: { success: true, content: resultContent },
      }), t0 + 1600)
      return t0 + 1700
    }
    // 真实形态输出（rollout 实抓同构）：上游 trace 转储 + 整理后结果列表 + Sources
    const searchOut = [
      'Web search results for query: "IntelliJ JCEF plugin open external link"',
      '',
      'Summary:',
      '**🌐 Z.ai Built-in Tool: web_search_prime**',
      '',
      '**Input:**',
      '```json',
      '{"content_size":"medium","location":"cn","search_query":"IntelliJ JCEF plugin open external link"}',
      '```',
      '*Executing on server...*',
      '',
      'Here are the search results for your query:',
      '',
      '1. **[Plugin implemented using JCEF API - How to open hyperlinks in an external browser](https://intellij-support.jetbrains.com/hc/en-us/community/posts/360009678839)** (JetBrains Support)',
      '   - A developer with a JCEF-based plugin asks how to open hyperlinks in an external browser.',
      '',
      '2. **[Embedded Browser (JCEF) | IntelliJ Platform Plugin SDK](https://plugins.jetbrains.com/docs/intellij/embedded-browser-jcef.html)** (Official Docs)',
      '   - Covers intercepting navigation via CefDisplayHandler.onAddressChange().',
      '',
      '3. **[JCEF reference guide (jcef.md) on GitHub](https://github.com/hltj/intellij/blob/master/reference_guide/jcef.md?plain=1)**',
      '',
      'Sources:',
      '- [Embedded Browser (JCEF)](https://plugins.jetbrains.com/docs/intellij/embedded-browser-jcef.html)',
      '- [JetBrains Support](https://intellij-support.jetbrains.com/hc/en-us/community/posts/360009678839)',
    ].join('\n')
    const fetchOut = [
      '## 直接回答',
      '',
      '**没有**。该指南中不存在任何禁止插件在其自身 UI 内打开外部网站的条款。',
      '',
      '相关条款（针对 Marketplace 页面，非插件 UI）：',
      '- 1.7 外链须有效且与插件相关',
      '- 3.3 开源插件须提供源码链接',
      '',
      '详见 [审核指南](https://plugins.jetbrains.com/docs/marketplace/jetbrains-marketplace-approval-guidelines.html)。',
    ].join('\n')
    const fetchErr = 'The server returned HTTP 404 Not Found.\n\nThe response body was not retrieved. If this URL requires authentication, use an authenticated MCP tool or `gh` for GitHub instead of WebFetch.'
    const c1 = `call_web_search_${Date.now()}`
    const c2 = `call_web_fetch_${Date.now()}`
    const c3 = `call_web_404_${Date.now()}`
    const c4 = `call_web_search_empty_${Date.now()}`
    setTimeout(() => push('turn.started', { turnNumber: 1, messageId: m1 }), 200)
    setTimeout(() => push('model.streaming', { kind: 'reasoning_delta', delta: '需要先搜索再抓取文档确认。', assistantMessageId: m1 }), 400)
    const d1 = runTool(m1, c1, 'WebSearch', { query: 'IntelliJ JCEF plugin open external link' }, searchOut, 600)
    setTimeout(() => push('model.streaming', { kind: 'reasoning_delta', delta: '找到官方文档了，抓取全文。', assistantMessageId: m1 }), d1 + 100)
    const d2 = runTool(m1, c2, 'WebFetch', {
      url: 'https://plugins.jetbrains.com/docs/marketplace/jetbrains-marketplace-approval-guidelines.html',
      prompt: '有没有禁止插件 UI 内打开外部链接的条款？',
    }, fetchOut, d1 + 300)
    const d3 = runTool(m1, c3, 'WebFetch', {
      url: 'https://plugins.jetbrains.com/docs/marketplace/plugins-guidelines.html',
      prompt: '检查这个页面的条款。',
    }, fetchErr, d2 + 300)
    // 无来源回退态：搜索输出无 markdown 链接（提取 0 条 → 3 行短预览兜底）
    const d4 = runTool(m1, c4, 'WebSearch', { query: '一个必然没有结果演示的查询词' },
      'Web search results for query: "一个必然没有结果演示的查询词"\n\nNo results found.\nTry different keywords.', d3 + 300)
    setTimeout(() => push('model.streaming', { kind: 'text_delta', delta: '搜索与抓取完成（mock）：来源列表可点击、📖 弹窗可读全文。', assistantMessageId: m1 }), d4 + 200)
    // completed 相对 result 多留 1.5s：给 dev 浏览器验收留出展开查看窗口
    //（mock 环境回合完成后流式消息即被重置，窗口太窄没法看完成态卡片）
    setTimeout(() => push('turn.completed', { response: 'ok' }), d4 + 1700)
    return
  }

  // send 文本 "#cua"：模拟电脑控制工具序列（list_apps 带 icon key → get_app_state
  // 带 display.media 截图与 app 行 → left_click×3 同名聚组 → 复查），验收应用图标、
  // CUA 组卡与组卡缩略图（1×1 像素图充当截图，渲染链路同真图）
  if (req.op === 'send' && req.text.trim() === '#cua') {
    const turnId = `turn_cua_${Date.now()}`
    const m1 = `msg_cua_m1_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    // 1×1 PNG（红色像素）：display.media 形状与真截图同构
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const runCuaTool = (
      callId: string, toolName: string, input: Record<string, unknown>,
      resultText: string, media?: { mimeType: string; data: string }[], t0 = 500,
    ) => {
      const fullJson = JSON.stringify(input)
      setTimeout(() => push('model.streaming', { kind: 'tool_input_start', toolCallId: callId, toolName, assistantMessageId: m1 }), t0)
      setTimeout(() => push('model.streaming', { kind: 'tool_input_delta', toolCallId: callId, delta: fullJson, assistantMessageId: m1 }), t0 + 300)
      setTimeout(() => push('model.streaming', { kind: 'tool_call', toolCallId: callId, toolName, assistantMessageId: m1, input }), t0 + 400)
      setTimeout(() => push('tool.updated', { kind: 'started', toolCallId: callId, toolName }), t0 + 450)
      setTimeout(() => push('tool.updated', {
        kind: 'result', toolCallId: callId,
        result: { success: true, content: resultText, ...(media && media.length ? { display: { media } } : {}) },
      }), t0 + 800)
      return t0 + 850
    }
    const P = 'mcp__zcgui-computer-use__'
    let t = 400
    t = runCuaTool(`call_cua_list_${Date.now()}`, `${P}list_apps`, {},
      `{"apps":[{"pid":1001,"name":"idea64","bundle_id":null,"active":true,"title":"IntelliJ IDEA - zcode-idea-plugin","icon":"a1b2c3d4e5f6"},{"pid":1002,"name":"chrome","bundle_id":null,"active":false,"title":"Google Chrome","icon":"b2c3d4e5f6a1"}]}`, undefined, t)
    t = runCuaTool(`call_cua_shot1_${Date.now()}`, `${P}get_app_state`,
      { app_ref: { pid: 1001 }, display: 0 },
      `{\n  "state_id": "s1",\n  "screen": {"display": 0, "x": 0, "y": 0, "width": 2048, "height": 1152, "image_size": "1600x900"}\n}\napp: pid=1001 name=idea64 title=IntelliJ IDEA - zcode-idea-plugin active=true icon=a1b2c3d4e5f6`,
      [{ mimeType: 'image/png', data: png1x1 }], t)
    for (let i = 0; i < 3; i++) {
      t = runCuaTool(`call_cua_click${i}_${Date.now()}`, `${P}left_click`,
        { target: [512 + i * 40, 384], mouse_button: 'left' }, '{}', undefined, t)
    }
    t = runCuaTool(`call_cua_key_${Date.now()}`, `${P}key`, { text: 'Control_L+s' }, '{}', undefined, t)
    t = runCuaTool(`call_cua_shot2_${Date.now()}`, `${P}get_app_state`,
      { display: 0 },
      `{\n  "state_id": "s2",\n  "screen": {"display": 0, "x": 0, "y": 0, "width": 2048, "height": 1152, "image_size": "1600x900"}\n}\napp: pid=1001 name=idea64 title=IntelliJ IDEA - zcode-idea-plugin active=true icon=a1b2c3d4e5f6`,
      [{ mimeType: 'image/png', data: png1x1 }], t)
    setTimeout(() => push('model.streaming', { kind: 'text_delta', delta: '已保存（mock #cua 演示）。', assistantMessageId: m1 }), t + 200)
    setTimeout(() => push('turn.completed', { response: 'ok' }), t + 500)
    return
  }

  // send 文本 "#compactdemo"：模拟 /compact 压缩完成场景——回合结束后重拉历史时
  // 注入时间线分隔卡 + 压缩摘要消息，验收摘要卡书本图标 + 弹窗全文形态
  if (req.op === 'send' && req.text.trim() === '#compactdemo') {
    mockCompactDemo = true
    const turnId = `turn_compact_${Date.now()}`
    const msgId = `msg_compact_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    setTimeout(() => push('turn.started', { turnNumber: 1, messageId: msgId }), 150)
    setTimeout(() => push('model.streaming', { kind: 'text_delta', delta: '上下文已压缩（mock）。', assistantMessageId: msgId }), 400)
    setTimeout(() => push('turn.completed', { response: 'ok' }), 600)
    return
  }

  // send 文本 "#longuser"：模拟"用户粘贴大段内容"场景——回合结束后重拉历史时
  // 注入一条长用户消息（45 行），验收聊天区长用户消息默认折叠 + 弹窗全文
  if (req.op === 'send' && req.text.trim() === '#longuser') {
    mockLongUserDemo = true
    const turnId = `turn_longuser_${Date.now()}`
    const msgId = `msg_longuser_${Date.now()}`
    let seq = 0
    const push = (type: string, payload: Record<string, unknown>) => {
      streamListeners.forEach((fn) =>
        fn(req.sessionId, { type, seq: seq++, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload } as unknown as StreamEvent))
    }
    setTimeout(() => push('turn.started', { turnNumber: 1, messageId: msgId }), 150)
    setTimeout(() => push('model.streaming', { kind: 'text_delta', delta: '收到，内容已展开确认（mock）。', assistantMessageId: msgId }), 400)
    setTimeout(() => push('turn.completed', { response: 'ok' }), 600)
    return
  }

  // send：触发流式事件模拟（验收阶段 2.4 用）
  if (req.op === 'send') {
    // 先回 sendAccepted
    setTimeout(() => {
      listeners.forEach((fn) => fn({ op: 'sendAccepted', sessionId: req.sessionId, accepted: 'true' }))
    }, 100)
    // 然后推流式事件
    mockStreamTurn(req.sessionId)
    return
  }

  // subscribe：直接回 subscribed
  if (req.op === 'subscribe') {
    setTimeout(() => {
      listeners.forEach((fn) => fn({ op: 'subscribed', sessionId: req.sessionId }))
    }, 100)
    return
  }

  // stop：回 stopped
  if (req.op === 'stop') {
    setTimeout(() => {
      listeners.forEach((fn) => fn({ op: 'stopped', sessionId: req.sessionId }))
    }, 100)
    return
  }

  // mcpServerTools：延迟 1.2s 响应（浏览器验收 loading spin 态）
  if (req.op === 'mcpServerTools') {
    setTimeout(() => {
      const resp = mockResponse(req)
      if (resp) listeners.forEach((fn) => fn(resp))
    }, 1200)
    return
  }

  // 其他 op 走标准 mock 响应
  setTimeout(() => {
    const resp = mockResponse(req)
    if (resp) {
      listeners.forEach((fn) => fn(resp))
    }
  }, 200)
}

/**
 * 模拟一个完整的流式 turn（验收阶段 2.4 流式渲染用）
 * 事件序列：turn.started → reasoning_delta×N → tool.updated(scheduled→result)
 *           → text_delta×N → turn.completed
 */
function mockStreamTurn(sessionId: string): void {
  const turnId = `turn_mock_${Date.now()}`
  const msgId = `msg_stream_${Date.now()}`
  let seq = 0
  const ts = () => Date.now()

  const push = (type: string, payload: Record<string, unknown>) => {
    const event = { type, seq: seq++, sessionId, turnId, timestamp: ts(), payload }
    streamListeners.forEach((fn) => fn(sessionId, event as unknown as StreamEvent))
  }
  // 以指定会话 id 推事件（mock 子会话原生事件流，验证 childLiveMessages 实时归约）
  const pushAs = (sid: string, type: string, payload: Record<string, unknown>) => {
    const event = { type, seq: seq++, sessionId: sid, turnId, timestamp: ts(), payload }
    streamListeners.forEach((fn) => fn(sid, event as unknown as StreamEvent))
  }

  // turn.started
  setTimeout(() => push('turn.started', { turnNumber: 1, messageId: msgId }), 300)

  // ===== 子代理流式序列（验收子代理分流：主聊天只出 Agent 卡，工具进底部栏/详情弹窗）=====
  // 1) 父会话 Agent 工具调度/启动（普通事件 → 主聊天 Agent 卡 + parseAgents）
  const agentCallId = `call_sub_agent_${Date.now()}`
  setTimeout(() => push('tool.updated', {
    kind: 'scheduled',
    toolCallId: agentCallId,
    toolName: 'Agent',
    input: { description: '扫描 webview 组件依赖关系（mock 流式）', subagent_type: 'Explore', prompt: '读取 webview/src 下的组件，梳理依赖关系' },
  }), 800)
  // 1a) 生命周期通知（session.updated / kind=subagent.lifecycle）：spawned 携带
  //     childSessionId → 前端注册子会话，后续子会话原生事件流实时归约成完整对话
  const childSid = 'sess_mock_child_live'
  setTimeout(() => push('session.updated', {
    kind: 'subagent.lifecycle',
    phase: 'spawned',
    agentId: 'agent_mock_1',
    agentType: 'Explore',
    childSessionId: childSid,
    parentToolCallId: agentCallId,
    status: 'running',
  }), 850)
  setTimeout(() => push('tool.updated', { kind: 'started', toolCallId: agentCallId }), 900)
  // 1b) 子会话原生事件流（sessionId=子会话）：turn.started → AI 文本 → 工具 → turn.completed
  const childMsgId = `child_msg_${Date.now()}`
  setTimeout(() => pushAs(childSid, 'turn.started', { turnNumber: 1, messageId: childMsgId }), 950)
  const childText1 = '收到任务：梳理 webview 组件依赖。我先读取入口文件，再搜索 store 的使用位置。'
  for (let i = 0; i < 6; i++) {
    setTimeout(() => pushAs(childSid, 'model.streaming', {
      kind: 'text_delta',
      delta: childText1.slice(Math.floor(childText1.length / 6) * i, Math.floor(childText1.length / 6) * (i + 1)),
    }), 1000 + i * 90)
  }
  // 2) 子代理内部工具转发事件（source=subagent → 不进主聊天，聚合到 subagentActivities）
  //    同时推子会话原生 tool.updated（无 source 字段 → 归约进 childLiveMessages）
  const subTools = [
    { id: 'sub_read_1', name: 'Read', input: { file_path: 'webview/src/App.tsx' }, out: '（mock 子代理读取）import ChatHeader / ChatView / StatusPanel …' },
    { id: 'sub_grep_1', name: 'Grep', input: { pattern: 'useStore', path: 'webview/src' }, out: '（mock 子代理搜索）useStore.ts / StatusPanel.tsx / ToolCallCard.tsx …' },
    { id: 'sub_bash_1', name: 'Bash', input: { command: 'npm run build', description: '构建 webview 验证类型' }, out: '✓ built in 12.3s' },
  ]
  subTools.forEach((t, i) => {
    const base = 1100 + i * 550
    setTimeout(() => push('tool.updated', {
      kind: 'scheduled',
      toolCallId: `call_${t.id}`,
      toolName: t.name,
      input: t.input,
      source: 'subagent',
      parentToolCallId: agentCallId,
      agentId: 'agent_mock_1',
      agentType: 'Explore',
      childSessionId: childSid,
      childToolCallId: `child_${t.id}`,
      description: '扫描 webview 组件依赖关系（mock 流式）',
    }), base)
    setTimeout(() => pushAs(childSid, 'tool.updated', {
      kind: 'scheduled',
      toolCallId: `child_${t.id}`,
      toolName: t.name,
      input: t.input,
    }), base + 10)
    setTimeout(() => push('tool.updated', {
      kind: 'started', toolCallId: `call_${t.id}`, source: 'subagent', parentToolCallId: agentCallId,
      agentId: 'agent_mock_1', childSessionId: childSid,
    }), base + 80)
    setTimeout(() => pushAs(childSid, 'tool.updated', {
      kind: 'started', toolCallId: `child_${t.id}`,
    }), base + 90)
    setTimeout(() => push('tool.updated', {
      kind: 'result',
      toolCallId: `call_${t.id}`,
      result: { success: true, content: t.out },
      source: 'subagent',
      parentToolCallId: agentCallId,
      agentId: 'agent_mock_1',
      childSessionId: childSid,
    }), base + 380)
    setTimeout(() => pushAs(childSid, 'tool.updated', {
      kind: 'result',
      toolCallId: `child_${t.id}`,
      result: { success: true, content: t.out },
    }), base + 390)
  })
  // 2b) 子会话 AI 总结文本 + turn 结束
  const childText2 = '三个工具执行完毕：App.tsx 是组合根，StatusPanel/ToolCallCard 都直接订阅 useStore，无循环依赖。'
  for (let i = 0; i < 6; i++) {
    setTimeout(() => pushAs(childSid, 'model.streaming', {
      kind: 'text_delta',
      delta: childText2.slice(Math.floor(childText2.length / 6) * i, Math.floor(childText2.length / 6) * (i + 1)),
    }), 2800 + i * 90)
  }
  setTimeout(() => pushAs(childSid, 'turn.completed', {}), 3400)
  // 3) 父会话 Agent 工具收尾（普通事件 → 主聊天 Agent 卡完成 + 活动标记完成）
  setTimeout(() => push('tool.updated', {
    kind: 'result',
    toolCallId: agentCallId,
    result: { success: true, content: '## 子代理报告（mock 流式）\n\n扫描完成：共 3 个工具调用，组件依赖关系已梳理。' },
  }), 3600)
  // 3a) 生命周期通知：stopped（详情弹窗开着 → 自动拉权威全量替换实时流）
  setTimeout(() => push('session.updated', {
    kind: 'subagent.lifecycle',
    phase: 'stopped',
    agentId: 'agent_mock_1',
    agentType: 'Explore',
    childSessionId: childSid,
    parentToolCallId: agentCallId,
    status: 'completed',
  }), 3700)
  // ===== 子代理流式序列结束 =====

  // 模拟 ZCode 自动进计划模式（reasoning 期间推 state.updated → 验收 UI 模式跟随）
  setTimeout(() => push('state.updated', {
    reason: 'mode_changed',
    patch: { mode: { current: 'plan' } },
  }), 1200)

  // reasoning_delta（模拟思考，长文本验证流式时自动滚底）
  const reasoningText =
    '（mock 流式）用户问了一个问题，让我思考一下该怎么回答。' +
    '这个问题涉及多个方面：首先是技术选型，需要考虑生态成熟度、团队熟悉度和长期维护成本；' +
    '其次是架构设计，包括模块划分、接口定义和数据流方向，好的架构应该让变化点局部化；' +
    '然后是性能考量，从缓存策略、批量处理到异步化，每一步优化都要有数据支撑；' +
    '最后是测试策略，单元测试覆盖核心逻辑、集成测试验证模块协作、端到端测试保障关键路径。'.repeat(6)
  let rIdx = 0
  const reasoningTimer = setInterval(() => {
    if (rIdx >= reasoningText.length) {
      clearInterval(reasoningTimer)
      return
    }
    push('model.streaming', { kind: 'reasoning_delta', delta: reasoningText.slice(rIdx, rIdx + 3) })
    rIdx += 3
  }, 80)

  // text_delta（模拟正文，在 reasoning 后）
  const fullText = '## 这是流式回复\n\n我正在**逐字生成**这段回复，用来验收流式渲染效果。\n\n```typescript\nconst x: number = 42\n```\n\n- 列表项一\n- 列表项二\n'
  let tIdx = 0
  let textStarted = false
  const textTimer = setInterval(() => {
    if (!textStarted) {
      if (rIdx < reasoningText.length) return // 等 reasoning 结束
      textStarted = true
    }
    if (tIdx >= fullText.length) {
      clearInterval(textTimer)
      // 模拟计划完成自动退出计划模式（切回 yolo）
      setTimeout(() => push('state.updated', {
        reason: 'mode_changed',
        patch: { mode: { current: 'yolo' } },
      }), 150)
      // turn.completed
      setTimeout(() => push('turn.completed', {
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150, cacheReadTokens: 0 },
      }), 400)
      return
    }
    push('model.streaming', { kind: 'text_delta', delta: fullText.slice(tIdx, tIdx + 2) })
    tIdx += 2
  }, 50)
}

/** 模型管理 mock 状态（可变）：模拟 config.json 的 provider 注册表，切换写回后就地翻转 enabled */
let _mockProviders: import('../types/messages').ModelManageProvider[] | null = null
function mockModelProviders(): import('../types/messages').ModelManageProvider[] {
  if (!_mockProviders) {
    _mockProviders = [
      {
        providerId: 'builtin:bigmodel-coding-plan',
        providerName: 'BigModel - Coding Plan',
        plan: 'personal',
        via: 'selected',
        baseURL: 'https://open.bigmodel.cn/api/anthropic',
        enabled: true,
        models: [
          { modelId: 'GLM-5.3', modelName: 'GLM-5.3', contextWindow: 1000000, maxOutput: 128000 },
          { modelId: 'GLM-5-Turbo', modelName: 'glm-5-turbo', contextWindow: 204800, maxOutput: 128000 },
        ],
      },
      {
        providerId: 'builtin:bigmodel-start-plan',
        providerName: 'BigModel - Coding Plan',
        plan: 'trial',
        baseURL: 'https://zcode.z.ai/api/v1/zcode-plan/anthropic',
        enabled: false,
        models: [
          { modelId: 'glm-5.3', modelName: 'glm-5.3', contextWindow: 1000000, maxOutput: 128000 },
          { modelId: 'glm-5-turbo', modelName: 'glm-5-turbo', contextWindow: 204800, maxOutput: 128000 },
        ],
      },
      {
        providerId: '27d2ecde-5da2-43bd-b2d8-dae985bfaf8f',
        providerName: 'DeepSeek',
        baseURL: 'https://api.deepseek.com/anthropic',
        enabled: true,
        models: [
          { modelId: 'deepseek-v4-flash', modelName: 'deepseek-v4-flash', contextWindow: 1000000, maxOutput: 384000 },
        ],
      },
    ]
  }
  return _mockProviders
}

/** dev mock：插件市场状态（模块级有状态，安装/启停/卸载后列表即时反映）*/
const _mockInstalledPlugins = new Set<string>(['zcode-guide@zcode-plugins-official'])
const _mockDisabledPlugins = new Set<string>()
/** dev mock：MCP 启停覆盖（键 scope:name），模拟写 config enabled 后重拉生效 */
const _mockDisabledMcp = new Set<string>()

function mockPluginsOverview(): import('../types/messages').PluginsOverviewData {
  const available: import('../types/messages').PluginAvailableSummary[] = [
    {
      id: 'zcode-guide@zcode-plugins-official', name: 'zcode-guide', marketplace: 'zcode-plugins-official',
      description: 'ZCode usage guide and diagnostics', version: '0.1.0',
      installed: _mockInstalledPlugins.has('zcode-guide@zcode-plugins-official'),
      componentTypes: ['skill'], listing: {
        displayName: 'ZCode Guide', displayNameI18n: { en: 'ZCode Guide', 'zh-CN': 'ZCode 指南' },
        descriptionI18n: { en: 'ZCode usage guide and diagnostics', 'zh-CN': 'ZCode 使用指南与诊断' },
        category: 'utilities', publisherType: 'official',
      },
    },
    {
      id: 'github@zcode-plugins-official', name: 'github', marketplace: 'zcode-plugins-official',
      description: 'GitHub CLI workflows for commits, pull requests, issues, releases and Actions',
      version: '1.2.0', installed: _mockInstalledPlugins.has('github@zcode-plugins-official'),
      componentTypes: ['skill', 'command', 'mcp'], listing: {
        displayName: 'GitHub', category: 'developer-tools', publisherType: 'official',
        descriptionI18n: {
          en: 'GitHub CLI workflows for commits, pull requests, issues, releases and Actions',
          'zh-CN': '基于 GitHub CLI 的工作流，覆盖提交、Pull Request、Issue、Release、Actions 等',
        },
      },
    },
    {
      id: 'mimosa@zcode-plugins-official', name: 'mimosa', marketplace: 'zcode-plugins-official',
      description: 'Local-first security guardrails for ZCode', version: '1.0.4',
      installed: _mockInstalledPlugins.has('mimosa@zcode-plugins-official'),
      componentTypes: ['skill'], listing: {
        displayName: 'Code Security Protection',
        displayNameI18n: { en: 'Code Security Protection', 'zh-CN': '代码安全防护' },
        descriptionI18n: {
          en: 'Local-first security guardrails for ZCode',
          'zh-CN': '面向 ZCode 的本地优先代码安全防线',
        },
        category: 'developer-tools', publisherType: 'official',
      },
    },
    {
      id: 'excalidraw@zcode-plugins-official', name: 'excalidraw', marketplace: 'zcode-plugins-official',
      description: 'Create and edit diagrams with Excalidraw', version: '0.2.3',
      installed: _mockInstalledPlugins.has('excalidraw@zcode-plugins-official'),
      componentTypes: ['ui'], listing: { displayName: 'Excalidraw', category: 'productivity', publisherType: 'community' },
    },
    {
      id: 'presentations@zcode-plugins-official', name: 'presentations', marketplace: 'zcode-plugins-official',
      description: 'Create and review presentation documents', version: '0.1.0',
      installed: _mockInstalledPlugins.has('presentations@zcode-plugins-official'),
      componentTypes: ['ui'], listing: {
        displayName: '演示文档', displayNameI18n: { en: 'Presentations', 'zh-CN': '演示文档' },
        descriptionI18n: { en: 'Create and review presentation documents', 'zh-CN': '创建、编辑与审阅演示文档' },
        icon: 'https://cdn-zcode.z.ai/zcode/official-plugin/assets/presentations/icon.png',
        category: 'productivity', publisherType: 'official',
      },
    },
    {
      id: 'wind@zcode-plugins-official', name: 'wind', marketplace: 'zcode-plugins-official',
      description: 'Wind financial terminal data', version: '0.2.0',
      installed: _mockInstalledPlugins.has('wind@zcode-plugins-official'),
      componentTypes: ['mcp'], listing: {
        displayName: 'Wind 万得', displayNameI18n: { en: 'Wind', 'zh-CN': 'Wind 万得' },
        descriptionI18n: { en: 'Wind financial terminal data', 'zh-CN': '万得金融终端数据' },
        category: 'finance', publisherType: 'official',
      },
    },
    {
      id: 'hyper3d-3d@zcode-plugins-official', name: 'hyper3d-3d', marketplace: 'zcode-plugins-official',
      description: 'Generate 3D models from text or reference images', version: '0.1.0',
      installed: _mockInstalledPlugins.has('hyper3d-3d@zcode-plugins-official'),
      componentTypes: ['skill', 'mcp'], listing: {
        displayName: 'Hyper3D',
        descriptionI18n: {
          en: 'Generate 3D models from text or reference images',
          'zh-CN': '根据文字或参考图片生成 3D 模型',
        },
        category: '游戏/3D', publisherType: 'official',
      },
    },
    {
      id: 'browser-use@zcode-plugins-official', name: 'browser-use', marketplace: 'zcode-plugins-official',
      description: 'Built-in browser automation runtime', version: '0.5.3',
      installed: false, componentTypes: ['skill', 'mcp'], listing: {
        displayName: 'Browser Use',
        displayNameI18n: { en: 'Browser Use', 'zh-CN': '浏览器操作' },
        descriptionI18n: {
          en: 'Operate the built-in ZCode browser, inspect pages and verify interactions.',
          'zh-CN': '操作 ZCode 内置浏览器，检查网页并验证交互',
        },
        icon: 'https://cdn-zcode.z.ai/zcode/official-plugin/assets/browser-use/icon.png',
        category: 'productivity', publisherType: 'official',
      },
    },
    {
      id: 'image-generation@zcode-plugins-official', name: 'image-generation', marketplace: 'zcode-plugins-official',
      description: 'Official ZCode image generation', version: '0.1.2', installed: false,
      componentTypes: ['skill', 'mcp'], listing: {
        displayName: 'Seedream', displayNameI18n: { en: 'Seedream', 'zh-CN': 'Seedream' },
        descriptionI18n: {
          en: 'Create an image from text, or edit one reference image',
          'zh-CN': '用文字生成图片，或按一张参考图改图',
        },
        icon: 'https://cdn-zcode.z.ai/zcode/official-plugin/assets/image-generation/icon.png',
        category: 'utilities', publisherType: 'official',
      },
    },
    {
      id: 'pdf@claude-plugins-official', name: 'pdf', marketplace: 'claude-plugins-official',
      description: 'Create, edit and review PDF documents', version: '0.1.0',
      installed: _mockInstalledPlugins.has('pdf@claude-plugins-official'),
      componentTypes: ['skill'], listing: { displayName: 'PDF', category: 'productivity' },
    },
  ]
  const installed: import('../types/messages').PluginInstalledSummary[] = available
    .filter((p) => _mockInstalledPlugins.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      marketplace: p.marketplace,
      description: p.description,
      version: p.version,
      enabled: !_mockDisabledPlugins.has(p.id),
      scope: 'user',
      componentTypes: p.componentTypes,
      ...(p.name === 'github' ? { updateStatus: 'update-available' as const, latestVersion: '1.3.0' } : {}),
      listing: p.listing,
    }))
  return {
    marketplaces: [
      { id: 'zcode-plugins-official', name: 'zcode-plugins-official', description: 'Official ZCode plugins marketplace', pluginCount: 7, isOfficial: true },
      { id: 'claude-plugins-official', name: 'claude-plugins-official', description: 'Claude Code extensions', pluginCount: 1, isOfficial: true },
    ],
    availablePlugins: available,
    installedPlugins: installed,
    restorableBuiltins: [],
    diagnostics: [],
    // plugins/list 投影（dev mock）：非 cache 源 = 内置，随 CLI 自带
    plugins: [
      {
        id: 'browser-use@zcode-plugins-official', name: 'browser-use',
        description: 'Built-in browser automation runtime', version: '0.5.3',
        enabled: true, source: 'official', marketplace: 'zcode-plugins-official', author: 'Z.ai',
      },
      {
        id: 'presentations@zcode-plugins-official', name: 'presentations',
        description: 'Create and review presentation documents', version: '0.1.0',
        enabled: false, source: 'official', marketplace: 'zcode-plugins-official', author: 'Z.ai',
      },
      {
        id: 'zcode-guide@zcode-plugins-official', name: 'zcode-guide',
        description: 'ZCode usage guide and diagnostics', version: '0.1.0',
        enabled: true, source: 'cache', marketplace: 'zcode-plugins-official', author: 'Z.ai',
      },
    ],
    capability: { supported: true },
  }
}

/** dev mock：插件内新增的自定义 MCP 服务器（模块级有状态，listMcpServers 时合并展示）*/
const mockCustomMcpServers: import('../types/messages').McpServerInfo[] = [
  // 预置一台 untrusted（验信任按钮全流程：信任→翻转 disconnected）
  {
    name: 'untrusted-demo', scope: 'project', transport: 'http', url: 'https://mcp.example.com/gated',
    enabled: true, configPath: 'G:\\mock\\project\\.zcode\\config.json', status: 'untrusted', toolCount: 0,
    trustReview: { declarationDigest: 'a'.repeat(64), sourcePaths: ['G:\\mock\\project\\.zcode\\config.json'], display: 'untrusted-demo', trusted: false, configuredEnabled: true, transport: 'http' },
  },
]

function mockResponse(req: JavaRequest): JavaResponse | null {
  switch (req.op) {
    case 'listSessions':
      return { op: 'listSessions', sessions: mockSessions }
    case 'getLinkedWorkspaces':
      // mock：预置一条关联目录（chips 行 dev 可见可切）
      return { op: 'linkedWorkspaces', workspaces: ['G:/mock-linked/other-project'] }
    case 'worktreeState':
      // mock：能力支持 + git ok（待命条 dev 可见）
      return { op: 'worktreeState', supported: true, gitOk: true }
    case 'getProjectPath':
      // mock：对齐 mockSessions 的 workspacePath——mock 态无 Java 注入（__ZCODE_WORKSPACE__
      // 恒空），不回这条则 projectPath 空串固化、徽标「本项目不显示」判等失真
      return { op: 'projectPath', workspacePath: 'G:\\mock' }
    case 'addLinkedWorkspace':
      // mock：模拟 FileChooser 选中目录并直接切过去
      return { op: 'linkedWorkspaces', workspaces: ['G:/mock-linked/other-project', 'E:/mock-linked/lab-sdk'], added: 'E:/mock-linked/lab-sdk' }
    case 'removeLinkedWorkspace':
      return { op: 'linkedWorkspaces', workspaces: [] }
    case 'reorderLinkedWorkspaces':
      // mock：原样回显（dev 态拖动即时生效，与真实「校验落盘→广播」的收敛结果一致）
      return { op: 'linkedWorkspaces', workspaces: req.workspaces }
    case 'scheduledList':
      // mock：空定时列表（形状对齐 Java buildListMessage；此前缺分支会在 dev/mock 态
      // 弹「mock 不支持 op」误报——init 的桥就绪分支每次都发它）
      return { op: 'scheduledList', ts: Date.now(), items: [], fired: [] }
    case 'listArchivedSessions':
      return { op: 'archivedSessions', sessions: mockArchivedSessions }
    case 'backgroundBashOutput': {
      // mock：running 态假输出（组件轮询到终态停止——这里恒 running 会一直轮询，
      // 与真实 running 任务行为一致，关闭面板即停）
      return {
        op: 'backgroundBashOutputResult',
        sessionId: req.sessionId,
        workId: req.workId,
        result: {
          kind: 'output',
          workId: req.workId,
          status: 'running',
          output: `[mock] 后台任务输出快照 workId=${req.workId}\n编译中... 42%\n（每秒刷新一次，来自 mock 桥）`,
          truncated: false,
          outputPath: '/tmp/zcode-mock/background-output.log',
        },
      }
    }
    case 'cancelBackgroundWork': {
      // mock：翻转状态并重推投影事件（模拟服务端收敛；真实链路取消后条目转 cancelled
      // 或消失，badge 随 totalCount 归零）
      mockBgWorks = mockBgWorks.map((w) =>
        (w as { workId: string }).workId === req.workId ? { ...w, status: 'cancelled', endedAt: Date.now() } : w,
      )
      const works = mockBgWorks
      setTimeout(() => {
        streamListeners.forEach((fn) =>
          fn(req.sessionId, { type: 'backgroundWorks', seq: 0, sessionId: req.sessionId, turnId: null, timestamp: Date.now(), payload: { works } } as unknown as StreamEvent))
      }, 200)
      return { op: 'backgroundWorkCancelled', sessionId: req.sessionId, workId: req.workId, status: 'accepted' }
    }
    case 'listPinnedSessions':
      // mock：预置一个置顶会话方便 dev 验收置顶排序（生产权威源=tasks-index.sqlite）
      return { op: 'pinnedSessions', pinned: mockPinnedSessions }
    case 'listUnreadSessions':
      // mock：预置一个未读会话方便 dev 验收蓝点（生产权威源=tasks-index.sqlite unread_at）
      return { op: 'sessionUnreads', unread: mockSessions.length > 1 ? [mockSessions[1].sessionId] : [] }
    case 'setSessionPinned': {
      // mock：内存集翻转后直接以广播形状应答（store 对 pinnedSessions/sessionPinsChanged 同形覆盖；
      // 生产是 Java 写库后全标签广播，此处单标签无广播通道，应答即校正）
      const sid = req.sessionId
      mockPinnedSessions = req.pinned
        ? [...new Set([...mockPinnedSessions, sid])]
        : mockPinnedSessions.filter((id) => id !== sid)
      return { op: 'sessionPinsChanged', pinned: mockPinnedSessions }
    }
    case 'archiveSession':
      return { op: 'sessionArchived', sessionId: req.sessionId }
    case 'restoreSession':
      return { op: 'sessionRestored', sessionId: req.sessionId }
    case 'zoomQuery': {
      // mock：dev 浏览器无 CEF zoom level，以加载时刻 dPR 为基线的相对倍率充当
      // 百分比（数值近似真实浏览器缩放，toast 链路可完整验收；zoomReset 无真实
      // 缩放可复原，仅回当前值）
      const base = mockDprBaseline || 1
      return { op: 'zoomLevel', percent: Math.round(((window.devicePixelRatio || 1) / base) * 100) }
    }
    case 'zoomReset': {
      const base = mockDprBaseline || 1
      return { op: 'zoomLevel', percent: Math.round(((window.devicePixelRatio || 1) / base) * 100) }
    }
    case 'deleteArchivedSession':
      return { op: 'sessionArchiveDeleted', sessionId: req.sessionId }
    case 'getAutoArchiveConfig':
      return { op: 'autoArchiveConfig', enabled: true, olderThanDays: 7, lastSweepAt: Date.now() - 20 * 60_000 }
    case 'setAutoArchiveConfig':
      return { op: 'autoArchiveConfigChanged', enabled: req.enabled, olderThanDays: req.olderThanDays }
    case 'getAutoArchiveRecords':
      return { op: 'autoArchiveRecords', records: mockArchiveRecords }
    case 'runAutoArchiveNow':
      return { op: 'autoArchiveRan', count: 2, lastSweepAt: Date.now(), records: mockArchiveRecords }
    case 'locateSession':
      // mock：固定无宿主标签，让「覆盖当前标签页 / 新标签页打开」弹窗在 dev 可验收
      return { op: 'sessionTabLocated', sessionId: req.sessionId, found: false }
    case 'listOpenSessions':
      // mock：dev 单标签环境，无"已在其他标签打开"项
      return { op: 'openSessions', tabs: [] }
    case 'copyImage':
      // mock：模拟 Java 系统剪贴板写入成功
      return { op: 'imageCopied', ok: true }
    case 'vizOpen':
      // mock：回样例片段走 html 通道（同 singlefile 降级形态，srcdoc 渲染链路 dev 可验收）
      return {
        op: 'vizOpenResult',
        path: req.path,
        ok: true,
        html: `<h3>（mock）内联可视化</h3><p class="text-muted">${String(req.path).replace(
          /[&<>]/g,
          (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c,
        )}</p>`,
      }
    case 'openExternal':
      // mock：生产走 Java BrowserUtil 调系统浏览器，dev 浏览器环境退化为新标签页打开
      window.open(req.url || GITHUB_REPO_URL, '_blank')
      return { op: 'externalOpened' }
    case 'listModels':
      // 模拟 ~/.zcode/v2/config.json 的 provider 注册表（验收模型下拉用；内置套餐带 plan 标记；
      // limit.context/output 与生产 handleListModels 同口径，悬停 tooltip 可验上下文窗口行）
      return {
        op: 'models',
        models: [
          { providerId: 'builtin:bigmodel-coding-plan', providerName: 'BigModel - Coding Plan', plan: 'personal', modelId: 'GLM-5.3', modelName: 'GLM-5.3', contextWindow: 1000000, maxOutput: 128000 },
          { providerId: 'builtin:bigmodel-coding-plan', providerName: 'BigModel - Coding Plan', plan: 'personal', modelId: 'GLM-5-Turbo', modelName: 'glm-5-turbo', contextWindow: 204800, maxOutput: 128000 },
          { providerId: 'builtin:bigmodel-start-plan', providerName: 'BigModel - Coding Plan', plan: 'trial', modelId: 'glm-5.3', modelName: 'glm-5.3', contextWindow: 1000000, maxOutput: 128000 },
          { providerId: '27d2ecde-5da2-43bd-b2d8-dae985bfaf8f', providerName: 'DeepSeek', modelId: 'deepseek-v4-flash', modelName: 'deepseek-v4-flash', contextWindow: 1000000, maxOutput: 384000 },
        ],
      }
    case 'modelToggleProvider': {
      // mock：NEW 代内置/账号与自定义渠道都可就地翻转（生产：内置/账号写 personal
      // overlay visibility，自定义写 rule.enabled；读侧重新读取反映变更）
      const changes: { providerId: string; enabled: boolean }[] = [
        { providerId: req.providerId, enabled: req.enabled },
      ]
      mockModelProviders().forEach((p) => {
        const c = changes.find((x) => x.providerId === p.providerId)
        if (c) p.enabled = c.enabled
      })
      return { op: 'modelToggled', changes }
    }
    case 'modelToggleModel': {
      // mock：账号渠道只读（生产 handler 同口径拒绝），个人渠道就地翻转模型 enabled
      if (req.providerId.startsWith('account:')) {
        return { op: 'error', message: '账号渠道的模型开关暂不支持，请在 ZCode 客户端中切换后回来刷新' }
      }
      const changes = [{ providerId: req.providerId, modelId: req.modelId, enabled: req.enabled }]
      mockModelProviders().forEach((p) => {
        if (p.providerId !== req.providerId) return
        p.models.forEach((m) => {
          if (m.modelId === req.modelId) m.enabled = req.enabled
        })
      })
      return { op: 'modelToggled', changes }
    }
    case 'modelSetProviderKey': {
      // mock：与生产同口径——写覆盖表（内存模拟 ~/.zcgui/config.json），内置渠道生效
      mockModelProviders().forEach((p) => {
        if (p.providerId === req.providerId) p.customKey = !!req.apiKey
      })
      return { op: 'modelSetProviderKey', ok: true, providerId: req.providerId, cleared: !req.apiKey }
    }
    case 'modelAddProvider': {
      // mock：与生产同口径——UUID 作 providerId 写入注册表（内存模拟 config.json）
      const id = `mock-${Math.random().toString(36).slice(2, 10)}`
      mockModelProviders().push({
        providerId: id,
        providerName: req.draft.name,
        baseURL: req.draft.baseURL,
        enabled: true,
        models: req.draft.models.map((m) => ({
          modelId: m.modelId,
          modelName: m.modelId,
          contextWindow: m.context,
          maxOutput: m.output,
          supportsImages: m.images || undefined,
          supportsVideo: m.video || undefined,
          supportsPdf: m.pdf || undefined,
        })),
      })
      return { op: 'modelProviderSaved', ok: true, action: 'add', providerId: id }
    }
    case 'modelUpdateProvider': {
      // mock：与生产同口径——builtin 拒绝；字段缺省不变、apiKey null=不变 空串=清除、models 整表替换
      const p = mockModelProviders().find((x) => x.providerId === req.providerId)
      if (!p) return { op: 'modelProviderSaved', ok: false, action: 'update', providerId: req.providerId, error: `渠道不存在: ${req.providerId}` }
      p.providerName = req.draft.name || p.providerName
      p.baseURL = req.draft.baseURL || p.baseURL
      p.models = req.draft.models.map((m) => ({
        modelId: m.modelId,
        modelName: m.modelId,
        contextWindow: m.context,
        maxOutput: m.output,
        supportsImages: m.images || undefined,
        supportsVideo: m.video || undefined,
        supportsPdf: m.pdf || undefined,
      }))
      return { op: 'modelProviderSaved', ok: true, action: 'update', providerId: req.providerId }
    }
    case 'modelRemoveProvider': {
      const idx = mockModelProviders().findIndex((x) => x.providerId === req.providerId)
      if (idx < 0) return { op: 'modelProviderSaved', ok: false, action: 'remove', providerId: req.providerId, error: `渠道不存在: ${req.providerId}` }
      mockModelProviders().splice(idx, 1)
      return { op: 'modelProviderSaved', ok: true, action: 'remove', providerId: req.providerId }
    }
    case 'modelManageList':
      // 模拟设置页「模型管理」结构（与生产同口径：内置渠道只返回生效的，第三方含
      // disabled 标记；mockModelProviders 可变，第三方切换写回后重新读取反映变更）。
      // remigrate=true 让开发模式也能看到「迁移内置渠道」入口
      return {
        op: 'modelManage',
        configPath: 'C:\\Users\\dev\\.zcode\\v2\\config.json',
        remigrate: true,
        providers: JSON.parse(
          JSON.stringify(mockModelProviders()),
        ),
      }
    case 'modelRemigrateBuiltins':
      return { op: 'modelRemigrated', ok: true, migrated: ['BigModel Coding Plan'] }
    case 'pluginsOverview':
      return { op: 'pluginsOverview', supported: true, data: mockPluginsOverview() }
    case 'pluginMeta': {
      // mock：从 overview 投影插件展示元数据（与生产 Kotlin 投影同口径）
      const ov = mockPluginsOverview()
      const seen = new Set<string>()
      const meta: import('../types/messages').PluginMetaInfo[] = []
      for (const p of [...ov.installedPlugins, ...ov.availablePlugins]) {
        if (seen.has(p.name)) continue
        seen.add(p.name)
        meta.push({
          name: p.name,
          marketplace: p.marketplace,
          displayName: p.listing?.displayName,
          displayNameI18n: p.listing?.displayNameI18n,
          icon: p.listing?.icon,
        })
      }
      return { op: 'pluginMeta', meta }
    }
    case 'pluginsDescribe': {
      // mock：按插件名返回组件明细（真实 CLI 从清单/磁盘解析；这里给代表性样本）
      const fixtures: Record<string, import('../types/messages').PluginsDescribeData> = {
        'browser-use': {
          components: [
            { kind: 'mcp', items: [{ name: 'browser' }] },
            {
              kind: 'skill',
              items: [
                {
                  name: 'control-browser',
                  description: '操作 ZCode 内置浏览器：打开、导航、点击、截图与验证页面状态',
                },
              ],
            },
          ],
          metadata: { author: 'Z.ai' },
        },
        'image-generation': {
          components: [
            { kind: 'mcp', items: [{ name: 'image_generation' }] },
            {
              kind: 'skill',
              items: [
                {
                  name: 'generate-image',
                  description: '用文字生成图片，或按一张参考图改图，结果保存到工作区',
                },
              ],
            },
          ],
          metadata: { author: 'Z.ai' },
        },
        pdf: {
          components: [
            {
              kind: 'skill',
              items: [
                {
                  name: 'pdf',
                  description:
                    'Create, edit and review PDF documents end-to-end: extract text, split, merge, fill forms',
                },
              ],
            },
          ],
          metadata: { author: 'Anthropic' },
        },
        github: {
          components: [
            { kind: 'mcp', items: [{ name: 'github' }] },
            { kind: 'command', items: [{ name: 'pr', description: '创建/更新 Pull Request' }] },
            { kind: 'skill', items: [{ name: 'gh-workflow', description: 'GitHub CLI 工作流' }] },
          ],
          metadata: { author: 'Z.ai' },
        },
      }
      return {
        op: 'pluginsDescribe',
        pluginName: req.pluginName,
        ok: true,
        result: fixtures[req.pluginName] ?? { components: [], metadata: { author: 'Z.ai' } },
      }
    }
    case 'pluginsInstall': {
      _mockInstalledPlugins.add(`${req.pluginName}@${req.marketplace}`)
      return { op: 'pluginsOperation', action: 'install', ok: true }
    }
    case 'pluginsSetEnabled': {
      if (req.enabled) _mockDisabledPlugins.delete(req.pluginId)
      else _mockDisabledPlugins.add(req.pluginId)
      return { op: 'pluginsOperation', action: 'setEnabled', ok: true }
    }
    case 'pluginsUninstall': {
      _mockInstalledPlugins.delete(req.pluginId)
      _mockDisabledPlugins.delete(req.pluginId)
      return { op: 'pluginsOperation', action: 'uninstall', ok: true }
    }
    case 'pluginsUpdate':
      return { op: 'pluginsOperation', action: 'update', ok: true }
    case 'pluginsRestoreBuiltin':
      return { op: 'pluginsOperation', action: 'restoreBuiltin', ok: true }
    case 'pluginsCancelOperation':
      // mock：安装/启停为同步即回，这里恒回 cancelled=true 供 UI 验取消流程
      return { op: 'pluginsOperationCancelled', cancelled: true }
    case 'browserConfig':
      // mock：dev 预览浏览器控制卡（真实判据 = Java 侧 cache 扫描 + config.json；
      // 启停复用上面的 pluginsSetEnabled mock 状态，切完重拉即可看到翻转）
      return {
        op: 'browserConfig',
        browserControlEnabled: !_mockDisabledPlugins.has('browser-use@zcode-plugins-official'),
        pluginInstalled: true,
      }
    case 'getUsage':
      // mock：27.9% 上下文使用率（与真实场景接近）；带 7 类构成供弹层/明细预览
      return {
        op: 'usage',
        sessionId: req.sessionId,
        used: 278937,
        size: 1000000,
        hitRate: 0.988,
        breakdown: [
          { source: 'messages', chars: 620000 },
          { source: 'system_tool_schemas', chars: 180000 },
          { source: 'mcp_tool_schemas', chars: 90000 },
          { source: 'skills', chars: 30000 },
          { source: 'system_prompt', chars: 50000 },
          { source: 'tool_prompt', chars: 20000 },
          { source: 'meta_user_context', chars: 8000 },
        ],
      }
    case 'getSessionDebug':
      // mock：生成速度/缓存聚合（圆环弹层 TPS、明细缓存卡）
      return {
        op: 'sessionDebug',
        sessionId: req.sessionId,
        rounds: [
          { requestIndex: 0, requestId: 'r0', recordedAt: Date.now() - 60_000, usage: { inputTokens: 240000, outputTokens: 1200, totalTokens: 241200, reasoningTokens: 200, cachedInputTokens: 220000 }, hitRate: 0.92, generationDurationMs: 9000, tokensPerSecond: 133.3 },
          { requestIndex: 1, requestId: 'r1', recordedAt: Date.now() - 30_000, usage: { inputTokens: 248000, outputTokens: 900, totalTokens: 248900, reasoningTokens: 120, cachedInputTokens: 232000 }, hitRate: 0.94, generationDurationMs: 7000, tokensPerSecond: 128.6 },
        ],
        cache: {
          hitRateRequestCount: 2,
          totalInputTokens: 488000,
          totalCacheReadTokens: 452000,
          hitRate: 0.926,
        },
      }
    case 'getSessionUsage':
      // mock：当前会话累计 token（圆环弹层「本会话用量」）
      return {
        op: 'sessionUsage',
        sessionId: req.sessionId,
        data: {
          sessionId: req.sessionId,
          totalTokens: 285600,
          inputTokens: 271200,
          outputTokens: 14400,
          reasoningTokens: 3200,
          cacheCreationTokens: 1200,
          cacheReadTokens: 198000,
          modelRequestCount: 46,
          modelErrorCount: 1,
        },
      }
    case 'getTurnUsage':
      // mock：逐轮用量（上下文明细「逐轮」页可验状态/TTFT/耗时/TPS/重试/工具错误）
      return {
        op: 'turnUsage',
        sessionId: req.sessionId,
        data: {
          sessionId: req.sessionId,
          turns: Array.from({ length: 6 }, (_, i) => {
            const output = 1200 + i * 380
            const genMs = 9000 + i * 1100
            const status = i === 0 ? 'cancelled' : i === 3 ? 'error' : 'completed'
            return {
              turnId: `turn_mock_${i}`,
              userMessageId: `msg_mock_user_${i}`,
              status,
              startedAt: Date.now() - (i + 1) * 23 * 60_000,
              completedAt: Date.now() - (i + 1) * 23 * 60_000 + genMs + 6000,
              durationMs: genMs + 6000 + i * 4000,
              timeToFirstTokenMs: 800 + i * 260,
              modelRequestCount: 6 + i * 3,
              modelRetryCount: i === 3 ? 2 : 0,
              toolCallCount: 4 + i * 2,
              toolErrorCount: i === 3 ? 1 : 0,
              inputTokens: 32000 + i * 18000,
              outputTokens: output,
              reasoningTokens: Math.round(output * 0.2),
              cacheCreationTokens: 800 + i * 200,
              cacheReadTokens: 24000 + i * 12000,
              totalTokens: 32000 + i * 18000 + output,
              errorType: i === 3 ? 'unknown_error' : null,
              generationOutputTokens: output,
              generationMs: genMs,
            }
          }),
          models: [
            { modelId: 'GLM-5.3', providerId: 'builtin:bigmodel-coding-plan', requests: 42, inputTokens: 812000, outputTokens: 28400, cacheReadTokens: 742000, cacheCreationTokens: 3200, reasoningTokens: 6100, errorCount: 1, generationOutputTokens: 28400, generationMs: 198000 },
            { modelId: 'deepseek-v4-flash', providerId: 'deepseek', requests: 18, inputTokens: 268000, outputTokens: 9400, cacheReadTokens: 231000, cacheCreationTokens: 900, reasoningTokens: 1200, errorCount: 2, generationOutputTokens: 9400, generationMs: 71000 },
          ],
          tools: [
            { toolName: 'Read', calls: 36, errors: 0, totalDurationMs: 18400, p50Ms: 320, p95Ms: 1200 },
            { toolName: 'Bash', calls: 22, errors: 2, totalDurationMs: 96200, p50Ms: 2800, p95Ms: 14200 },
            { toolName: 'Edit', calls: 14, errors: 0, totalDurationMs: 5100, p50Ms: 260, p95Ms: 780 },
            { toolName: 'Grep', calls: 9, errors: 0, totalDurationMs: 2200, p50Ms: 180, p95Ms: 520 },
            { toolName: 'mcp__browser__snapshot', calls: 4, errors: 1, totalDurationMs: 6800, p50Ms: 1400, p95Ms: 2100 },
          ],
          errors: [
            { errorType: 'unknown_error', count: 2 },
            { errorType: 'rate_limited', count: 1 },
          ],
          timing: { ttftMs: 14800, genMs: 269000, toolMs: 128700, totalDurationMs: 478000, avgTtftMs: 1100, tps: 140.5 },
          totals: { turns: 6, requests: 60, modelErrors: 3, toolCalls: 85, toolErrors: 3 },
        },
      }
    case 'getContextComposition':
      // mock：model-io 精确构成（system/tools 规模 + 工具分组；dev 可验构成页排行）
      return {
        op: 'contextComposition',
        sessionId: req.sessionId,
        data: {
          requestId: 'req_mock_ctx',
          modelId: 'GLM-5.3',
          startedAt: new Date(Date.now() - 60_000).toISOString(),
          inputTokens: 278937,
          systemChars: 9240,
          toolCount: 5,
          tools: [
            { name: 'mcp__browser__snapshot', chars: 14800, group: 'mcp' },
            { name: 'mcp__knowledge__search', chars: 9200, group: 'mcp' },
            { name: 'Bash', chars: 4100, group: 'builtin' },
            { name: 'Read', chars: 2600, group: 'builtin' },
            { name: 'browser_click', chars: 1800, group: 'page' },
          ],
          sourceFile: '~/.zcode/cli/rollout/model-io-mock.jsonl',
        },
      }
    case 'getContextCompositionV4':
      // mock：v4 上下文组成（11 细类 + 条目；dev 可验构成页的完整分类/条目明细）
      return {
        op: 'contextCompositionV4',
        sessionId: req.sessionId,
        composition: {
          sessionId: req.sessionId,
          revision: 3,
          phase: 'request',
          measuredAt: Date.now() - 60_000,
          model: { providerId: 'bigmodel', modelId: 'GLM-5.3', contextWindow: 200000 },
          tokenMethod: 'estimated',
          estimatedTokens: 278_000,
          providerInputTokens: 278_937,
          providerContextTokens: 281_000,
          freeTokens: 0,
          categories: [
            { id: 'system_prompt', tokens: 1200, chars: 4800, items: [{ name: 'system', tokens: 1200 }] },
            { id: 'meta_user_context', tokens: 9000, chars: 36000, items: [{ name: 'AGENTS.md', tokens: 5000 }, { name: 'memories', tokens: 4000 }] },
            { id: 'skills', tokens: 5952, chars: 23808, items: [{ name: 'web-gui-tester', tokens: 276 }, { name: 'skill-creator', tokens: 266 }, { name: 'hyper3d-3d', tokens: 263 }, { name: 'dynamic-workflows', tokens: 253 }] },
            { id: 'tool_prompt', tokens: 800, chars: 3200, items: [{ name: 'tool_prompt', tokens: 800 }] },
            { id: 'system_tool_schemas', tokens: 49605, chars: 198420, items: [{ name: 'Bash', tokens: 4200 }, { name: 'Read', tokens: 2600 }, { name: 'Edit', tokens: 2200 }, { name: 'Grep', tokens: 1800 }] },
            { id: 'mcp_tool_schemas', tokens: 7366, chars: 29464, items: [{ name: 'mcp__plugin_hyper3d-3d_hyper3d_3d__submit_hyper3d_task', tokens: 2272 }, { name: 'mcp__plugin_video-generation_video_generation__generate_video', tokens: 1106 }, { name: 'mcp__node_repl__js', tokens: 947 }, { name: 'mcp__plugin_image-generation_image_generation__generate_image', tokens: 613 }] },
            { id: 'app_tool_schemas', tokens: 500, chars: 2000, items: [{ name: 'app__browser_click', tokens: 500 }] },
            { id: 'deferred_tool_schemas', tokens: 300, chars: 1200, items: [{ name: 'mcp__deferred__example', tokens: 300 }] },
            { id: 'reminders', tokens: 1400, chars: 5600, items: [{ name: 'environment', tokens: 800 }, { name: 'session_context', tokens: 600 }] },
            { id: 'compact_summary', tokens: 2000, chars: 8000, items: [{ name: 'compact_summary', tokens: 2000 }] },
            { id: 'messages', tokens: 195000, chars: 780000, items: [{ name: 'user', tokens: 40000 }, { name: 'assistant', tokens: 60000 }, { name: 'tool', tokens: 95000 }] },
          ],
        },
      }
    case 'modelFetchModels':
      // mock：渠道模型拉取（编辑弹窗可验勾选/已添加标记、上下文/输出预填）
      return {
        op: 'providerModelsFetched',
        ok: true,
        models: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-vl', 'deepseek-coder'],
        meta: { 'deepseek-chat': { context: 1_000_000, output: 65_536 } },
      }
    case 'getQuota':
      // mock：额度数据（5h 池 86% / 每周 64% / 工具调用 40%）；number 对齐官方
      // (type,unit,number) 三标准窗挑选，dev 模式可验窗口卡与横幅；provider* 模拟订阅渠道凭证提示
      return {
        op: 'quota',
        providerId: 'builtin:bigmodel-coding-plan',
        providerName: 'BigModel - Coding Plan',
        data: {
          level: 'Max',
          limits: [
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 86, currentValue: 430000, usage: 500000, nextResetTime: Date.now() + 3 * 3600 * 1000 },
            { type: 'TOKENS_LIMIT', unit: 6, percentage: 64, currentValue: 1280000, usage: 2000000, nextResetTime: Date.now() + 5 * 24 * 3600 * 1000 },
            { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 40, nextResetTime: Date.now() + 20 * 24 * 3600 * 1000 },
          ],
        },
      }
    case 'getQuotaHistory': {
      // mock：近 N 天额度采样（30 分钟一个点；3 天一个重置周期，便于验证曲线跳变与
      // 每日消耗柱重置不计负）。日期与 getModelUsage 的 mock 时间轴重叠，Token 换算可验。
      const days = req.days ?? 7
      const now = Date.now()
      const step = 30 * 60 * 1000
      const cycle = 3 * 86400_000
      const start = now - days * 86400_000
      const samples = []
      for (let ts = start; ts <= now; ts += step) {
        const pos = (ts - start) % cycle
        const weekly = Math.min(100, Math.round(2 + (pos / cycle) * 88))
        const fiveHour = Math.min(99, Math.round(20 + ((ts / step) % 60)))
        samples.push({
          ts,
          providerId: 'builtin:bigmodel-coding-plan',
          limits: [
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: fiveHour, nextResetTime: ts + 3 * 3600_000 },
            { type: 'TOKENS_LIMIT', unit: 6, percentage: weekly, nextResetTime: ts + (cycle - pos) },
            { type: 'TIME_LIMIT', unit: 5, percentage: 40 },
          ],
        })
      }
      return { op: 'quotaHistory', data: samples }
    }
    case 'getAppUsage': {
      // mock：应用用量（usage/stats 本地聚合；含第三方模型，验证徽章与曲线对齐）
      return {
        op: 'appUsage',
        data: {
          range: req.range,
          source: 'agent-db',
          generatedAt: Date.now(),
          summary: {
            totalTokens: 2856000, inputTokens: 2712000, outputTokens: 144000,
            cacheHitRate: 0.962, totalSessions: 18, totalTurns: 142,
            toolCallCount: 556, activeDays: 7,
          },
          models: [
            { modelId: 'GLM-5.2', totalTokens: 1980000, inputTokens: 1880000, outputTokens: 100000, requestCount: 96, share: 0.693 },
            { modelId: 'deepseek-v4-flash', totalTokens: 876000, inputTokens: 832000, outputTokens: 44000, requestCount: 46, share: 0.307 },
          ],
          tools: [
            { toolName: 'Bash', callCount: 148, errorCount: 3, errorRate: 0.02 },
            { toolName: 'Read', callCount: 312, errorCount: 0, errorRate: 0 },
            { toolName: 'Edit', callCount: 96, errorCount: 2, errorRate: 0.021 },
          ],
          dailyModelUsage: [
            { date: '2026-08-21', models: [{ modelId: 'GLM-5.2', totalTokens: 420000 }, { modelId: 'deepseek-v4-flash', totalTokens: 130000 }] },
            { date: '2026-08-22', models: [{ modelId: 'GLM-5.2', totalTokens: 510000 }] },
            { date: '2026-08-23', models: [{ modelId: 'GLM-5.2', totalTokens: 380000 }, { modelId: 'deepseek-v4-flash', totalTokens: 260000 }] },
            { date: '2026-08-24', models: [{ modelId: 'GLM-5.2', totalTokens: 670000 }, { modelId: 'deepseek-v4-flash', totalTokens: 486000 }] },
          ],
        },
      }
    }
    case 'getUsageByWorkspace': {
      // mock：按工作区聚合（dev 模式验表格、占比条、长路径省略与限高滚动）
      const workspaces = [
        { path: 'G:\\AI-Agent\\ZcodeRemote\\zcode-idea-plugin', requests: 1420, sessions: 96, totalTokens: 2_100_000, inputTokens: 1_980_000, outputTokens: 120_000, cacheReadTokens: 1_920_000 },
        { path: 'E:\\1-软件项目\\23-新平台部署', requests: 640, sessions: 38, totalTokens: 520_000, inputTokens: 498_000, outputTokens: 22_000, cacheReadTokens: 470_000 },
        { path: 'G:\\AI-Agent\\suiteng-ai-agent', requests: 210, sessions: 12, totalTokens: 180_000, inputTokens: 172_000, outputTokens: 8_000, cacheReadTokens: 160_000 },
        { path: 'C:\\Users\\Administrator\\IdeaProjects\\untitled3', requests: 60, sessions: 4, totalTokens: 8_400, inputTokens: 8_000, outputTokens: 400, cacheReadTokens: 600 },
        { path: 'C:\\Users\\Administrator\\AppData\\Local\\Temp\\zcode-gui-enhance-with-a-very-long-directory-name-to-check-ellipsis', requests: 3, sessions: 1, totalTokens: 240, inputTokens: 200, outputTokens: 40, cacheReadTokens: 0 },
      ]
      return {
        op: 'usageByWorkspace',
        data: {
          range: req.range,
          totalTokens: workspaces.reduce((n, w) => n + w.totalTokens, 0),
          requests: workspaces.reduce((n, w) => n + w.requests, 0),
          workspaces,
        },
      }
    }
    case 'getModelUsage': {
      // mock：模型用量曲线（2 模型 × 8 时间点，末点为当前时刻）。
      // 时间轴动态：额度趋势的「每 1% ≈ Token」需要与额度采样日期重叠，
      // 写死历史日期会让换算指标在 dev 下永远不出现。
      const pad = (n: number) => String(n).padStart(2, '0')
      const fmtTs = (ts: number) => {
        const d = new Date(ts)
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      }
      const xt = Array.from({ length: 8 }, (_, i) => fmtTs(Date.now() - (7 - i) * 3 * 3600_000))
      return {
        op: 'modelUsage',
        providerId: 'builtin:bigmodel-coding-plan',
        providerName: 'BigModel - Coding Plan',
        data: {
          granularity: 'hourly',
          x_time: xt,
          totalUsage: { totalModelCallCount: 142, totalTokensUsage: 2856000 },
          modelSummaryList: [
            { modelName: 'GLM-5.2', totalTokens: 1980000 },
            { modelName: 'DeepSeek-V4', totalTokens: 876000 },
          ],
          modelDataList: [
            { modelName: 'GLM-5.2', totalTokens: 1980000, tokensUsage: [120000, 180000, 240000, 310000, 280000, 90000, 420000, 340000] },
            { modelName: 'DeepSeek-V4', totalTokens: 876000, tokensUsage: [40000, 60000, 110000, 150000, 130000, 36000, 200000, 114000] },
          ],
        },
      }
    }
    case 'getToolUsage': {
      // mock：工具用量曲线（3 工具 × 8 时间点）
      const xt = ['2026-08-13 09:00', '2026-08-13 12:00', '2026-08-13 15:00', '2026-08-13 18:00', '2026-08-13 21:00', '2026-08-14 00:00', '2026-08-14 09:00', '2026-08-14 12:00']
      return {
        op: 'toolUsage',
        providerId: 'builtin:bigmodel-coding-plan',
        providerName: 'BigModel - Coding Plan',
        data: {
          granularity: 'hourly',
          x_time: xt,
          toolSummaryList: [
            { toolName: '读取文件', totalUsageCount: 312 },
            { toolName: '运行命令', totalUsageCount: 148 },
            { toolName: '编辑文件', totalUsageCount: 96 },
          ],
          toolDataList: [
            { toolName: '读取文件', totalUsageCount: 312, usageCount: [40, 52, 48, 35, 20, 8, 70, 39] },
            { toolName: '运行命令', totalUsageCount: 148, usageCount: [18, 25, 22, 16, 10, 4, 35, 18] },
            { toolName: '编辑文件', totalUsageCount: 96, usageCount: [10, 18, 15, 12, 6, 2, 22, 11] },
          ],
        },
      }
    }
    case 'openFile':
      return { op: 'fileOpened' } as any
    case 'showDiff':
      return { op: 'diffShown' } as any
    case 'refreshFile':
      return { op: 'fileRefreshed' } as any
    case 'setModel':
      // mock：直接回 modelSet（store 更新 currentModel）
      return {
        op: 'modelSet',
        sessionId: req.sessionId,
        modelId: req.modelId,
        providerId: req.providerId,
      }
    case 'cancelModelSwitch':
      // mock：回取消回执（本地状态已先行清理）
      return { op: 'modelSwitchCancelled', sessionId: req.sessionId }
    case 'getSettings':
      // mock：GLM-5.2 三档 + yolo 模式（真实结构见 session/read → settings）
      return {
        op: 'settings',
        sessionId: req.sessionId,
        mode: { current: 'yolo' },
        thoughtLevel: {
          enabled: true,
          current: 'high',
          defaultLevel: 'max',
          available: [
            { label: 'off', value: 'off' },
            { label: 'high', value: 'high' },
            { label: 'max', value: 'max' },
          ],
        },
      } as any
    case 'setThoughtLevel':
      return { op: 'thoughtLevelSet', sessionId: req.sessionId, thoughtLevel: req.thoughtLevel } as any
    case 'setMode':
      return { op: 'modeSet', sessionId: req.sessionId, mode: req.mode } as any
    case 'goalManage':
      // mock：show 回 active 目标全量；clear 回无 target；其余动作状态翻转
      if (req.action === 'show' || req.action === 'set' || req.action === 'replace' || req.action === 'pause' || req.action === 'resume') {
        return {
          op: 'goalManaged', sessionId: req.sessionId, action: req.action,
          target: {
            targetID: 'target_mock', objective: 'mock：把登录页重构为组合式 API 并保持测试通过',
            status: req.action === 'pause' ? 'paused' : 'active', tokensUsed: 18320, timeUsedSeconds: 96, tokenBudget: null,
          },
          goalStats: { iterationCount: 2, tokensUsed: 18320, timeUsedSeconds: 96, tokenBudget: null, contextUsed: 18320, contextWindow: 1000000, toolCallCount: 7 },
        } as any
      }
      return { op: 'goalManaged', sessionId: req.sessionId, action: req.action } as any
    case 'pickFiles':
      // mock：模拟 FileChooser 选了 1 个文件（走 filesToInput 推送链路，InputBox 加 chip）
      return { op: 'filesToInput', refs: ['@mock/README.md'] } as any
    case 'createSession':
      return { op: 'createSession', sessionId: 'sess_mock_' + Date.now() }
    case 'clearTabSession':
      // mock：TabState 在 Java 侧，前端待命态无需处理，直接 ack
      return { op: 'tabSessionCleared' }
    case 'subagents':
      // mock：session/subagents RPC（历史 Agent 工具 → 权威子代理列表，含 childSessionId）
      return {
        op: 'subagents',
        sessionId: req.sessionId,
        data: {
          revision: 1,
          childSessionIds: ['sess_mock_child_1', 'sess_mock_child_2'],
          running: [
            {
              childSessionId: 'sess_mock_child_2',
              toolCallId: 'call_mock_agent2',
              subagentType: 'general-purpose',
              title: '分析 webview 流式渲染的 re-render 热点，输出优化建议',
              status: 'running',
              startedAt: Date.now() - 20000,
            },
          ],
          ended: {
            total: 1,
            items: [
              {
                childSessionId: 'sess_mock_child_1',
                toolCallId: 'call_mock_agent1',
                subagentType: 'Explore',
                title: '读取 README.md 并总结项目现状',
                status: 'completed',
                summary: '项目为三层架构：protocol-client（协议）/ intellij-plugin（IDE 主体）/ webview（React 前端）',
                startedAt: Date.now() - 52000,
                endedAt: Date.now() - 49000,
              },
            ],
          },
        },
      }
    case 'subagentMessages':
      // mock：子会话完整消息（详情弹窗"原始过程"）
      return {
        op: 'subagentMessages',
        sessionId: req.sessionId,
        messages: [
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 52000 },
              id: 'msg_mock_child_u',
              sessionID: req.sessionId,
            },
            parts: [{
              type: 'text',
              text: '（mock 子会话）读取 README.md 并总结项目现状。要求：列出模块清单与各自职责，指出当前开发状态。',
            }],
          },
          {
            info: {
              role: 'assistant',
              time: { created: Date.now() - 51500, completed: Date.now() - 49500 },
              modelID: 'GLM-5.2',
              providerID: 'anthropic',
              id: 'msg_mock_child_a',
              sessionID: req.sessionId,
            },
            parts: [
              {
                type: 'tool',
                callID: 'call_child_read_1',
                tool: 'Read',
                state: {
                  status: 'completed',
                  input: { file_path: 'README.md' },
                  output: '1\t# ZCode IDEA 插件\n2\t（mock 子会话读取输出）…\n12\t| webview | 🚧 开发中 | React 前端 |',
                  time: { start: Date.now() - 51400, end: Date.now() - 51000 },
                },
              },
              {
                type: 'tool',
                callID: 'call_child_grep_1',
                tool: 'Grep',
                state: {
                  status: 'completed',
                  input: { pattern: 'JBCefJSQuery', path: 'intellij-plugin' },
                  output: '（mock 子会话搜索输出）ZCodeToolWindowPanel.kt:120: jsQuery = JBCefJSQuery.create(jbCefBrowser)',
                  time: { start: Date.now() - 50900, end: Date.now() - 50500 },
                },
              },
              {
                type: 'text',
                text: '## 子代理报告（mock）\n\n项目为**三层架构**：\n\n- `protocol-client`：Kotlin 协议客户端（JSON-RPC over stdio）\n- `intellij-plugin`：IDE 插件主体（JCEF webview 宿主）\n- `webview`：React 前端\n\n当前 webview 处于开发中阶段，流式渲染已通，正在对齐 cc-gui 视觉。',
              },
            ],
          },
        ],
      }
    case 'messages': {
      const mockMessages: ZCodeMessage[] = [
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 120000 },
              id: 'msg_mock_u0',
              sessionID: req.sessionId,
            },
            parts: [{ type: 'text', text: '（mock）早上好，帮我看看这个项目里有没有需要重构的地方。' }],
          },
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 60000 },
              id: 'msg_mock_u1',
              sessionID: req.sessionId,
            },
            parts: [{ type: 'text', text: '（mock）请分析这个项目的结构，并给出优化建议。' }],
          },
          {
            info: {
              role: 'assistant',
              time: { created: Date.now() - 55000, completed: Date.now() - 50000 },
              modelID: 'GLM-5.2',
              providerID: 'anthropic',
              mode: 'yolo',
              tokens: { total: 1234, input: 1100, output: 134, reasoning: 0 },
              cost: 0.001,
              id: 'msg_mock_a1',
              sessionID: req.sessionId,
            },
            parts: [
              { type: 'step-start' },
              {
                type: 'reasoning',
                text:
                  '（mock）用户想分析项目结构。我先读一下 README.md 了解项目概况，再看看主要的源文件。' +
                  '这是一个多模块的 Gradle 项目，包含 protocol-client、intellij-plugin 和 webview 三个模块。' +
                  'protocol-client 负责与 ZCode CLI 的协议通信，intellij-plugin 是 IDE 插件主体（JCEF webview），' +
                  'webview 是 React 前端。三者通过 JSON-RPC 风格的桥接通信。'.repeat(14),
              },
              {
                type: 'tool',
                callID: 'call_mock_1',
                tool: 'Read',
                state: {
                  status: 'completed',
                  input: { file_path: 'README.md', limit: 10 },
                  output: '1\t# ZCode IDEA 插件\n2\t\n3\t在 IDEA / PyCharm 等 JetBrains IDE 里管理 ZCode 会话\n4\t\n5\t## 当前状态（2026-08-12）\n6\t\n7\t| 模块 | 状态 | 说明 |\n8\t|---|---|---|\n9\t| protocol-client | ✅ 完成 | Kotlin 协议客户端 |\n10\t| intellij-plugin | 🚧 开发中 | IDE 插件主体 |',
                  title: 'Read',
                  time: { start: Date.now() - 54000, end: Date.now() - 53500 },
                },
              },
              // （mock）Read —— 第二个读取（与上面 Read 聚成「批量读取文件」组）
              {
                type: 'tool',
                callID: 'call_mock_read2',
                tool: 'Read',
                state: {
                  status: 'completed',
                  input: { file_path: 'package.json', limit: 20 },
                  output: '{\n  "name": "zcode-webview",\n  "version": "0.1.0",\n  ...',
                  time: { start: Date.now() - 53400, end: Date.now() - 53300 },
                },
              },
              // （mock）Bash —— 运行命令样例
              {
                type: 'tool',
                callID: 'call_mock_bash',
                tool: 'Bash',
                state: {
                  status: 'completed',
                  input: { command: 'npm run build:single', description: '构建 webview 生产包' },
                  output: '> zcode-webview@0.1.0 build:single\n> tsc -b && vite build --config vite.singlefile.config.ts\n\n✓ built in 15.26s',
                  time: { start: Date.now() - 53800, end: Date.now() - 53600 },
                },
              },
              // （mock）Bash —— 连续命令样例（与上一条聚成「批量运行命令」组）
              {
                type: 'tool',
                callID: 'call_mock_bash2',
                tool: 'Bash',
                state: {
                  status: 'completed',
                  input: { command: './gradlew build -x test', description: '构建插件发行包' },
                  output: 'BUILD SUCCESSFUL in 42s\n3 actionable tasks: 3 executed',
                  time: { start: Date.now() - 53500, end: Date.now() - 53400 },
                },
              },
              {
                type: 'tool',
                callID: 'call_mock_bash3',
                tool: 'Bash',
                state: {
                  status: 'error',
                  input: { command: 'git push origin master', description: '推送构建产物' },
                  output: '',
                  error: { message: "fatal: Authentication failed for 'https://github.com/'" },
                  time: { start: Date.now() - 53400, end: Date.now() - 53300 },
                },
              },
              {
                type: 'step-finish',
                reason: 'tool-calls',
                cost: 0,
                tokens: { total: 1234, input: 1100, output: 134, reasoning: 0 },
              },
              // （mock）TodoWrite —— 状态面板「任务」数据源；连续两条展示工具卡
              // 增量标注（新增/状态变更/删除，todoDiff 渲染验收用）
              {
                type: 'tool',
                callID: 'call_mock_todo_prev',
                tool: 'TodoWrite',
                state: {
                  status: 'completed',
                  input: {
                    todos: [
                      { content: '梳理项目三层架构', status: 'pending', priority: 'high' },
                      { content: '分析流式渲染性能瓶颈', status: 'in_progress', priority: 'high' },
                      { content: '优化 workspace 过滤逻辑', status: 'in_progress', priority: 'high' },
                      { content: '调研竞品实现', status: 'pending', priority: 'low' },
                    ],
                  },
                  time: { start: Date.now() - 53200, end: Date.now() - 53100 },
                },
              },
              {
                type: 'tool',
                callID: 'call_mock_todo',
                tool: 'TodoWrite',
                state: {
                  status: 'completed',
                  input: {
                    todos: [
                      { content: '梳理项目三层架构', status: 'completed', priority: 'high' },
                      { content: '分析流式渲染性能瓶颈', status: 'completed', priority: 'high' },
                      { content: '优化 workspace 过滤逻辑', status: 'in_progress', priority: 'high' },
                      { content: '补充单元测试', status: 'pending', priority: 'medium' },
                      { content: '写性能报告', status: 'pending', priority: 'medium' },
                    ],
                  },
                  time: { start: Date.now() - 53000, end: Date.now() - 52900 },
                },
              },
              // （mock）Agent —— 状态面板「Agent」数据源
              {
                type: 'tool',
                callID: 'call_mock_agent1',
                tool: 'Agent',
                state: {
                  status: 'completed',
                  input: { description: '读取 README.md 并总结项目现状', subagent_type: 'Explore' },
                  time: { start: Date.now() - 52000, end: Date.now() - 49000 },
                },
              },
              {
                type: 'tool',
                callID: 'call_mock_agent2',
                tool: 'Agent',
                state: {
                  status: 'running',
                  input: { description: '分析 webview 流式渲染的 re-render 热点，输出优化建议', subagent_type: 'general-purpose' },
                  time: { start: Date.now() - 20000 },
                },
              },
              // （mock）Edit —— 状态面板「文件」数据源
              {
                type: 'tool',
                callID: 'call_mock_edit',
                tool: 'Edit',
                state: {
                  status: 'completed',
                  input: {
                    file_path: 'G:/mock/src/App.tsx',
                    old_string: '// 旧逻辑\nconst a = 1',
                    new_string: '// 新逻辑\nconst a = 1\nconst b = 2',
                  },
                  time: { start: Date.now() - 15000, end: Date.now() - 14000 },
                },
              },
              {
                type: 'tool',
                callID: 'call_mock_write',
                tool: 'Write',
                state: {
                  status: 'completed',
                  input: { path: 'G:/mock/src/utils/format.ts', content: 'export function fmt(x: number): string {\n  return String(x)\n}\n' },
                  time: { start: Date.now() - 13000, end: Date.now() - 12000 },
                },
              },
              // （mock）Grep/Glob —— 与上面 Edit/Write 分别聚成「批量编辑」「批量搜索」组
              {
                type: 'tool',
                callID: 'call_mock_grep',
                tool: 'Grep',
                state: {
                  status: 'completed',
                  input: { pattern: 'sendToJava\\(', path: 'webview/src', output_mode: 'content' },
                  output: 'webview/src/App.tsx:95:  sendToJava({ op: \'setTabTitle\', ... })\nwebview/src/components/InputBox.tsx:364:      sendToJava({ op: \'listFiles\', query })',
                  time: { start: Date.now() - 11000, end: Date.now() - 10900 },
                },
              },
              {
                type: 'tool',
                callID: 'call_mock_glob',
                tool: 'Glob',
                state: {
                  status: 'running',
                  input: { pattern: '**/*.less', path: 'webview/src/styles' },
                  time: { start: Date.now() - 10000 },
                },
              },
            ],
          },
          // （mock）子代理 task-notification —— 验收 AgentNotificationCard 渲染
          // role 是 user 但带 synthetic 标记，前端应识别为通知卡片而非用户消息
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 44000 },
              id: 'msg_mock_notif1',
              sessionID: req.sessionId,
              synthetic: true,
              source: 'background_task',
              visibility: 'model-only',
              semantics: { origin: 'agent_runtime', kind: 'background_notification', uiVisibility: 'hidden' },
              metadata: {
                originMeta: {
                  backgroundSource: 'subagent',
                  title: '审查 application.yml 配置安全性',
                  workId: 'agent_mock_1',
                },
              },
            },
            parts: [
              {
                type: 'text',
                synthetic: true,
                text:
                  '<task-notification>\n' +
                  '<task-id>agent_mock_1</task-id>\n' +
                  '<tool-use-id>call_mock_agent_notif</tool-use-id>\n' +
                  '<output-file>C:\\Users\\mock\\agent_mock_1\\output.txt</output-file>\n' +
                  '<status>completed</status>\n' +
                  '<summary>Agent general-purpose task &quot;审查 application.yml 配置安全性&quot; completed.</summary>\n' +
                  '<result>## 配置安全审查结果\n\n发现 **3 个中危** 问题：\n\n| 严重程度 | 问题 | 位置 |\n|---|---|---|\n| 中 | 日志级别写死 `debug` | application.yml:36 |\n| 中 | Nacos 缺少 namespace 隔离 | application.yml:10 |\n| 低 | Actuator 端点无认证 | application.yml:21 |\n\n**修复建议**：\n\n```yaml\nlogging:\n  level:\n    com.example: ${LOG_LEVEL:info}\n```\n\n> 生产环境务必关闭 import-check 强校验。</result>\n' +
                  '<usage><subagent_tokens>28025</subagent_tokens><tool_uses>1</tool_uses><duration_ms>36254</duration_ms></usage>\n' +
                  '</task-notification>',
              },
            ],
          },
          // （mock）后台 bash 命令 task-notification —— 与子代理共用 background_task
          // 通道，靠 task-id 前缀 / summary 区分，应渲染为"后台命令"而非"子代理"
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 43500 },
              id: 'msg_mock_notif1b',
              sessionID: req.sessionId,
              synthetic: true,
              source: 'background_task',
              visibility: 'model-only',
              semantics: { origin: 'agent_runtime', kind: 'background_notification', uiVisibility: 'hidden' },
              metadata: {
                originMeta: {
                  title: '执行完整清理并重建插件',
                  workId: 'exec_mock_1',
                },
              },
            },
            parts: [
              {
                type: 'text',
                synthetic: true,
                text:
                  '<task-notification>\n' +
                  '<task-id>exec_mock_1</task-id>\n' +
                  '<tool-use-id>call_mock_bash_notif</tool-use-id>\n' +
                  '<output-file>C:\\Users\\mock\\.zcode\\exec\\sess_mock\\call_mock_bash_notif-stdout.log</output-file>\n' +
                  '<status>completed</status>\n' +
                  '<summary>Background command &quot;执行完整清理并重建插件&quot; completed (exit code 0)</summary>\n' +
                  '<result>✅ 构建完成：intellij-plugin/build/distributions/ZC-GUI-0.1.0.zip</result>\n' +
                  '</task-notification>',
              },
            ],
          },
          // （mock）子代理 subagent-message —— 同步子代理中途回消息
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 43000 },
              id: 'msg_mock_notif2',
              sessionID: req.sessionId,
              synthetic: true,
              source: 'subagent_message',
              visibility: 'model-only',
              semantics: { origin: 'agent_runtime', kind: 'subagent_notification', uiVisibility: 'hidden' },
              metadata: {
                subagentMessage: {
                  agentId: 'agent_mock_2',
                  agentType: 'general-purpose',
                },
              },
            },
            parts: [
              {
                type: 'text',
                synthetic: true,
                text:
                  '<subagent-message>\n' +
                  '<agent-id>agent_mock_2</agent-id>\n' +
                  '<agent-type>general-purpose</agent-type>\n' +
                  '<summary>pom.xml 依赖版本分析完成，Spring Cloud 有更新可用</summary>\n' +
                  '<message>分析完成。pom.xml 核心依赖版本情况：\n\n- **Spring Boot 3.5.16** → 已是 3.5.x 最终版本\n- **Spring Cloud 2025.0.0** → 建议升级到 **2025.0.3**\n- **Spring Cloud Alibaba 2025.0.0.0** → 已是最新\n\n其他依赖由 BOM 管理，无需单独处理。</message>\n' +
                  '</subagent-message>',
              },
            ],
          },
          {
            info: {
              role: 'assistant',
              time: { created: Date.now() - 45000, completed: Date.now() - 30000 },
              modelID: 'GLM-5.2',
              providerID: 'anthropic',
              mode: 'yolo',
              tokens: { total: 18035, input: 17634, output: 401, reasoning: 0,
                        cache: { read: 17344, write: 0 } },
              cost: 0.002,
              finish: 'stop',
              id: 'msg_mock_a2',
              sessionID: req.sessionId,
            },
            parts: [
              { type: 'step-start' },
              {
                type: 'reasoning',
                text:
                  '（mock）我已经读了 README，现在整理分析结果。项目结构清晰，分三层：协议层、插件层、UI 层。主要优化点是 UI 的流式渲染性能和 workspace 过滤。' +
                  '流式渲染方面，消息增量推送经过 16ms 节流合并，React 端用 memo 隔离重渲染；' +
                  'workspace 过滤方面，会话列表按项目路径筛选，避免跨项目会话混杂。'.repeat(28),
              },
              {
                type: 'text',
                text: `## 项目结构分析

这是一个**三层架构**的 ZCode IDEA 插件项目：

| 模块 | 职责 | 技术栈 |
|---|---|---|
| \`protocol-client\` | ZCode 协议通信 | Kotlin + ktor |
| \`intellij-plugin\` | IDE 插件主体 | Kotlin + JCEF |
| \`webview\` | 前端 UI | React 19 + Vite |

### 优化建议

1. **流式渲染性能**：用 \`BlockSection\` 逐块 memo，避免整篇重渲染
2. **workspace 过滤**：会话列表按项目路径过滤（cc-gui 没做）
3. **IME 安全**：中文输入时 Enter 发送要做 100ms 防抖

### 关键代码示例

\`\`\`typescript
// 流式 markdown 安全补全
function makeStreamSafe(md: string): string {
  const lines = md.split('\\n')
  let inFence = false
  for (const line of lines) {
    if (line.match(/^\`\`\`/)) inFence = !inFence
  }
  return inFence ? md + '\\n\`\`\`' : md
}
\`\`\`

> **提示**：这段代码会在代码围栏未闭合时自动补全，避免流式渲染闪烁。

构建命令：

\`\`\`bash
cd webview && npm run build:single
\`\`\`

### 架构图（Mermaid 渲染示例）

\`\`\`mermaid
flowchart LR
    A[React webview] -->|JBCefJSQuery| B[JCEF 面板]
    B --> C[ZCodeProtocolClient]
    C -->|stdin/stdout JSON| D[app-server 子进程]
    D --> E[LLM API]
\`\`\`

详细规划见 \`docs/计划与里程碑/UI重构规划.md\`。`,
              },
              { type: 'step-finish', reason: 'stop', cost: 0.002,
                tokens: { total: 18035, input: 17634, output: 401, reasoning: 0,
                          cache: { read: 17344, write: 0 } } },
            ],
          },
      ]
      // #longuser 演示：注入"用户粘贴大段内容"的长用户消息 + 简短回复，
      // 验收聊天区长用户消息默认折叠 + 查看全文弹窗
      if (mockLongUserDemo) {
        const longPasted = [
          '下面是我们生产环境的部署配置和报错日志，帮我分析一下：',
          '',
          '=== application.yml（生产）===',
          ...Array.from({ length: 18 }, (_, i) =>
            `server:\n  port: 808${i % 10}\nspring:\n  application:\n    name: order-service-${i + 1}`),
          '',
          '=== 报错日志（最近 30 分钟）===',
          ...Array.from({ length: 12 }, (_, i) =>
            `2026-08-22 10:${String(i + 10).padStart(2, '0')}:33 WARN  [order-service] Retry attempt ${i + 1} failed: connect timeout to nacos:8848`),
          '',
          '=== 问题 ===',
          '1. 为什么 Nacos 连接一直超时？',
          '2. 配置里有没有明显的坑？',
        ].join('\n')
        mockMessages.push(
          {
            info: {
              role: 'user',
              time: { created: Date.now() - 5000 },
              id: 'msg_mock_longuser',
              sessionID: req.sessionId,
            },
            parts: [{ type: 'text', text: longPasted }],
          },
          {
            info: {
              role: 'assistant',
              time: { created: Date.now() - 4500, completed: Date.now() - 3000 },
              modelID: 'GLM-5.2',
              providerID: 'anthropic',
              id: 'msg_mock_longuser_a',
              sessionID: req.sessionId,
            },
            parts: [
              { type: 'step-start' },
              { type: 'text', text: '已收到完整配置与日志（mock）。从粘贴内容看，Nacos 超时大概率是网络段不通或 namespace 未配置，详见上文分析。' },
              { type: 'step-finish', reason: 'stop', cost: 0.001, tokens: { total: 8100, input: 8000, output: 100, reasoning: 0 } },
            ],
          },
        )
      }
      // #compactdemo 演示：注入压缩 marker 分隔卡 + 压缩摘要消息
      //（结构同 compact-render.spec.tsx 的 RPC 实测样例），验收弹窗全文形态
      if (mockCompactDemo) {
        const compactAt = Date.now() - 20000
        mockMessages.push(
          {
            info: {
              role: 'assistant',
              time: { created: compactAt - 500, completed: compactAt },
              semantics: { origin: 'system', kind: 'timeline_event', uiVisibility: 'visible' },
              id: 'msg_mock_compact_marker',
              sessionID: req.sessionId,
            },
            parts: [
              { type: 'timeline', timelineType: 'context_compaction', display: 'separator', status: 'completed', preCompactTokenCount: 287247, truePostCompactTokenCount: 15751 },
              { type: 'compaction', auto: false, trigger: 'manual' },
            ],
          },
          {
            info: {
              role: 'user',
              time: { created: compactAt },
              id: 'msg_mock_compact_summary',
              sessionID: req.sessionId,
              summary: {
                title: 'Compact summary',
                body: [
                  '## 会话摘要',
                  '',
                  '本段对话完成了 ZC-GUI 0.2.3 迭代的两项主功能：',
                  '',
                  '1. **提示词润色**：输入框发送按钮左侧新增润色按钮，调用当前模型生成增强版提示词，对比弹窗确认后回填。',
                  '2. **子智能体配置**：设置页新增子智能体管理（用户/项目两级作用域），与 ZCode 客户端 `~/.zcode/agents/` 数据互通；发送时经输入框顶部选择器指定子代理，消息自动加 `@name` 前缀。',
                  '',
                  '### 遗留事项',
                  '',
                  '- Mac 平台 Node 自动探测待真机验证',
                  '- 第三方 provider 窗口虚报问题（autocompact 报错）持续观察',
                ].join('\n'),
              },
            },
            parts: [
              { type: 'text', text: 'This session is being continued from a previous conversation…', synthetic: true },
              { type: 'compaction', auto: false, trigger: 'manual', compactBoundary: { summarizedMessageCount: 473, keptMessageCount: 0 } },
            ],
          },
        )
      }
      return { op: 'messages', sessionId: req.sessionId, messages: mockMessages }
    }
    case 'compactContext': {
      // mock：受理后起一个压缩回合、1.5s 结束（dev 模式可验压缩指示与压后回检；用量仍是
      // getUsage 的 mock 值，阈值设得比它低时会走到"压后仍达阈值"提示）
      const turnId = `turn_compact_${Date.now()}`
      const emit = (type: string) => streamListeners.forEach((fn) => fn(req.sessionId, {
        type, seq: 0, sessionId: req.sessionId, turnId, timestamp: Date.now(), payload: {},
      } as unknown as StreamEvent))
      setTimeout(() => emit('turn.started'), 200)
      setTimeout(() => emit('turn.completed'), 1500)
      return { op: 'contextCompact', sessionId: req.sessionId, accepted: true }
    }
    case 'send':
      return { op: 'sendAccepted', sessionId: req.sessionId, accepted: 'true' }
    case 'getIdeTheme':
      return { op: 'ideTheme', isDark: true }
    case 'createTab':
      // 多标签由 IDE 原生 Content 管理，浏览器 mock 无标签概念
      return { op: 'tabCreating' }
    case 'toggleBrowserPane':
      // 分栏开关由 IDE 侧处理，mock 模式无意义，返回固定态
      return { op: 'browserPaneToggled', visible: false }
    case 'setTabTitle':
      return { op: 'tabTitleSet' }
    case 'setTabSubagentRunning':
      return { op: 'tabSubagentRunningSet' }
    case 'appearanceSave':
      // mock 模式 localStorage 即权威源，保存仅回执
      return { op: 'appearanceSave' }
    case 'kvSave':
      return { op: 'kvSave' }
    case 'remotePairStart':
    case 'remoteStatus':
      // mock：waiting 态 + 假 QR URL（dev 模式弹窗 UI 验收用；QR 内容非真实凭据）
      return {
        op: 'remoteState',
        state: 'waiting',
        deviceName: 'ZCode JetBrains (mock)',
        qrUrl: 'https://zcode.z.ai/remote/v4?sid=mock-sid&hash=mock-hash&t=0&mid=mock&name=mock&app_version=3.8.1&theme=dark',
      }
    case 'remoteStop':
      return { op: 'remoteState', state: 'off' }
    case 'remoteUnpair':
      return { op: 'remoteState', state: 'off' }
    case 'getNodeProcesses':
      // mock：两项目常驻 + 子进程 + 孤立各形态（验收进程管理 tab；appServer 带 process
      // 真身短名，子进程按角色命名 zcode-plugin-host，孤立条目带 commandLine 供悬停核对）
      return {
        op: 'nodeProcesses',
        snapshotAt: Date.now(),
        totals: { appServer: 2, descendant: 2, orphan: 1 },
        processes: [
          { pid: 70152, kind: 'appServer', role: 'main', label: 'zcode-idea-plugin', process: 'node.exe', project: 'zcode-idea-plugin', startedAt: Date.now() - 165_000 },
          { pid: 70153, kind: 'descendant', label: 'zcode-plugin-host', project: 'zcode-idea-plugin', parentPid: 70152, startedAt: Date.now() - 120_000 },
          { pid: 70154, kind: 'descendant', label: 'msedge.exe', project: 'zcode-idea-plugin', parentPid: 70152, startedAt: Date.now() - 90_000 },
          { pid: 70199, kind: 'appServer', role: 'enhance', label: 'mobile-app', process: 'node.exe', project: 'mobile-app', startedAt: Date.now() - 45 * 60_000 },
          {
            pid: 66331,
            kind: 'orphan',
            label: 'node.exe',
            parentPid: 1234,
            startedAt: Date.now() - 3 * 3600_000,
            commandLine: 'C:\\Program Files\\nodejs\\node.exe C:\\Users\\mock\\AppData\\Local\\Programs\\ZCode\\resources\\glm\\zcode.cjs app-server',
          },
        ],
      }
    case 'killNodeProcess':
      // mock：恒成功（失败态验收可临时改 ok:false）
      return { op: 'nodeProcessKillResult', pid: req.pid, ok: true }
    case 'askUserResponse':
      // mock：无服务端可应答，仅回执关闭弹窗
      return { op: 'askUserAck' }
    case 'checkEnv':
    case 'envSave':
      // mock：环境恒健康（dev 浏览器无 IDE 侧检测；banner UI 验收可临时改 allOk 为 false）
      return {
        op: 'envStatus',
        status: {
          node: { configured: false, path: '/usr/local/bin/node', found: true, version: 'v20.11.1', versionTooLow: false, minVersion: 18 },
          cli: { configured: false, path: 'C:\\Users\\mock\\AppData\\Local\\Programs\\ZCode\\resources\\glm\\zcode.cjs', found: true, version: '0.18.3', clientVersion: '3.14.3' },
          allOk: true,
        } satisfies EnvStatus,
      }
    case 'listFiles':
      return { op: 'files', files: ['README.md', 'package.json', 'src/main.tsx'] }
    case 'listCommands':
      // mock：技能 + 命令混合列表（skill/command 两种 kind，builtin=CLI 内置命令）
      return {
        op: 'commands',
        commands: [
          { name: 'code-review', description: '按标准和规格评审代码改动', kind: 'skill', source: 'user' },
          { name: 'git-commit-format', description: '规范化 Git 提交信息格式', kind: 'skill', source: 'user' },
          { name: 'handoff', description: '压缩会话生成交接文档', kind: 'skill', source: 'user' },
          { name: 'research', description: '调研问题并落盘 Markdown 发现', kind: 'skill', source: 'user' },
          { name: 'diagnosing-bugs', description: '硬 bug 与性能回归的诊断循环', kind: 'skill', source: 'user' },
          { name: 'init', description: 'Create or update workspace AGENTS.md instructions.', kind: 'command', source: 'builtin' },
          { name: 'compact', description: '压缩当前会话上下文', kind: 'command', source: 'builtin' },
          { name: 'browser-use:control-browser', description: '浏览器自动化（插件贡献，带前缀）', kind: 'skill', source: 'plugin' },
          { name: 'review:code', description: '评审代码（嵌套目录命令）', kind: 'command', source: 'user' },
        ],
      }
    case 'listMemoryFiles':
      // mock：全局存在 + 项目未创建 + 两条自动记忆（验收三种形态的条目）；
      // memoryDir 命中形态（未命中形态：dir 置 null，前端显示期望路径 + 打开根目录）
      return {
        op: 'memoryFiles',
        memoryEnabled: true,
        memorySettingPath: 'C:\\Users\\mock\\.zcode\\v2\\setting.json',
        memoryDir: {
          projectsRoot: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects',
          expectedDir: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory',
          dir: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory',
        },
        files: [
          {
            name: 'AGENTS.md',
            scope: 'global',
            kind: 'instructions',
            path: 'C:\\Users\\mock\\.zcode\\AGENTS.md',
            exists: true,
            sizeBytes: 2048,
            lastModified: Date.now() - 86400_000,
            description: '所有项目的 ZCode 会话自动读取',
          },
          {
            name: 'AGENTS.md',
            scope: 'project',
            kind: 'instructions',
            path: 'G:\\mock\\AGENTS.md',
            exists: false,
            description: '当前项目的 ZCode 会话自动读取',
          },
          {
            name: 'MEMORY.md',
            scope: 'project',
            kind: 'auto',
            path: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory\\MEMORY.md',
            exists: true,
            sizeBytes: 512,
            lastModified: Date.now() - 3600_000,
            description: '记忆索引（每条记忆一行，指向同目录事实文件）',
          },
          {
            name: 'conversation-search-feature.md',
            scope: 'project',
            kind: 'auto',
            path: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory\\conversation-search-feature.md',
            exists: true,
            sizeBytes: 1180,
            lastModified: Date.now() - 7200_000,
            description: '用户偏好用 Ctrl+F 做会话内搜索',
            title: '会话内搜索偏好',
          },
          {
            // mock：未被 MEMORY.md 索引引用的孤儿条目（「找不到引用」徽标验收）
            name: 'no-heading-fact.md',
            scope: 'project',
            kind: 'auto',
            path: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory\\no-heading-fact.md',
            exists: true,
            sizeBytes: 640,
            lastModified: Date.now() - 10800_000,
            description: '',
            orphaned: true,
          },
        ],
      }
    case 'createMemoryFile':
      return { op: 'memoryFileCreated', path: req.path }
    case 'searchMemoryFiles':
      // mock：两条命中（片段 + 命中数），验搜索态条目形态
      return {
        op: 'memorySearchResults',
        query: req.query,
        results: [
          { path: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory\\deploy-tool.md', name: 'deploy-tool.md', matchCount: 6, snippet: '…48 项目产物根目录的 deploy.py 一键部署脚本——management/keepalived/sql/nginx/Portainer stacks/Nacos…' },
          { path: 'C:\\Users\\mock\\.zcode\\cli\\memories\\projects\\mock-abc123\\memory\\MEMORY.md', name: 'MEMORY.md', matchCount: 1, snippet: '…- [部署工具](deploy-tool.md) — deploy.py 一键部署，含 setup token 首启初始化…' },
        ],
      }
    case 'revealInFileManager':
      return { op: 'revealedInFileManager' }
    case 'setMemoryEnabled':
      return { op: 'memoryEnabledChanged', enabled: req.enabled }
    case 'getCuaEnabled':
      return { op: 'cuaEnabled', enabled: false }
    case 'setCuaEnabled':
      return { op: 'cuaEnabledChanged', enabled: req.enabled }
    case 'getHtmlPreviewEnabled':
      return { op: 'htmlPreviewEnabled', enabled: true, originalHtmlRenderActive: false }
    case 'setHtmlPreviewEnabled':
      return { op: 'htmlPreviewEnabledChanged', enabled: req.enabled, originalHtmlRenderActive: false }
    case 'getCuaIcon':
      // mock：无图标文件，回缺省形态（store 保 '' 哨兵不再重发；卡片渲染 codicon 兜底）
      return { op: 'cuaIcon', key: req.key }
    case 'listSkills':
      // mock：三来源 + 启用/禁用/插件名/whenToUse 各形态（浏览器验收用）
      return {
        op: 'skills',
        skills: [
          { name: 'code-review', description: '按标准和规格评审代码改动', whenToUse: '用户要求 review 变更时', path: 'C:\\Users\\mock\\.zcode\\skills\\code-review\\SKILL.md', directory: 'C:\\Users\\mock\\.zcode\\skills\\code-review', scope: 'user', source: 'zcode', enabled: true },
          { name: 'git-commit-format', description: '规范化 Git 提交信息格式', path: 'C:\\Users\\mock\\.zcode\\skills\\git-commit-format\\SKILL.md', directory: 'C:\\Users\\mock\\.zcode\\skills\\git-commit-format', scope: 'user', source: 'zcode', enabled: false },
          { name: 'deploy-helper', description: '项目部署辅助（mock 项目级技能）', path: 'G:\\mock\\project\\.zcode\\skills\\deploy-helper\\SKILL.md', directory: 'G:\\mock\\project\\.zcode\\skills\\deploy-helper', scope: 'project', source: 'zcode', enabled: true },
          { name: 'control-browser', description: '浏览器自动化主代理技能', path: 'C:\\Users\\mock\\.zcode\\cli\\plugins\\cache\\official\\browser-use\\0.2.1\\skills\\control-browser\\SKILL.md', directory: 'C:\\Users\\mock\\.zcode\\cli\\plugins\\cache\\official\\browser-use\\0.2.1\\skills\\control-browser', scope: 'plugin', source: 'plugin', pluginName: 'browser-use', enabled: true },
        ],
      }
    case 'toggleSkill':
      return { op: 'skillToggled', path: req.path, enabled: req.enabled }
    case 'enhancePrompt':
      // mock：同步返回（外层 200ms 延迟已能验收弹窗 loading 态）；seq 原样透传，
      // 与 Java 回包同构（store 代际守卫按 seq 判迟到丢弃，不带会被当异常帧丢掉）
      return {
        op: 'enhancePromptResult',
        seq: req.seq,
        original: req.text,
        text: `【润色】${req.text}\n\n（mock 结果：请补充目标产物的具体要求，例如输出格式、篇幅与读者对象。）`,
      }
    case 'listAgents':
      // mock：user/project 两作用域 + 颜色/工具/模型各形态 + 内置子代理（覆盖/继承各一；
      // 覆盖指向 mock listModels 清单里有的模型，下拉才显示为已选中而不是「不在清单」）
      return {
        op: 'agents',
        agents: [
          { name: 'code-explorer', description: '只读探索代码库结构并输出调研报告', color: 'cyan', tools: [], disallowedTools: [], injectAgentsMd: false, mcpServers: [], systemPrompt: '你是代码库调研专家，只读不改。', path: 'C:\\Users\\mock\\.zcode\\agents\\code-explorer.md', scope: 'user' },
          { name: 'deploy-guard', description: '检查部署清单与端口占用（mock 项目级）', color: 'orange', model: 'GLM-5-Turbo', tools: ['Bash', 'Read'], disallowedTools: [], injectAgentsMd: true, mcpServers: [], systemPrompt: '你是部署检查员。', path: 'G:\\mock\\project\\.zcode\\agents\\deploy-guard.md', scope: 'project' },
        ],
        builtIn: [
          { name: 'general-purpose', description: 'General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks.', color: 'blue', tools: [] },
          { name: 'Explore', description: 'Read-only search agent for broad fan-out searches.', color: 'cyan', tools: ['Bash', 'Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch', 'TodoWrite'] },
        ],
        builtInSelections: { Explore: { providerId: 'builtin:bigmodel-coding-plan', modelId: 'GLM-5.3', options: { reasoningLevel: 'enabled' } } },
        runtimeConfigLive: true,
      }
    case 'saveAgent':
      return { op: 'agentSaved', name: req.agent.name, scope: req.scope }
    case 'deleteAgent':
      return { op: 'agentDeleted', name: req.name, scope: req.scope }
    case 'setBuiltInAgentModel':
      return { op: 'builtInAgentModelSet', name: req.name }
    case 'modelReasoningLevels':
      // mock：按模型给不同档位集（体现「档位集因模型而异」），未知模型回 null（下拉不展示）
      return {
        op: 'modelReasoningLevels',
        providerId: req.providerId,
        modelId: req.modelId,
        levels: req.modelId.includes('GLM-5.3') ? ['low', 'high', 'max'] : null,
      }
    case 'listMcpServers':
      // mock：stdio/http、connected/failed/disconnected/disabled、runtime 来源各形态；
      // dev 内新增的自定义服务器合并进清单（mockCustomMcpServers 模块级有状态）
      return {
        op: 'mcpServers',
        mode: req.mode ?? 'status',
        servers: ([
          { name: 'context7', scope: 'user', transport: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'], envKeys: ['DEFAULT_MINIMUM_TOKENS'], enabled: true, configPath: 'C:\\Users\\mock\\.zcode\\cli\\config.json', rawEntry: { command: 'npx', args: ['-y', '@upstash/context7-mcp'], env: { DEFAULT_MINIMUM_TOKENS: '30000' }, cwd: '~/mcp-work' }, status: 'connected', toolCount: 2, updatedAt: new Date().toISOString() },
          { name: 'web-reader', scope: 'user', transport: 'http', url: 'https://mcp.example.com/web-reader', enabled: true, configPath: 'C:\\Users\\mock\\.zcode\\cli\\config.json', rawEntry: { type: 'http', url: 'https://mcp.example.com/web-reader', headers: { Authorization: 'Bearer mock-token' } }, status: 'failed', toolCount: 0, statusError: 'connect ETIMEDOUT 1.2.3.4:443', updatedAt: new Date().toISOString() },
          { name: 'legacy-search', scope: 'project', transport: 'sse', url: 'https://mcp.example.com/sse', enabled: false, configPath: 'G:\\mock\\project\\zcode.json', status: 'disabled', toolCount: 0, updatedAt: new Date().toISOString() },
          { name: 'browser-tools', scope: 'plugin', transport: 'stdio', command: 'node', args: ['server.js'], enabled: true, configPath: 'C:\\Users\\mock\\.zcode\\cli\\plugins\\cache\\official\\browser-use\\0.2.1\\.mcp.json', pluginName: 'browser-use', status: 'connected', toolCount: 0 },
          { name: 'rpc-count-stale', scope: 'user', transport: 'http', url: 'https://mcp.example.com/stale', enabled: true, configPath: 'C:\\Users\\mock\\.zcode\\cli\\config.json', status: 'connected', toolCount: 0 },
          { name: 'plugin:image-generation:image_generation', scope: 'runtime', transport: 'stdio', command: 'node', args: ['server.js'], enabled: true, configPath: '', pluginName: 'image-generation', displayName: 'image_generation', status: 'connected', toolCount: 0 },
          ...mockCustomMcpServers,
        ] as import('../types/messages').McpServerInfo[]).map((sv) =>
          _mockDisabledMcp.has(`${sv.scope}:${sv.name}`) ? { ...sv, enabled: false, status: 'disabled' } : sv),
      }
    case 'mcpSetServerEnabled': {
      const key = `${req.scope}:${req.name}`
      if (req.enabled) _mockDisabledMcp.delete(key)
      else _mockDisabledMcp.add(key)
      return { op: 'mcpServerEnabled', ok: true, name: req.name, enabled: req.enabled, scope: req.scope }
    }
    case 'mcpServerTools':
      // mock：context7 正常返回（带 inputSchema 验收工具详情弹窗）；browser-tools 已连接
      // 但 0 工具（黄色警告态）；其余报错
      if (req.name === 'context7') {
        return {
          op: 'mcpServerTools',
          name: req.name,
          toolCount: 2,
          tools: [
            {
              name: 'resolve-library-id',
              description: '将通用库/框架名称解析为 Context7 兼容的库 ID（支持模糊匹配）',
              inputSchema: {
                type: 'object',
                properties: {
                  libraryName: { type: 'string', description: '通用库名（如 react）' },
                  contextTokens: { type: ['number', 'null'], description: '上下文预算' },
                },
                required: ['libraryName'],
              },
            },
            {
              name: 'get-library-docs',
              description: '按 Context7 库 ID 拉取最新文档片段，用于回答库/框架使用问题',
              // 真机同款形态（2020-12 draft 带 $schema 键 + query/libraryName），渲染回归锚点
              inputSchema: {
                type: 'object',
                $schema: 'https://json-schema.org/draft/2020-12/schema',
                properties: {
                  query: { type: 'string', description: 'What to look up in the library\'s documentation. This is useful...' },
                  libraryName: { type: 'string', description: 'Library name to search for and retrieve a Context7-compatible...' },
                },
                required: ['query', 'libraryName'],
              },
            },
          ],
        }
      }
      if (req.name === 'browser-tools') {
        return { op: 'mcpServerTools', name: req.name, toolCount: 0, tools: [] }
      }
      // RPC toolCount=0 但直连拿到 3 个（验收头部徽章数以直连为准）
      if (req.name === 'rpc-count-stale') {
        return {
          op: 'mcpServerTools',
          name: req.name,
          toolCount: 3,
          tools: [
            { name: 'fetch_page', description: '抓取指定 URL 的页面内容并转为 Markdown' },
            { name: 'search_web', description: '全网搜索，返回带摘要的结果列表。这条描述特别长，用来验收工具详情两行截断 + hover title 看全文的效果，超出部分应该被 line-clamp 裁掉而不撑开布局。' },
            { name: 'read_file', description: '读取服务器侧文件内容' },
          ],
        }
      }
      return { op: 'mcpServerTools', name: req.name, error: 'mock：连接超时（ETIMEDOUT 1.2.3.4:443）' }
    case 'mcpAddServer': {
      // mock：写入模块级清单（listMcpServers 合并展示），重名拒绝验收错误内联；
      // previousName=编辑保存（同名覆盖 / 改名移除旧键），自身豁免重名检查
      if (mockCustomMcpServers.some((s) => s.name === req.name && s.name !== req.previousName)) {
        return { op: 'mcpServerSaved', ok: false, name: req.name, scope: req.scope, error: `同名服务器已存在: ${req.name}` }
      }
      const prevIdx = req.previousName ? mockCustomMcpServers.findIndex((s) => s.name === req.previousName) : -1
      if (prevIdx >= 0) mockCustomMcpServers.splice(prevIdx, 1)
      mockCustomMcpServers.push({
        name: req.name,
        scope: req.scope,
        transport: typeof req.entry.command === 'string' ? 'stdio' : 'http',
        command: typeof req.entry.command === 'string' ? req.entry.command : undefined,
        args: Array.isArray(req.entry.args) ? (req.entry.args as string[]) : undefined,
        url: typeof req.entry.url === 'string' ? req.entry.url : undefined,
        envKeys: req.entry.env && typeof req.entry.env === 'object' ? Object.keys(req.entry.env) : undefined,
        enabled: true,
        configPath: req.scope === 'user' ? 'C:\\Users\\mock\\.zcode\\cli\\config.json' : 'G:\\mock\\project\\.zcode\\config.json',
        rawEntry: { ...req.entry },
        status: 'disconnected',
        toolCount: 0,
      })
      return { op: 'mcpServerSaved', ok: true, name: req.name, scope: req.scope }
    }
    case 'mcpDeleteServer': {
      // mock：保留名（context7）拒绝验收失败红条，其余从模块级清单移除
      if (req.name === 'context7') {
        return { op: 'mcpServerDeleted', ok: false, name: req.name, scope: req.scope, error: 'mock：保留服务器不允许删除' }
      }
      const idx = mockCustomMcpServers.findIndex((s) => s.name === req.name)
      if (idx >= 0) mockCustomMcpServers.splice(idx, 1)
      return { op: 'mcpServerDeleted', ok: true, name: req.name, scope: req.scope }
    }
    case 'mcpTrustServer': {
      // mock：digest 长度不符拒绝（验 digest 过期红条），否则清单条目转 disconnected
      if (!/^[a-f0-9]{64}$/.test(req.declarationDigest)) {
        return { op: 'mcpServerTrusted', ok: false, name: req.name, error: '配置已变更（digest 过期），刷新列表后重试' }
      }
      const it = mockCustomMcpServers.find((s) => s.name === req.name)
      if (it) {
        it.status = 'disconnected'
        it.trustReview = undefined
      }
      return { op: 'mcpServerTrusted', ok: true, name: req.name }
    }
    case 'workspaceHooksList':
      // mock：两域空清单（钩子页 dev 不落「mock 不支持」红条；行数据验收临时填 items）
      return req.scope === 'user'
        ? { op: 'workspaceHooksList', status: { scope: 'user', items: [], userConfigPath: 'C:\\Users\\mock\\.zcode\\cli\\config.json', rootEnabled: true } }
        : { op: 'workspaceHooksList', status: { scope: 'workspace', workspacePath: 'G:\\mock', items: [], rootEnabled: true } }
    case 'workspaceHooksGet':
      // mock：编辑预填样例（command 型；args/shell 字段在 process/command 各自形态里验）
      return { op: 'workspaceHooksGet', hook: { type: 'command', command: "echo 'Hello from hook'" } }
    case 'workspaceHooksSave':
      // mock：保存成功回统一列表形态（编辑弹窗按 sourceOp 关闭）；落盘结果需真机验
      return {
        op: 'workspaceHooksList',
        sourceOp: 'workspaceHooksSave',
        status: req.scope === 'user'
          ? { scope: 'user', items: [], userConfigPath: 'C:\\Users\\mock\\.zcode\\cli\\config.json', rootEnabled: true }
          : { scope: 'workspace', workspacePath: 'G:\\mock', items: [], rootEnabled: true },
      }
    case 'getMcpLogs':
      // mock：完整连接生命周期样例（started→connected / failed 带 stderr / 启动汇总）
      return {
        op: 'mcpLogs',
        logs: [
          { timestamp: new Date(Date.now() - 90_000).toISOString(), level: 'info', event: 'mcp.server.connect.started', serverName: 'context7', message: '开始连接（stdio，超时 600000ms）' },
          { timestamp: new Date(Date.now() - 88_000).toISOString(), level: 'info', event: 'mcp.server.connected', serverName: 'context7', message: '连接成功 · 连接耗时 1520ms · 工具枚举 840ms · 2 个工具', durationMs: 2360 },
          { timestamp: new Date(Date.now() - 60_000).toISOString(), level: 'info', event: 'mcp.server.connect.started', serverName: 'web-reader', message: '开始连接（http，超时 600000ms）' },
          { timestamp: new Date(Date.now() - 57_000).toISOString(), level: 'warn', event: 'mcp.server.failed', serverName: 'web-reader', message: '连接失败 · connect ETIMEDOUT 1.2.3.4:443', durationMs: 3000 },
          { timestamp: new Date(Date.now() - 56_000).toISOString(), level: 'info', event: 'mcp.startup.completed', serverName: '', message: 'MCP 启动完成 · 2 台 · {"connected":1,"failed":1} · 共 2 个工具' },
        ],
      }
    case 'subscribeChild':
      // mock：子会话订阅 ack（无真实事件流，弹窗实时数据走 mock 消息/转发事件）。
      // v4:false = 前端三态守卫走降级轮询（配合 subagentMessages mock 分支）
      return { op: 'subscribedChild', sessionId: req.sessionId, v4: false }
    case 'unsubscribeChild':
      // mock：子代理终点退订 ack（无真实订阅可清）
      return { op: 'unsubscribedChild', sessionId: req.sessionId }
    case 'forkSession':
      // mock：分叉应答（伪 id；验 forkBusy 复位与 sessionForked 分支，新标签编排需真机）
      return { op: 'sessionForked', forkedSessionId: `sess_fork_${Date.now()}`, parentSessionId: req.sessionId }
    case 'editUserQuery':
      // mock：v4 编辑受理 ack。真实编排（rewind.triggered 截断 + 服务端重发流式）
      // 由事件流驱动，mock 无事件流——ack 后指示器挂着属预期，新文本重发/截断需真机验
      return { op: 'editAccepted', sessionId: req.sessionId, disposition: 'rewind' }
    case 'turnFileChanges':
      // mock：某轮改动文件清单（B2 更改条弹窗验收：双文件 + 含 +/− hunk）
      return {
        op: 'turnFileChangesResult',
        sessionId: req.sessionId,
        messageId: req.messageId,
        data: {
          files: 2,
          additions: 26,
          deletions: 4,
          state: 'active',
          items: [
            {
              path: 'mock/src/utils/format.ts',
              additions: 18,
              deletions: 3,
              writeCount: 2,
              toolNames: ['Edit'],
              patches: [
                {
                  oldStart: 10,
                  oldLines: 5,
                  newStart: 10,
                  newLines: 20,
                  lines: [
                    ' export function fmt(x: number): string {',
                    '+  const scaled = x * 2',
                    '-  return String(x)',
                    '+  return String(scaled)',
                    ' }',
                  ],
                },
              ],
            },
            {
              path: 'mock/src/App.tsx',
              additions: 8,
              deletions: 1,
              writeCount: 1,
              toolNames: ['Write'],
              patches: [
                {
                  oldStart: 1,
                  oldLines: 0,
                  newStart: 1,
                  newLines: 8,
                  lines: ['+import { fmt } from "@/utils/format"', '+', '+export const demo = fmt(21)'],
                },
              ],
            },
          ],
        },
      }
    case 'turnFileRewindPreview':
      // mock：回退预览（1 可安全恢复 + 1 外部修改不可撤 → canApply=false 验禁用态；
      // 全绿路径改 safeFiles 两项即可）
      return {
        op: 'turnFileRewindPreviewResult',
        sessionId: req.sessionId,
        messageId: req.messageId,
        data: {
          canApply: false,
          safeFiles: [{ action: 'restore', operationCount: 2, path: 'mock/src/utils/format.ts', toolNames: ['Edit'] }],
          unsafeFiles: [
            {
              reason: 'external_modified',
              message: 'file modified outside the session',
              operationCount: 1,
              path: 'mock/src/App.tsx',
              toolNames: ['Write'],
            },
          ],
          ignoredFiles: [],
        },
      }
    case 'turnFileRewindApply':
      // mock：撤销受理 ack（store 乐观置 reverted；服务端 reverted 事件 mock 不推）
      return { op: 'turnFileRewindApplied', sessionId: req.sessionId, messageId: req.messageId }
    case 'turnFileChangesSync':
      // mock：重扫回执（dev 无真实订阅，事件由 mock 流单独注入）
      return { op: 'turnFileChangesSynced', sessionId: req.sessionId }
    case 'checkFilesExist':
      // mock：全部视为存在（dev 验收预览卡渲染链路；真实过滤行为须真机验）
      return {
        op: 'checkFilesExistResult',
        requestId: req.requestId,
        results: req.paths.map((path) => ({ path, exists: true })),
      }
    case 'getPathEnv':
      // mock：占位符展开白名单（dev 用假值形态占位，展开语义的验收须真机）
      return {
        op: 'getPathEnvResult',
        vars: { TEMP: 'C:/Users/demo/AppData/Local/Temp', TMP: 'C:/Users/demo/AppData/Local/Temp', HOME: 'C:/Users/demo' },
      }
    case 'getReplyLanguage':
      // mock：dev 回显用固定值（真实源=共享 ~/.zcode/v2/setting.json）
      return { op: 'replyLanguage', replyLanguage: '简体中文' }
    case 'setReplyLanguage':
      // mock：回显 trim 后的值（空串=清除/跟随对话语言）
      return { op: 'replyLanguageSaved', replyLanguage: req.replyLanguage.trim() }
    case 'openFileSystem':
      // mock：生产走 Java Desktop.open 调系统默认程序，dev 无真实产物文件仅记日志
      console.info('[mock] openFileSystem', req.filePath)
      return { op: 'fileOpened' }
    case 'turnFileDiff':
      // mock：dev 无 IDEA Swing 弹窗，回 shown 受理 ack（真实侧由 Java 弹内嵌对比窗）
      return { op: 'turnFileDiffShown' }
    case 'gotoSession':
      // mock：跳转会话 ack（dev 无多标签宿主，仅防误报"mock 不支持 op"错误条）
      return { op: 'gotoSessionOpened' }
    case 'forceRepaint':
      // 纯宿主副作用（JCEF 整帧重画），真实侧也不回包：静默。App 挂载即发本 op，而生产
      // 冷启动的桥注入（onLoadStart/onLoadEnd → invokeLater）可能晚于 React 首轮 effect
      // ——缺分支则启动即弹红条「mock 不支持 op: forceRepaint」（2026-12-05 真机，IDE
      // 启动风暴期 EDT 忙时复现）
      return null
    case '__jsLog':
      // 诊断日志：桥未就绪期落 mock 时静默吞掉（mock 分支缺失会弹"mock 不支持 op"）
      return { op: '__jsLogAck' }
    default:
      return { op: 'error', message: `mock 不支持 op: ${(req as { op: string }).op}` }
  }
}
