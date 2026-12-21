// @vitest-environment jsdom
/**
 * 大弹窗遮挡区：哪些元素算遮挡区、矩形怎样才算落进去（纯函数，不跑引擎）。
 * 引擎每拍的接入（is-occluded class）走 dev 页验收。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mascotOccluderRects, mascotRectHits } from '@/pet/mascot/engine'

// jsdom 没有布局：按 data-rect="l,t,r,b" 给矩形，没写的全 0
function mockRects() {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [l = 0, t = 0, r = 0, b = 0] = (this.getAttribute('data-rect') || '')
      .split(',')
      .map(Number)
    return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON: () => ({}) } as DOMRect
  })
}

function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

const rect = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b })

describe('大弹窗是宠物的遮挡区', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('全屏遮罩弹窗、下拉面板、输入框小浮层都算；停靠在输入框上沿的审批弹窗不算', () => {
    mockRects()
    const root = mount(`
      <div class="subagent-detail-overlay" data-rect="0,0,1000,800"></div>
      <div class="modal-overlay" data-rect="0,0,1000,800"></div>
      <div class="image-preview-overlay" data-rect="0,0,1000,800"></div>
      <div class="pairing-overlay" data-rect="0,0,1000,800"></div>
      <div class="changelog-dialog__overlay" data-rect="0,0,1000,800"></div>
      <div class="ask-user-overlay" data-rect="0,0,1000,800"></div>
      <div class="selector-dropdown" data-rect="120,300,400,620"></div>
      <div class="input-box__mention input-box__skill" data-rect="40,420,360,640"></div>
      <div class="input-box__slash" data-rect="40,420,360,640"></div>
      <div class="schedule-popover" data-rect="600,380,860,640"></div>
      <div class="smart-action-popover" data-rect="600,360,900,640"></div>
      <div class="ctx-popover" data-rect="700,380,940,620"></div>
      <div class="ask-user-overlay ask-user-overlay--dock" data-rect="0,0,1000,800"></div>
      <div class="ask-user-overlay ask-user-overlay--dock"><div class="perm-dialog" data-rect="0,0,1000,800"></div></div>
      <div class="plan-approval-overlay plan-approval-overlay--dock" data-rect="0,0,1000,800"></div>
      <div class="chat-input-box" data-rect="0,0,1000,800"></div>
    `)
    const got = mascotOccluderRects(root)
    expect(got).toHaveLength(12)
    // 停靠态的两个若是遮挡区，整屏都会被算进去
    expect(got.filter((r) => r.right - r.left === 1000)).toHaveLength(6)
    expect(got).toContainEqual(rect(120, 300, 400, 620))
    expect(got).toContainEqual(rect(600, 360, 900, 640))
    expect(got).toContainEqual(rect(700, 380, 940, 620))
  })

  it('挂着但看不见的不算：没布局、display:none、visibility:hidden、淡出到 opacity 0', () => {
    mockRects()
    const root = mount(`
      <div class="modal-overlay"></div>
      <div class="modal-overlay" data-rect="0,0,1000,800" style="display: none"></div>
      <div class="modal-overlay" data-rect="0,0,1000,800" style="visibility: hidden"></div>
      <div class="modal-overlay" data-rect="0,0,1000,800" style="opacity: 0"></div>
      <div class="selector-dropdown" data-rect="120,300,400,620" style="opacity: 0.4"></div>
    `)
    expect(mascotOccluderRects(root)).toEqual([rect(120, 300, 400, 620)])
  })

  it('矩形落进遮挡区才算被盖住：擦边（两向交错不到 6px）不算', () => {
    const occ = [rect(120, 300, 400, 620)]
    // 整只在里面 / 大半截在里面
    expect(mascotRectHits(rect(200, 400, 260, 440), occ)).toBe(true)
    expect(mascotRectHits(rect(380, 590, 440, 650), occ)).toBe(true)
    // 完全在外面
    expect(mascotRectHits(rect(500, 400, 560, 440), occ)).toBe(false)
    expect(mascotRectHits(rect(200, 100, 260, 160), occ)).toBe(false)
    // 贴着边、只探进来 5px：不算
    expect(mascotRectHits(rect(400, 400, 460, 440), occ)).toBe(false)
    expect(mascotRectHits(rect(395, 400, 455, 440), occ)).toBe(false)
    expect(mascotRectHits(rect(200, 615, 260, 660), occ)).toBe(false)
    // 一向够深、另一向只擦到：不算
    expect(mascotRectHits(rect(200, 615, 260, 700), occ)).toBe(false)
    // 两向都探进来 6px：算
    expect(mascotRectHits(rect(394, 614, 460, 700), occ)).toBe(true)
    // 比宠物还大的遮挡区（全屏遮罩）
    expect(mascotRectHits(rect(200, 400, 260, 440), [rect(0, 0, 1000, 800)])).toBe(true)
  })

  it('没有遮挡区、或宠物自己没布局时不判为被盖住', () => {
    expect(mascotRectHits(rect(200, 400, 260, 440), [])).toBe(false)
    expect(mascotRectHits(null, [rect(0, 0, 1000, 800)])).toBe(false)
  })
})
