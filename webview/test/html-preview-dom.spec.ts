import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const script = readFileSync(new URL('../../intellij-plugin/src/main/resources/htmlpreview/zcode-html-preview.js', import.meta.url), 'utf8')
const instances: JSDOM[] = []

const TEST_MENU_ICON = 'data:image/svg+xml;base64,PHN2Zy8+'
type PreviewOptions = { highlightApi?: boolean }

function preview(body: string, options: PreviewOptions = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'file:///preview.html',
  })
  instances.push(dom)
  const win = dom.window
  if (options.highlightApi) {
    class FakeHighlight {
      ranges: Range[] = []
      add(range: Range) {
        this.ranges.push(range)
      }
    }
    Object.defineProperty(win, 'Highlight', { value: FakeHighlight, configurable: true })
    Object.defineProperty(win, 'CSS', {
      value: { highlights: new Map<string, FakeHighlight>() },
      configurable: true,
    })
  }
  const messages: Array<Record<string, unknown>> = []
  const scroll = vi.fn()
  Object.defineProperty(win.HTMLElement.prototype, 'scrollIntoView', { value: scroll })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    value: () => ({ left: 10, top: 10, width: 60, height: 20, right: 70, bottom: 30 }),
  })
  const bridge = win as unknown as {
    __ZCP_SEND__: (payload: string) => void
    __ZCP_PAGE_ID__: number
    __ZCP_MENU_LABEL__: string
    __ZCP_MENU_ICON__: string
    __ZCP_MENU_FONT_LABEL__: string
    __ZCP_MENU_FIND_LABEL__: string
    __ZCP_SEARCH_SHORTCUT__: string
    __ZCODE_HTML_PREVIEW__: {
      setSearch(mode: string, query: string): void
      next(): void
      prev(): void
      clearSearch(): void
      hideContextMenu(): void
      setSearchBarOpen(open: boolean): void
      sendState(): void
    }
  }
  bridge.__ZCP_PAGE_ID__ = 42
  bridge.__ZCP_MENU_LABEL__ = '发送选中内容到 ZC GUI'
  bridge.__ZCP_MENU_ICON__ = TEST_MENU_ICON
  bridge.__ZCP_MENU_FONT_LABEL__ = '调整字体大小...'
  bridge.__ZCP_MENU_FIND_LABEL__ = '查找...'
  bridge.__ZCP_SEARCH_SHORTCUT__ = 'Ctrl+F'
  bridge.__ZCP_SEND__ = (payload) => messages.push(JSON.parse(payload))
  win.eval(script)
  const api = bridge.__ZCODE_HTML_PREVIEW__
  const latest = (type: string) => messages.filter((msg) => msg.type === type).at(-1)
  const openMenu = () => dom.window.document.querySelector('[data-zcp-context-menu]') as HTMLElement | null
  const menuItem = (action: string) => dom.window.document.querySelector(`[data-zcp-menu-item="${action}"]`) as HTMLElement | null
  const menuItems = () => Array.from(dom.window.document.querySelectorAll('[data-zcp-menu-item]')) as HTMLElement[]
  const menuSeparator = () => dom.window.document.querySelector('[data-zcp-menu-separator]') as HTMLElement | null
  const menuIcon = () => dom.window.document.querySelector('[data-zcp-menu-icon]') as HTMLImageElement | null
  const menuShortcut = () => dom.window.document.querySelector('[data-zcp-menu-shortcut]') as HTMLElement | null
  const rightClick = (target: EventTarget, x = 10, y = 20) => {
    const e = new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y })
    target.dispatchEvent(e)
    return e
  }
  const selectRange = (node: Node, start: number, end: number) => {
    const range = win.document.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const selection = win.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return range
  }
  const clearSelection = () => win.getSelection()!.removeAllRanges()
  const clickMenu = (action: string) => {
    const item = menuItem(action)!
    item.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }))
  }
  const highlightTexts = (name: string): string[] => {
    if (!options.highlightApi) return []
    const registry = (win as unknown as { CSS: { highlights: Map<string, { ranges: Range[] }> } }).CSS.highlights
    const highlight = registry.get(name)
    return (highlight?.ranges ?? []).map((range) => range.toString())
  }
  const nextFrame = () => new Promise<void>((resolve) => {
    win.requestAnimationFrame(() => resolve())
  })
  const visibleOverlayBoxes = () => Array.from(dom.window.document.querySelectorAll('[data-zcp-overlay-box]'))
    .filter((el) => (el as HTMLElement).style.display !== 'none').length
  return {
    win, doc: win.document, api, latest, scroll, openMenu, menuItem, menuItems, menuSeparator,
    menuIcon, menuShortcut, rightClick, selectRange, clearSelection, clickMenu, nextFrame, highlightTexts,
    visibleOverlayBoxes,
  }
}

