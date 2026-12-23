/**
 * 基础设置「行为」子页签（BasicSettingsView 第三个子页签）
 *
 * 段落顺序按使用流程分组：对话内（折叠/提问等待/上下文压缩）→ 输入框（润色/文件上下文）
 * → 会话（新建）→ 会话外（通知）→ 收尾（提交信息）。
 *
 * 完成轮自动折叠（默认开启，utils/turnCollapseConfig.ts）：完成的对话轮默认
 * 只显示最终结论，点「执行过程」折叠栏展开；关闭则完整展开、可手动收起。
 * 消息渲染时读取，切回聊天视图（ChatView 重挂）即应用新值。
 *
 * 每轮 token 标注（默认开启，utils/turnTokensConfig.ts）：assistant footer 是否
 * 显示本轮输入/输出 token；读取方=MessageBubble（渲染时取值），无需消息往返。
 *
 * 提问自动继续（默认关闭=一直等待，utils/askUserConfig.ts）：与 ZCode 客户端
 * 不同源的插件自有配置——开启后 Agent 提问 5 分钟未回答自动继续；关闭（默认）
 * 则当前和后续提问一直等待回答（弹窗无倒计时不自动关闭）。persist kv 通道存储，
 * Kotlin 侧（ZCodeAskUserConfig）即时读取，无消息往返。
 *
 * 上下文阈值自动压缩（默认关闭，utils/autoCompactConfig.ts）：回合结束时上下文占比
 * 达到阈值（当前模型窗口的百分比）就自动压缩一次，先压缩再处理排队消息。官方运行时
 * 的自动压缩阈值写死且无配置入口（1M 窗口约 95 万才触发），这里是插件侧的补充
 * 触发；读取方 = store 回合结束善后处（调用时取值），无消息往返。
 *
 * 始终显示 GLM 用量（默认关闭，utils/glmQuotaDisplayConfig.ts）：悬浮窗 GLM 额度区
 * 默认按渠道判定（bigmodel 系才显示），路由网关等实际走 GLM 的第三方渠道开启后
 * 跳过渠道判定；读取方 = ContextRing（渲染时取值）+ store 额度轮询（每 tick 取值）。
 *
 * 轻任务模型（独立设置卡片，utils/enhanceConfig.ts 的 enhanceModel 字段）：润色、
 * AI 提交信息、会话标题重生成三个 generateText 轻任务统一的模型配置（Kotlin 侧
 * LightTaskModels 同源解析），默认跟随会话当前所选模型，失效后端回退兜底链；
 * 独立于润色开关——关闭润色不影响提交信息/标题使用该模型。
 *
 * 提示词润色（默认关闭，utils/enhanceConfig.ts）：控制输入框润色按钮（✨）
 * 是否显示；思考深度不设——generateText 为裸 AI SDK 调用天然不思考。开启
 * 即时生效（InputBox 监听变更事件重读）。
 *
 * 文件上下文新会话自动启用（默认关闭，utils/currentFileConfig.ts）：开启后
 * 新建会话（按钮或新开标签页）自动点亮输入框的文件上下文 chip——仅影响新会话
 * 首条消息（发完即关）；读取方 = resetToNewSession + listSessions boot 待命分支
 * （均调用时取值），无变更事件。
 *
 * 新会话按钮直接覆盖当前标签页（默认关闭，utils/newSessionConfig.ts）：开启后
 * 工具栏「新会话」按钮跳过覆盖确认直接 resetToNewSession；
 * 读取方 = App.tsx handleNewSession（调用时取值），历史列表的确认弹窗不受影响。
 *
 * 任务系统通知（IDE 内气泡通知 + 系统通知悬浮弹窗，两通道收进同一张卡片，均默认关闭）：
 * 气泡通知无提示音、无焦点门控——开启即始终弹；悬浮弹窗为纯 Swing
 * 置顶卡片（全平台），仅在 IDE 窗口非激活时弹，时长/位置可配（开关打开才显示）。
 * 配置走 persist kv 通道（utils/notifyConfig.ts），Kotlin ZCodeNotifyService
 * 触发通知时即时读同一 key——前端无请求往返，改动即时生效。
 * 手动 stop 的回合不通知（Kotlin 侧 markManualStop 语义，无需前端配置）。
 *
 * AI 提交信息附加要求（utils/commitPromptConfig.ts）：IDE 提交框「AI 生成提交
 * 信息」按钮的附加要求，失焦即存（内容有变化才写 kv）；追加在内置规约之后优先
 * 遵循，并自动读取本仓库近期提交主题作为风格参照。留空只用默认风格。
 *
 * 回复语言（默认留空=跟随对话语言）：与 ZCode 客户端 3.19+ 共享 setting.json 顶层
 * replyLanguage（不是 persist kv）——进入行为页签拉取、保存走 IPC 直写共享文件，
 * 插件 app-server 每个 main_turn 反向读取，桌面端同样生效。
 *
 * HTML 渲染预览（默认开启，Kotlin 应用级 PropertiesComponent）：进入行为页拉取快照，
 * 开关走 setHtmlPreviewEnabled 写全局；开启且原 HTML Render 插件活跃时提示重复入口，
 * 打开或重新打开 HTML 文件后生效。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingToggle } from './SettingToggle'
import { PlanBadge } from './PlanBadge'
import { readNotifyConfig, writeNotifyConfig } from '@/utils/notifyConfig'
import { readEnhanceConfig, writeEnhanceConfig, type EnhanceModel } from '@/utils/enhanceConfig'
import { readTurnCollapseConfig, writeTurnCollapseConfig, type TurnCollapseConfig } from '@/utils/turnCollapseConfig'
import { readTurnTokensConfig, writeTurnTokensConfig } from '@/utils/turnTokensConfig'
import { readAskUserAutoConfig, writeAskUserAutoConfig } from '@/utils/askUserConfig'
import {
  AUTO_COMPACT_PERCENT_MAX,
  AUTO_COMPACT_PERCENT_MIN,
  readAutoCompactConfig,
  writeAutoCompactConfig,
} from '@/utils/autoCompactConfig'
import { readGlmQuotaDisplayConfig, writeGlmQuotaDisplayConfig } from '@/utils/glmQuotaDisplayConfig'
import {
  SEND_TIMEOUT_SECONDS_MAX,
  SEND_TIMEOUT_SECONDS_MIN,
  readSendTimeoutConfig,
  writeSendTimeoutConfig,
} from '@/utils/sendTimeoutConfig'
import { readCommitPromptConfig, writeCommitPromptConfig } from '@/utils/commitPromptConfig'
import { readCurrentFileConfig, writeCurrentFileConfig } from '@/utils/currentFileConfig'
import { readNewSessionConfig, writeNewSessionConfig } from '@/utils/newSessionConfig'
import { useStore } from '@/store/useStore'
import '../styles/basic-settings.less'
import '../styles/agent-select.less'

export function BehaviorSettings() {
  const { t } = useTranslation()
  const [config, setConfig] = useState(readNotifyConfig)
  const [enhance, setEnhance] = useState(readEnhanceConfig)
  const [collapse, setCollapse] = useState(readTurnCollapseConfig)
  const [turnTokens, setTurnTokens] = useState(readTurnTokensConfig)
  const models = useStore((s) => s.models)
  // HTML 渲染预览开关（Kotlin 应用级 PropertiesComponent，默认开启；原插件活跃时提示重复入口）
  const htmlPreviewEnabled = useStore((s) => s.htmlPreviewEnabled)
  const htmlPreviewToggling = useStore((s) => s.htmlPreviewToggling)
  const htmlPreviewOriginalActive = useStore((s) => s.htmlPreviewOriginalActive)
  const loadHtmlPreviewEnabled = useStore((s) => s.loadHtmlPreviewEnabled)
  const setHtmlPreviewEnabled = useStore((s) => s.setHtmlPreviewEnabled)
  const [modelOpen, setModelOpen] = useState(false)
  // 提问自动继续（插件自有 persist kv 配置，默认关=一直等待回答）
  const [askUserAuto, setAskUserAuto] = useState(readAskUserAutoConfig)
  // 上下文阈值自动压缩（persist kv 配置，默认关；读取方 = store 回合结束善后处）
  const [autoCompact, setAutoCompact] = useState(readAutoCompactConfig)
  // 始终显示 GLM 用量（persist kv 配置，默认关；读取方 = ContextRing + store 额度轮询）
  const [glmQuotaDisplay, setGlmQuotaDisplay] = useState(readGlmQuotaDisplayConfig)
  // 阈值输入框本地态：允许编辑中间态（空串），合法整数才落配置，失焦回显
  const [autoCompactInput, setAutoCompactInput] = useState(() => String(readAutoCompactConfig().thresholdPercent))
  // 发送确认超时（persist kv 配置，默认 30s；读取方 = Kotlin handleSend）
  const [sendTimeout, setSendTimeout] = useState(readSendTimeoutConfig)
  const [sendTimeoutInput, setSendTimeoutInput] = useState(() => String(readSendTimeoutConfig().timeoutSeconds))
  // 文件上下文新会话自动点亮（persist kv 配置，默认关；读取方 = store.resetToNewSession）
  const [currentFileAuto, setCurrentFileAuto] = useState(readCurrentFileConfig)
  // 新会话按钮免确认直接覆盖（persist kv 配置，默认关；读取方 = App.tsx handleNewSession）
  const [newSessionDirect, setNewSessionDirect] = useState(readNewSessionConfig)

  // AI 提交信息附加要求（persist kv 配置，IDE 提交框 AI 按钮读取；失焦即存）
  const [commitPrompt, setCommitPrompt] = useState(readCommitPromptConfig)
  const [commitPromptSaved, setCommitPromptSaved] = useState(false)

  // 进入行为页拉取一次开关快照（含原 HTML Render 活跃态）
  useEffect(() => {
    loadHtmlPreviewEnabled()
  }, [loadHtmlPreviewEnabled])

  const saveCommitPrompt = (text: string) => {
    setCommitPrompt(text)
    writeCommitPromptConfig(text)
    setCommitPromptSaved(true)
    window.setTimeout(() => setCommitPromptSaved(false), 1500)
  }

  const updateAskUserAuto = (patch: Partial<typeof askUserAuto>) => {
    const next = { ...askUserAuto, ...patch }
    setAskUserAuto(next)
    writeAskUserAutoConfig(next)
  }

  const updateTurnTokens = (patch: Partial<typeof turnTokens>) => {
    const next = { ...turnTokens, ...patch }
    setTurnTokens(next)
    writeTurnTokensConfig(next)
  }

  const updateAutoCompact = (patch: Partial<typeof autoCompact>) => {
    const next = { ...autoCompact, ...patch }
    setAutoCompact(next)
    writeAutoCompactConfig(next)
  }

  const updateGlmQuotaDisplay = (patch: Partial<typeof glmQuotaDisplay>) => {
    const next = { ...glmQuotaDisplay, ...patch }
    setGlmQuotaDisplay(next)
    writeGlmQuotaDisplayConfig(next)
  }

  const updateSendTimeout = (patch: Partial<typeof sendTimeout>) => {
    const next = { ...sendTimeout, ...patch }
    setSendTimeout(next)
    writeSendTimeoutConfig(next)
  }

  const updateCurrentFileAuto = (patch: Partial<typeof currentFileAuto>) => {
    const next = { ...currentFileAuto, ...patch }
    setCurrentFileAuto(next)
    writeCurrentFileConfig(next)
  }

  const updateNewSessionDirect = (patch: Partial<typeof newSessionDirect>) => {
    const next = { ...newSessionDirect, ...patch }
    setNewSessionDirect(next)
    writeNewSessionConfig(next)
  }



  // 悬浮弹窗时长输入（秒）本地态：允许编辑中间态（空串），合法整数才落配置，失焦回显
  const [popupDurationInput, setPopupDurationInput] = useState(() => String(readNotifyConfig().popupDurationSec))


  const update = (patch: Partial<typeof config>) => {
    const next = { ...config, ...patch }
    setConfig(next)
    writeNotifyConfig(next)
  }

  const updateEnhance = (patch: Partial<typeof enhance>) => {
    const next = { ...enhance, ...patch }
    setEnhance(next)
    writeEnhanceConfig(next)
  }

  const updateCollapse = (patch: Partial<TurnCollapseConfig>) => {
    const next = { ...collapse, ...patch }
    setCollapse(next)
    writeTurnCollapseConfig(next)
  }

  /** 按选中模型是否仍在模型清单里判失效（provider 删除/订阅过期后清单不再含它）*/
  const selectedInvalid =
    enhance.enhanceModel != null &&
    !models.some((m) => m.providerId === enhance.enhanceModel!.providerId && m.modelId === enhance.enhanceModel!.modelId)

  // 按供应商分组（ModelSelect 同款展示结构）
  const groups = useMemo(() => {
    const map = new Map<string, typeof models>()
    for (const m of models) {
      const arr = map.get(m.providerId) ?? []
      arr.push(m)
      map.set(m.providerId, arr)
    }
    return [...map.entries()]
  }, [models])

  return (
    <>
      <ReplyLanguageSetting />
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.turnCollapseTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-collapse-all"
          title={t('settings.behavior.turnCollapseEnabled.title')}
          desc={t('settings.behavior.turnCollapseEnabled.desc')}
          on={collapse.autoCollapse}
          onToggle={() => updateCollapse({ autoCollapse: !collapse.autoCollapse })}
          onHint={t('settings.behavior.turnCollapseEnabled.offHint')}
          offHint={t('settings.behavior.turnCollapseEnabled.onHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.turnCollapseEnabled.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.turnTokensTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-symbol-numeric"
          title={t('settings.behavior.turnTokens.title')}
          desc={t('settings.behavior.turnTokens.desc')}
          on={turnTokens.enabled}
          onToggle={() => updateTurnTokens({ enabled: !turnTokens.enabled })}
          onHint={t('settings.behavior.turnTokens.offHint')}
          offHint={t('settings.behavior.turnTokens.onHint')}
        />
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.askUserAutoTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-comment-discussion"
          title={t('settings.behavior.askUserAuto.title')}
          desc={t('settings.behavior.askUserAuto.desc')}
          on={askUserAuto.autoContinueEnabled}
          onToggle={() => updateAskUserAuto({ autoContinueEnabled: !askUserAuto.autoContinueEnabled })}
          onHint={t('settings.behavior.askUserAuto.onHint')}
          offHint={t('settings.behavior.askUserAuto.offHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.askUserAuto.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.autoCompactTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-fold-down"
          title={t('settings.behavior.autoCompact.title')}
          desc={t('settings.behavior.autoCompact.desc')}
          on={autoCompact.enabled}
          onToggle={() => updateAutoCompact({ enabled: !autoCompact.enabled })}
          onHint={t('settings.behavior.autoCompact.onHint')}
          offHint={t('settings.behavior.autoCompact.offHint')}
        />
        {autoCompact.enabled && (
          <div className="basic-settings__path-rows">
            <div className="basic-settings__path-row">
              <span className="basic-settings__field-label">
                {t('settings.behavior.autoCompact.thresholdLabel')}
              </span>
              <input
                type="number"
                className="basic-settings__path-input"
                min={AUTO_COMPACT_PERCENT_MIN}
                max={AUTO_COMPACT_PERCENT_MAX}
                value={autoCompactInput}
                onChange={(e) => {
                  setAutoCompactInput(e.target.value)
                  const v = Number(e.target.value)
                  if (e.target.value !== '' && Number.isInteger(v) && v >= AUTO_COMPACT_PERCENT_MIN) {
                    updateAutoCompact({ thresholdPercent: Math.min(v, AUTO_COMPACT_PERCENT_MAX) })
                  }
                }}
                onBlur={() => setAutoCompactInput(String(autoCompact.thresholdPercent))}
              />
            </div>
            <div className="basic-settings__path-row">
              <span className="basic-settings__field-label">
                {t('settings.behavior.autoCompact.modeLabel')}
              </span>
              <select
                className="basic-settings__path-select"
                value={autoCompact.mode}
                onChange={(e) => updateAutoCompact({ mode: e.target.value === 'immediate' ? 'immediate' : 'turnEnd' })}
              >
                <option value="turnEnd">{t('settings.behavior.autoCompact.modeTurnEnd')}</option>
                <option value="immediate">{t('settings.behavior.autoCompact.modeImmediate')}</option>
              </select>
            </div>
          </div>
        )}
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>
            {t(
              autoCompact.enabled
                ? (autoCompact.mode === 'immediate'
                    ? 'settings.behavior.autoCompact.enabledHintImmediate'
                    : 'settings.behavior.autoCompact.enabledHint')
                : 'settings.behavior.autoCompact.hint',
            )}
          </span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.glmQuotaTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-graph"
          title={t('settings.behavior.glmQuotaDisplay.title')}
          desc={t('settings.behavior.glmQuotaDisplay.desc')}
          on={glmQuotaDisplay.alwaysShow}
          onToggle={() => updateGlmQuotaDisplay({ alwaysShow: !glmQuotaDisplay.alwaysShow })}
          onHint={t('settings.behavior.glmQuotaDisplay.onHint')}
          offHint={t('settings.behavior.glmQuotaDisplay.offHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.glmQuotaDisplay.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.sendTimeoutTitle')}</span>
        </div>
        <div className="basic-settings__path-row">
          <span className="basic-settings__field-label">
            {t('settings.behavior.sendTimeout.label')}
          </span>
          <input
            type="number"
            className="basic-settings__path-input"
            min={SEND_TIMEOUT_SECONDS_MIN}
            max={SEND_TIMEOUT_SECONDS_MAX}
            value={sendTimeoutInput}
            onChange={(e) => {
              setSendTimeoutInput(e.target.value)
              const v = Number(e.target.value)
              if (e.target.value !== '' && Number.isInteger(v) && v >= SEND_TIMEOUT_SECONDS_MIN) {
                updateSendTimeout({ timeoutSeconds: Math.min(v, SEND_TIMEOUT_SECONDS_MAX) })
              }
            }}
            onBlur={() => setSendTimeoutInput(String(sendTimeout.timeoutSeconds))}
          />
        </div>
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.sendTimeout.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.lightTaskModel.title')}</span>
        </div>
        <div className="selector-button-wrap behavior-enhance-model">
          <button
            type="button"
            className="selector-button"
            onClick={() => setModelOpen((v) => !v)}
          >
            <span className="selector-button-text">
              {enhance.enhanceModel
                ? models.find(
                    (m) => m.providerId === enhance.enhanceModel!.providerId && m.modelId === enhance.enhanceModel!.modelId,
                  )?.modelName ?? enhance.enhanceModel.modelId
                : t('settings.behavior.lightTaskModel.followSession')}
            </span>
            <span className="codicon codicon-chevron-down selector-button-chevron" />
          </button>
          {selectedInvalid && (
            <small className="behavior-enhance-model__invalid">
              <span className="codicon codicon-warning" />
              <span>{t('settings.behavior.lightTaskModel.invalidHint')}</span>
            </small>
          )}
          {modelOpen && (
            <div className="selector-dropdown behavior-enhance-model__dropdown">
              <div className="selector-dropdown-group">
                <div
                  className={`selector-dropdown-item ${enhance.enhanceModel == null ? 'is-selected' : ''}`}
                  onClick={() => {
                    updateEnhance({ enhanceModel: null })
                    setModelOpen(false)
                  }}
                >
                  {t('settings.behavior.lightTaskModel.followSession')}
                </div>
              </div>
              {groups.map(([providerId, items]) => (
                <div key={providerId} className="selector-dropdown-group">
                  <div className="selector-dropdown-group-title">{items[0]?.providerName ?? providerId}
                    <PlanBadge plan={items[0]?.plan} />
                  </div>
                  {items.map((m) => (
                    <div
                      key={`${m.providerId}/${m.modelId}`}
                      className={`selector-dropdown-item ${
                        enhance.enhanceModel?.providerId === m.providerId && enhance.enhanceModel?.modelId === m.modelId
                          ? 'is-selected'
                          : ''
                      }`}
                      onClick={() => {
                        updateEnhance({ enhanceModel: { providerId: m.providerId, modelId: m.modelId } as EnhanceModel })
                        setModelOpen(false)
                      }}
                    >
                      {m.modelName}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.lightTaskModel.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.enhanceTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-sparkle"
          title={t('settings.behavior.enhanceEnabled.title')}
          desc={t('settings.behavior.enhanceEnabled.desc')}
          on={enhance.enhanceEnabled}
          onToggle={() => updateEnhance({ enhanceEnabled: !enhance.enhanceEnabled })}
          onHint={t('settings.behavior.enhanceEnabled.offHint')}
          offHint={t('settings.behavior.enhanceEnabled.onHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.enhanceEnabled.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.htmlPreviewTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-globe"
          title={t('settings.behavior.htmlPreview.title')}
          desc={t('settings.behavior.htmlPreview.desc')}
          on={htmlPreviewEnabled === true}
          busy={htmlPreviewToggling}
          disabled={htmlPreviewEnabled == null}
          onToggle={() => htmlPreviewEnabled != null && setHtmlPreviewEnabled(!htmlPreviewEnabled)}
          onHint={t('settings.behavior.htmlPreview.onHint')}
          offHint={t('settings.behavior.htmlPreview.offHint')}
        />
        {htmlPreviewEnabled === true && htmlPreviewOriginalActive && (
          <small className="basic-settings__hint basic-settings__hint--warning">
            <span className="codicon codicon-warning" />
            <span>{t('settings.behavior.htmlPreview.duplicateHint')}</span>
          </small>
        )}
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.htmlPreview.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.currentFileTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-file-code"
          title={t('settings.behavior.currentFileAuto.title')}
          desc={t('settings.behavior.currentFileAuto.desc')}
          on={currentFileAuto.autoOnNewSession}
          onToggle={() => updateCurrentFileAuto({ autoOnNewSession: !currentFileAuto.autoOnNewSession })}
          onHint={t('settings.behavior.currentFileAuto.onHint')}
          offHint={t('settings.behavior.currentFileAuto.offHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.currentFileAuto.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.newSessionTitle')}</span>
        </div>
        <SettingToggle
          icon="codicon-add"
          title={t('settings.behavior.newSessionDirect.title')}
          desc={t('settings.behavior.newSessionDirect.desc')}
          on={newSessionDirect.directOverwrite}
          onToggle={() => updateNewSessionDirect({ directOverwrite: !newSessionDirect.directOverwrite })}
          onHint={t('settings.behavior.newSessionDirect.onHint')}
          offHint={t('settings.behavior.newSessionDirect.offHint')}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.newSessionDirect.hint')}</span>
        </small>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="basic-settings__field-label">{t('settings.behavior.notifyTitle')}</span>
        </div>
        <div className="behavior-popup-card">
          <SettingToggle
            icon="codicon-bell"
            title={t('settings.behavior.notifyEnabled.title')}
            desc={t('settings.behavior.notifyEnabled.desc')}
            on={config.notifyEnabled}
            onToggle={() => update({ notifyEnabled: !config.notifyEnabled })}
            onHint={t('settings.behavior.notifyEnabled.offHint')}
            offHint={t('settings.behavior.notifyEnabled.onHint')}
          />
          <small className="basic-settings__hint">
            <span className="codicon codicon-info" />
            <span>{t('settings.behavior.notifyEnabled.hint')}</span>
          </small>
          <SettingToggle
            icon="codicon-browser"
            title={t('settings.behavior.popupNotifyEnabled.title')}
            desc={t('settings.behavior.popupNotifyEnabled.desc')}
            on={config.popupNotifyEnabled}
            onToggle={() => update({ popupNotifyEnabled: !config.popupNotifyEnabled })}
            onHint={t('settings.behavior.popupNotifyEnabled.offHint')}
            offHint={t('settings.behavior.popupNotifyEnabled.onHint')}
          />
          {config.popupNotifyEnabled && (
            <div className="basic-settings__path-row">
              <span className="basic-settings__field-label">
                {t('settings.behavior.popupNotifyEnabled.durationLabel')}
              </span>
              <input
                type="number"
                className="basic-settings__path-input"
                min={0}
                max={3600}
                value={popupDurationInput}
                onChange={(e) => {
                  setPopupDurationInput(e.target.value)
                  const v = Number(e.target.value)
                  if (e.target.value !== '' && Number.isInteger(v) && v >= 0) {
                    update({ popupDurationSec: Math.min(v, 3600) })
                  }
                }}
                onBlur={() => setPopupDurationInput(String(config.popupDurationSec))}
              />
            </div>
          )}
          {config.popupNotifyEnabled && (
            <small className="basic-settings__hint">
              <span className="codicon codicon-info" />
              <span>{t('settings.behavior.popupNotifyEnabled.durationHint')}</span>
            </small>
          )}
          {config.popupNotifyEnabled && (
            <div className="basic-settings__path-row behavior-popup-position-row">
              <span className="basic-settings__field-label">
                {t('settings.behavior.popupNotifyEnabled.positionLabel')}
              </span>
              <div className="behavior-popup-position">
                <button
                  type="button"
                  className={config.popupPosition === 'TOP_RIGHT' ? 'is-active' : ''}
                  onClick={() => update({ popupPosition: 'TOP_RIGHT' })}
                >
                  {t('settings.behavior.popupNotifyEnabled.positionTopRight')}
                </button>
                <button
                  type="button"
                  className={config.popupPosition === 'BOTTOM_RIGHT' ? 'is-active' : ''}
                  onClick={() => update({ popupPosition: 'BOTTOM_RIGHT' })}
                >
                  {t('settings.behavior.popupNotifyEnabled.positionBottomRight')}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
      <section className="basic-settings__section">
        <div className="basic-settings__field-header">
          <span className="codicon codicon-git-commit" />
          <span className="basic-settings__field-label">{t('settings.behavior.commitPrompt.title')}</span>
          {commitPromptSaved && <span className="basic-settings__saved-hint">{t('settings.behavior.commitPrompt.saved')}</span>}
        </div>
        <textarea
          className="basic-settings__textarea"
          value={commitPrompt}
          placeholder={t('settings.behavior.commitPrompt.placeholder')}
          onChange={(e) => setCommitPrompt(e.target.value)}
          onBlur={(e) => {
            // 内容有实际变化才写（失焦即存，避免每次点击都触发 kv 回存）
            if (e.target.value !== readCommitPromptConfig()) saveCommitPrompt(e.target.value)
          }}
          rows={3}
        />
        <small className="basic-settings__hint">
          <span className="codicon codicon-info" />
          <span>{t('settings.behavior.commitPrompt.hint')}</span>
        </small>
      </section>
    </>
  )
}

/**
 * 回复语言设置：共享 setting.json 顶层 replyLanguage（空=跟随对话语言）。
 * 挂载拉取回显；输入框仅在未被用户编辑时跟随快照刷新（同 ProxySettings 快照比较），
 * 保存走 IPC 直写共享文件，由 app-server 下一轮反向读取生效。
 */
function ReplyLanguageSetting() {
  const { t } = useTranslation()
  const replyLanguage = useStore((s) => s.replyLanguage)
  const saving = useStore((s) => s.replyLanguageSaving)
  const loadReplyLanguage = useStore((s) => s.loadReplyLanguage)
  const saveReplyLanguage = useStore((s) => s.saveReplyLanguage)
  const [input, setInput] = useState('')
  const lastSyncRef = useRef('')

  useEffect(() => {
    loadReplyLanguage()
  }, [loadReplyLanguage])

  useEffect(() => {
    if (replyLanguage === null) return
    const last = lastSyncRef.current
    lastSyncRef.current = replyLanguage
    setInput((cur) => (cur === last ? replyLanguage : cur))
  }, [replyLanguage])

  const handleSave = () => {
    const trimmed = input.trim()
    setInput(trimmed)
    saveReplyLanguage(trimmed)
  }

  const label = t('settings.behavior.replyLanguage.label')
  return (
    <section className="basic-settings__section">
      <div className="basic-settings__field-header">
        <span className="codicon codicon-comment-discussion" />
        <span className="basic-settings__field-label">{label}</span>
      </div>
      <div className="basic-settings__path-row">
        <input
          type="text"
          className="basic-settings__path-input basic-settings__reply-language-input"
          aria-label={label}
          maxLength={256}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !saving) handleSave()
          }}
          placeholder={t('settings.behavior.replyLanguage.placeholder')}
          spellCheck={false}
        />
        <button type="button" className="basic-settings__save-btn" onClick={handleSave} disabled={saving}>
          {saving && <span className="codicon codicon-loading codicon-modifier-spin" />}
          {t('settings.behavior.replyLanguage.save')}
        </button>
      </div>
      <small className="basic-settings__hint">
        <span className="codicon codicon-info" />
        <span>{t('settings.behavior.replyLanguage.hint')}</span>
      </small>
    </section>
  )
}
