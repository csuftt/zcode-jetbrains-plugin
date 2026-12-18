package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.nio.file.Files
import java.nio.file.Path
import java.util.Base64
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * 账号渠道供给桥——裸 app-server 激活 zhipu-account（登录型）渠道的官方正道。
 *
 * 总根因（2026-09-21 开源仓库源码勘查，docs/internal/design-research/zcode开源仓库源码分析）：
 * 不带 Desktop Host 的 app-server Account Source 走 fail-closed（packages/provider/src/
 * sources.ts createFailClosedAccountProviderConfigSnapshot），所有 zhipu-account 渠道
 * entitled=false 退出 Registry——此前插件一系列 provider 玄学（渠道缺失/模型列表缺账号
 * 渠道/连接失败）的总根源。官方正道两条，本桥各实现一半：
 *
 * 1. 推送 `provider/updateAccountConfig`（Account Overlay 内存资格位，协议层只此一途；
 *    Desktop Host 同构做法 zcodeAgentService.syncAccountProviderConfigToClient）；
 * 2. 应答反向请求 `interaction/requestProviderRuntimeHeaders`（模型请求 attempt 前按
 *    accountAccess.mode 供给 apiKey；adapters/src/model/runner.ts——仅 zhipu-account
 *    Model 挂此端口，普通 apiKey 渠道不进）。
 *
 * 关键约束（全部源码实证，违一则静默失效）：
 * - basedOnZCodeBuiltinRevision 必须与 CLI 实际 active Built-in 文件逐字符一致
 *   （`zcode-builtin:<json.revision>:<sha256(absolutePath)>`，zcode-builtin-provider-
 *   config-source.ts L41/L208-218）；不匹配时 Registry 冻结上一份快照不发布（registry-
 *   service.ts L205-211），冷启动则 Registry 完全为空——所以 spawn 时显式传
 *   ZCODE_BUILTIN_PROVIDER_CONFIG_FILE env 对固定路径（显式对直接采用不做物化，
 *   provider-runtime-env.ts L61-66），两侧从同一路径计算。
 * - providers 值 strict 校验只允许 `{access:{type:"zhipu-account",entitled}, builtinModelIds?}`
 *   （config/schema.ts L26-30），带 api/group 等字段 parse 直接失败。
 * - entitled=true 的渠道 states 必须带 boolean current（process-provider-registry-
 *   runtime.ts L207-217 硬校验）；current 缺失仅显式 false 才阻塞资格（resolver.ts
 *   L253 accountCurrent !== false）。
 * - headersApplied:true 必须携带 requestAuth（runner-runtime-headers 校验非空）；
 *   官方所有 zhipu-account 场景都只回 apiKey（Authorization 由 CLI 自动派生），
 *   headers 仅 off-peak/组织头等特殊场景需要。
 * - 【2026-10-23 材料链对齐官方 PAT 换发】实机定案：本地静态 api-key 键是 v1 遗留
 *   （现行客户端不再写入/读取），open.bigmodel.cn/api/anthropic 端点校验的是
 *   bigmodel.cn 管理面换发的短期项目令牌 PAT（三段式）——静态键直调必得
 *   [1004] Authentication Token 验证失败。材料链改为：individual 静态键（老客户端
 *   遗留，直连可用）优先、缺失走 PAT；team 只走 PAT（静态键 1004，org/project 取
 *   setting.json 连接选择）；换发实现在 [ProjectAccessTokenClient]。渠道激活跟
 *   selection 语义（连接选择是官方认的"当前连接事实"），不跟遗留键名。
 * - 【2026-11-13 zai_cn 登录态兼容】桌面端 3.18.2 起新增 Z.ai CN 登录（active_provider=
 *   zai_cn，凭证键 oauth:zai_cn:*，oauth:bigmodel:* 不再落盘），BigModel 关联材料挪到
 *   `oauth:linked_bigmodel`（{userId,customerId,accessToken}，accessToken 为 BigModel
 *   签发 JWT）。官方 materialFromSnapshot（app.asar 逆向）：bigmodel 家族在 zai_cn
 *   登录态以 linked_bigmodel 为准——accountIdentity=customerId、accessToken 取其
 *   accessToken；zai 家族不认 zai_cn（直登 zai 才算，本桥同款不回退）。本桥对
 *   bigmodel 家族补同款回退：直登键（oauth:bigmodel:*）存在时优先、行为与旧版
 *   逐字节一致，缺失才回退 linked_bigmodel——老登录态零影响。
 */
