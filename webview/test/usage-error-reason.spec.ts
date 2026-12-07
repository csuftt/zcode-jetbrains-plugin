/**
 * 用量错误原因码 → i18n（2026-12-07 评审整改）
 *
 * 宿主不再把异常原文直接塞进 error 给前端展示；reason 是机器可读原因
 * （schemaMismatch/timeout/failed），文案由前端按当前语言渲染，未知原因
 * 才回退原始 message（诊断兜底）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
})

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
import i18n from '@/i18n/config'

const SID = 'sess_usage_error_1'

beforeEach(() => {
  storage.clear()
  useStore.setState({
    currentSessionId: SID,
    turnUsageError: null,
    contextCompositionV4Error: null,
  })
  useStore.getState().init()
})

describe('逐轮用量错误原因码', () => {
  it('timeout 用本地化文案', () => {
    messageHandler!({ op: 'turnUsage', sessionId: SID, error: 'timeout', reason: 'timeout' })
    expect(useStore.getState().turnUsageError).toBe(i18n.t('usage.contextDetails.turns.timeout'))
  })

  it('failed 用本地化文案', () => {
    messageHandler!({ op: 'turnUsage', sessionId: SID, error: 'failed', reason: 'failed' })
    expect(useStore.getState().turnUsageError).toBe(i18n.t('usage.contextDetails.turns.failed'))
  })

  it('未知 reason 保留原始 message', () => {
    messageHandler!({ op: 'turnUsage', sessionId: SID, error: 'boom', reason: 'weird' })
    expect(useStore.getState().turnUsageError).toBe('boom')
  })
})

describe('上下文组成 V4 错误原因码', () => {
  it('failed 用本地化文案', () => {
    messageHandler!({ op: 'contextCompositionV4', sessionId: SID, error: 'failed', reason: 'failed' })
    expect(useStore.getState().contextCompositionV4Error).toBe(
      i18n.t('usage.contextDetails.compositionV4.error'),
    )
  })

  it('未知 reason 保留原始 message', () => {
    messageHandler!({ op: 'contextCompositionV4', sessionId: SID, error: 'boom', reason: 'weird' })
    expect(useStore.getState().contextCompositionV4Error).toBe('boom')
  })
})