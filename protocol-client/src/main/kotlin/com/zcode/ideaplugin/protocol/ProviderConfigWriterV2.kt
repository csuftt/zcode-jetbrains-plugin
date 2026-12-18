package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/**
 * provider_config.json（新版 CLI 个人渠道注册表）的写通道——v2 双代适配的 CRUD 落盘点。
 *
 * 持久层事实（2026-09-17 zcode.cjs 逆向 + 本机实验 diag-v2-crud-validate.py）：
 * - 新版无 upsertModelProvider 等写系 RPC，跨重启持久的唯一途径是直接写
 *   `~/.zcode/v2/provider_config.json`；运行中的 app-server watch 该文件，外部写 ≤2s 热加载。
 * - rule 形态：`{providerId, templateId?, providerName, enabled?, config:{group,
 *   access:{type, apiKey}, api:{type, baseUrl}, personalModelIds, modelOrder}}`。
 *   templateId 可省（客户端"新供应商"空白模板即无 templateId，实验 A 验证 registry 接受）；
 *   api.type 取值 anthropic-messages / openai-chat-completions / openai-responses
 *   （zcode-builtin.json templateRules 实挖）。
 * - enabled:false 的渠道被 registry 整体排除（实验 B：setModel 报 Provider Registry 中
 *   不存在），启停写该字段即生效。
 * - providerId 由客户端按 name slug 化生成（冲突加 -N，hSo/mSo 逆向），本写入器同款，
 *   保证插件建的渠道与客户端建的形态一致、客户端 UI 可正常读改。
 * - 模型级 contextWindow 与输入能力位（inputFormat.supportsImage/Video/Pdf）存
 *   modelConfigRules.providerModelRules（读侧 newCliContextWindows）；插件只托管
 *   这四键，旧条目其余键合并保留。
 * - 单模型开关存同节点 config.enabled（顶层键，非 properties 内；官方
 *   setPersonalModelEnabled 同语义）：[toggleModel] 只 patch 该叶子，缺省口径
 *   「personal 规则显式 false 才算停用」（zcode-builtin 的 .* 通配规则兜底 true）。
 *
 * 写回纪律同 [ProviderConfigWriter]：进程内单锁串行、滚动备份 .bak.1~.bak.5、tmp + 原子
 * 替换、失败回滚；根节点其余键（schemaVersion/providerOrder/manualProviderModelRules…）
 * LinkedHashMap 保序原样保留。跨进程并发（官方 Desktop Host 同文件直写）走 .lock 文件
 * 独占锁对齐官方 withFileLock 语义（2026-09-21 开源仓库 atomicWritePrivateTextFile 对照）。
 */
object ProviderConfigWriterV2 {

    private val json = Json { prettyPrint = true }
    private val WRITE_LOCK = Any()
    private const val BAK_GENERATIONS = 5

    /** 前端 kind（anthropic / openai-compatible）→ v2 api.type */
    fun apiTypeOf(kind: String): String =
        if (kind == "openai-compatible") "openai-chat-completions" else "anthropic-messages"

    /** v2 api.type → 前端 kind（openai-responses 归 openai-compatible 档）*/
    fun kindOfApiType(apiType: String?): String =
        if (apiType == null || apiType.startsWith("anthropic")) "anthropic" else "openai-compatible"

    /**
     * 插件新建渠道的 providerId：randomUUID（v1 CRUD 同款形态）。
     *
     * id 是写进 provider_config.json 的自由字符串，registry 只要求非空（不校验格式），
     * 插件侧完全可自指定。不用客户端 slug（"百度千帆"→ new-provider，多渠道变
     * new-provider-2/3 不可读）；UUID 永不重名、与渠道名无关、改名不用改 id（客户端
     * 编辑同样不动 id）。客户端对插件建的 UUID 渠道正常显示编辑（v1 迁移渠道同形态实证）。
     */
    fun newProviderId(): String = java.util.UUID.randomUUID().toString()

