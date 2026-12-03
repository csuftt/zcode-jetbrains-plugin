/**
 * 设置页「智能操作」：浏览器控制 + 电脑控制的合并页签。
 *
 * 两者同属「AI 操作宿主环境」的能力开关，页签结构照基础设置（basic-settings__tabs），
 * 子页签各自复用原有视图（数据加载、权限语义均不变）。
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { BrowserSettingsView } from './BrowserSettingsView'
import { ComputerSettingsView } from './ComputerSettingsView'
import '../styles/basic-settings.less'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type SubTab = 'browser' | 'computer'

export function BrowserComputerSettingsView() {
  const { t } = useTranslation()
  const [sub, setSub] = useState<SubTab>('browser')
  // 浏览器调试通道降级（browserHost 探针报异常）：只置灰浏览器子页签，电脑控制不受影响
  const browserDown = useStore((s) => {
    const bh = s.envStatus?.browserHost
    return !!bh && !bh.ok
  })

  return (
    <div className="settings-merged">
      <div className="basic-settings__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'browser'}
          className={cx('basic-settings__tab', sub === 'browser' && 'active', browserDown && 'is-down')}
          title={browserDown ? t('browser.control.channelDown') : undefined}
          onClick={() => setSub('browser')}
        >
          <span className="codicon codicon-globe" />
          <span>{t('settings.tabs.browser')}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'computer'}
          className={cx('basic-settings__tab', sub === 'computer' && 'active')}
          onClick={() => setSub('computer')}
        >
          <span className="codicon codicon-device-desktop" />
          <span>{t('settings.tabs.computer')}</span>
        </button>
      </div>

      {sub === 'browser' ? <BrowserSettingsView /> : <ComputerSettingsView />}
    </div>
  )
}