/**
 * forceRepaint：请宿主把 JCEF 里的页面整帧重画并整帧拷贝（OSR 残帧兜底，宿主侧入口
 * ZCodeToolWindowPanel.handleForceRepaint）。前端只管「什么时候发」：
 *   - 整页视图切换（App.tsx 的 [currentView] effect）
 *   - 全屏遮罩弹窗开合（本文件 watchFullscreenOverlays）
 * 时机统一是「本次提交的首帧画完之后」（双 rAF）：那一帧可能很重，请求排它后面才不被
 * 合并处理；首帧落地前的多次请求合并成一次。
 */
import { sendToJava } from '../ipc/bridge'

/**
 * 盖满视口的遮罩弹窗（position: fixed; inset: 0）：出现与消失都是整屏内容变更。
 * 下拉、引用列表这类小浮层开合频繁、只动局部，不在此列。
 */
export const FULLSCREEN_OVERLAY_SELECTOR = [
  '.subagent-detail-overlay', // 子代理详情 / 报告、计划全文预览、粘贴文本预览、压缩摘要
  '.modal-overlay', // 文件变更、调用轨迹、确认框、润色、各类编辑对话框
  '.image-preview-overlay', // 大图
  '.pairing-overlay', // 手机配对
  '.changelog-dialog__overlay', // 版本更新
  '.ask-user-overlay:not(.ask-user-overlay--dock)' // 询问回顾（停靠态不盖满）
].join(',')

let first = 0
let second = 0

/** 首帧画完后发 forceRepaint；已有排队中的请求则不重复发 */
export function scheduleForceRepaint(): void {
  if (first || second) return
  // 双 rAF：第一个回调与本次提交同帧，第二个在首帧绘制之后的下一帧
  first = requestAnimationFrame(() => {
    first = 0
    second = requestAnimationFrame(() => {
      second = 0
      sendToJava({ op: 'forceRepaint' })
    })
  })
}

/** 取消还没发出的请求 */
export function cancelForceRepaint(): void {
  if (first) cancelAnimationFrame(first)
  if (second) cancelAnimationFrame(second)
  first = 0
  second = 0
}

/**
 * 监听全屏遮罩弹窗的出现 / 消失（挂载与卸载都算），每次开合排一次 forceRepaint。
 * 返回取消监听函数。
 */
export function watchFullscreenOverlays(onToggle: () => void = scheduleForceRepaint): () => void {
  const isOverlay = (node: Node): boolean => {
    if (node.nodeType !== Node.ELEMENT_NODE) return false
    const el = node as Element
    // 整块子树挂载 / 卸载时弹窗在子树里面，只看根节点会漏
    return el.matches(FULLSCREEN_OVERLAY_SELECTOR) || el.querySelector(FULLSCREEN_OVERLAY_SELECTOR) !== null
  }
  const listHasOverlay = (list: NodeList): boolean => {
    for (let i = 0; i < list.length; i++) {
      if (isOverlay(list[i])) return true
    }
    return false
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (listHasOverlay(record.addedNodes) || listHasOverlay(record.removedNodes)) {
        onToggle()
        break
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  return () => observer.disconnect()
}
