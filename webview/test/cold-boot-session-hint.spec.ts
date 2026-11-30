/**
 * 冷启动窗口 -32004 文案区分回归测试（2026-11-13 PyCharm 案例定性）
 *
 * 场景：重启 IDE 后启动恢复重会话（775 条消息），服务端冷启动载入约 100s；
 * getSettings 撞 -32004 → resume 自愈 → resume/read 接连超时 → 自愈失败出口把
 * 外层 -32004 原样抛前端，被一刀切套上「会话槽位已满：重启 IDE 释放槽位」——
 * 而新进程槽位是空的（账本水位 0），指引自相矛盾。
 *
 * Java 侧修复：getSettings/messages 自愈失败时按驻留账本水位下发结构化 reason=coldBoot
 * （水位 < 16 → 服务端不可能因占满拒绝会话）。前端按 reason 优先走冷启动文案，
 * 无 reason 的 -32004 仍走旧槽位文案（回归保护）。
 *
 * 冷启动提示不是错误（issue#57，2026-12-01 真机后用户反馈：红色=报错，太严重）：进
 * 独立的 coldBootNotice（黄色信息条），不进 lastError，也不顶掉已有错误条；就绪回执、
 * 历史快照落地、切会话时收起。信息条不带协议原文（用户定稿）：原文只留在控制台日志。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

let messageHandler: ((msg: unknown) => void) | null = null

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => 'G:\\mock',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: (fn: (msg: unknown) => void) => { messageHandler = fn },
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: () => {},
}))

import { useStore } from '@/store/useStore'

const SID = 'sess_coldboot_1'
let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  useStore.getState().init()
  useStore.setState({ lastError: null, lastNotice: null, coldBootNotice: null, connectionStatus: 'mock' })
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

/** 信息条只说人话：有"会自动恢复"，没有槽位误导、没有"重启 IDE"、没有协议原文 */
function expectColdBootNotice(): string {
  const notice = useStore.getState().coldBootNotice || ''
  expect(notice).toContain('载入完成后会自动恢复')
  expect(notice).not.toContain('槽位')
  expect(notice).not.toContain('重启')
  expect(notice).not.toMatch(/-32004|Session is not active|请求超时|失败/)
  return notice
}

describe('冷启动窗口文案区分（reason=coldBoot）', () => {
  it('reason=coldBoot 的 -32004 走冷启动载入信息条：只说人话，不进错误条，协议原文留在控制台', () => {
    messageHandler!({
      op: 'error',
      reason: 'coldBoot',
      message: '读取设置失败: [-32004] Session is not active: sess_f210e9fc-42af-456f-8cc4-c0e7b7a956fd',
    })
    expect(expectColdBootNotice().length).toBeLessThan(80)
    expect(useStore.getState().lastError).toBeNull()
    expect(consoleError.mock.calls.flat().join(' ')).toContain('Session is not active')
  })

  it('reason=coldBoot 优先于文本正则（超时原文同样走冷启动信息条）', () => {
    // 防御性用例：若出口改为透传 e2 超时原文，结构化判据仍应压制 resumeBusy 正则
    messageHandler!({
      op: 'error',
      reason: 'coldBoot',
      message: '读取设置失败: 请求超时: session/read (10000ms)',
    })
    expectColdBootNotice()
    expect(useStore.getState().lastError).toBeNull()
  })

  it('无 reason 的 -32004 仍走槽位已满文案（回归保护）', () => {
    for (const msg of [
      '订阅失败: [-32004] Session is not active: sess_x',
      '加载消息失败: [-32004] Session is not active: sess_x',
    ]) {
      useStore.setState({ lastError: null, coldBootNotice: null })
      messageHandler!({ op: 'error', message: msg })
      expect(useStore.getState().lastError).toContain('槽位已满')
      expect(useStore.getState().coldBootNotice).toBeNull()
    }
  })

  it('冷启动信息条不顶掉已有的错误条', () => {
    useStore.setState({ lastError: '之前的错误' })
    messageHandler!({ op: 'error', reason: 'coldBoot', message: '读取消息失败: [-32004] Session is not active: sess_x' })
    expect(useStore.getState().lastError).toBe('之前的错误')
    expectColdBootNotice()
  })

  it('busyRetryRecovered 收起冷启动信息条（issue#57 就绪自动恢复）', () => {
    // Java 侧冷启动自愈就绪后补推 settings+messages 并发 busyRetryRecovered，
    // 前端据此收起信息条——用户无需手动切走切回
    messageHandler!({ op: 'error', reason: 'coldBoot', message: '读取消息失败: [-32004] Session is not active: sess_x' })
    expectColdBootNotice()
    messageHandler!({ op: 'busyRetryRecovered' })
    expect(useStore.getState().coldBootNotice).toBeNull()
  })

  it('历史快照落地时收起冷启动信息条（切走切回重拉成功等正路径）', () => {
    useStore.getState().selectSession({ sessionId: SID, workspacePath: 'G:\\mock' })
    messageHandler!({ op: 'error', reason: 'coldBoot', message: `读取消息失败: [-32004] Session is not active: ${SID}` })
    expectColdBootNotice()
    messageHandler!({
      op: 'messages',
      sessionId: SID,
      messages: [{
        info: { role: 'user', id: 'srv_u_1', sessionID: SID, time: { created: Date.now() - 1000 } },
        parts: [{ type: 'text', text: '历史' }],
      }],
    })
    expect(useStore.getState().coldBootNotice).toBeNull()
  })

  it('切会话时不把冷启动信息条带到新会话', () => {
    messageHandler!({ op: 'error', reason: 'coldBoot', message: '读取消息失败: [-32004] Session is not active: sess_x' })
    expectColdBootNotice()
    useStore.getState().selectSession({ sessionId: 'sess_other', workspacePath: 'G:\\mock' })
    expect(useStore.getState().coldBootNotice).toBeNull()
  })
})
