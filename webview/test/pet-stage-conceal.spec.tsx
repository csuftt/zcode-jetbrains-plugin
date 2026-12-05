/**
 * 离开会话视图时收起宠物舞台（2026-12-07 真机：切到设置页，宠物还压在设置内容上）。
 *
 * 自由停放时引擎把舞台直接挂在 body 上，不在会话列里，会话列 display:none 带不走它。
 * PetStage 量到输入卡不可见（= 离开了会话视图）时给 body 挂 pet-concealed，pet.less 据此收起舞台。
 * jsdom 不套样式：这里盯挂类 / 摘类的时机，以及类名与 pet.less 选择器一致。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRef } from 'react'

vi.mock('@/ipc/bridge', () => ({
  initBridge: () => {},
  isInJcef: () => false,
  getWorkspacePath: () => '',
  getTabWorkspacePath: () => '',
  getInitialSessionId: () => '',
  onMessage: () => () => {},
  onStreamEvent: () => {},
  onStreamBatch: () => {},
  sendToJava: () => {},
}))

import '@/i18n/config'
import { PetStage } from '@/pet/PetStage'
import { defaultPetConfig, writePetConfig } from '@/pet/petConfig'

// jsdom 的 localStorage 没有方法，注入 Map 桩（宠物配置走 persist 的 localStorage 通道）
const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
    key: (i: number) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size },
    clear: () => storage.clear(),
  },
})

// jsdom 没有布局：输入卡按 data-rect="l,t,r,b" 给矩形（会话列 display:none 时全 0）
function mockRects() {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [l = 0, t = 0, r = 0, b = 0] = (this.getAttribute('data-rect') || '')
      .split(',')
      .map(Number)
    return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON: () => ({}) } as DOMRect
  })
}

const VISIBLE = '20,600,760,720'
const HIDDEN = '0,0,0,0'

const concealed = () => document.body.classList.contains('pet-concealed')

function mountStage(rect: string) {
  const cardRef = createRef<HTMLDivElement>()
  const utils = render(
    <>
      <div className="chat-input-box" data-rect={rect} ref={cardRef} />
      <PetStage cardRef={cardRef} />
    </>,
  )
  const card = utils.container.querySelector('.chat-input-box') as HTMLElement
  const host = document.body.querySelector('.pet-mascot-host') as HTMLElement
  return {
    host,
    // 切换视图后卡片重新布局，PetStage 靠 resize / 定时器重量
    relayout: (next: string) => {
      card.setAttribute('data-rect', next)
      act(() => { window.dispatchEvent(new Event('resize')) })
    },
    unmount: utils.unmount,
  }
}

beforeEach(() => {
  storage.clear()
  mockRects()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.classList.remove('pet-concealed')
})

describe('离开会话视图时收起宠物舞台', () => {
  it('自由停放：输入卡可见时 body 不挂类；卡不可见（切到设置 / 历史页）挂上，回到会话页摘掉', () => {
    writePetConfig({ ...defaultPetConfig(), placement: 'free' })
    const { relayout } = mountStage(VISIBLE)
    expect(concealed()).toBe(false)

    relayout(HIDDEN)
    expect(concealed()).toBe(true)

    relayout(VISIBLE)
    expect(concealed()).toBe(false)
  })

  it('停在输入框上沿：宿主跟着藏 / 现，类照样挂摘', () => {
    const { host, relayout } = mountStage(VISIBLE)
    expect(host.style.display).toBe('block')
    expect(concealed()).toBe(false)

    relayout(HIDDEN)
    expect(host.style.display).toBe('none')
    expect(concealed()).toBe(true)

    relayout(VISIBLE)
    expect(host.style.display).toBe('block')
    expect(concealed()).toBe(false)
  })

  it('舞台卸载时把类摘掉', () => {
    const { relayout, unmount } = mountStage(VISIBLE)
    relayout(HIDDEN)
    expect(concealed()).toBe(true)

    unmount()
    expect(concealed()).toBe(false)
  })

  it('挂到 body 的类名与 pet.less 里收起自由停放舞台的选择器是同一个', () => {
    const less = readFileSync(path.resolve(__dirname, '../src/styles/pet.less'), 'utf8')
    expect(less).toMatch(/\.pet-concealed\s+\.zu-mascot-free\s*\{[^}]*display:\s*none/)
  })
})