    // ============ CRUD 入口（err null = 成功；update 增删返回 providerId）============

    /**
     * 添加渠道（默认无 templateId 自定义形态，实验 A 验证 registry 接受）。
     * 模板渠道形态（v1 内置渠道兜底迁移用）：templateId 非空时 rule 落 templateId、
     * access.type 取模板值（如 zhipu-coding-plan-api-key）、api.type 可显式指定、
     * providerId 用模板 id（客户端同款：模板渠道 providerId == templateId）、
     * draft.models 为空时 personalModelIds/modelOrder 预填模板 builtinModelIds
     * （与客户端实拍建渠道形态一致，插件模型清单 UI 也有数据源）。
     *
     * @return (err, providerId)
     */
    fun addProvider(
        path: Path,
        draft: ProviderConfigWriter.ProviderDraft,
        templateId: String? = null,
        accessType: String = "api-key",
        apiTypeOverride: String? = null,
        providerIdOverride: String? = null,
        prefillModelIds: List<String> = emptyList(),
        orderAtTop: Boolean = false,
    ): Pair<String?, String> =
        synchronized(WRITE_LOCK) {
            val providerId = providerIdOverride ?: newProviderId()
            val err = updateLocked(path) { root ->
                val cfg = root["config"]?.jsonObject ?: throw IllegalStateException("缺少 config 节")
                val rulesArr = cfg["providerConfigRules"]?.jsonObject?.get("providerRules")?.let { it as? JsonArray }
                    ?: throw IllegalStateException("缺少 providerRules")
                if (rulesArr.any { (it as? JsonObject)?.str("providerId") == providerId }) {
                    throw IllegalStateException("渠道已存在: $providerId")
                }
                val newRule = buildJsonObject {
                    templateId?.let { put("templateId", it) }
                    put("providerId", providerId)
                    put("providerName", draft.name.trim())
                    put("enabled", true)
                    put("config", buildRuleConfig(draft, accessType, apiTypeOverride, prefillModelIds))
                }
                rewriteRoot(
                    root, JsonArray(rulesArr + newRule),
                    modelsOf(draft.models, providerId), providerId,
                    orderAdd = providerId, orderAtTop = orderAtTop,
                )
            }
            err to providerId
        }

    /**
     * 编辑渠道（就地合并，providerId 不动——客户端编辑同样不改 id）：name/kind/baseURL/
     * enabled 缺省不变；apiKey 三态（null 不变、空串清除、非空覆盖）；models 传了整表
     * 替换（personalModelIds + modelOrder + providerModelRules 同步重建）。
     */
    fun updateProvider(path: Path, providerId: String, f: ProviderConfigWriter.UpdateFields): String? =
        synchronized(WRITE_LOCK) {
            accountGuard(providerId) ?: updateLocked(path) { root ->
                val rules = rulesOf(root) ?: throw IllegalStateException("缺少 providerRules")
                val idx = rules.indexOfFirst { it.str("providerId") == providerId }
                if (idx < 0) throw IllegalStateException("渠道不存在: $providerId")
                val old = rules[idx]
                val oldCfg = old["config"]?.jsonObject ?: JsonObject(emptyMap())
                val newRule = buildJsonObject {
                    old.forEach { (k, v) -> if (k != "config" && k != "providerName" && k != "enabled") put(k, v) }
                    f.name?.let { put("providerName", it) }
                    f.enabled?.let { put("enabled", it) }
                    put("config", mergeRuleConfig(oldCfg, f))
                }
                rewriteRoot(
                    root,
                    JsonArray(rules.mapIndexed { i, r -> if (i == idx) newRule else r }),
                    f.models?.let { modelsOf(it, providerId) },
                    providerId,
                )
            }
        }

