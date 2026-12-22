/**
 * 通知桥接的 assistant 消息链分组（缺陷EG）
 *
 * 后台任务通知由 CLI 以合成 user 消息注入转录，并唤醒一条**新 turn** 的续跑回复
 * （wake 轮有独立 turn.started/assistant 消息）。协议上一通知 legitimately 把一轮
 * 执行切成两段 assistant 消息，但用户视角这是一次执行——折叠栏不应拆成两个。
 *
 * 本工具把消息序列重组为渲染链（chains）：
 *   - assistant 消息开头一条链；其后仅被**通知**桥接的 assistant 消息继续吸收进
 *     同一条链（通知卡也随之入链，渲染在组内时序位置）；
 *   - 真实用户消息 / 压缩摘要等非通知消息切断链（跨真实轮次绝不合并）；
 *   - assistant 直接跟 assistant（无通知桥，如 model_change 分隔卡）不合并——
 *     维持既有分栏行为；
 *   - 无链可挂的通知（会话开头/真实用户消息后）独立成链，渲染路径与旧版一致。
 */

import { isAgentNotification } from './parseNotification'
import type { MessageInfo, ZCodeMessage } from '@/types/messages'

/** 单条渲染链：长度 1 = 普通单消息；长度 >1 = 通知桥接的合并轮组（首元素必为 assistant）*/
export type TurnChain = ZCodeMessage[]

/** 通知输入呈现标记（3.18.0 metadata.inputPresentation；未知/缺失返回 undefined）*/
function notificationInputPresentation(info: MessageInfo): string | undefined {
  const meta = info.metadata as { inputPresentation?: unknown } | undefined
  return typeof meta?.inputPresentation === 'string' ? meta.inputPresentation : undefined
}

/** assistant 回合身份：历史转录 anchor.turnId 优先，实时流壳 info.turnId 兜底 */
function assistantTurnId(info: MessageInfo): string | undefined {
  const anchor = info.anchor as { turnId?: unknown } | undefined
  if (typeof anchor?.turnId === 'string' && anchor.turnId) return anchor.turnId
  if (typeof info.turnId === 'string' && info.turnId) return info.turnId
  return undefined
}

/** 通知锚定的原 turn（真实 wake 通知锚定被唤醒前的旧 turn）*/
function notificationAnchorTurnId(info: MessageInfo): string | undefined {
  const anchor = info.anchor as { turnId?: unknown } | undefined
  return typeof anchor?.turnId === 'string' && anchor.turnId ? anchor.turnId : undefined
}

/**
 * 判断一条通知是否构成「wake 结论边界」。
 *
 * 显式标记优先：
 *   - task_notification       = 通知属于旧 turn、唤醒新 turn → 边界
 *   - task_notification_steer = 回合中途 steer 注入 → 仍同轮语义，不设边界
 *
 * 缺标记时仅接受可靠 turn/parent 关联证据（禁止用正文长度/关键词/聚合 finish 猜测）：
 *   - 下一 assistant 的 parentMessageId/parentID 指向通知 id（真实 wake 形态
 *     parent=通知 id；local_n_ 本地副本按真身 id 比较）；
 *   - 前后 assistant 的 turnId 均存在且不同（被通知桥接的独立 turn）；
 *   - 通知锚定旧 turn，且与下一 assistant 的 turnId 不同；
 *   - 实时 wake 撞 id 特例：下一 assistant 借用了通知真身 id（缺陷CI 真机：
 *     wake 轮 turn.started 借用触发通知 id 建流式壳，通知以 local_n_ 副本插入）。
 * 证据不足返回 false —— 保持既有「同轮连续序列」折叠语义。
 */
export function isWakeNotificationBoundary(
  notif: MessageInfo,
  evidence?: { prevAssistant?: MessageInfo; nextAssistant?: MessageInfo },
): boolean {
  const presentation = notificationInputPresentation(notif)
  if (presentation === 'task_notification') return true
  if (presentation === 'task_notification_steer') return false

  const next = evidence?.nextAssistant
  if (!next) return false
  const baseNotifId = notif.id.startsWith('local_n_') ? notif.id.slice(8) : notif.id
  if (
    next.parentMessageId === notif.id ||
    next.parentID === notif.id ||
    next.parentMessageId === baseNotifId ||
    next.parentID === baseNotifId
  ) return true
  if (next.id === notif.id || next.id === baseNotifId) return true

  const nextTurn = assistantTurnId(next)
  if (!nextTurn) return false
  const prevTurn = evidence?.prevAssistant ? assistantTurnId(evidence.prevAssistant) : undefined
  if (prevTurn && prevTurn !== nextTurn) return true
  const notifTurn = notificationAnchorTurnId(notif)
  return !!(notifTurn && notifTurn !== nextTurn)
}

export function isNotificationBridgedChain(chain: TurnChain): boolean {
  return chain.length > 1
}

export function buildTurnChains(messages: ZCodeMessage[]): TurnChain[] {
  const chains: TurnChain[] = []
  let current: TurnChain | null = null

  const flush = () => {
    if (current) chains.push(current)
    current = null
  }

  for (const m of messages) {
    if (isAgentNotification(m.info)) {
      if (current) {
        current.push(m) // 桥接：先挂起，等后续 assistant 决定入链还是断链
      } else {
        chains.push([m]) // 无链可挂：独立渲染（旧路径）
      }
      continue
    }
    if (m.info.role === 'assistant') {
      if (current && current[current.length - 1].info.role === 'assistant') {
        // 尾部已是 assistant（中间无通知桥）：不合并（model_change 分隔卡等维持分栏）
        flush()
        current = [m]
      } else if (current) {
        current.push(m) // 通知桥接的续条：入链
      } else {
        current = [m]
      }
      continue
    }
    // 真实用户消息 / 压缩摘要等：切断链，独立渲染
    flush()
    chains.push([m])
  }
  flush()
  return chains
}
