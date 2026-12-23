package com.zcode.ideaplugin.ui

import com.zcode.ideaplugin.protocol.OfficialMcpAuth
import com.zcode.ideaplugin.protocol.model.McpServerSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.nio.file.Files

/**
 * MCP 服务器磁盘配置读取器（设置页「MCP 列表」与会话注入面数据源）
 *
 * 三来源合并（先到先得，全局优先）：
 *   user    ~/.zcode/cli/config.json 的 mcp.servers 节点（标准配置位置，已实验验证）
 *   project 项目配置：对齐 CLI getProjectConfigDirectories（自 base 向上遇到 .git 即停，
 *           未遇到只看 base）；目录内 .zcode/config.json 高于 zcode.json，更深目录高于祖先
 *   plugin  ~/.zcode/cli/plugins 下各插件根的 .mcp.json（标准 MCP 格式 mcpServers）
 *
 * 旧版回退（对齐 CLI fallbackPaths）：主文件 mcp.servers 为空/缺失时，用户级读
 * ~/.agents/mcp.json、项目 base 级读 base/.agents/mcp.json 的顶层 mcpServers。
 *
 * 连接状态/toolCount 不在配置里 —— 由 handleListMcpServers 调 RPC mcp/list 按名合并。
 */
object McpConfigReader {

    data class McpServerInfo(
        val name: String,
        /** user=全局 | project=项目 | plugin=插件贡献 | host=CLI 内置插件宿主 MCP | runtime=会话运行时注入 */
        val scope: String,
        /** stdio | http | sse（按配置推断：有 url→type，否则 stdio）*/
        val transport: String,
        val command: String?,
        val args: List<String>,
        val url: String?,
        /** env 变量名（值不透出前端，仅展示键）*/
        val envKeys: List<String>,
        /** 原样 env（占位符未替换，转协议参数用）*/
        val envValues: Map<String, String>,
        /** http headers 原样（占位符未替换，转协议参数用）*/
        val headerValues: Map<String, String>,
        /** config enabled 字段（false 时 RPC 状态为 disabled；缺省 true）*/
        val enabled: Boolean,
        /** 来源配置文件绝对路径（「打开配置文件」跳转用）*/
        val configPath: String,
        val pluginName: String?,
        /** 展示名：runtime 命名空间 plugin:<插件>:<服务> 解出的服务名；其它条目为空=用 name */
        val displayName: String? = null,
        /** 插件安装根目录（plugin.json/.mcp.json 里的 \${ZCODE_PLUGIN_ROOT} 展开用；非插件条目 null）*/
        val pluginRoot: String? = null,
        /** 配置的 cwd（占位符原样，stdio 进程工作目录用）*/
        val cwd: String? = null,
        /** 磁盘原始条目 JSON（编辑弹窗无损回填用；host/runtime 无磁盘定义恒 null）*/
        val raw: JsonObject? = null,
        /** mcp/list 的 workspaceTrust 节点原样（untrusted 条目的信任评审数据：
         *  declarationDigest/sourcePaths/display/trusted/configuredEnabled/transport）*/
        val trustReview: JsonObject? = null,
        // ---- 以下由 RPC mcp/list 状态合并填充（拿不到为 null）----
        /** connecting|connected|disabled|disconnected|failed|untrusted */
        val status: String?,
        val toolCount: Int?,
        val statusError: String?,
        val updatedAt: String?,
    )

    private const val PLUGIN_WALK_DEPTH = 8

    /** 读取三来源全部服务器配置（同名先到先得：user > project > plugin） */
    fun scan(projectBasePath: String?): List<McpServerInfo> {
        val home = System.getProperty("user.home") ?: return emptyList()
        val result = LinkedHashMap<String, McpServerInfo>()

        // 1. 全局（CLI 语义：user 覆盖 project）
        val globalConfig = File(home, ".zcode/cli/config.json")
        parseMcpConfig(
            globalConfig, scope = "user", pluginName = null,
            fallback = File(home, ".agents/mcp.json"), out = result,
        )

        // 2. 项目级（配置目录发现对齐 CLI；读取顺序=优先级从高到低）
        if (!projectBasePath.isNullOrBlank()) {
            val base = File(projectBasePath)
            projectConfigDirectories(base).forEachIndexed { index, dir ->
                // CLI 的 fallbackPaths 只挂在 base/.zcode/config.json 这个槽位
                parseMcpConfig(
                    File(dir, ".zcode/config.json"), scope = "project", pluginName = null,
                    fallback = if (index == 0) File(base, ".agents/mcp.json") else null,
                    out = result,
                )
                parseMcpConfig(File(dir, "zcode.json"), scope = "project", pluginName = null, out = result)
            }
        }

        // 3. 插件贡献（.mcp.json 标准格式）
        scanPluginMcpJson(File(home, ".zcode/cli/plugins"), result)

        return result.values.toList()
    }