    /** 删除渠道（rule + providerOrder + providerModelRules 三处同步清理）*/
    fun removeProvider(path: Path, providerId: String): String? =
        synchronized(WRITE_LOCK) {
            accountGuard(providerId) ?: updateLocked(path) { root ->
                val rules = rulesOf(root) ?: throw IllegalStateException("缺少 providerRules")
                if (rules.none { it.str("providerId") == providerId }) {
                    throw IllegalStateException("渠道不存在: $providerId")
                }
                rewriteRoot(
                    root,
                    JsonArray(rules.filter { it.str("providerId") != providerId }),
                    emptyList(), providerId, orderRemove = providerId,
                )
            }
        }

    /** 启停渠道（rule.enabled；false 时 registry 整体排除该渠道，实验 B 验证）*/
    fun toggleProvider(path: Path, providerId: String, enabled: Boolean): String? =
        synchronized(WRITE_LOCK) {
            accountGuard(providerId) ?: updateLocked(path) { root ->
                val rules = rulesOf(root) ?: throw IllegalStateException("缺少 providerRules")
                val idx = rules.indexOfFirst { it.str("providerId") == providerId }
                if (idx < 0) throw IllegalStateException("渠道不存在: $providerId")
                val updated = rules[idx].let { old ->
                    buildJsonObject {
                        old.forEach { (k, v) -> if (k != "enabled") put(k, v) }
                        put("enabled", enabled)
                    }
                }
                rewriteRoot(root, JsonArray(rules.mapIndexed { i, r -> if (i == idx) updated else r }), null, null)
            }
        }

    /**
     * 内置/账号渠道启停：写 personal 覆盖规则的 `config.visibility`（"hidden"=停用，
     * 移除该键=恢复可见）。
     *
     * 账号渠道（zhipu-account）官方已撤销 enabled 总开关（resolver 强制 enabled=true、
     * 写入边界拒绝 enabled:false），唯一受支持的停用机制是 personal overlay 的
     * visibility：官方 resolver `selectable = executable && visibility !== "hidden"`，
     * 模型选择视图/设置视图同步过滤 hidden，registry 仍可按精确引用创建（与官方
     * "隐藏 Request Auth Provider" 测试一致）。builtin:* 渠道同样支持该键（覆盖
     * 内置规则），统一走此通道，不再写 enabled。
     *
     * 规则不存在时：停用创建最小覆盖 `{providerId, config:{visibility:"hidden"}}`
     *（不碰 providerOrder/模型成员，官方 schema 允许）；启用无规则即已可见，直接
     * 返回成功。启用时移除 visibility，若规则退化为空壳（仅 providerId + 空 config）
     * 则整条移除，保持文件干净。
     */
    fun setProviderHidden(path: Path, providerId: String, hidden: Boolean): String? =
        synchronized(WRITE_LOCK) {
            if (!providerId.startsWith(AccountProviderBridge.ACCOUNT_RULE_PREFIX) &&
                !providerId.startsWith("builtin:")
            ) {
                return "仅内置渠道支持显示/隐藏切换: $providerId"
            }
            updateLocked(path) { root ->
                val rules = rulesOf(root) ?: throw IllegalStateException("缺少 providerRules")
                val idx = rules.indexOfFirst { it.str("providerId") == providerId }
                if (idx < 0) {
                    if (!hidden) return@updateLocked root
                    val newRule = buildJsonObject {
                        put("providerId", providerId)
                        put("config", buildJsonObject { put("visibility", "hidden") })
                    }
                    return@updateLocked rewriteRoot(root, JsonArray(rules + newRule), null, null)
                }
                val old = rules[idx]
                val oldCfg = old["config"] as? JsonObject ?: JsonObject(emptyMap())
                val nextCfg = buildJsonObject {
                    oldCfg.forEach { (k, v) -> if (k != "visibility") put(k, v) }
                    if (hidden) put("visibility", "hidden")
                }
                // 启用且无残留内容：若规则只剩 providerId+config 壳则移除整条
                if (!hidden && nextCfg.isEmpty() && old.keys.all { it == "providerId" || it == "config" }) {
                    return@updateLocked rewriteRoot(
                        root, JsonArray(rules.filterIndexed { i, _ -> i != idx }), null, null,
                    )
                }
                val updated = buildJsonObject {
                    old.forEach { (k, v) -> if (k != "config") put(k, v) }
                    put("config", nextCfg)
                }
                rewriteRoot(root, JsonArray(rules.mapIndexed { i, r -> if (i == idx) updated else r }), null, null)
            }
        }

