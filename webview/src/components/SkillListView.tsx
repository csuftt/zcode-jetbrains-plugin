/**
 * 技能列表面板（设置页「技能」条目，视觉对齐 ZCode 桌面端）
 *
 * 数据：listSkills（Kotlin 端 SkillScanner：全局 ~/.zcode|~/.agents + 项目 .zcode|.agents
 *       + 插件贡献三来源，junction 真实路径去重）
 * 布局：「已安装」区（全局/项目技能）+ 按插件分组的区块（插件显示名 + 数量；
 *       卡片图标取插件 listing.icon，缺省用默认图标）
 * 交互：scope 过滤 Tab + 搜索；卡片右侧开关启用/禁用（写 config skill 节点）；
 *       展开看详情，「在编辑器中打开」跳 SKILL.md（openFile）
 */

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { sendToJava } from '@/ipc/bridge'
import type { SkillInfo } from '@/types/messages'
import { wsBasename } from '@/utils/format'
import { pluginMetaDisplayName } from '@/utils/pluginMeta'
import { PluginAvatar } from './PluginAvatar'
import '../styles/skill-list-view.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type ScopeFilter = 'all' | 'user' | 'project' | 'plugin'

/** scope 标签 i18n key（scope 徽章配色对齐 cc-gui：全局蓝 / 项目绿 / 插件紫）*/
const SCOPE_LABEL: Record<string, string> = {
  user: 'skills.scope.user',
  project: 'skills.scope.project',
  plugin: 'skills.scope.plugin',
}
const SCOPE_CLASS: Record<string, string> = {
  user: 'global',
  project: 'local',
  plugin: 'plugin',
}