    /**
     * 配置目录发现（CLI getProjectConfigDirectories 的镜像）：自 base 逐级向上收集，
     * 遇到含 .git（目录或文件）的目录即停；全程无 .git 只返回 base 本身（不扫祖先）。
     * 返回顺序按读取优先级：base（最深）→ 根目录（祖先）。
     */
    private fun projectConfigDirectories(base: File): List<File> {
        val dirs = ArrayList<File>()
        var current: File? = base.absoluteFile
        while (current != null) {
            dirs.add(current)
            val marker = File(current, ".git")
            if (marker.isDirectory || marker.isFile) return dirs
            current = current.parentFile
        }
        return listOf(base.absoluteFile)
    }

    /** 解析 config 形态文件（mcp.servers）；为空/缺失时按 CLI fallbackPaths 读旧版 mcpServers */
    private fun parseMcpConfig(
        file: File,
        scope: String,
        pluginName: String?,
        out: MutableMap<String, McpServerInfo>,
        fallback: File? = null,
    ) {
        val servers = runCatching { readJson(file)?.get("mcp")?.jsonObject?.get("servers")?.jsonObject }
            .getOrNull()
        if (servers != null && servers.isNotEmpty()) {
            mergeServers(servers, scope, pluginName, file.absolutePath, out)
            return
        }
        if (fallback != null) {
            val legacy = runCatching { readJson(fallback)?.get("mcpServers")?.jsonObject }.getOrNull()
            if (legacy != null && legacy.isNotEmpty()) {
                mergeServers(legacy, scope, pluginName, fallback.absolutePath, out)
            }
        }
    }

    private fun mergeServers(
        servers: JsonObject,
        scope: String,
        pluginName: String?,
        configPath: String,
        out: MutableMap<String, McpServerInfo>,
    ) {
        servers.forEach { (name, cfg) ->
            if (name in out) return@forEach
            val info = parseServerEntry(name, cfg, scope, pluginName, configPath) ?: return@forEach
            out[name] = info
        }
    }

    /**
     * 解析插件 .mcp.json（顶层 mcpServers）。
     * 只扫启用插件的安装目录：data/ 与 config.json plugins.enabledPlugins 的启用判据统一收敛到
     * SlashCommandScanner.enabledPluginVersionDirs。已禁用插件官方不加载其 skill/MCP，这里同样不列
     *（marketplaces/ 市场索引清单、cache 中未启用插件都因此自然排除）。
     */
    private fun scanPluginMcpJson(root: File, out: MutableMap<String, McpServerInfo>) {
        for ((pluginName, versionDir) in SlashCommandScanner.enabledPluginVersionDirs(root)) {
            try {
                Files.walk(versionDir.toPath(), PLUGIN_WALK_DEPTH).use { stream ->
                    stream.forEach { path ->
                        if (path.fileName?.toString() != ".mcp.json") return@forEach
                        val file = path.toFile()
                        val json = readJson(file) ?: return@forEach
                        val servers = runCatching { json["mcpServers"]?.jsonObject }.getOrNull() ?: return@forEach
                        servers.forEach { (name, cfg) ->
                            if (name in out) return@forEach
                            val info = parseServerEntry(
                                name, cfg, "plugin", pluginName, file.absolutePath, versionDir.absolutePath,
                            ) ?: return@forEach
                            out[name] = info
                        }
                    }
                }
                // 插件清单声明的 MCP（.zcode-plugin/plugin.json / .claude-plugin/plugin.json 的
                // mcpServers）：CLI 运行时以 plugin:<插件>:<服务> 上报，磁盘没有 .mcp.json，
                // 不读这里会导致工具列表/启停找不到服务器定义
                for (manifest in listOf(
                    File(versionDir, ".zcode-plugin/plugin.json"),
                    File(versionDir, ".claude-plugin/plugin.json"),
                )) {
                    val json = readJson(manifest) ?: continue
                    val servers = runCatching { json["mcpServers"]?.jsonObject }.getOrNull() ?: continue
                    servers.forEach { (name, cfg) ->
                        if (name in out) return@forEach
                        val info = parseServerEntry(
                            name, cfg, "plugin", pluginName, manifest.absolutePath, versionDir.absolutePath,
                        ) ?: return@forEach
                        out[name] = info
                    }
                }
            } catch (_: Exception) {
                // 单个插件目录结构异常不阻塞整体
            }
        }
    }

