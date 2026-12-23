/**
 * ChatHeader（照抄 cc-gui ChatHeader.tsx 结构）
 *
 * - chat 视图：左侧会话标题（hover 铅笔可编辑）+ 右侧 icon 按钮组
 * - history 视图：左侧返回按钮，右侧按钮组隐藏
 * - settings 视图：返回 null（设置视图自带关闭）
 *
 * 按钮取舍（后端无能力 → 点击 toast「暂未支持」）：
 *   新会话(plus) ✓ / 新Tab(split-horizontal) ✗ / 搜索(search) ✗ / 历史(history) ✓ / 设置(settings-gear) ✗
 */

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '../styles/header.less'
import { sendToJava } from '@/ipc/bridge'
import { useStore } from '@/store/useStore'
import { ConfirmDialog } from './ConfirmDialog'

/** 返回箭头（cc-gui Icons.tsx BackIcon 简化版）*/
function BackIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M10 3L5 8L10 13"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

interface Props {
  currentView: 'chat' | 'history' | 'settings'
  sessionTitle: string
  /** 空会话（无对话历史）时置灰新会话按钮——再建只会堆空会话 */
  newSessionDisabled?: boolean
  onBack: () => void
  onNewSession: () => void
  onNewTab: () => void
  /** 浏览器开关：展开/收起本会话内嵌浏览器分栏（AI browser-use 也用它）*/
  onOpenBrowser: () => void
  onSearch: () => void
  onHistory: () => void
  onSettings: () => void
  onTitleChange: (newTitle: string) => void
  /** AI 重新生成会话标题（有对话内容才可点；确认弹窗在组件内）*/
  onRegenerateTitle: () => void
  /** 当前会话是否具备生成条件（存在真实用户消息）*/
  canRegenerateTitle: boolean
  /** 标题生成进行中（按钮转圈，全局单飞）*/
  regeneratingTitle: boolean
  /** 目录徽标（多目录会话·变体A，2026-10-28 方案A 定稿）：标题下方紧凑徽标。
   *  语义两态由 App 算好传入：有会话=会话归属目录；待命=落位目录；唯一目录（或空）=null 不显示。
   *  isProject=true 走金黄（2026-11-02：有其他目录时本项目也显示；金黄专属语义
   *  2026-11-06 终审保留）；colorIndex=统一配色色板序号（非本项目目录，Java 轮询
   *  分配），null 回落默认主题色 */
  wsBadge?: { dir: string; isProject: boolean; colorIndex: number | null } | null
}

