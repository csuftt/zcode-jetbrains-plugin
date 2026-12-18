package com.zcode.ideaplugin.protocol

/**
 * send/setModel 的 modelSelection 档位解析（缺陷CX，issue#25 纯函数便于单测）。
 *
 * 背景：NEW 代 send 每条消息携带 modelSelection.options.reasoningLevel。此前恒填目录
 * 默认档（对 GLM 恒 max），服务端回合装配会把它写回会话并持久化——用户设置的思考档
 * 每回合被冲回最高，回合结束 webview 兜底重拉设置后 UI 显示「最高」。修复=改带
 * 「最后已知会话档位」，此处只做取值与合法性裁决。
 *
 * 裁决规则：
 * - 无请求档（会话从未设置/进程重启缓存为空）→ 目录默认档兜底（v2 必填，缺失 turn 在
 *   model_creation 静默 failed；与旧行为一致）
 * - 值集查询失败（目录缺失，fail-soft null）→ 请求档原样交服务端裁决
 * - 请求档在目标模型值集内（精确匹配，档位值全小写同源）→ 用请求档
 * - 请求档不在值集（跨模型窗口：切模型落定前 send 带出旧模型档位）→ 目录默认档
 *   （服务端对不支持的档位强校验，回合即失败；默认档必合法）
 *
 * 「默认档必合法」仅对目录**专属规则**命中的值集成立：仅 `.*` 兜底规则命中的模型
 * （第三方/自定义渠道常态）值集是虚构的（现行目录兜底 ['disabled','enabled']），拿它
 * 裁决会把合法档换成非法档（codex/gpt-6.3-astra 的 medium→enabled，2026-12-15）。
 * 因此调用方（modelSelectionJson）对该形态传 null 值集 → 本函数走上面的透传分支，
 * 本函数自身无目录感知、保持纯函数。
 */
internal fun resolveSelectionReasoningLevel(
    requested: String?,
    values: List<String>?,
    defaultLevel: String?,
): String? {
    val req = requested?.takeIf { it.isNotBlank() } ?: return defaultLevel
    if (values == null) return req
    return if (values.contains(req)) req else defaultLevel
}

/**
 * setModel 的 model.options.reasoningLevel 裁决（缺陷IY，2026-12-15）。服务端对
 * session/setModel 强校验档位必填（缺失 → -32603「Reasoning level is required」），
 * 且值须在目标模型值集内（否则「not supported」）。官方 completeNewModelSelection
 * 的自动补档只在桌面端选模型入口，不在该 RPC 路径。
 *
 * 裁决规则：
 * - [explicit]（调用方随请求给定，webview 的会话当前档）> [sessionLevel]（协议端会话档
 *   缓存）作为「给定档」
 * - 有给定档：目录值集未知或仅兜底规则（[hasSpecificRule]=false）→ 原样透传（会话档来自
 *   服务端，比目录虚构值集可信）；有专属值集且给定档在其中 → 用之；不在其中（跨模型
 *   窗口：会话档是旧模型的）→ 专属默认档
 * - 无给定档：有专属规则 → 专属默认档；仅兜底规则 → null（兜底默认档是虚构值，
 *   如 astra 的 enabled 实测被 not supported 拒绝；交调用方走会话值集末位兜底或省略）
 */
internal fun resolveSetModelReasoningLevel(
    explicit: String?,
    sessionLevel: String?,
    catalogValues: List<String>?,
    hasSpecificRule: Boolean,
    catalogDefault: String?,
): String? {
    val given = explicit?.takeIf { it.isNotBlank() } ?: sessionLevel?.takeIf { it.isNotBlank() }
    if (given != null) {
        if (catalogValues == null || !hasSpecificRule) return given
        return if (catalogValues.contains(given)) given else catalogDefault
    }
    return if (hasSpecificRule) catalogDefault else null
}

/**
 * 轻任务（润色/标题/提交信息）快速通道的轻量思考档选择（纯函数）。
 *
 * 值集必须来自「服务端 registry 同源」的有效配置：个人精确规则（provider_config.json
 * 的 providerModelRules/manualProviderModelRules）声明优先，其次内置目录专属规则；
 * 仅 `.*` 兜底规则命中的虚构值集不算（调用方不传）。值集里尽量挑最轻的：
 * disabled > low > 首值。
 *
 * 2026-12-18 实锤：magpie 渠道模型（group/coding 等）内置目录只命中 `.*` 兜底值集
 * [disabled,enabled]，旧实现据此发 reasoningLevel=disabled；服务端 registry 用个人规则
 * 值集 [low,...,ultra]，normalizeModelSelection 见非法档直接剥掉 options，随后报
 * "Reasoning level is required for magpie/group/coding"，v2 标题生成无 CLI 降级 → 前端
 * 报「标题生成失败（生成通道不可用，请重试）」。
 */
internal fun pickLightReasoningLevel(values: List<String>?): String? {
    if (values.isNullOrEmpty()) return null
    return when {
        "disabled" in values -> "disabled"
        "low" in values -> "low"
        else -> values.first()
    }
}
