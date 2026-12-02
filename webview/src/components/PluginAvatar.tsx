/**
 * 插件头像（MCP/技能页插件分组、插件市场卡片共用）
 *
 * listing.icon 是远程地址：加载失败或无图标时回退——有 label 用首字母，
 * 否则用默认 codicon（服务器/技能页）。
 */

import { useState } from 'react'
import '../styles/plugin-avatar.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

export function PluginAvatar({
  icon,
  label,
  fallbackIcon = 'codicon-extensions',
  small,
  className,
}: {
  icon?: string
  /** 无图标时的首字母（插件市场卡片用）*/
  label?: string
  /** 无图标时的默认 codicon（MCP/技能卡片用）*/
  fallbackIcon?: string
  small?: boolean
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  const cls = cx('plugin-avatar', small && 'plugin-avatar--sm', className)

  if (!icon || failed) {
    return (
      <span className={cx(cls, 'plugin-avatar--fallback')} aria-hidden="true">
        {label ? label.slice(0, 1).toUpperCase() : <span className={cx('codicon', fallbackIcon)} />}
      </span>
    )
  }
  return (
    <img
      className={cls}
      src={icon}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}