export function ChatHeader({
  currentView,
  sessionTitle,
  newSessionDisabled = false,
  onBack,
  onNewSession,
  onNewTab,
  onOpenBrowser,
  onSearch,
  onHistory,
  onSettings,
  onTitleChange,
  onRegenerateTitle,
  canRegenerateTitle,
  regeneratingTitle,
  wsBadge = null,
}: Props) {
  const { t } = useTranslation()
  // 会话弹窗态（调研 ⑧）：弹窗期 Header 挂置顶按钮（默认置顶，Java 弹出时已开），
  // 搬回主窗由 Java 推 detached=false 收起；面板级 store 态，切会话不清
  const detachWindow = useStore((s) => s.detachWindow)
  const toggleDetachPin = useStore((s) => s.toggleDetachPin)
  // worktree 徽标数据源（0.4.6）：当前会话的注册/承接元数据（列表合并或创建响应注入）；
  // 待命态（懒创建绑定）从 worktreePending 取（新建会话直推，2026-11-15）
  const worktreeMetaBySession = useStore((s) => s.worktreeMetaBySession)
  const worktreePending = useStore((s) => s.worktreePending)
  const currentSessionId = useStore((s) => s.currentSessionId)
  // 浏览器按钮 active：分栏展开 或 当前会话正在控制外部浏览器标签页
  const browserPaneVisible = useStore((s) => s.browserPaneVisible)
  const browserSessionStatus = useStore((s) => s.browserSessionStatus)
  const browserSessionActive = !!browserSessionStatus && (
    browserSessionStatus.claims.length > 0 || !!browserSessionStatus.tabId
  )
  const browserActive = browserPaneVisible || browserSessionActive
  // settings 视图不渲染（SettingsView 自带关闭入口）
  if (currentView === 'settings') return null

  return (
    <div className="header">
      <div className="header-left">
        {currentView === 'history' ? (
          <>
            <button className="back-button" onClick={onBack} data-tooltip={t('chat.header.back')}>
              <BackIcon /> {t('chat.header.back')}
            </button>
            {/* 色块图例（2026-11-03 用户定稿）：并入返回行右侧空白区，固定两行，
                单行超宽省略号截断（不自动换行）。第一行=形态/颜色轴，第二行=文字轴
                + 目录 chips 可拖动排序提示（2026-11-07 拖拽上线并入，两行配平不扩高）。
                标签色块是原生 Swing 图标无 tooltip 通道，说明统一收口在这条 */}
            <div className="header-legend">
              <span className="codicon codicon-info" aria-hidden />
              <span className="header-legend__lines">
                <span className="header-legend__line">{t('history.legend.line1')}</span>
                <span className="header-legend__line">{t('history.legend.line2')}</span>
              </span>
            </div>
          </>
        ) : (
          <SessionTitle
            title={sessionTitle}
            onTitleChange={onTitleChange}
            onRegenerate={onRegenerateTitle}
            canRegenerate={canRegenerateTitle}
            regenerating={regeneratingTitle}
          />
        )}
        {/* 目录徽标（多目录会话·变体A·方案A 定稿 2026-10-28）：紧凑徽标挂标题下方，
            header 仅增高 ~17px。两态语义（会话归属/待命落位）由 App 算好传入，
            唯一目录不显示；本项目=金黄（2026-11-06 同步压暗），关联目录=统一配色色板
            （colorIndex 由 Java 轮询分配，null 回落默认主题色）；悬浮气泡两行
            （全路径 + 弱化双击提示），双击=在 Project View 定位该目录并展开
            （openFile 目录路由，2026-11-12）；
            外层 row 占满一行触发换行（无背景），徽标本体自适应内容宽度（背景不拉满） */}
        {currentView === 'chat' && (wsBadge || (currentSessionId != null && worktreeMetaBySession[currentSessionId] != null) || (!currentSessionId && worktreePending != null)) && (() => {
          // worktree 徽标并入同一行、位于目录徽标右侧（2026-11-13 反馈：不要另起一行）；
          // 待命态（懒创建绑定）取 worktreePending——首条消息建会话前 chip 就位
          const wt = currentSessionId ? worktreeMetaBySession[currentSessionId] : (worktreePending ?? undefined)
          return (
          <span className="ws-header-badge-row">
            {wsBadge && (
            <span
              className={[
                'ws-header-badge',
                wsBadge.isProject ? 'ws-header-badge--project' : '',
                // -1=金黄（项目色改选后金黄降入目录序列的目录项，2026-11-07）
                wsBadge.colorIndex === -1 ? 'ws-header-badge--gold' : '',
                wsBadge.colorIndex != null && wsBadge.colorIndex >= 0
                  ? `ws-header-badge--dir${wsBadge.colorIndex + 1}`
                  : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onDoubleClick={(e) => {
                // 目录归属徽标 → IDE 项目树定位并展开（Java 侧 openFile 的目录路由：
                // 激活 Project 工具窗后 ProjectView.select，选中即展开子目录）
                e.preventDefault()
                sendToJava({ op: 'openFile', filePath: wsBadge.dir })
              }}
            >
              <span className="ws-header-badge__name">
                {wsBadge.dir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop()}
              </span>
              {/* 悬浮气泡两行分别着色（全路径正常小字 / 双击提示更小灰字）：
                  伪元素 content:attr 只能整体一个样式，改 hover 显示的绝对定位子元素 */}
              <span className="ws-header-badge__tip" aria-hidden="true">
                <span className="ws-header-badge__tip-path">{wsBadge.dir}</span>
                <span className="ws-header-badge__tip-hint">{t('chat.header.wsBadgeRevealHint')}</span>
              </span>
            </span>
            )}
            {/* worktree 徽标（0.4.6，spec #52）：目录徽标右侧同排；显示 `⎇ 桶 · 基于 起点`
                （2026-11-13 反馈：裸分支名有歧义——worktree 是该起点的 detached 副本，
                改动并不会同步到该分支，前缀点明「基于」关系；2026-11-14 反馈：补目录
                hash 与 ProjectView 节点同构——两处都是 `目录hash · 基于 起点`），
                悬浮=路径+不同步语义，单击=新窗口打开副本（执行根即项目根，IDE 全
                工具链可用）——「定位 ZCGUIWorktrees 节点」依赖 ProjectView select
                自定义节点 API，0.4.6 从简 */}
            {wt && (() => {
              // 「基于 分支@提交」（2026-11-14 简化定案：起点恒 HEAD，startRef 落创建
              // 时刻分支名——游离时 HEAD；老条目无 sha 退化只显 ref）。
              // 起点缺失不兜底 'HEAD'（spec #52 追评「拿不到就不显示」）：HEAD 随副本
              // 演进漂移，渲染出来是假起点；startRef/startSha 双空时「基于 X」整段隐藏
              const refDisp = wt.startSha
                ? `${wt.startRef || 'HEAD'}@${wt.startSha.slice(0, 7)}`
                : wt.startRef || ''
              const deleted = wt.deleted === true
              return (
              <span
                className={`ws-header-badge ws-header-badge--worktree${deleted ? ' ws-header-badge--worktree-deleted' : ''}`}
                onClick={deleted ? undefined : () => sendToJava({ op: 'worktreeLocate', worktreeRoot: wt.worktreeRoot })}
              >
                <span className="ws-header-badge__name">
                  {`⎇ ${[wt.bucket, refDisp && `${t('common.worktree.chipFrom')} ${refDisp}`]
                    .filter(Boolean)
                    .join(' · ')}`}
                </span>
                <span className="ws-header-badge__tip" aria-hidden="true">
                  <span className="ws-header-badge__tip-path">
                    {deleted ? t('common.worktree.chipDeletedTooltip') : wt.worktreeRoot}
                  </span>
                  {!deleted && (
                    <span className="ws-header-badge__tip-hint">
                      {t('common.worktree.chipTooltip', { source: wt.sourceWorkspace })}
                    </span>
                  )}
                </span>
              </span>
              )
            })()}
          </span>
          )
        })()}
      </div>
      <div className="header-right">
        {currentView === 'chat' && (
          <>
            {/* 弹窗置顶（调研 ⑧，2026-11-11 用户定稿默认置顶）：仅弹窗态渲染；
                态样式区分钉住/未钉，点击切 Java 侧 setAlwaysOnTop */}
            {detachWindow.detached && (
              <button
                className={`icon-button${detachWindow.pinned ? ' icon-button--pinned' : ''}`}
                onClick={toggleDetachPin}
                data-tooltip={detachWindow.pinned ? t('chat.header.detachPinOff') : t('chat.header.detachPin')}
                aria-label={detachWindow.pinned ? t('chat.header.detachPinOff') : t('chat.header.detachPin')}
              >
                <span className="codicon codicon-pin" />
              </button>
            )}
            <button
              className="icon-button"
              onClick={onNewSession}
              disabled={newSessionDisabled}
              data-tooltip={newSessionDisabled ? t('chat.header.newSessionDisabled') : t('chat.header.newSession')}
            >
              <span className="codicon codicon-plus" />
            </button>
            <button className="icon-button" onClick={onNewTab} data-tooltip={t('chat.header.newTab')}>
              <span className="codicon codicon-split-horizontal" />
            </button>
            <button
              className={`icon-button${browserActive ? ' icon-button--active' : ''}`}
              onClick={onOpenBrowser}
              data-tooltip={browserActive ? t('chat.header.browserActive') : t('chat.header.browser')}
              aria-label={browserActive ? t('chat.header.browserActive') : t('chat.header.browser')}
            >
              <span className="codicon codicon-browser" />
            </button>
            <button className="icon-button" onClick={onSearch} data-tooltip={t('chat.header.searchSession')}>
              <span className="codicon codicon-search" />
            </button>
            <button className="icon-button" onClick={onHistory} data-tooltip={t('chat.header.history')}>
              <span className="codicon codicon-history" />
            </button>
            <button className="icon-button" onClick={onSettings} data-tooltip={t('chat.header.settings')}>
              <span className="codicon codicon-settings-gear" />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** 会话标题：hover 铅笔（编辑）/ 刷新（AI 重新生成，带二次确认）*/
function SessionTitle({
  title,
  onTitleChange,
  onRegenerate,
  canRegenerate,
  regenerating,
}: {
  title: string
  onTitleChange: (t: string) => void
  onRegenerate: () => void
  canRegenerate: boolean
  regenerating: boolean
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [confirmRegen, setConfirmRegen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 进入编辑态：填入当前标题并自动聚焦全选
  useEffect(() => {
    if (editing) {
      setEditValue(title)
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing, title])

  const startEditing = () => setEditing(true)

  const commitEdit = () => {
    setEditing(false)
    const next = editValue.trim().slice(0, 50)
    if (next && next !== title) onTitleChange(next)
  }

  const cancelEdit = () => setEditing(false)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitEdit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelEdit()
    }
  }

  /** blur 时若焦点移入编辑区内部按钮（保存/取消），交给按钮处理，不重复提交 */
  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const related = e.relatedTarget as HTMLElement | null
    if (related?.closest('.session-title-edit-mode')) return
    commitEdit()
  }

  if (editing) {
    return (
      <div className="session-title-edit-mode" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          type="text"
          className="session-title-input"
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          maxLength={50}
          spellCheck={false}
          aria-label={t('chat.header.sessionTitleAria')}
        />
        <button className="session-title-save-btn" onClick={commitEdit} aria-label={t('chat.header.saveTitleAria')}>
          <span className="codicon codicon-check" />
        </button>
        <button className="session-title-cancel-btn" onClick={cancelEdit} aria-label={t('chat.header.cancelEditAria')}>
          <span className="codicon codicon-close" />
        </button>
      </div>
    )
  }

  return (
    <div className="session-title-wrapper">
      <div className="session-title" title={title}>
        {title || t('chat.header.untitled')}
      </div>
      <button
        className={`session-title-edit-btn session-title-regen-btn${regenerating ? ' session-title-regen-btn--active' : ''}`}
        onClick={() => setConfirmRegen(true)}
        disabled={!canRegenerate || regenerating}
        aria-label={t('chat.header.regenTitleAria')}
        data-tooltip={canRegenerate ? t('chat.header.regenTitle') : t('chat.header.regenNoContent')}
      >
        <span className="codicon codicon-refresh" />
      </button>
      <button className="session-title-edit-btn" onClick={startEditing} aria-label={t('chat.header.editTitleAria')}>
        <span className="codicon codicon-edit" />
      </button>
      {/* AI 重新生成标题二次确认（覆盖当前标题属破坏性替换，且消耗一次模型调用）*/}
      {confirmRegen && (
        <ConfirmDialog
          title={t('chat.header.regenConfirmTitle')}
          message={t('chat.header.regenConfirmMessage')}
          confirmText={t('chat.header.regenConfirmOk')}
          onConfirm={() => {
            setConfirmRegen(false)
            onRegenerate()
          }}
          onCancel={() => setConfirmRegen(false)}
        />
      )}
    </div>
  )
}