    /** 单服务器条目 → McpServerInfo（结构非法跳过） */
    private fun parseServerEntry(
        name: String,
        element: kotlinx.serialization.json.JsonElement,
        scope: String,
        pluginName: String?,
        configPath: String,
        pluginRoot: String? = null,
    ): McpServerInfo? {
        val cfg = runCatching { element.jsonObject }.getOrNull() ?: return null
        val command = str(cfg["command"])
        val url = str(cfg["url"])
        if (command == null && url == null) return null

        val type = str(cfg["type"])
        val transport = when {
            url != null -> if (type == "sse") "sse" else "http"
            else -> "stdio"
        }
        val args = runCatching {
            cfg["args"]?.jsonArray?.mapNotNull { str(it.jsonPrimitive) } ?: emptyList()
        }.getOrDefault(emptyList())
        val envValues = parseStringMap(cfg["env"])
        val headerValues = parseStringMap(cfg["headers"])
        val cwd = str(cfg["cwd"])
        val enabled = runCatching { cfg["enabled"]?.jsonPrimitive?.boolean }.getOrNull() ?: true

        return McpServerInfo(
            name = name,
            scope = scope,
            transport = transport,
            command = command,
            args = args,
            url = url,
            envKeys = envValues.keys.toList(),
            envValues = envValues,
            headerValues = headerValues,
            enabled = enabled,
            configPath = configPath,
            pluginName = pluginName,
            pluginRoot = pluginRoot,
            cwd = cwd,
            raw = cfg,
            status = null,
            toolCount = null,
            statusError = null,
            updatedAt = null,
        )
    }

    /** env/headers 兼容两种形态：{K:V} 对象（.mcp.json/用户 config）或 [{name,value}] 数组（协议请求格式） */
    private fun parseStringMap(element: kotlinx.serialization.json.JsonElement?): Map<String, String> {
        if (element == null) return emptyMap()
        runCatching {
            return element.jsonObject.entries.associate { (k, v) -> k to (str(v) ?: "") }
        }
        runCatching {
            return element.jsonArray.mapNotNull { e ->
                runCatching { str(e.jsonObject["name"]) }.getOrNull()?.let { key ->
                    key to (runCatching { str(e.jsonObject["value"]) }.getOrNull() ?: "")
                }
            }.toMap()
        }
        return emptyMap()
    }

    // ============ 会话注入面（session/create 顶层 mcpServers） ============

    /**
     * 磁盘配置的用户/项目级 enabled 服务器 → 会话注入 spec（顺序稳定=scan 顺序）。
     * CLI 把显式 mcpServers 当完整覆盖配置（不合并磁盘与项目配置），所以必须把磁盘
     * 配置里的用户/项目级服务器一并带上，否则插件会话中用户/项目级 MCP（如
     * magpie-memory）全部丢失。
     */
    fun sessionSpecs(workspacePath: String): List<McpServerSpec> =
        scan(workspacePath)
            .filter { it.enabled && (it.scope == "user" || it.scope == "project") }
            .mapNotNull { toSessionSpec(it, workspacePath) }