    /**
     * 单模型启停（对齐官方 setPersonalModelEnabled，config-service.ts:416）：
     * upsert providerModelRules 中 {providerId, modelId} 精确条目，config 只 patch
     * 顶层 enabled 叶子（false=停用、true=重开），条目不删，properties/optionSpecs
     * 等其余键原样保留；条目不存在则新增最小形态 {config:{enabled}}。
     *
     * 成员守卫：modelId 必须在该渠道 rule.config 的 modelOrder/personalModelIds 中，
     * 否则拒绝（对齐官方「Model 不存在: p/m」）。只动 modelConfigRules 一节，
     * providerRules/providerOrder 不碰。
     *
     * 通道：扁平行 JSON-RPC 面无 provider-settings（2026-10-12 实测 -32601），唯一
     * 通道=直写个人文件，app-server 1s 轮询 sha256 热加载。account:* 文件层放行
     *（官方账号模型开关也写个人文件），是否对 UI 开放由调用侧门控。
     */
    fun toggleModel(path: Path, providerId: String, modelId: String, enabled: Boolean): String? =
        synchronized(WRITE_LOCK) {
            updateLocked(path) { root ->
                val cfg = root["config"]?.jsonObject ?: throw IllegalStateException("缺少 config 节")
                val providerRule = rulesOf(root)?.firstOrNull { it.str("providerId") == providerId }
                    ?: throw IllegalStateException("渠道不存在: $providerId")
                val providerCfg = providerRule["config"]?.jsonObject
                val memberIds = ((providerCfg?.get("modelOrder") as? JsonArray)
                    ?: (providerCfg?.get("personalModelIds") as? JsonArray))
                    ?.filterIsInstance<JsonPrimitive>()?.map { it.content }?.toSet()
                    ?: emptySet()
                if (modelId !in memberIds) {
                    throw IllegalStateException("模型不存在: $providerId/$modelId")
                }
                val modelCfgNode = cfg["modelConfigRules"]?.jsonObject
                    ?: throw IllegalStateException("缺少 modelConfigRules")
                val oldRules = (modelCfgNode["providerModelRules"] as? JsonArray)
                    ?.filterIsInstance<JsonObject>() ?: emptyList()
                var found = false
                val patched = oldRules.map { r ->
                    if (r.str("providerId") != providerId || r.str("modelId") != modelId) return@map r
                    found = true
                    buildJsonObject {
                        r.forEach { (k, v) -> if (k != "config") put(k, v) }
                        put("config", buildJsonObject {
                            r["config"]?.jsonObject?.forEach { (k, v) -> if (k != "enabled") put(k, v) }
                            put("enabled", enabled)
                        })
                    }
                }
                val finalRules = if (found) patched else oldRules + buildJsonObject {
                    put("providerId", providerId)
                    put("modelId", modelId)
                    put("config", buildJsonObject { put("enabled", enabled) })
                }
                buildJsonObject {
                    root.forEach { (k, v) -> if (k != "config") put(k, v) }
                    put("config", buildJsonObject {
                        cfg.forEach { (k, v) ->
                            if (k != "modelConfigRules") {
                                put(k, v)
                            } else {
                                put(k, buildJsonObject {
                                    v.jsonObject.forEach { (pk, pv) ->
                                        if (pk == "providerModelRules") put(pk, JsonArray(finalRules)) else put(pk, pv)
                                    }
                                })
                            }
                        }
                    })
                }
            }
        }

