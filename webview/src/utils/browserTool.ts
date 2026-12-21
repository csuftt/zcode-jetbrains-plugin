/**
 * 浏览器调试 MCP 工具识别：给工具卡换对应浏览器（Chrome / Edge）图标用。
 *
 * browser-use 技能的浏览器操作统一经 `mcp__node_repl__js` 执行（代码里会引导
 * browser-client.mjs / agent.browsers），另有直接暴露的 `mcp__*browser*__*` 工具；
 * 普通 node_repl JS 调用不应被误判为浏览器调试。
 */

export type BrowserBrand = 'chrome' | 'edge'

const NODE_REPL_BROWSER_HINTS = [
  /browser-client\.mjs/,
  /setupBrowserRuntime/,
  /agent\.browsers/,
  /browser\.tabs/,
  /browser\.user/,
  /tab\.playwright/,
  /tab\.cua/,
  /ZCODE_PLUGIN_ROOT/,
]

export function isBrowserDebugToolCall(
  tool: string,
  input?: Record<string, unknown>,
  output?: string,
): boolean {
  if (!tool.startsWith('mcp__')) return false
  const lower = tool.toLowerCase()
  if (lower.includes('browser')) return true
  if (lower.startsWith('mcp__node_repl__') || lower === 'mcp__node_repl__js') {
    const code = typeof input?.code === 'string' ? input.code : ''
    if (NODE_REPL_BROWSER_HINTS.some((re) => re.test(code))) return true
    const text = output ?? ''
    return /browser-client\.mjs|Google Chrome \(ZCode extension\)|controlledTabs|userTabs/.test(text)
  }
  return false
}

export function brandFromBrowserName(name?: string | null): BrowserBrand | null {
  const n = (name || '').toLowerCase()
  if (!n) return null
  if (n.includes('edge')) return 'edge'
  if (n.includes('chrome') || n.includes('chromium')) return 'chrome'
  return null
}

export function browserBrandFromStatus(
  status?: {
    browserName?: string
    claims?: { browserName?: string }[]
  } | null,
  connections?: { browserName?: string }[] | null,
): BrowserBrand | null {
  for (const c of status?.claims ?? []) {
    const b = brandFromBrowserName(c.browserName)
    if (b) return b
  }
  const top = brandFromBrowserName(status?.browserName)
  if (top) return top
  const names = (connections ?? []).map((c) => c.browserName).filter((x): x is string => !!x)
  const brands = new Set(names.map(brandFromBrowserName).filter((x): x is BrowserBrand => !!x))
  if (brands.size === 1) return [...brands][0]
  return null
}

export function detectBrowserBrandForToolCall(
  tool: string,
  input?: Record<string, unknown>,
  output?: string,
  storeBrand?: BrowserBrand | null,
): BrowserBrand | null {
  if (!isBrowserDebugToolCall(tool, input, output)) return null
  if (storeBrand) return storeBrand
  const inputText = [
    typeof input?.code === 'string' ? input.code : '',
    typeof input?.args === 'string' ? input.args : '',
    typeof input?.title === 'string' ? input.title : '',
  ].join('\n')
  const text = `${inputText}\n${output ?? ''}`
  if (/Microsoft\s+Edge|edge:\/\//i.test(text)) return 'edge'
  if (/Google\s+Chrome|chrome:\/\//i.test(text)) return 'chrome'
  return null
}
