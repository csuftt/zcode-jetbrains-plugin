/**
 * 浏览器调试 MCP 工具卡图标：按当前调试浏览器显示 Chrome / Edge 品牌图标；
 * 普通 node_repl 调用保持 package 图标，无法识别品牌时回退通用浏览器图标。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/ipc/bridge', () => ({
  sendToJava: () => {},
  openExternalUrl: () => {},
}))

import '@/i18n/config'
import { useStore } from '@/store/useStore'
import { ToolCallCard } from '@/components/ToolCallCard'
import type { ToolPart } from '@/types/messages'

let seq = 0
function replPart(code: string, output = ''): ToolPart {
  return {
    type: 'tool',
    callID: `call_repl_${seq++}`,
    tool: 'mcp__node_repl__js',
    state: {
      status: 'completed',
      input: { code, title: 'mcp__node_repl__js' },
      output,
      time: { start: 1787283860000, end: 1787283861000 },
    },
  }
}

beforeEach(() => {
  useStore.setState({
    browserSessionStatus: null,
    browserExtensionState: null,
  })
})

afterEach(cleanup)

describe('浏览器调试 MCP 工具图标', () => {
  it('node_repl 调用 browser-use 且代码指向 Google Chrome → Chrome 图标', () => {
    const code = `const url = "browser-client.mjs"; await setupBrowserRuntime(); const target = infos.find(i => i.metadata?.browserName === "Google Chrome")`
    const { container } = render(<ToolCallCard part={replPart(code)} />)
    expect(container.querySelector('svg.tool-card__brand-icon--chrome')).not.toBeNull()
    expect(container.querySelector('.codicon-package')).toBeNull()
  })

  it('当前会话调试的是 Edge → Edge 图标', () => {
    useStore.setState({
      browserSessionStatus: {
        sessionId: 'sess_1',
        ok: true,
        debuggerAttached: true,
        browserName: 'Microsoft Edge',
        claims: [{ browserId: 'extension:edge', browserName: 'Microsoft Edge', tabId: 'chrome-tab:1', debuggerAttached: true }],
      },
    })
    const { container } = render(<ToolCallCard part={replPart('await setupBrowserRuntime(); await tab.playwright.domSnapshot()')} />)
    expect(container.querySelector('svg.tool-card__brand-icon--edge')).not.toBeNull()
  })

  it('普通 node_repl JS 调用不换图标（仍是 package）', () => {
    const { container } = render(<ToolCallCard part={replPart('const x = [1, 2, 3].map((n) => n * 2); nodeRepl.write(x)')} />)
    expect(container.querySelector('svg.tool-card__brand-icon')).toBeNull()
    expect(container.querySelector('.codicon-package')).not.toBeNull()
  })

  it('浏览器调用但无法识别品牌 → 回退通用浏览器图标', () => {
    const { container } = render(<ToolCallCard part={replPart('await setupBrowserRuntime(); await agent.browsers.list()')} />)
    expect(container.querySelector('svg.tool-card__brand-icon')).toBeNull()
    expect(container.querySelector('.codicon-browser')).not.toBeNull()
  })
})