object AccountProviderBridge {

    private val json = Json { ignoreUnknownKeys = true }

    // ============ 官方账号渠道 id（shared/model-provider-types.ts + zcode-builtin.json）============

    private val FAMILY_BY_PROVIDER = mapOf(
        "account:zai-individual-coding-plan" to "zai",
        "account:zai-team-coding-plan" to "zai",
        "account:zai-start-plan" to "zai",
        "account:zai-offpeak-idle-plan" to "zai",
        "account:zai-highspeed-card" to "zai",
        "account:bigmodel-individual-coding-plan" to "bigmodel",
        "account:bigmodel-team-coding-plan" to "bigmodel",
        "account:bigmodel-start-plan" to "bigmodel",
        "account:bigmodel-offpeak-idle-plan" to "bigmodel",
        "account:bigmodel-highspeed-card" to "bigmodel",
    )

    /** BigModel 关联材料键（3.18.2 zai_cn 登录态：oauth:bigmodel:* 不落盘，材料挪到这里） */
    const val KEY_LINKED_BIGMODEL = "oauth:linked_bigmodel"

    /** 凭证文件：config.json 同目录口径（跟随 dataBaseDir 迁移，与 [Credentials.familyOAuthToken] 一致） */
    fun credentialsPath(configPath: Path = Credentials.defaultConfigPath()): Path =
        configPath.resolveSibling("credentials.json")

    // ============ 展示名与 mode 派生（H5 picker 对齐，2026-09-23）============

    /**
     * 账号渠道展示名=品牌短名（官方 picker 形态「BigModel 个人」：短名由这里派生，
     * 套餐徽标按 mode 另行渲染）。zcode-builtin.json 的 providerName 是全名
     * （「BigModel Individual Coding Plan」），官方客户端 own 表同场景给的是
     * providerName:'BigModel' 短名——下拉/设置卡/远程 H5 投影统一走本函数。
     * 非账号渠道原样返回 fallback。
     */
    fun brandOf(providerId: String, fallback: String): String = when {
        providerId.startsWith("account:bigmodel") -> "BigModel"
        providerId.startsWith("account:zai") -> "Z.ai"
        else -> fallback
    }

    /**
     * 从 providerId 派生官方 access.mode（model-selection view 的 config.access 必带——
     * H5 rSt 按它派生渠道徽标（Individual/Team/Free），缺失时 zod safeParse 失败
     * 掉 providerName 兜底=长全名无徽标）。mode 枚举=ZUe：start-plan / individual-
     * coding-plan / team-coding-plan / off-peak；id 形如 account:<family>-<mode 全文>
     * （off-peak 变体 account:<family>-offpeak-idle-plan）。
     */
    fun accessModeOf(providerId: String): String? {
        if (!providerId.startsWith("account:")) return null
        return when {
            providerId.endsWith("-individual-coding-plan") -> "individual-coding-plan"
            providerId.endsWith("-team-coding-plan") -> "team-coding-plan"
            providerId.endsWith("-start-plan") -> "start-plan"
            providerId.contains("offpeak") -> "off-peak"
            else -> null
        }
    }

    // ============ 账号渠道 personal 覆盖合并（provider_config.json account:* 规则）============