afterEach(() => {
  for (const dom of instances.splice(0)) dom.window.close()
})

describe('HTML 预览 DOM 搜索与划选右键菜单', () => {
  it('CSS 搜索、循环跳转与清除状态', async () => {
    const { api, latest, scroll, doc, nextFrame, visibleOverlayBoxes } = preview(
      '<button id="first" class="item">保存</button><button id="second" class="item">提交</button>',
    )
    api.setSearch('css', '.item')
    expect(latest('state')).toMatchObject({ matches: 2, index: 0, pageId: 42 })
    expect(latest('state')).not.toHaveProperty('pickActive')
    expect(latest('state')).not.toHaveProperty('hasCandidate')
    await nextFrame()
    expect(visibleOverlayBoxes()).toBeGreaterThan(0)
    api.next()
    expect(latest('state')).toMatchObject({ matches: 2, index: 1 })
    expect(scroll).toHaveBeenCalled()
    api.prev()
    expect(latest('state')).toMatchObject({ index: 0 })
    api.clearSearch()
    expect(latest('state')).toMatchObject({ matches: 0, index: -1 })
    expect(visibleOverlayBoxes()).toBe(0)
    expect(doc.getElementById('second')!.getAttribute('style')).toBeNull()
  })

  it('划选文字右键弹出 Markdown 风格菜单并回传选区上下文', () => {
    const { win, doc, latest, rightClick, openMenu, menuItems, menuItem, menuSeparator, menuIcon, menuShortcut, selectRange, clickMenu, clearSelection } = preview(
      '<p id="target">前缀上下文 目标选中文本 后续上下文</p><p id="other">其他内容</p>',
    )
    const textNode = doc.getElementById('target')!.firstChild!
    selectRange(textNode, 6, 12)
    const event = rightClick(doc.getElementById('target')!)
    expect(event.defaultPrevented).toBe(true)
    expect(openMenu()?.style.display).toBe('block')
    expect(menuItems()).toHaveLength(3)
    expect(menuItem('send')?.textContent).toBe('发送选中内容到 ZC GUI')
    expect(menuItem('adjustFontSize')?.textContent).toBe('调整字体大小...')
    expect(menuItem('find')?.textContent).toBe('查找...Ctrl+F')
    expect(menuShortcut()?.textContent).toBe('Ctrl+F')
    expect(menuSeparator()).not.toBeNull()
    expect(menuIcon()?.getAttribute('src')).toBe(TEST_MENU_ICON)
    expect(menuIcon()?.style.width).toBe('16px')
    expect(menuItem('send')?.style.background).toMatch(/#2a4371|rgb\(42,\s*67,\s*113\)/)

    // 悬停切换高亮项（首项默认高亮）
    menuItem('adjustFontSize')!.dispatchEvent(new win.MouseEvent('mouseenter', { bubbles: true }))
    expect(menuItem('send')?.style.background).toBe('')
    expect(menuItem('adjustFontSize')?.style.background).not.toBe('')

    clickMenu('send')
    expect(openMenu()?.style.display).toBe('none')
    const sent = latest('selectionReference')
    expect(sent).toMatchObject({
      type: 'selectionReference',
      pageId: 42,
      text: '目标选中文本',
      head: '目标选中文本',
      tail: '目标选中文本',
      before: '前缀上下文',
    })
    expect((sent.after as string).startsWith('后续上下文')).toBe(true)

    // 无选区时保留页面原生右键
    clearSelection()
    const plainEvent = rightClick(doc.getElementById('other')!)
    expect(plainEvent.defaultPrevented).toBe(false)
    expect(openMenu()?.style.display).toBe('none')
  })

  it('菜单调整字体大小与查找项回传宿主，Esc 关闭菜单', () => {
    const { win, doc, latest, rightClick, openMenu, selectRange, clickMenu } = preview(
      '<p id="target">选中一段文字</p>',
    )
    const node = doc.getElementById('target')!.firstChild!
    selectRange(node, 0, 4)
    rightClick(doc.getElementById('target')!)
    expect(openMenu()?.style.display).toBe('block')
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(openMenu()?.style.display).toBe('none')
    expect(latest('closeSearch')).toBeUndefined()

    rightClick(doc.getElementById('target')!)
    clickMenu('adjustFontSize')
    expect(latest('adjustFontSize')).toMatchObject({ type: 'adjustFontSize', pageId: 42 })
    expect(openMenu()?.style.display).toBe('none')

    rightClick(doc.getElementById('target')!)
    clickMenu('find')
    expect(latest('openSearch')).toMatchObject({ type: 'openSearch', pageId: 42 })
    expect(openMenu()?.style.display).toBe('none')
  })

  it('超大选区只回传首尾片段并保持消息有界', () => {
    const big = '甲'.repeat(13000)
    const { doc, latest, rightClick, selectRange, clickMenu } = preview(`<p id="big">${big}</p>`)
    const node = doc.getElementById('big')!.firstChild!
    selectRange(node, 0, big.length)
    rightClick(doc.getElementById('big')!)
    clickMenu('send')
    const sent = latest('selectionReference')!
    expect(sent.text).toBe('')
    expect((sent.head as string).length).toBe(4000)
    expect((sent.tail as string).length).toBe(4000)
  })

  it('文本选择具体节点，XPath 匹配元素，无效表达式有错误状态', () => {
    const { api, latest } = preview(
      '<section><p id="leaf">用户管理</p></section><button id="submit" type="submit">提交</button>',
    )
    api.setSearch('text', '用户管理')
    expect(latest('state')).toMatchObject({ matches: 1, index: 0 })
    api.setSearch('xpath', '//button[@type="submit"]')
    expect(latest('state')).toMatchObject({ matches: 1, index: 0 })
    api.setSearch('css', '[')
    expect(latest('state')).toMatchObject({ error: 'invalid-css', matches: 0 })
    api.setSearch('xpath', '//*[')
    expect(latest('state')).toMatchObject({ error: 'invalid-xpath', matches: 0 })
  })

  it('文本搜索只保留关键词黄色高亮，不框选元素块，并随当前匹配切换', async () => {
    const { api, latest, doc, highlightTexts, nextFrame, visibleOverlayBoxes } = preview(
      '<section><p id="a">生产环境和生产部署</p></section><p id="b">另一处生产</p><p>无关</p>',
      { highlightApi: true },
    )
    api.setSearch('text', '生产')
    expect(latest('state')).toMatchObject({ matches: 2, index: 0 })
    expect(highlightTexts('zcp-search-all')).toEqual(['生产', '生产', '生产'])
    expect(highlightTexts('zcp-search-current')).toEqual(['生产', '生产'])
    await nextFrame()
    expect(visibleOverlayBoxes()).toBe(0)
    const style = doc.querySelector('style[data-zcp-highlight-style="1"]')
    expect(style?.textContent).toContain('::highlight(zcp-search-all)')
    expect(style?.textContent).toContain('background-color:#ffe066')

    api.next()
    expect(latest('state')).toMatchObject({ index: 1 })
    expect(highlightTexts('zcp-search-current')).toEqual(['生产'])
    await nextFrame()
    expect(visibleOverlayBoxes()).toBe(0)

    api.clearSearch()
    expect(highlightTexts('zcp-search-all')).toEqual([])
    expect(highlightTexts('zcp-search-current')).toEqual([])
  })

  it('Ctrl+F 通知宿主打开搜索栏，搜索状态下 Esc 关闭搜索栏并阻止默认行为', () => {
    const { win, latest } = preview('<p>hello</p>')
    const event = new win.KeyboardEvent('keydown', {
      key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true,
    })
    win.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(latest('openSearch')).toMatchObject({ type: 'openSearch', pageId: 42 })

    // 空查询的搜索栏状态下按 Esc 也通知宿主收起查找栏（不再要求有搜索条件）
    const esc = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    win.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(true)
    expect(latest('closeSearch')).toMatchObject({ type: 'closeSearch', pageId: 42 })
  })

  it('宿主同步查找栏开合状态后 Esc 可关闭无条件的空搜索栏', () => {
    const { win, api, latest } = preview('<p>hello</p>')
    api.setSearchBarOpen(true)
    const esc = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    win.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(true)
    expect(latest('closeSearch')).toMatchObject({ type: 'closeSearch', pageId: 42 })
  })

  it('搜索高亮状态下按 Esc 清除高亮并通知宿主收起查找栏', async () => {
    const { win, api, latest, doc, nextFrame, visibleOverlayBoxes } = preview('<button class="item">保存</button>')
    api.setSearch('css', '.item')
    expect(latest('state')).toMatchObject({ matches: 1 })
    await nextFrame()
    expect(visibleOverlayBoxes()).toBeGreaterThan(0)
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(latest('state')).toMatchObject({ matches: 0 })
    expect(latest('closeSearch')).toMatchObject({ type: 'closeSearch', pageId: 42 })
    const visibleBoxes = Array.from(doc.querySelectorAll('[data-zcp-overlay-box]'))
      .filter((el) => (el as HTMLElement).style.display !== 'none')
    expect(visibleBoxes.length).toBe(0)
  })

  it('动态 DOM 属性变化后重新执行 CSS 查询', async () => {
    const { api, latest, doc } = preview('<button id="dynamic" data-state="off">保存</button>')
    api.setSearch('css', '[data-state="on"]')
    expect(latest('state')).toMatchObject({ matches: 0 })
    doc.getElementById('dynamic')!.setAttribute('data-state', 'on')
    await vi.waitFor(() => expect(latest('state')).toMatchObject({ matches: 1, index: 0 }), { timeout: 1000 })
  })
})