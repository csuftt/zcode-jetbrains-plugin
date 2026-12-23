/**
 * 内置渠道启用/停用开关（NEW 代 provider_config.json，写 personal overlay visibility）：
 * - NEW 代账号/内置渠道卡渲染渠道级 toggle（取代只读绿勾徽章）
 * - 点击停用发 modelToggleProvider enabled:false；停用态显示「已禁用」+ 启用开关
 * - 停用渠道不显示「客户端选中/兜底生效」状态徽章
 * - OLD 代（modelManageNewCli=false）内置渠道仍为只读徽章（已由
 *   model-list-builtin-readonly.spec.tsx 覆盖）
 */

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'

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

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ModelListView } from '@/components/ModelListView'
import type { ModelManageProvider } from '@/types/messages'

const provider = (over: Partial<ModelManageProvider>): ModelManageProvider => ({
  providerName: over.providerId ?? 'p',
  enabled: true,
  models: [],
  ...over,
})

const SEED: ModelManageProvider[] = [
  provider({
    providerId: 'account:bigmodel-individual-coding-plan',
    providerName: 'BigModel',
    plan: 'personal',
    via: 'selected',
    enabled: true,
    models: [{ modelId: 'GLM-5.3', modelName: 'GLM-5.3' }],
  }),
  provider({
    providerId: 'account:zai-individual-coding-plan',
    providerName: 'Z.ai',
    plan: 'personal',
    via: 'selected',
    enabled: false,
    models: [{ modelId: 'GLM-5.4', modelName: 'GLM-5.4' }],
  }),
]

beforeEach(() => {
  sentRequests.length = 0
  messageHandler = null
  useStore.getState().init()
  useStore.setState({
    modelProviders: SEED.map((p) => structuredClone(p)),
    modelManageLoading: false,
    modelManageNewCli: true,
    modelTogglingId: null,
    modelTogglingKey: null,
  })
})

afterEach(cleanup)

describe('内置渠道启停（NEW 代）', () => {
  it('账号渠道渲染渠道级开关，点击停用发 modelToggleProvider enabled:false', () => {
    render(<ModelListView />)
    const disableBtn = screen.getByTitle('停用该内置渠道（停用后不在模型下拉中显示）')
    fireEvent.click(disableBtn)
    expect(sentRequests).toContainEqual({
      op: 'modelToggleProvider',
      providerId: 'account:bigmodel-individual-coding-plan',
      enabled: false,
    })
  })

  it('停用态渠道显示「已禁用」与启用开关，点击发 enabled:true；不渲染生效徽章', () => {
    render(<ModelListView />)
    expect(screen.getAllByText('已禁用')).toHaveLength(1)
    const enableBtn = screen.getByTitle('启用该内置渠道（写回 provider_config.json，立即恢复）')
    fireEvent.click(enableBtn)
    expect(sentRequests).toContainEqual({
      op: 'modelToggleProvider',
      providerId: 'account:zai-individual-coding-plan',
      enabled: true,
    })
    // 启用中的卡片显示 via 徽章，停用卡片即使带 via 也不显示
    expect(screen.getAllByTitle('ZCode 客户端当前选中的渠道，权威生效')).toHaveLength(1)
  })

  it('渠道启停单飞：在途时再点其他内置开关不发请求', () => {
    render(<ModelListView />)
    fireEvent.click(screen.getByTitle('停用该内置渠道（停用后不在模型下拉中显示）'))
    fireEvent.click(screen.getByTitle('启用该内置渠道（写回 provider_config.json，立即恢复）'))
    expect(sentRequests.filter((r) => r.op === 'modelToggleProvider')).toHaveLength(1)
  })
})