    /**
     * 单条磁盘配置 → McpServerSpec：仅 enabled 且 scope 为 user/project 的条目参与注入
     * （plugin 由 CLI 自己加载，host/runtime 是运行时合成条目）。scope 按来源映射：
     * user→"user"，project→"workspace"（走工作区可信门控，不得伪装成 user 绕过）。
     * 占位符按 [substitute] 替换；raw 可选字段校验后透传，未配置 isolation 传 null
     * （省略 wire 键，沿用 CLI 默认而非 spec 默认值 "session"）。
     */
    fun toSessionSpec(s: McpServerInfo, workspacePath: String): McpServerSpec? {
        if (!s.enabled) return null
        if (s.scope != "user" && s.scope != "project") return null
        fun sub(v: String) = substitute(s, workspacePath, v)
        val raw = s.raw
        val isolation = str(raw?.get("isolation"))?.takeIf { it == "session" || it == "workspace" }
        val alwaysLoad = runCatching { raw?.get("alwaysLoad")?.jsonPrimitive?.booleanOrNull }.getOrNull()
        val timeoutMs = str(raw?.get("timeoutMs"))?.toLongOrNull()?.takeIf { it > 0 }
        val protocolVersion = str(raw?.get("protocolVersion"))
            ?.takeIf { it == "auto" || it == "legacy" || it == "2026-07-28" }
        val oauth = raw?.get("oauth") as? JsonObject
        val mappedScope = if (s.scope == "project") "workspace" else "user"

        return if (s.transport == "stdio") {
            val command = s.command ?: return null
            McpServerSpec(
                name = s.name,
                command = sub(command),
                args = s.args.map { sub(it) },
                env = s.envValues.entries.associate { (k, v) -> k to sub(v) },
                isolation = isolation,
                timeoutMs = timeoutMs,
                scope = mappedScope,
                alwaysLoad = alwaysLoad,
                cwd = normalizedProjectCwd(s, s.cwd?.let { sub(it) }),
                protocolVersion = protocolVersion,
            )
        } else {
            val url = s.url ?: return null
            McpServerSpec(
                name = s.name,
                command = null,
                type = if (s.transport == "sse") "sse" else "http",
                url = sub(url),
                headers = s.headerValues.entries.associate { (k, v) -> k to sub(v) },
                isolation = isolation,
                timeoutMs = timeoutMs,
                scope = mappedScope,
                alwaysLoad = alwaysLoad,
                protocolVersion = protocolVersion,
                oauth = oauth,
            )
        }
    }

    /**
     * CLI normalizeProjectMcpServer 的镜像：项目级 stdio 的 cwd 缺省 "."、相对路径
     * 按配置文件所在基准目录展开（.zcode/config.json 与 .agents/mcp.json 的基准=其上级
     * 目录）；不归一的话显式注入会落到会话 cwd 而非 CLI 原本的行为。
     */
    private fun normalizedProjectCwd(s: McpServerInfo, resolvedCwd: String?): String? {
        if (s.scope != "project") return resolvedCwd
        val parent = File(s.configPath).parentFile
        val baseDir = if (parent?.name == ".zcode" || parent?.name == ".agents") parent.parentFile else parent
        if (baseDir == null) return resolvedCwd
        if (!resolvedCwd.isNullOrBlank() && (File(resolvedCwd).isAbsolute || resolvedCwd.startsWith("/"))) {
            return resolvedCwd
        }
        val rel = resolvedCwd?.takeIf { it.isNotBlank() } ?: "."
        return if (rel == ".") baseDir.absolutePath else File(baseDir, rel).toPath().normalize().toString()
    }

    // ============ 协议参数转换（mcp/list 显式传参） ============

    private val USER_CONFIG_PLACEHOLDER = Regex("\\$\\{user_config\\.[^}]*}")

    /**
     * 占位符替换（toProtocolParam 与 McpToolsClient 进程启动共用）：
     * ${CLAUDE_PLUGIN_ROOT}→.mcp.json 所在目录、${CLAUDE_PROJECT_DIR}→项目根、
     * ${CLAUDE_PLUGIN_DATA}→插件数据目录、${user_config.*}→空串（未配置）。
     */
    private fun substitute(s: McpServerInfo, workspacePath: String, v: String): String {
        val pluginRoot = s.pluginRoot?.takeIf { it.isNotBlank() }
            ?: File(s.configPath).parentFile?.absolutePath ?: ""
        return v
            .replace("\${CLAUDE_PLUGIN_ROOT}", pluginRoot)
            .replace("\${ZCODE_PLUGIN_ROOT}", pluginRoot)
            .replace("\${CLAUDE_PROJECT_DIR}", workspacePath)
            .replace("\${ZCODE_PROJECT_DIR}", workspacePath)
            .replace("\${CLAUDE_PLUGIN_DATA}", pluginDataDir(s))
            .replace("\${ZCODE_PLUGIN_DATA}", pluginDataDir(s))
            // 官方 HTTP MCP（image_search 等）URL 模板：CLI 运行时按 app 环境展开
            // ${ZCODE_BASE_URL}（zcode.cjs 插件变量展开），面板探针此前只认 CLAUDE_*
            // 占位符 → URL 原样进 new URL() 报 Invalid URL（0.4.6 真机）。
            .replace("\${ZCODE_BASE_URL}", OfficialMcpAuth.resolveOrigin())
            .replace("\${ZCODE_ENDPOINT_ORIGIN}", OfficialMcpAuth.resolveOrigin())
            .replace(USER_CONFIG_PLACEHOLDER, "")
    }