/** 单张技能卡片（手风琴展开；右侧开关启停）*/
function SkillCard({
  skill,
  icon,
  expanded,
  onToggleExpand,
}: {
  skill: SkillInfo
  /** 插件技能：插件图标（缺省回退默认技能图标）*/
  icon?: string
  expanded: boolean
  onToggleExpand: () => void
}) {
  const { t } = useTranslation()
  const skillTogglingPath = useStore((s) => s.skillTogglingPath)
  const toggleSkill = useStore((s) => s.toggleSkill)
  const toggling = skillTogglingPath === skill.path

  return (
    <div className={cx('skill-card', !skill.enabled && 'disabled', expanded && 'expanded')}>
      <div className="skill-card__header" onClick={onToggleExpand}>
        <PluginAvatar icon={icon} fallbackIcon="codicon-lightbulb" small />
        <div className="skill-card__main">
          <div className="skill-card__title-row">
            <span className="skill-card__name">{skill.name}</span>
            {!skill.pluginName && (
              <span className={cx('skill-card__scope', SCOPE_CLASS[skill.scope])}>
                <span className={cx('codicon', skill.scope === 'user' ? 'codicon-globe' : 'codicon-device-desktop')} />
                {SCOPE_LABEL[skill.scope] ? t(SCOPE_LABEL[skill.scope]) : skill.scope}
              </span>
            )}
            {!skill.enabled && <span className="skill-card__badge-off">{t('skills.card.disabled')}</span>}
          </div>
          {skill.description && <div className="skill-card__desc" title={skill.description}>{skill.description}</div>}
        </div>
        <button
          className={cx('skill-card__switch', skill.enabled && 'on')}
          onClick={(e) => {
            e.stopPropagation()
            if (!toggling) toggleSkill(skill.path, !skill.enabled)
          }}
          disabled={toggling}
          role="switch"
          aria-checked={skill.enabled}
          title={skill.enabled ? t('skills.card.disableHint') : t('skills.card.enableHint')}
        >
          <span className={cx('skill-card__switch-knob', toggling && 'codicon codicon-loading spin')} />
        </button>
        <span className={cx('codicon skill-card__chevron', expanded && 'open', 'codicon-chevron-right')} />
      </div>

      {expanded && (
        <div className="skill-card__body">
          {skill.description && (
            <div className="skill-card__row">
              <span className="skill-card__row-label">{t('skills.card.descLabel')}</span>
              <span className="skill-card__row-value">{skill.description}</span>
            </div>
          )}
          {skill.whenToUse && (
            <div className="skill-card__row">
              <span className="skill-card__row-label">{t('skills.card.whenLabel')}</span>
              <span className="skill-card__row-value">{skill.whenToUse}</span>
            </div>
          )}
          <div className="skill-card__row">
            <span className="skill-card__row-label">{t('skills.card.pathLabel')}</span>
            <span className="skill-card__row-value skill-card__row-value--path" title={skill.path}>{skill.path}</span>
          </div>
          <div className="skill-card__row">
            <span className="skill-card__row-label">{t('skills.card.sourceLabel')}</span>
            <span className="skill-card__row-value">
              {SCOPE_LABEL[skill.scope] ? t(SCOPE_LABEL[skill.scope]) : skill.scope} · {skill.source}
              {skill.pluginName ? ` · ${t('skills.card.pluginSuffix', { name: skill.pluginName })}` : ''}
            </span>
          </div>
          <div className="skill-card__actions">
            <button
              className="skill-card__action"
              onClick={() => sendToJava({ op: 'openFile', filePath: skill.path, line: 1 })}
              title={t('skills.card.openTitle')}
            >
              <span className="codicon codicon-go-to-file" />
              {t('skills.card.openInEditor')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function SkillListView() {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const skills = useStore((s) => s.skills)
  const skillsLoading = useStore((s) => s.skillsLoading)
  const skillsError = useStore((s) => s.skillsError)
  const loadSkills = useStore((s) => s.loadSkills)
  const pluginMeta = useStore((s) => s.pluginMeta)
  const loadPluginMeta = useStore((s) => s.loadPluginMeta)
  // 多目录会话：浏览目录下拉（''=本项目；关联目录时才显示）
  const linkedWorkspaces = useStore((s) => s.linkedWorkspaces)
  const projectPath = useStore((s) => s.projectPath)
  const skillsWorkspace = useStore((s) => s.skillsWorkspace)

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all')
  const [query, setQuery] = useState('')
  const [expandedPath, setExpandedPath] = useState<string | null>(null)

  useEffect(() => {
    loadSkills()
    loadPluginMeta()
  }, [loadSkills, loadPluginMeta])

  const counts = useMemo(() => {
    const c = { all: skills?.length ?? 0, user: 0, project: 0, plugin: 0 }
    skills?.forEach((s) => {
      c[s.scope] = (c[s.scope] ?? 0) + 1
    })
    return c
  }, [skills])

  const visible = useMemo(() => {
    let list = skills ?? []
    if (scopeFilter !== 'all') list = list.filter((s) => s.scope === scopeFilter)
    const q = query.trim().toLowerCase()
    if (q) {
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.path.toLowerCase().includes(q) ||
          (s.description ?? '').toLowerCase().includes(q),
      )
    }
    // 启用在前，同级名称不区分大小写排序
    return [...list].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    })
  }, [skills, scopeFilter, query])

  const metaByName = useMemo(
    () => new Map((pluginMeta ?? []).map((m) => [m.name, m])),
    [pluginMeta],
  )
  // 「已安装」= 用户/项目技能；插件技能按插件分组（组标题用插件显示名）
  const { userSkills, pluginGroups } = useMemo(() => {
    const user: SkillInfo[] = []
    const groups = new Map<string, SkillInfo[]>()
    for (const s of visible) {
      if (s.pluginName) {
        const arr = groups.get(s.pluginName) ?? []
        arr.push(s)
        groups.set(s.pluginName, arr)
      } else {
        user.push(s)
      }
    }
    return {
      userSkills: user,
      pluginGroups: [...groups.entries()].map(([name, items]) => ({
        name,
        label: pluginMetaDisplayName(metaByName.get(name), name, locale),
        icon: metaByName.get(name)?.icon,
        items,
      })),
    }
  }, [visible, metaByName, locale])

  const showUserSection = scopeFilter !== 'plugin'
  const showPluginGroups = scopeFilter === 'all' || scopeFilter === 'plugin'

  const filters: { key: ScopeFilter; label: string }[] = [
    { key: 'all', label: t('skills.scope.all') },
    { key: 'user', label: t('skills.scope.user') },
    { key: 'project', label: t('skills.scope.project') },
    { key: 'plugin', label: t('skills.scope.plugin') },
  ]

  return (
    <div className="skill-list-view">
      <div className="skill-list-view__toolbar">
        {/* 浏览目录下拉（多目录会话）：切目录重扫清单，project scope 计数随目录变化 */}
        {linkedWorkspaces.length > 0 && (
          <span className="skill-list-view__ws-label">{t('history.wsChips.workspace')}</span>
        )}
        {linkedWorkspaces.length > 0 && (
          <select
            className="skill-list-view__ws-select"
            value={skillsWorkspace || projectPath}
            onChange={(e) => {
              const v = e.target.value
              loadSkills(v === projectPath ? '' : v)
            }}
          >
            <option value={projectPath} title={projectPath}>{wsBasename(projectPath)}</option>
            {linkedWorkspaces.map((w) => (
              <option key={w} value={w} title={w}>{wsBasename(w)}</option>
            ))}
          </select>
        )}
        <div className="skill-list-view__tabs">
          {filters.map((f) => (
            <button
              key={f.key}
              className={cx('skill-list-view__tab', scopeFilter === f.key && 'active')}
              onClick={() => setScopeFilter(f.key)}
            >
              {f.label}
              <span className="skill-list-view__count">{counts[f.key]}</span>
            </button>
          ))}
        </div>
        <div className="settings-search">
          <span className="codicon codicon-search" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('skills.toolbar.searchPlaceholder')}
            spellCheck={false}
          />
          {query && (
            <button className="skill-list-view__search-clear" onClick={() => setQuery('')} title={t('skills.toolbar.clear')}>
              <span className="codicon codicon-close" />
            </button>
          )}
        </div>
        <button
          className="settings-refresh"
          onClick={() => loadSkills()}
          disabled={skillsLoading}
          title={t('skills.toolbar.rescan')}
        >
          <span className={cx('codicon', skillsLoading ? 'codicon-loading spin' : 'codicon-refresh')} />
          {t('common.refresh')}
        </button>
      </div>

      {skillsError && <div className="skill-list-view__error">{skillsError}</div>}

      {skillsLoading && !skills ? (
        <div className="skill-list-view__loading">
          <span className="codicon codicon-loading spin" /> {t('skills.list.scanning')}
        </div>
      ) : visible.length === 0 ? (
        <div className="skill-list-view__empty">
          <span className="codicon codicon-lightbulb" />
          {query || scopeFilter !== 'all' ? t('skills.list.noMatch') : t('skills.list.empty')}
        </div>
      ) : (
        <>
          {showUserSection && (
            <>
              <div className="skill-list-view__section-head">
                <span className="skill-list-view__section-title">
                  {t('skills.installedSection')}
                  <span className="skill-list-view__count">{userSkills.length}</span>
                </span>
              </div>
              {userSkills.length === 0 ? (
                scopeFilter === 'all' && <div className="skill-list-view__user-empty">{t('skills.noUserSkills')}</div>
              ) : (
                <div className="skill-list-view__list">
                  {userSkills.map((s) => (
                    <SkillCard
                      key={s.path}
                      skill={s}
                      expanded={expandedPath === s.path}
                      onToggleExpand={() => setExpandedPath(expandedPath === s.path ? null : s.path)}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {showPluginGroups &&
            pluginGroups.map((group) => (
              <section className="skill-list-view__group" key={group.name}>
                <div className="skill-list-view__group-head">
                  <span className="skill-list-view__group-name">{group.label}</span>
                  <span className="skill-list-view__count">{group.items.length}</span>
                </div>
                <div className="skill-list-view__list">
                  {group.items.map((s) => (
                    <SkillCard
                      key={s.path}
                      skill={s}
                      icon={group.icon}
                      expanded={expandedPath === s.path}
                      onToggleExpand={() => setExpandedPath(expandedPath === s.path ? null : s.path)}
                    />
                  ))}
                </div>
              </section>
            ))}
        </>
      )}
    </div>
  )
}