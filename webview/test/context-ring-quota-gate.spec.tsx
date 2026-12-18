/**
 * 悬浮窗 GLM 额度区显示门控测试（「始终显示 GLM 用量」开关，utils/glmQuotaDisplayConfig.ts）
 *
 * 覆盖：
 *   1. 第三方渠道（默认配置）：额度区不渲染也不拉取
 *   2. 第三方渠道 + alwaysShow=true：有额度数据才渲染；无数据/失败不渲染
 *   3. bigmodel 系渠道：有额度数据渲染；无数据/失败/加载中同样不渲染（不显示错误占位）
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: vi.fn(),
  isInJcef: () => false,
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ContextRing } from '@/components/ContextRing'

const VALID_QUOTA = {
  level: 'Max',
  limits: [
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 40, nextResetTime: 4102444800000 },
  ],
}

// autoCompactConfig / glmQuotaDisplayConfig 走 persist kv（window.localStorage）：
// jsdom 29 是空壳，Map 桩替换
const storage = new Map<string, string>()
const lsMock = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => { storage.set(k, v) },
  removeItem: (k: string) => { storage.delete(k) },
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() { return storage.size },
  clear: () => storage.clear(),
}
Object.defineProperty(window, 'localStorage', { configurable: true, value: lsMock })

const ring = () => document.querySelector('.context-ring') as HTMLElement

beforeEach(() => {
  storage.clear()
  useStore.setState({
    contextUsage: { used: 50000, size: 190000, hitRate: 0.8 },
    quota: null,
    quotaLoading: false,
    quotaFetchedAt: 0,
    usageError: null,
  })
})

afterEach(() => {
  cleanup()
  useStore.setState({
    contextUsage: null,
    currentModel: null,
    quota: null,
    quotaLoading: false,
    quotaFetchedAt: 0,
    usageError: null,
  })
})

const openPopover = () => {
  render(<ContextRing />)
  fireEvent.mouseEnter(ring())
}

describe('GLM 额度区显示门控', () => {
  it('第三方渠道 + 默认配置：额度区不渲染', () => {
    useStore.setState({ currentModel: { providerId: 'custom:my-gateway', modelId: 'combo-x' } as never })
    openPopover()
    expect(screen.queryByText('GLM 额度剩余')).toBeNull()
  })

  it('第三方渠道 + alwaysShow=true：无额度数据不渲染', () => {
    storage.set('zcode.glmQuotaDisplay.config', JSON.stringify({ alwaysShow: true }))
    useStore.setState({ currentModel: { providerId: 'custom:my-gateway', modelId: 'combo-x' } as never })
    useStore.setState({ quota: { limits: [] } as never, quotaFetchedAt: Date.now() })
    openPopover()
    expect(screen.queryByText('GLM 额度剩余')).toBeNull()
  })

  it('第三方渠道 + alwaysShow=true：有额度数据渲染窗口卡', () => {
    storage.set('zcode.glmQuotaDisplay.config', JSON.stringify({ alwaysShow: true }))
    useStore.setState({ currentModel: { providerId: 'custom:my-gateway', modelId: 'combo-x' } as never })
    useStore.setState({ quota: VALID_QUOTA as never, quotaFetchedAt: Date.now() })
    openPopover()
    expect(screen.getByText('GLM 额度剩余')).toBeTruthy()
    expect(screen.getByText('Max')).toBeTruthy()
  })

  it('bigmodel 系渠道：有额度数据渲染（回归基线）', () => {
    useStore.setState({ currentModel: { modelId: 'GLM-5.2', providerId: 'builtin:bigmodel-coding-plan' } })
    useStore.setState({ quota: VALID_QUOTA as never, quotaFetchedAt: Date.now() })
    openPopover()
    expect(screen.getByText('GLM 额度剩余')).toBeTruthy()
  })

  it('bigmodel 系渠道：查询失败/无数据/加载中均不渲染错误占位', () => {
    useStore.setState({ currentModel: { modelId: 'GLM-5.2', providerId: 'builtin:bigmodel-coding-plan' } })
    useStore.setState({ usageError: '额度查询失败：HTTP 404' })
    openPopover()
    expect(screen.queryByText('GLM 额度剩余')).toBeNull()
    expect(screen.queryByText('额度查询失败：HTTP 404')).toBeNull()
    cleanup()

    useStore.setState({ usageError: null, quota: { limits: [] } as never, quotaFetchedAt: Date.now() })
    openPopover()
    expect(screen.queryByText('GLM 额度剩余')).toBeNull()
    cleanup()

    useStore.setState({ quota: null, quotaLoading: true })
    openPopover()
    expect(screen.queryByText('GLM 额度剩余')).toBeNull()
  })
})