    /**
     * 渠道排序（客户端展示序语义）：ids = 完整目标顺序。写 providerOrder 单键，rules
     * 本体不动（排序只影响客户端 UI 与插件展示序，registry 解析无关顺序）。未列出的
     * 渠道保持原相对次序排在 ids 之后（拖拽保存时前端应传全集，此处是防御）。
     */
    fun reorderProviders(path: Path, ids: List<String>): String? =
        synchronized(WRITE_LOCK) {
            updateLocked(path) { root ->
                val existing = rulesOf(root)?.mapNotNull { it.str("providerId") } ?: emptyList()
                val unknown = ids.filter { it !in existing.toSet() }
                if (unknown.isNotEmpty()) throw IllegalStateException("未知渠道: ${unknown.first()}")
                val tail = existing.filter { it !in ids.toSet() }
                rewriteRoot(root, null, null, null, newOrder = ids + tail)
            }
        }

    // ============ 节点构造 ============

    /** 添加用的完整 config 节（access + api + personalModelIds + modelOrder）。
     *  accessType/apiTypeOverride 供模板渠道用（订阅套餐 access.type 非 api-key）；
     *  prefillModelIds 在 draft.models 为空时预填 personalModelIds/modelOrder（模板渠道）。 */
    private fun buildRuleConfig(
        draft: ProviderConfigWriter.ProviderDraft,
        accessType: String = "api-key",
        apiTypeOverride: String? = null,
        prefillModelIds: List<String> = emptyList(),
    ): JsonObject = buildJsonObject {
        put("group", "standard-personal")
        put("access", buildJsonObject {
            put("type", accessType)
            put("apiKey", draft.apiKey.orEmpty())
        })
        put("api", buildJsonObject {
            put("type", apiTypeOverride ?: apiTypeOf(draft.kind))
            put("baseUrl", draft.baseURL.trim())
        })
        val mids = draft.models.map { it.modelId.trim() }.ifEmpty { prefillModelIds.map { it.trim() } }
        put("personalModelIds", JsonArray(mids.map { JsonPrimitive(it) }))
        put("modelOrder", JsonArray(mids.map { JsonPrimitive(it) }))
    }

    /** 编辑的就地合并：access.apiKey 三态、api.type/baseUrl 覆盖（保留 headers 等既有键）、
     *  personalModelIds/modelOrder 仅在 models 传入时整表替换 */
    private fun mergeRuleConfig(old: JsonObject, f: ProviderConfigWriter.UpdateFields): JsonObject = buildJsonObject {
        old.forEach { (k, v) -> if (k != "access" && k != "api" && k != "personalModelIds" && k != "modelOrder") put(k, v) }
        val oldAccess = old["access"]?.jsonObject ?: JsonObject(emptyMap())
        put("access", buildJsonObject {
            oldAccess.forEach { (k, v) -> if (k != "apiKey") put(k, v) }
            when {
                f.apiKey == null -> oldAccess["apiKey"]?.let { put("apiKey", it) }
                f.apiKey.isBlank() -> put("apiKey", "")
                else -> put("apiKey", f.apiKey)
            }
        })
        val oldApi = old["api"]?.jsonObject
        val newType = f.kind?.let { apiTypeOf(it) }
        val newUrl = f.baseURL?.trim()?.takeIf { it.isNotEmpty() }
        if (oldApi != null || newType != null || newUrl != null) {
            put("api", buildJsonObject {
                oldApi?.forEach { (k, v) -> if (k != "type" && k != "baseUrl") put(k, v) }
                put("type", newType ?: (oldApi?.get("type") as? JsonPrimitive)?.content ?: "anthropic-messages")
                put("baseUrl", newUrl ?: (oldApi?.get("baseUrl") as? JsonPrimitive)?.content ?: "")
            })
        }
        if (f.models != null) {
            val mids = f.models.map { it.modelId.trim() }
            put("personalModelIds", JsonArray(mids.map { JsonPrimitive(it) }))
            put("modelOrder", JsonArray(mids.map { JsonPrimitive(it) }))
        }
    }

