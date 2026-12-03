/**
 * 宠物 ZIP 的选择入口。
 *
 * JCEF 内走 Java 原生文件选择器（webview 的 <input type=file> 依赖宿主 DialogHandler，
 * 不同 IDE 版本行为不可控）；不在 JCEF（dev 浏览器）时返回 unsupported，由调用方退回
 * 隐藏的 file input。Java 侧分块回推 base64，本模块组装成 File，Webview 全程不接触路径。
 */
import { isInJcef, onMessage, sendToJava } from '@/ipc/bridge'
import { toArrayBuffer } from './zip'

export type PetZipPickResult =
  | { kind: 'file'; file: File }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: string }

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function pickPetZipViaBridge(timeoutMs = 60_000): Promise<PetZipPickResult> {
  if (!isInJcef()) return Promise.resolve({ kind: 'unsupported' })
  return new Promise<PetZipPickResult>((resolve) => {
    const nonce = `pet_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    const chunks: string[] = []
    let expected = 0
    let received = 0
    let settled = false
    let off: (() => void) | null = null
    let timer: number | null = null
    const finish = (r: PetZipPickResult) => {
      if (settled) return
      settled = true
      off?.()
      if (timer != null) window.clearTimeout(timer)
      resolve(r)
    }
    off = onMessage((msg) => {
      if (msg.op === 'petZipChunk' && msg.nonce === nonce) {
        if (typeof msg.index !== 'number' || typeof msg.total !== 'number' || typeof msg.data !== 'string') return
        if (!expected) expected = msg.total
        if (chunks[msg.index] == null) received++
        chunks[msg.index] = msg.data
        return
      }
      if (msg.op !== 'petZipDone' || msg.nonce !== nonce) return
      if (!msg.ok) {
        finish({ kind: 'error', error: msg.error || 'io_error' })
        return
      }
      if (msg.cancelled) {
        finish({ kind: 'cancelled' })
        return
      }
      if (!expected || received !== expected) {
        finish({ kind: 'error', error: 'incomplete' })
        return
      }
      try {
        const bytes = base64ToBytes(chunks.join(''))
        finish({ kind: 'file', file: new File([toArrayBuffer(bytes)], msg.name || 'pet.zip', { type: 'application/zip' }) })
      } catch {
        finish({ kind: 'error', error: 'decode' })
      }
    })
    timer = window.setTimeout(() => finish({ kind: 'error', error: 'timeout' }), timeoutMs)
    try {
      sendToJava({ op: 'petImportZip', nonce })
    } catch {
      finish({ kind: 'error', error: 'bridge' })
    }
  })
}