    /**
     * stdio 服务器占位符替换后的启动参数（McpToolsClient 起进程用；
     * command 缺失返回 null）。Windows 的 .cmd 解析兼容在 McpToolsClient 处理。
     */
    fun resolvedStdioLaunch(s: McpServerInfo, workspacePath: String): Triple<String, List<String>, Map<String, String>>? {
        val command = s.command ?: return null
        fun sub(v: String) = substitute(s, workspacePath, v)
        return Triple(
            sub(command),
            s.args.map { sub(it) },
            s.envValues.entries.associate { (k, v) -> k to sub(v) },
        )
    }

/** http/sse 服务器替换后的 url 与 headers（McpToolsClient 请求用；url 缺失返回 null）。
     *  官方 MCP 同时补当前身份头（与 connect 探针同源，否则工具列表恒 401） */
    fun resolvedHttpTarget(s: McpServerInfo, workspacePath: String): Pair<String, Map<String, String>>? {
        val url = s.url ?: return null
        fun sub(v: String) = substitute(s, workspacePath, v)
        val resolvedUrl = sub(url)
        val headers = LinkedHashMap<String, String>()
        s.headerValues.forEach { (k, v) -> headers[k] = sub(v) }
        if (isOfficialAuth(s)) officialAuthHeaders(s, resolvedUrl).forEach { (k, v) -> headers[k] = v }
        return resolvedUrl to headers
    }

    /** stdio 进程工作目录（配置 cwd 替换后；缺省 null=继承当前进程） */
    fun resolvedCwd(s: McpServerInfo, workspacePath: String): String? =
        s.cwd?.let { substitute(s, workspacePath, it) }

    /**
     * 服务器配置 → mcp/list 的 mcpServers 请求条目（zod strict schema：
     * stdio={name,command,args,env,...} / http={name,type,url,headers,...}，
     * args/env/headers 必填；cwd 等多余字段会被拒需丢弃）。
     * 占位符替换规则见 [substitute]；enabled=false、host 宿主条目或结构不完整
     * （stdio 缺 command / 远程缺 url）返回 null。host 条目（browser-use 的
     * node_repl 等）由 CLI 会话自动拉起，显式传参只会多起一个重复进程。
     */
    fun toProtocolParam(
        s: McpServerInfo,
        workspacePath: String,
        officialHeaders: (McpServerInfo, String) -> Map<String, String> = ::officialAuthHeaders,
    ): kotlinx.serialization.json.JsonObject? {
        if (!s.enabled) return null
        if (s.scope == "host") return null
        fun sub(v: String) = substitute(s, workspacePath, v)

        return if (s.transport == "stdio") {
            val command = s.command ?: return null
            kotlinx.serialization.json.buildJsonObject {
                put("name", s.name)
                put("command", sub(command))
                put("args", kotlinx.serialization.json.JsonArray(s.args.map { kotlinx.serialization.json.JsonPrimitive(sub(it)) }))
                put("env", kotlinx.serialization.json.JsonArray(s.envValues.entries.map { (k, v) ->
                    kotlinx.serialization.json.buildJsonObject {
                        put("name", k)
                        put("value", sub(v))
                    }
                }))
            }
        } else {
            val url = s.url ?: return null
            val resolvedUrl = sub(url)
            // 官方 HTTP MCP（image_search 等）探针：CLI 把显式 mcpServers 当用户配置，
            // 不走插件 official auth 反向请求，宿主须把当前身份头直接放进 headers，
            // 否则「检测连接」恒 401（0.4.6 真机：无头探针报 no permission）。
            val headers = LinkedHashMap<String, String>()
            s.headerValues.forEach { (k, v) -> headers[k] = sub(v) }
            if (isOfficialAuth(s)) officialHeaders(s, resolvedUrl).forEach { (k, v) -> headers[k] = v }
            kotlinx.serialization.json.buildJsonObject {
                put("name", s.name)
                put("type", if (s.transport == "sse") "sse" else "http")
                put("url", resolvedUrl)
                put("headers", kotlinx.serialization.json.JsonArray(headers.map { (k, v) ->
                    kotlinx.serialization.json.buildJsonObject {
                        put("name", k)
                        put("value", v)
                    }
                }))
            }
        }
    }