    /**
     * 模型级 rules（providerModelRules 条目；读侧 newCliContextWindows 同源）。
     * 能力位落 properties.inputFormat（2026-09-17 zcode.cjs 逆向：providerModelRules
     * config schema JJn 的 inputFormat = 完整五键形状 partial 化 strict，接受
     * supportsImage/supportsVideo/supportsPdf 子集；registry 构建模型时对命中条目
     * .overlay(o.config)，模板渠道模型同样生效——图片/视频/PDF 附件校验即读此值）。
     */
    private fun modelsOf(
        models: List<ProviderConfigWriter.ModelDraft>,
        providerId: String,
    ): List<JsonObject> = models.map { m ->
        buildJsonObject {
            put("modelId", m.modelId.trim())
            put("providerId", providerId)
            put("config", buildJsonObject {
                put("properties", buildJsonObject {
                    put("contextWindow", m.context)
                    put("inputFormat", buildJsonObject {
                        put("supportsImage", m.supportsImages)
                        put("supportsVideo", m.supportsVideo)
                        put("supportsPdf", m.supportsPdf)
                    })
                })
            })
        }
    }

    /** 插件托管的 properties 键（其余键合并时从旧条目原样保留） */
    private val MANAGED_PROPS = setOf("contextWindow", "inputFormat")
    /** 插件托管的 inputFormat 键（supportsText/supportsAudio 等不托管，保留旧值） */
    private val MANAGED_INPUT = setOf("supportsImage", "supportsVideo", "supportsPdf")

    /**
     * 新条目合并旧条目中插件不托管的键：properties 层保留 inputFormat 之外的自定义键
     * （如 supportsJsonSchemaOutput），inputFormat 层保留三能力位之外的键
     * （如 supportsText/supportsAudio——手写或客户端写入的不被插件编辑洗掉）。
     */
    private fun mergeUnmanaged(newRule: JsonObject, oldRule: JsonObject?): JsonObject {
        if (oldRule == null) return newRule
        val oldCfg = oldRule["config"]?.jsonObject ?: return newRule
        val newCfg = newRule["config"]?.jsonObject ?: return newRule
        val oldProps = oldCfg["properties"]?.jsonObject
        val newProps = newCfg["properties"]?.jsonObject
        val mergedProps = LinkedHashMap<String, JsonElement>()
        newProps?.forEach { (k, v) -> mergedProps[k] = v }
        if (oldProps != null) {
            oldProps.forEach { (k, v) -> if (k !in MANAGED_PROPS && k !in mergedProps) mergedProps[k] = v }
            val oldInput = oldProps["inputFormat"]?.jsonObject
            if (oldInput != null) {
                val newInput = mergedProps["inputFormat"]?.jsonObject ?: JsonObject(emptyMap())
                val mergedInput = LinkedHashMap<String, JsonElement>()
                newInput.forEach { (k, v) -> mergedInput[k] = v }
                oldInput.forEach { (k, v) -> if (k !in MANAGED_INPUT && k !in mergedInput) mergedInput[k] = v }
                mergedProps["inputFormat"] = JsonObject(mergedInput)
            }
        }
        return buildJsonObject {
            newRule.forEach { (k, v) -> if (k != "config") put(k, v) }
            put("config", buildJsonObject {
                // config 顶层非托管键（enabled 模型开关、optionSpecs 等）从旧条目保留；
                // 新 config 只产 properties，不声明这些键——此前无 properties 的
                // {enabled:false} 条目会被整表重建静默洗成启用（2026-10-12 缺口修复）
                oldCfg.forEach { (k, v) -> if (k != "properties" && k !in newCfg) put(k, v) }
                newCfg.forEach { (k, v) -> if (k != "properties") put(k, v) }
                if (mergedProps.isNotEmpty()) put("properties", JsonObject(mergedProps))
            })
        }
    }

