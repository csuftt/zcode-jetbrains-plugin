/**
 * 环境子页签 ZCode CLI 版本徽章回归：
 * - cli.clientVersion 有值 → CLI 版本后显示「客户端 x.y.z」chip
 * - 读不到（字段缺省）→ 不渲染客户端 chip
 * - 判代 chip（供应商注册表体系）已撤出，不再出现
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  isInJcef: () => false,
}))

import '@/i18n/config'
import i18n from '@/i18n/config'
import { BasicSettingsView } from '@/components/BasicSettingsView'
import { useStore } from '@/store/useStore'
import type { EnvStatus } from '@/types/messages'

// BasicSettingsView 挂载链（useTheme/appearance）读 localStorage，jsdom 无实现须垫
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: () => null, setItem: () => {}, removeItem: () => {},
    clear: () => {}, get length() { return 0 }, key: () => null,
  },
  configurable: true,
  writable: true,
})

/** 切到环境子页签 */
function openEnvTab() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
  const target = tabs.find((t) => /环境|Environment|環境|환경/.test(t.textContent ?? ''))
  fireEvent.click(target!)
}

function envWith(clientVersion?: string): EnvStatus {
  return {
    node: { configured: false, path: 'C:\\node\\node.exe', found: true, version: 'v20.11.1', versionTooLow: false, minVersion: 18 },
    cli: {
      configured: false,
      path: 'C:\\ZCode\\resources\\glm\\zcode.cjs',
      found: true,
      version: '0.18.3',
      ...(clientVersion ? { clientVersion } : {}),
    },
    allOk: true,
  } as EnvStatus
}

const clientChips = () => document.querySelectorAll('.basic-settings__version-badge.is-client')

describe('环境设置 ZCode 客户端版本徽章', () => {
  beforeEach(() => {
    useStore.setState({ envStatus: null, envSaving: false })
  })
  afterEach(cleanup)

  it('有客户端版本时在 CLI 版本后显示 chip', async () => {
    render(<BasicSettingsView />)
    openEnvTab()
    useStore.setState({ envStatus: envWith('3.14.3') })
    await waitFor(() => {
      expect(clientChips().length).toBe(1)
    })
    expect(clientChips()[0].textContent).toBe(
      i18n.t('settings.env.cli.clientVersionBadge', { version: '3.14.3' }),
    )
    // 判代 chip 已撤出
    expect(document.body.textContent).not.toContain('供应商注册表体系')
    expect(document.querySelectorAll('.basic-settings__version-badge.is-generation').length).toBe(0)
  })

  it('读不到客户端版本时不渲染 chip', async () => {
    render(<BasicSettingsView />)
    openEnvTab()
    useStore.setState({ envStatus: envWith() })
    await waitFor(() => {
      expect(document.body.textContent).toContain('0.18.3')
    })
    expect(clientChips().length).toBe(0)
  })
})