    /**
     * 账号渠道的最终模型序（官方客户端 overlay 语义，2026-09-24 渠道重复修复）：
     * 用户在客户端给账号渠道「添加模型/排序」时，客户端在 provider_config.json 写
     * **同 id** 的 account:* 规则——modelOrder 是成员的排序请求，personalModelIds
     * 是用户新增模型。该规则是账号渠道的 personal 覆盖而非独立渠道，合并规则 = 官方
     * resolveOwnedOrder 三段语义（packages/provider/src/owned-order.ts，装机 3.19.1
     * zcode.cjs 压缩名 E_e 逐句同构）：
     * - builtin = 目录 builtinModelIds 去重保序；personal = personalModelIds 去重保序，
     *   剔除与 builtin 同 id 者（Built-in wins）；
     * - ordered = modelOrder 去重保序，只保留仍是成员的条目（目录已下架/已删除的
     *   stale id 丢弃——registry 同样不发布，展示出来即选中即失败）；
     * - 结果 = 未进 modelOrder 的内置成员（保持目录序）+ ordered + 未进 modelOrder
     *   的个人成员。
     *
     * 未排序内置成员必须排在用户顺序**之前**而非补尾（2026-11-23 缺陷IB）：目录新增
     * 模型（GLM-5.4 置于 builtinModelIds 首位）时客户端早先写入的 modelOrder 尚未
     * 收录它，补尾会把官方排在最前的新模型甩到列表末尾。[personalRuleConfig] null
     * （渠道无覆盖规则）或无 modelOrder 退化为 builtin + personal 追加。
     */
    fun overlayModelIds(personalRuleConfig: JsonObject?, builtinModelIds: List<String>): List<String> {
        fun idsOf(key: String): List<String> =
            personalRuleConfig?.get(key)?.jsonArray
                ?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull?.takeIf { s -> s.isNotBlank() } }
                ?.distinct()
                ?: emptyList()
        val builtin = builtinModelIds.distinct()
        val personal = idsOf("personalModelIds").filter { it !in builtin }
        val members = (builtin + personal).toSet()
        val ordered = idsOf("modelOrder").filter { it in members }
        return builtin.filter { it !in ordered } + ordered + personal.filter { it !in ordered }
    }

    /**
     * personal 覆盖规则是否隐藏了该渠道（config.visibility="hidden"，内置渠道启停的
     * 官方机制）。官方 resolver：账号渠道已撤销 enabled 总开关（resolver 强制
     * enabled=true、写入边界拒绝 enabled:false），隐藏/不可选唯一受支持途径是
     * personal overlay 的 visibility——`selectable = executable && visibility !== "hidden"`，
     * 模型选择视图与设置视图也都过滤 hidden。
     */
    fun isHiddenOverlay(personalRuleConfig: JsonObject?): Boolean =
        personalRuleConfig?.get("visibility")?.jsonPrimitive?.contentOrNull == "hidden"

    /** account:* 规则前缀（客户端托管的账号渠道 personal 覆盖；插件只读不写） */
    const val ACCOUNT_RULE_PREFIX = "account:"

    // ============ 凭证表 ============

    /**
     * 读 credentials.json 全表并逐值解密。单值解密失败跳过该值（按缺失处理）——
     * 一条坏值不该连坐整个账号渠道面。
     *
     * 整体解析失败（2026-10-23 实机：官方客户端会话中后台刷新 oauth token 并重写
     * 本文件，插件恰好读到写一半的瞬间 → 半截 JSON → 全表缺失 → 账号渠道供给
     * 全断、几秒后自愈）时短暂重试——并发写窗口毫秒级，3 次足够跨过。
     */
    fun readCredentialEntries(credPath: Path = credentialsPath()): Map<String, String> {
        if (!credPath.isRegularFile()) return emptyMap()
        var lastError: Exception? = null
        repeat(3) { attempt ->
            try {
                val root = json.parseToJsonElement(credPath.readText()).jsonObject
                return buildMap {
                    root.forEach { (k, v) ->
                        val raw = (v as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return@forEach
                        this[k] = try {
                            // credPath 透传：v2:os 密钥环条目的 user hash 由凭证文件路径派生
                            CredentialCipher.decrypt(raw, credPath)
                        } catch (_: CredentialCipher.CredentialDecryptException) {
                            return@forEach
                        }
                    }
                }
            } catch (e: Exception) {
                lastError = e
                if (attempt < 2) Thread.sleep(150)
            }
        }
        println("[AccountProviderBridge] credentials.json read failed after retry (concurrent write?): ${lastError?.javaClass?.simpleName}")
        return emptyMap()
    }

    /**
     * 账号身份：oauth:{family}:user_info JSON 的 id 字段（官方 loadAccountIdentity 同源）。
     * bigmodel 家族在 zai_cn 登录态（无 oauth:bigmodel:user_info）回退 linked_bigmodel 的
     * customerId（官方 materialFromSnapshot：accountIdentity = linkedBigModel.customerId
     * ?? profile.id 同款；customerId 缺失再退 userId）；zai 家族不回退（zai_cn ≠ zai）。
     */
    fun identityOf(entries: Map<String, String>, family: String): String? = try {
        entries["oauth:$family:user_info"]?.let {
            json.parseToJsonElement(it).jsonObject["id"]?.jsonPrimitive?.content?.takeIf { id -> id.isNotBlank() }
        } ?: linkedBigModelIdentity(entries, family)
    } catch (_: Exception) {
        null
    }

    /** linked_bigmodel 身份回退：仅 bigmodel 家族；customerId 优先、userId 兜底 */
    private fun linkedBigModelIdentity(entries: Map<String, String>, family: String): String? {
        if (family != "bigmodel") return null
        val m = linkedBigModelMaterial(entries) ?: return null
        return m.customerId?.takeIf { it.isNotBlank() } ?: m.userId?.takeIf { it.isNotBlank() }
    }

    /** linked_bigmodel 关联材料（3.18.2 zai_cn 登录态；解析失败/accessToken 缺失按无材料） */
    private fun linkedBigModelMaterial(entries: Map<String, String>): LinkedBigModelMaterial? = try {
        entries[KEY_LINKED_BIGMODEL]?.takeIf { it.isNotBlank() }?.let {
            val root = json.parseToJsonElement(it).jsonObject
            LinkedBigModelMaterial(
                userId = root["userId"]?.jsonPrimitive?.contentOrNull,
                customerId = root["customerId"]?.jsonPrimitive?.contentOrNull,
                accessToken = root["accessToken"]?.jsonPrimitive?.contentOrNull ?: return null,
            )
        }
    } catch (_: Exception) {
        null
    }

    private data class LinkedBigModelMaterial(val userId: String?, val customerId: String?, val accessToken: String)

    // ============ 反向请求应答：requestAuth 供给 ============

    /** 运行时鉴权供给结果：Supplied 带材料；Unavailable 带结构化原因（文案渲染上移 UI 层） */
    sealed interface AuthResult {
        data class Supplied(val apiKey: String) : AuthResult
        data class Unavailable(val cause: UnavailableCause) : AuthResult
    }

    /**
     * 供给失败结构化原因。本模块（protocol-client）是纯 Kotlin、不可依赖 UI 资源束，
     * 中文/多语言文案由宿主按类型映射（ZCodeProtocolClient.authUnavailableMessage 注入，
     * ZCodeBundle 渲染）；[diagnosticText] 是未注入时的英文诊断兜底（兼日志口径）。
     */
    sealed interface UnavailableCause {
        data class UnknownProvider(val providerId: String) : UnavailableCause
        data object NoJwt : UnavailableCause
        data class NoIdentity(val family: String) : UnavailableCause
        data class UnsupportedMode(val mode: String?) : UnavailableCause
        data class NoAccessToken(val family: String) : UnavailableCause
        data class CredentialReadError(val type: String, val message: String?) : UnavailableCause
        data class PatFailed(val failure: ProjectAccessTokenClient.Failure) : UnavailableCause
    }

    /** 英文诊断单行（无宿主注入时的 errorMessage 兜底；日志同口径） */
    fun diagnosticText(cause: UnavailableCause): String = when (cause) {
        is UnavailableCause.UnknownProvider -> "unknown account provider ${cause.providerId} (not in builtin catalog)"
        UnavailableCause.NoJwt -> "credentials.json missing zcodejwttoken (not logged in)"
        is UnavailableCause.NoIdentity -> "credentials.json missing oauth:${cause.family}:user_info (please sign in via ZCode)"
        is UnavailableCause.UnsupportedMode -> "unsupported account mode mode=${cause.mode}"
        is UnavailableCause.NoAccessToken -> "credentials.json missing oauth:${cause.family}:access_token (please sign in again via ZCode)"
        is UnavailableCause.CredentialReadError -> "credential read error (${cause.type}: ${cause.message ?: "unknown"})"
        is UnavailableCause.PatFailed -> "PAT resolve failed (${cause.failure.kind}: ${cause.failure.detail})"
    }

    /**
     * 按模型请求的 accountAccess 供给运行时鉴权材料，并保留失败原因（诊断口径）：
     * 反向请求应答用它拼 errorMessage；[requestAuthApiKey] 是只取材料的薄包装。
     *
     * 材料链（2026-10-23 源码勘查定案）：
     * - start-plan：credentials 的 zcodejwttoken（端点为 captcha 网关，实际不可激活）；
     * - individual：本地静态键（老客户端落盘，直连可用）优先，缺失走 PAT 换发
     *   （新客户端不再落静态键，官方正道=oauth access_token 换发短期项目令牌）；
     * - team：静态键实机 1004【不可作材料】，只走 PAT（org/project 取 selection 的
     *   team 连接值，官方 schema team 连接必带）。
     *
     * @param providerId params.providerId，形如 "account:zai-individual-coding-plan"
     * @param mode params.accountAccess.mode（start-plan / individual-coding-plan / team-coding-plan）
     * @param selection setting.json 连接选择（默认读真实文件；测试显式传）
     * @param http HTTP 可注入（测试 fake；默认生产 java.net.http）
     */
    fun requestAuth(
        providerId: String,
        mode: String?,
        entries: Map<String, String> = readCredentialEntries(),
        selection: ProjectAccessTokenClient.Selection? = connectionSelection(),
        clientVersion: String = "0.0.0",
        http: ProjectAccessTokenClient.Http? = null,
    ): AuthResult {
        val family = FAMILY_BY_PROVIDER[providerId]
            ?: return AuthResult.Unavailable(UnavailableCause.UnknownProvider(providerId))
        return when (mode) {
            "start-plan" -> entries["zcodejwttoken"]?.takeIf { it.isNotBlank() }
                ?.let { AuthResult.Supplied(it) }
                ?: AuthResult.Unavailable(UnavailableCause.NoJwt)
            "individual-coding-plan" -> {
                val identity = identityOf(entries, family)
                    ?: return AuthResult.Unavailable(UnavailableCause.NoIdentity(family))
                entries[individualPlanKey(providerId, identity)]?.takeIf { it.isNotBlank() }
                    ?.let { AuthResult.Supplied(it) }
                    ?: patKey(family, mode, entries, selection, clientVersion, http)
            }
            "team-coding-plan" -> {
                if (identityOf(entries, family) == null) {
                    return AuthResult.Unavailable(UnavailableCause.NoIdentity(family))
                }
                patKey(family, mode, entries, selection, clientVersion, http)
            }
            else -> AuthResult.Unavailable(UnavailableCause.UnsupportedMode(mode))
        }
    }

    /** 材料选择薄包装：返回 null = 无法供给（额度链等只关心有无材料的调用方） */
    fun requestAuthApiKey(
        providerId: String,
        mode: String?,
        entries: Map<String, String> = readCredentialEntries(),
        selection: ProjectAccessTokenClient.Selection? = connectionSelection(),
        clientVersion: String = "0.0.0",
        http: ProjectAccessTokenClient.Http? = null,
    ): String? = (requestAuth(providerId, mode, entries, selection, clientVersion, http) as? AuthResult.Supplied)?.apiKey

    /** PAT 材料解析：oauth access_token（防御性拒绝误存的 zcode JWT，官方同款守卫）→ 换发 */
    private fun patKey(
        family: String,
        mode: String,
        entries: Map<String, String>,
        selection: ProjectAccessTokenClient.Selection?,
        clientVersion: String,
        http: ProjectAccessTokenClient.Http?,
    ): AuthResult {
        val accessToken = patAccessToken(entries, family)
        if (accessToken == null) {
            println("[AccountProviderBridge] PAT skipped: oauth:$family:access_token missing or equals zcodejwttoken (entries=${entries.size})")
            return AuthResult.Unavailable(UnavailableCause.NoAccessToken(family))
        }
        return when (val r = ProjectAccessTokenClient.resolve(family, mode, accessToken, selection, clientVersion, http)) {
            is ProjectAccessTokenClient.ResolveResult.Ok -> AuthResult.Supplied(r.token)
            is ProjectAccessTokenClient.ResolveResult.Failed -> AuthResult.Unavailable(UnavailableCause.PatFailed(r.failure))
        }
    }

    /** coding-plan 套餐凭证 key，individual/team 键模板同构（官方 accountProviderCredentialKey.ts L20-36；identity 走 JS encodeURIComponent 同款转义） */
    fun individualPlanKey(providerId: String, identity: String): String =
        "account-provider:coding-plan:$providerId:account:${jsEncodeURIComponent(identity)}:api-key"

    /** setting.json 连接选择（官方连接事实的权威源：kind + team 档 org/project） */
    fun connectionSelection(home: String = System.getProperty("user.home") ?: "."): ProjectAccessTokenClient.Selection? {
        val setting = Path.of(home, ".zcode", "v2", "setting.json")
        return try {
            if (!setting.isRegularFile()) return null
            val root = json.parseToJsonElement(setting.readText()).jsonObject
            val selections = root["providerFamilyConnectionSelections"]?.jsonObject ?: return null
            val domain = root["providerFamilyDomain"]?.jsonPrimitive?.contentOrNull
                ?: selections.keys.firstOrNull()
                ?: return null
            val node = selections[domain]?.jsonObject ?: return null
            val kind = node["kind"]?.jsonPrimitive?.contentOrNull ?: return null
            ProjectAccessTokenClient.Selection(
                domain = domain,
                kind = kind,
                organizationId = node["organizationId"]?.jsonPrimitive?.contentOrNull,
                projectId = node["projectId"]?.jsonPrimitive?.contentOrNull,
            )
        } catch (_: Exception) {
            null
        }
    }

    // ============ 额度凭证：setting.json 选中账号渠道 ============

    /** 账号渠道 kind 全集（FAMILY_BY_PROVIDER 条目 `account:<family>-<kind>` 后缀同源） */
    private val ACCOUNT_KINDS = setOf("individual-coding-plan", "team-coding-plan", "start-plan")

    /** 选中账号渠道的额度凭证候选（baseDomain 推导交调用方 quotaCredentialsOf） */
    class SelectedAccountCredential(
        val providerId: String,
        val providerName: String,
        val baseUrl: String,
        val apiKey: String,
    )

    /**
     * setting.json 选中账号渠道的额度凭证（2026-09-22 v2 额度链补口）：
     * `providerFamilyConnectionSelections[providerFamilyDomain].kind` 指向账号渠道时，
     * 取该渠道目录条目的 baseUrl + [requestAuthApiKey] 解密 key（与
     * requestProviderRuntimeHeaders 供给同源——账号渠道计费态不在 provider_config.json，
     * 明文链扫不到；材料链含 PAT 换发，2026-10-23）。team selection 缺 org/project /
     * captcha 网关（start-plan）/ 选择非账号渠道 / 任一材料缺失 → null，
     * 调用方落回 provider_config.json 明文链。
     */
    fun selectedAccountCredential(
        zcodePath: Path?,
        home: String = System.getProperty("user.home") ?: ".",
        entries: Map<String, String> = readCredentialEntries(),
        selection: ProjectAccessTokenClient.Selection? = connectionSelection(home),
        http: ProjectAccessTokenClient.Http? = null,
    ): SelectedAccountCredential? {
        val kind = selection?.kind?.takeIf { it in ACCOUNT_KINDS } ?: return null
        val pid = "account:${selection.domain}-$kind"
        // FAMILY_BY_PROVIDER 复核：kind 形状漂移时不误挂未知渠道
        if (pid !in FAMILY_BY_PROVIDER) return null
        val entry = BuiltinModelCatalog.accountProviderEntries(zcodePath, home)
            .find { it.providerId == pid } ?: return null
        if (RuntimeModels.isCaptchaGatedBaseUrl(entry.baseUrl)) return null
        val key = requestAuthApiKey(pid, kind, entries, selection, http = http) ?: return null
        return SelectedAccountCredential(pid, entry.providerName, entry.baseUrl, key)
    }

    /** JS encodeURIComponent 语义（Java URLEncoder 的空格→+ 与 !'()* 差异在此对齐） */
    private fun jsEncodeURIComponent(s: String): String = buildString {
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt().toChar()
            if (c.isLetterOrDigit() || c in "-_.~!*'()") append(c)
            else append('%').append(String.format("%02X", b))
        }
    }

    // ============ 推送构造：Account Overlay ============

    /** 推送参数（provider/updateAccountConfig params），sessionReady 后由 client 发送 */
    data class AccountOverlay(
        val revision: String,
        val basedOnZCodeBuiltinRevision: String,
        val providers: JsonObject,
        val states: JsonObject,
    )

    /**
     * 构造 Account Overlay；无可激活渠道 / Built-in 文件不可读返回 null（不推送）。
     *
     * 激活渠道 = [activatableAccountChannels] 同一判定（目录条目 × 端点门控 × 凭证材料）。
     * states.current 恒 true：插件侧全部视为可用（official CLI 硬校验要求 boolean）。
     */
    fun buildAccountOverlay(
        builtinFile: Path,
        entries: Map<String, String> = readCredentialEntries(),
        selection: ProjectAccessTokenClient.Selection? = connectionSelection(),
    ): AccountOverlay? {
        val basedOn = builtinRevision(builtinFile) ?: return null
        val channels = BuiltinModelCatalog.accountProviderEntriesFromFile(builtinFile)
            .filter { isActivatable(it, entries, selection) }
        if (channels.isEmpty()) return null
        val providers = LinkedHashMap<String, JsonObject>()
        val states = LinkedHashMap<String, JsonObject>()
        for (c in channels) {
            providers[c.providerId] = buildJsonObject {
                put("access", buildJsonObject {
                    put("type", "zhipu-account")
                    put("entitled", true)
                })
            }
            states[c.providerId] = buildJsonObject {
                put("availability", "available")
                put("entitled", true)
                put("current", true)
            }
        }
        // revision 内容寻址（官方 createAccountProviderConfigSnapshot 同构：内容变 → revision 变；
        // CLI 按 receivedRevision 去重，同值 status:"unchanged" 不重复 refresh）
        val revision = "account:zcgui:" + sha256(basedOn + providers.keys.sorted().joinToString(","))
        return AccountOverlay(
            revision = revision,
            basedOnZCodeBuiltinRevision = basedOn,
            providers = JsonObject(providers),
            states = JsonObject(states),
        )
    }

    /**
     * 可激活的账号渠道（推送、模型列表、发送守卫三方共用的唯一判定，2026-09-21 收紧；
     * 2026-10-23 材料链对齐官方 PAT 换发）：
     * 1. 目录条目存在（模型权威 = builtinModelIds，官方 registry 同源）；
     * 2. mode 排除 off-peak（服务端票据）；
     * 3. 端点非 captcha 门控（start-plan 系 zcode.z.ai 的 zcode-plan 网关，滑块人机验证
     *    插件无法代答——真机教训：JWT 存在只说明登录过，不等于有套餐，激活了也只是
     *    每回合必失败）；
     * 4. 材料（按 mode 分派，与 [requestAuthApiKey] 同源）：
     *    - start-plan：zcodejwttoken + identity；
     *    - individual：本地静态键（老客户端，直连可用）【或】selection=individual 连接 +
     *      oauth access_token（新客户端不落静态键，走 PAT 换发）；
     *    - team：selection=team 连接（官方 schema 必带 org/project）+ oauth access_token
     *      ——静态 team 键实机 1004【不可作材料】（2026-10-23 定案）；
     *    - bigmodel 家族的 identity/access_token 在 zai_cn 登录态（oauth:bigmodel:* 缺失）
     *      回退 linked_bigmodel 关联材料（2026-11-13，官方 materialFromSnapshot 同款；
     *      zai 家族不回退——zai_cn ≠ zai，直登 zai 才算）。
     */
    fun activatableAccountChannels(
        zcodePath: Path?,
        home: String = System.getProperty("user.home") ?: ".",
        entries: Map<String, String> = readCredentialEntries(),
        selection: ProjectAccessTokenClient.Selection? = connectionSelection(home),
    ): List<BuiltinModelCatalog.AccountProviderEntry> =
        BuiltinModelCatalog.accountProviderEntries(zcodePath, home).filter { isActivatable(it, entries, selection) }

    private fun isActivatable(
        e: BuiltinModelCatalog.AccountProviderEntry,
        entries: Map<String, String>,
        selection: ProjectAccessTokenClient.Selection?,
    ): Boolean {
        if (e.mode == "off-peak") return false
        if (RuntimeModels.isCaptchaGatedBaseUrl(e.baseUrl)) return false
        val family = FAMILY_BY_PROVIDER[e.providerId] ?: return false
        return when (e.mode) {
            "start-plan" -> !entries["zcodejwttoken"].isNullOrBlank() && identityOf(entries, family) != null
            "individual-coding-plan" -> {
                val identity = identityOf(entries, family) ?: return false
                !entries[individualPlanKey(e.providerId, identity)].isNullOrBlank()
                    || (selection?.kind == "individual-coding-plan" && selection.domain == family && hasPatAccessToken(entries, family))
            }
            "team-coding-plan" -> {
                identityOf(entries, family) != null && selection?.kind == "team-coding-plan" && selection.domain == family
                    && !selection.organizationId.isNullOrBlank() && !selection.projectId.isNullOrBlank()
                    && hasPatAccessToken(entries, family)
            }
            else -> false
        }
    }

    /** PAT 链可用前提：PAT 材料 access_token 存在且非误存的 zcode JWT（官方同款守卫） */
    private fun hasPatAccessToken(entries: Map<String, String>, family: String): Boolean =
        patAccessToken(entries, family) != null

    /**
     * PAT 换发材料 access_token：家族直登键（oauth:{family}:access_token）优先——老
     * 登录态行为不变；bigmodel 家族直登键缺失（zai_cn 登录态）回退
     * [KEY_LINKED_BIGMODEL] 的 accessToken（官方 materialFromSnapshot 同源，
     * 2026-11-13 实机 getCustomerInfo 200 验证材料可用）。守卫同款：拒绝与
     * zcodejwttoken 同值（误存 JWT 不是可换发材料）。
     */
    private fun patAccessToken(entries: Map<String, String>, family: String): String? {
        entries["oauth:$family:access_token"]
            ?.takeIf { it.isNotBlank() && it != entries["zcodejwttoken"] }
            ?.let { return it }
        if (family != "bigmodel") return null
        return linkedBigModelMaterial(entries)?.accessToken
            ?.takeIf { it.isNotBlank() && it != entries["zcodejwttoken"] }
    }

    /**
     * Built-in revision 计算：`zcode-builtin:<json 顶层 revision>:<sha256(绝对路径)>`。
     * 路径字符串必须与传给 CLI 的 env 逐字符一致（CLI 端 sha256(resolve(path))）——
     * 调用方应直接传写进 env 的同一个 Path。
     */
    fun builtinRevision(builtinFile: Path): String? {
        return try {
            if (!builtinFile.isRegularFile()) return null
            val root = json.parseToJsonElement(builtinFile.readText()).jsonObject
            val rev = (root["revision"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return null
            val absPath = builtinFile.toAbsolutePath().normalize().toString()
            "zcode-builtin:$rev:${sha256(absPath)}"
        } catch (_: Exception) {
            null
        }
    }

    /**
     * sha256 **hex 小写**——官方 sourceKey = createHash("sha256").update(path).digest("hex")
     * （zcode-builtin-provider-config-source.ts L41）。初版误用 Base64 导致 basedOn
     * 逐字符不匹配 → Registry 冻结不发布、推送整体失效（2026-09-21 对拍抓出）。
     */
    private fun sha256(s: String): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    // ============ spawn env 对 ============

    /** CLI provider 文件 env 对键名（provider-node/runtime-paths.ts） */
    const val ENV_BUILTIN = "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE"
    const val ENV_PERSONAL = "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE"

    /**
     * spawn 注入的 provider 文件 env 对（必须成对，缺失一侧 CLI 直接抛错）。
     * 显式对直接采用、不做 SEA 物化缓存（provider-runtime-env.ts L61-66）——路径受控
     * 后 revision 两侧可精确对齐，顺带绕开多进程共享缓存撕裂（0.3.x 实踩 -32603）。
     *
     * Built-in 候选序沿用 [BuiltinModelCatalog] 目录定位的读序：v2/runtime CDN 缓存
     * （用户目录可写，CDN 60s 刷新可落盘）→ 安装目录自带（只读，刷新失败仅 stderr
     * 提示不影响功能）→ AppData 兜底。personal 走 [Credentials.personalProviderConfigPath]
     * （跟随 dataBaseDir）。
     */
    fun buildProviderFileEnv(zcodePath: Path?): Map<String, String> {
        val builtin = BuiltinModelCatalog.locateBuiltinFile(zcodePath)
            ?: return emptyMap()
        return mapOf(
            ENV_BUILTIN to builtin.toAbsolutePath().normalize().toString(),
            ENV_PERSONAL to Credentials.personalProviderConfigPath().toAbsolutePath().normalize().toString(),
        )
    }
}