    /** 插件 MCP 的官方鉴权声明（plugin.json / .mcp.json 的 auth.type=zcode_official） */
    private fun isOfficialAuth(s: McpServerInfo): Boolean = try {
        s.raw?.get("auth")?.jsonObject?.get("type")?.jsonPrimitive?.content == "zcode_official"
    } catch (_: Exception) {
        false
    }

    /**
     * 官方 MCP 探针身份头：与反向请求 `requestOfficialMcpAuthHeaders` 同源材料
     * （[OfficialMcpAuth]）。只对官方 origin 生效——settings 页的探针会把插件定义
     * 当用户 MCP 传给 CLI，targetOrigin 必须防泄漏；凭据缺失返回空，探针按真实
     * 未授权失败。
     */
    private fun officialAuthHeaders(s: McpServerInfo, resolvedUrl: String): Map<String, String> {
        val origin = OfficialMcpAuth.resolveOrigin()
        if (OfficialMcpAuth.normalizeOrigin(resolvedUrl) != OfficialMcpAuth.normalizeOrigin(origin)) return emptyMap()
        val pluginId = s.pluginName?.takeIf { it.isNotBlank() }
            ?.plus(OfficialMcpAuth.OFFICIAL_MARKETPLACE_SUFFIX) ?: return emptyMap()
        val reply = OfficialMcpAuth.resolveReply(
            kotlinx.serialization.json.buildJsonObject {
                put("pluginId", pluginId)
                put("targetOrigin", origin)
            },
            origin,
        )
        return if (reply.ok) reply.headers else emptyMap()
    }

    /** ${CLAUDE_PLUGIN_DATA} 的目标（~/.zcode/cli/plugins/data/<plugin>；推断失败回退插件根） */
    private fun pluginDataDir(s: McpServerInfo): String {
        val home = System.getProperty("user.home") ?: return ""
        val plugin = s.pluginName ?: return ""
        return File(File(home, ".zcode/cli/plugins/data"), plugin).absolutePath
    }

    // ============ 运行时状态归并（handleListMcpServers 合并用） ============

    /**
     * 运行时命名空间 key：app-server 把插件贡献的 MCP 以 plugin:<插件名>:<服务名>
     * 上报（与磁盘 .mcp.json 条目是同一服务的两条注册路径，如 context7 插件的
     * context7 服务器）。非插件条目（pluginName=null）无命名空间形态。
     */
    fun namespacedRuntimeKey(s: McpServerInfo): String? =
        s.pluginName?.takeIf { it.isNotBlank() }?.let { "plugin:$it:${s.name}" }

    /**
     * mcp/list 状态选择：磁盘条目在 statuses 里可能同时存在直接名与命名空间
     * 两个 key。任一 connected 者胜（服务实际可用为准），否则以直接 key 为准
     * （贴近用户配置文件的注册路径）。
     */
    fun pickStatus(s: McpServerInfo, statuses: JsonObject): JsonObject? {
        val direct = statuses[s.name]?.jsonObject
        val namespaced = namespacedRuntimeKey(s)?.let { statuses[it]?.jsonObject }
        if (direct == null) return namespaced
        if (namespaced == null) return direct
        if (str(direct["status"]) != "connected" && str(namespaced["status"]) == "connected") return namespaced
        return direct
    }

    private fun str(e: kotlinx.serialization.json.JsonElement?): String? =
        e?.let { runCatching { it.jsonPrimitive.content }.getOrNull() }?.takeIf { it.isNotBlank() }

    private fun readJson(file: File): JsonObject? = runCatching {
        if (!file.isFile) null
        else Json.parseToJsonElement(file.readText(Charsets.UTF_8)).jsonObject
    }.getOrNull()
}