    // ============ 读改写骨架 ============

    /**
     * account:* 渠道写保护（2026-09-24）：该前缀规则是 ZCode 客户端托管的账号渠道
     * personal 覆盖（modelOrder/personalModelIds），插件只读展示（账号卡 modelManage
     * 归内置区只读），误写会破坏客户端数据。null = 放行，非 null = 拒绝文案。
     */
    private fun accountGuard(providerId: String): String? =
        if (providerId.startsWith(AccountProviderBridge.ACCOUNT_RULE_PREFIX)) {
            "账号渠道由 ZCode 客户端托管，请在客户端中修改后回来刷新"
        } else null

    private fun rulesOf(root: JsonObject): List<JsonObject>? =
        (root["config"]?.jsonObject?.get("providerConfigRules")?.jsonObject?.get("providerRules")
            as? JsonArray)?.filterIsInstance<JsonObject>()

    /**
     * 重建根节点：替换 providerRules / providerOrder，并同步目标 provider 的
     * providerModelRules。newRules=null 不动 rules（reorder）；models=null 不动模型级
     * rules（toggle/reorder）；否则整表替换该 provider 的条目（其他 provider 保序保留）。
     * newOrder 非空时直接采用（reorder），否则按 orderAdd/orderRemove 推导。
     */
    private fun rewriteRoot(
        root: JsonObject,
        newRules: JsonArray?,
        models: List<JsonObject>?,
        targetProviderId: String?,
        orderAdd: String? = null,
        orderRemove: String? = null,
        newOrder: List<String>? = null,
        orderAtTop: Boolean = false,
    ): JsonObject {
        val cfg = root["config"]?.jsonObject ?: JsonObject(emptyMap())
        val oldOrder = (cfg["providerOrder"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
        val newOrderList = newOrder ?: buildList {
            when {
                // orderAdd 已在 order 里（rule 删了 order 残留的边缘）不重复追加
                orderAdd != null && orderAtTop -> { add(orderAdd); addAll(oldOrder.filter { it != orderAdd }) }
                orderAdd != null -> { addAll(oldOrder.filter { it != orderAdd }); add(orderAdd) }
                orderRemove != null -> addAll(oldOrder.filter { it != orderRemove })
                else -> addAll(oldOrder)
            }
        }
        val oldModelRules = (cfg["modelConfigRules"]?.jsonObject?.get("providerModelRules") as? JsonArray)
            ?.filterIsInstance<JsonObject>() ?: emptyList()
        val newModelRules = if (models == null || targetProviderId == null) {
            oldModelRules
        } else {
            val oldByModel = oldModelRules
                .filter { it.str("providerId") == targetProviderId }
                .associateBy { it.str("modelId") }
            oldModelRules.filterNot { it.str("providerId") == targetProviderId } +
                models.map { m -> mergeUnmanaged(m, oldByModel[m.str("modelId")]) }
        }
        return buildJsonObject {
            root.forEach { (k, v) -> if (k != "config") put(k, v) }
            put("config", buildJsonObject {
                cfg.forEach { (k, v) ->
                    when (k) {
                        "providerOrder" -> put("providerOrder", JsonArray(newOrderList.map { JsonPrimitive(it) }))
                        "providerConfigRules" -> put(k, buildJsonObject {
                            v.jsonObject.forEach { (pk, pv) ->
                                if (pk == "providerRules" && newRules != null) put("providerRules", newRules) else put(pk, pv)
                            }
                        })
                        "modelConfigRules" -> put(k, buildJsonObject {
                            v.jsonObject.forEach { (pk, pv) ->
                                if (pk == "providerModelRules") {
                                    put("providerModelRules", JsonArray(newModelRules))
                                } else put(pk, pv)
                            }
                        })
                        else -> put(k, v)
                    }
                }
                // 原文件缺 providerOrder（老版本迁移态）时补齐
                if (!cfg.containsKey("providerOrder")) put("providerOrder", JsonArray(newOrderList.map { JsonPrimitive(it) }))
            })
        }
    }

    /** 读-改-写（调用方已持进程内锁；再叠 .lock 跨进程文件锁对齐官方写入姿势） */
    private fun updateLocked(path: Path, mutator: (JsonObject) -> JsonObject): String? {
        if (!Files.isRegularFile(path)) return "provider_config.json 不存在: $path"
        // 官方 withFileLock 同款：advisory 独占文件锁串行多进程写方（Desktop Host /
        // 插件）；OS 级锁进程崩溃自动释放无残留。写入都是毫秒级，阻塞等待即可。
        java.nio.channels.FileChannel.open(
            path.resolveSibling(path.fileName.toString() + ".lock"),
            java.nio.file.StandardOpenOption.CREATE, java.nio.file.StandardOpenOption.WRITE,
        ).use { ch ->
            ch.lock()
            return updateUnderLocks(path, mutator)
        }
    }

    /** 进程内锁 + 跨进程锁都已持有的读-改-写本体 */
    private fun updateUnderLocks(path: Path, mutator: (JsonObject) -> JsonObject): String? {
        val root = try {
            Json.parseToJsonElement(path.toFile().readText(Charsets.UTF_8)).jsonObject
        } catch (e: Exception) {
            return "解析 provider_config.json 失败: ${e.message}"
        }
        val newRoot = try {
            mutator(root)
        } catch (e: IllegalStateException) {
            return e.message ?: "操作失败"
        }
        if (newRoot === root) return null
        return try {
            val bak1 = rotateBackups(path)
            Files.copy(path, bak1, StandardCopyOption.REPLACE_EXISTING)
            val tmp = path.resolveSibling(path.fileName.toString() + ".tmp")
            tmp.toFile().writeText(json.encodeToString(JsonObject.serializer(), newRoot), Charsets.UTF_8)
            try {
                // ATOMIC_MOVE：同目录 rename 单步生效，观察方（CLI 1s 轮询 sha256）
                // 不会读到半截文件；不支持原子替换的文件系统回退普通 move
                try {
                    Files.move(tmp, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                    Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING)
                }
            } catch (e: Exception) {
                Files.copy(bak1, path, StandardCopyOption.REPLACE_EXISTING)
                throw e
            }
            null
        } catch (e: Exception) {
            "写回失败: ${e.message}"
        }
    }

    /**
     * 滚动备份链（v1 [ProviderConfigWriter.rotateBackups] 同款滚动策略）。
     * 不含 v1 的旧单代 `.bak`→`.bak.1` 迁移分支：provider_config.json 是 v2 新文件，
     * 从未有单代备份遗产，该分支在此恒空转——2026-09-17 review 澄清，非遗漏。
     */
    private fun rotateBackups(path: Path): Path {
        val name = path.fileName.toString()
        val bak1 = path.resolveSibling("$name.bak.1")
        return runCatching {
            Files.deleteIfExists(path.resolveSibling("$name.bak.$BAK_GENERATIONS"))
            for (i in BAK_GENERATIONS - 1 downTo 1) {
                val from = path.resolveSibling("$name.bak.$i")
                if (Files.isRegularFile(from)) {
                    Files.move(from, path.resolveSibling("$name.bak.${i + 1}"), StandardCopyOption.REPLACE_EXISTING)
                }
            }
            bak1
        }.getOrDefault(bak1)
    }

    /** 取字符串字段（JsonNull / "null" 按缺失，同 v1 口径）*/
    private fun JsonObject.str(key: String): String? {
        val v = this[key] ?: return null
        if (v is kotlinx.serialization.json.JsonNull) return null
        return (v as? JsonPrimitive)?.content?.takeIf { it != "null" }
    }
}
