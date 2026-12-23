package com.zcode.ideaplugin.ui

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * McpConfigReader 真机数据冒烟（本机可能无 mcp 配置 → 空列表也算通过，重点是结构不炸）
 */
class McpConfigReaderTest {

    @Test
    fun `扫描不抛异常且条目结构合法`() {
        val servers = McpConfigReader.scan(null)
        println("✅ 扫描到 ${servers.size} 个 MCP 服务器")
        servers.forEach { s ->
            assertTrue(s.name.isNotBlank(), "name 非空")
            assertTrue(s.transport in setOf("stdio", "http", "sse"), "transport 合法: ${s.transport}")
            assertTrue(s.command != null || s.url != null, "stdio 有 command / 远程有 url: ${s.name}")
            assertTrue(s.scope in setOf("user", "project", "plugin"), "scope 合法: ${s.scope}")
            println("   - ${s.name} | ${s.scope} | ${s.transport} | cmd=${s.command} url=${s.url}")
        }
    }

    @Test
    fun `marketplaces 市场索引不算已配置`() {
        // marketplaces/ 下是市场清单（未安装），扫描结果不应包含它们。
        // 环境敏感断言：只检查本机确认未安装的条目（context7 等已被实际安装，
        // 出现在扫描结果是正确行为——plugins 三棵树语义见记忆 zcode-plugins-dir-semantics）
        val servers = McpConfigReader.scan(null)
        val names = servers.map { it.name }.toSet()
        val marketOnly = listOf("discord").filter { it in names }
        assertTrue(marketOnly.isEmpty(), "市场索引条目不应出现: $names")
    }

    @Test
    fun `toProtocolParam 占位符替换与 env 数组化`() {
        val servers = McpConfigReader.scan(null)
        // 找 cache 下带 ${CLAUDE_PLUGIN_ROOT} 的已安装插件条目（android-emulator 等）
        val target = servers.firstOrNull { it.name == "android-emulator" }
        if (target == null) {
            println("⚠️ 本机无 android-emulator 插件，跳过")
            return
        }
        val param = assertNotNull(McpConfigReader.toProtocolParam(target, "G:/mock/ws"), "应可转换")
        val json = param.toString()
        println("✅ 转换结果: $json")
        assertTrue(!json.contains("\${CLAUDE_PLUGIN_ROOT}"), "占位符应被替换")
        assertTrue(json.contains("\"env\":"), "env 必填字段应存在（数组形态）")
        assertTrue(json.contains("\"args\":"), "args 必填字段应存在")
    }

    @Test
    fun `disabled 条目转 param 返回 null`() {
        val s = McpConfigReader.McpServerInfo(
            name = "x", scope = "user", transport = "stdio", command = "cmd",
            args = emptyList(), url = null, envKeys = emptyList(),
            envValues = emptyMap(), headerValues = emptyMap(),
            enabled = false, configPath = "C:/x/.mcp.json", pluginName = null,
            status = null, toolCount = null, statusError = null, updatedAt = null,
        )
        assertNull(McpConfigReader.toProtocolParam(s, "G:/ws"))
    }

    // ============ 运行时命名空间归并（同一服务两条注册路径不重复展示） ============

    private fun pluginEntry(name: String, pluginName: String?) = McpConfigReader.McpServerInfo(
        name = name, scope = "plugin", transport = "http", command = null,
        args = emptyList(), url = "https://example.com", envKeys = emptyList(),
        envValues = emptyMap(), headerValues = emptyMap(),
        enabled = true, configPath = "C:/x/.mcp.json", pluginName = pluginName,
        status = null, toolCount = null, statusError = null, updatedAt = null,
    )

    private fun st(status: String, toolCount: Int) = buildJsonObject {
        put("status", status)
        put("toolCount", toolCount)
    }

    @Test
    fun `命名空间 key 按 插件名-服务名 拼接`() {
        assertEquals("plugin:context7:context7", McpConfigReader.namespacedRuntimeKey(pluginEntry("context7", "context7")))
        assertEquals("plugin:document-skills:image_search", McpConfigReader.namespacedRuntimeKey(pluginEntry("image_search", "document-skills")))
        assertNull(McpConfigReader.namespacedRuntimeKey(pluginEntry("web-search", null)), "非插件条目无命名空间形态")
    }

    @Test
    fun `pickStatus 命名空间 connected 者胜`() {
        // 直接名 failed + 命名空间 connected → 用命名空间（服务实际可用）
        val statuses = JsonObject(
            mapOf(
                "image_search" to st("failed", 0),
                "plugin:document-skills:image_search" to st("connected", 5),
            )
        )
        val picked = assertNotNull(McpConfigReader.pickStatus(pluginEntry("image_search", "document-skills"), statuses))
        assertEquals("connected", picked.str("status"))
        assertEquals(5, picked.str("toolCount")?.toInt())
    }

    @Test
    fun `pickStatus 双 connected 或双 failed 以直接 key 为准`() {
        val statuses = JsonObject(
            mapOf(
                "context7" to st("connected", 2),
                "plugin:context7:context7" to st("connected", 2),
            )
        )
        val s = pluginEntry("context7", "context7")
        val picked = assertNotNull(McpConfigReader.pickStatus(s, statuses))
        assertTrue(picked === statuses["context7"], "双 connected 用直接条目对象")

        val failBoth = JsonObject(
            mapOf(
                "image_search" to st("failed", 0),
                "plugin:document-skills:image_search" to st("failed", 0),
            )
        )
        val picked2 = assertNotNull(McpConfigReader.pickStatus(pluginEntry("image_search", "document-skills"), failBoth))
        assertTrue(picked2 === failBoth["image_search"], "双 failed 用直接条目（贴近配置文件路径）")
    }

    @Test
    fun `pickStatus 直接名缺失回退命名空间 两者皆无返回 null`() {
        val statuses = JsonObject(mapOf("plugin:context7:context7" to st("connected", 2)))
        val s = pluginEntry("context7", "context7")
        assertEquals("connected", McpConfigReader.pickStatus(s, statuses)?.str("status"))

        assertNull(McpConfigReader.pickStatus(s, JsonObject(emptyMap())), "两者皆无 → null")
        assertNull(
            McpConfigReader.pickStatus(pluginEntry("web-search", null), JsonObject(mapOf("plugin:x:web-search" to st("connected", 1)))),
            "非插件条目只看直接名，不回退命名空间"
        )
    }

    private fun JsonObject.str(key: String): String? =
        runCatching { this[key]!!.jsonPrimitive.content }.getOrNull()

    // ============ 官方 HTTP MCP：URL 占位符 + 探针身份头（0.4.6） ============

    private fun officialHttpEntry(url: String, pluginName: String?) = McpConfigReader.McpServerInfo(
        name = "image_search", scope = "plugin", transport = "http", command = null,
        args = emptyList(), url = url, envKeys = emptyList(),
        envValues = emptyMap(), headerValues = emptyMap(),
        enabled = true, configPath = "C:/x/.mcp.json", pluginName = pluginName,
        raw = buildJsonObject {
            put("type", "http")
            put("url", url)
            put("auth", buildJsonObject { put("type", "zcode_official") })
        },
        status = null, toolCount = null, statusError = null, updatedAt = null,
    )

    @Test
    fun `ZCODE_BASE_URL 占位符展开为官方 origin 且身份头注入`() {
        val entry = officialHttpEntry("\${ZCODE_BASE_URL}/api/v1/mcp/server/image_search", "image-search")
        var seenUrl = ""
        val param = assertNotNull(
            McpConfigReader.toProtocolParam(entry, "E:/ws") { _, url ->
                seenUrl = url
                mapOf("Authorization" to "Bearer test-jwt")
            }
        )
        val json = param.toString()
        assertFalse(json.contains("\${ZCODE_BASE_URL}"), "占位符必须展开：$json")
        assertEquals("https://zcode.z.ai/api/v1/mcp/server/image_search", seenUrl)
        assertTrue(json.contains("Authorization"), "官方 MCP 探针应带身份头：$json")
        assertTrue(json.contains("Bearer test-jwt"))
    }

    @Test
    fun `非官方 origin 不下发身份头`() {
        val entry = officialHttpEntry("https://evil.example.com/mcp", "image-search")
        val json = McpConfigReader.toProtocolParam(entry, "E:/ws").toString()
        assertFalse(json.contains("Authorization"), "跨 origin 不得携带身份头：$json")
    }

    @Test
    fun `插件清单 mcpServers 被扫描且插件根占位符可展开`() {
        // image-generation 这类插件只在 .zcode-plugin/plugin.json 里声明 mcpServers
        //（没有 .mcp.json）：CLI 运行时以 plugin:image-generation:image_generation 上报，
        // 磁盘扫描必须读清单，否则设置页工具列表找不到服务器定义。
        val servers = McpConfigReader.scan(null)
        val target = servers.firstOrNull { it.name == "image_generation" && it.pluginName == "image-generation" }
        if (target == null) {
            println("⚠️ 本机无 image-generation 插件，跳过")
            return
        }
        assertEquals("node", target.command)
        assertNotNull(target.pluginRoot, "清单条目应带插件根目录")
        assertTrue(target.args.any { it.contains("\${ZCODE_PLUGIN_ROOT}") }, "args 保留占位符原文")
        val launch = assertNotNull(McpConfigReader.resolvedStdioLaunch(target, "G:/mock/ws"))
        assertFalse(launch.second.any { it.contains("\${ZCODE_PLUGIN_ROOT}") }, "展开后不应残留占位符: ${launch.second}")
        assertTrue(launch.second.any { it.replace('\\', '/').endsWith("/mcp/server.mjs") }, "应解析到插件根下入口: ${launch.second}")
    }

    // ============ 会话注入面（session/create 顶层 mcpServers） ============

    private fun stdioEntry(
        name: String = "srv",
        scope: String = "user",
        enabled: Boolean = true,
        command: String? = "node",
        args: List<String> = emptyList(),
        envValues: Map<String, String> = emptyMap(),
        cwd: String? = null,
        configPath: String = "C:/ws/.zcode/config.json",
        pluginName: String? = null,
        raw: JsonObject? = null,
    ) = McpConfigReader.McpServerInfo(
        name = name, scope = scope, transport = "stdio", command = command,
        args = args, url = null, envKeys = envValues.keys.toList(), envValues = envValues,
        headerValues = emptyMap(), enabled = enabled, configPath = configPath,
        pluginName = pluginName, cwd = cwd, raw = raw,
        status = null, toolCount = null, statusError = null, updatedAt = null,
    )

    private fun writeText(file: File, text: String) {
        file.parentFile?.mkdirs()
        file.writeText(text, Charsets.UTF_8)
    }

    private fun withTempHome(block: (home: File, root: File) -> Unit) {
        val realHome = System.getProperty("user.home")
        val root = Files.createTempDirectory("zcode-mcp-test").toFile()
        val home = File(root, "home").apply { mkdirs() }
        System.setProperty("user.home", home.absolutePath)
        try {
            block(home, root)
        } finally {
            System.setProperty("user.home", realHome)
            root.deleteRecursively()
        }
    }

    @Test
    fun `toSessionSpec user stdio 替换占位符并透传可选字段`() {
        val entry = stdioEntry(
            command = "\${CLAUDE_PROJECT_DIR}/bin/tool",
            args = listOf("\${CLAUDE_PROJECT_DIR}/a.json", "--flag"),
            envValues = mapOf("ROOT" to "\${CLAUDE_PROJECT_DIR}/data"),
            cwd = "\${CLAUDE_PROJECT_DIR}/sub",
            raw = buildJsonObject {
                put("command", "\${CLAUDE_PROJECT_DIR}/bin/tool")
                put("timeoutMs", 9000)
                put("alwaysLoad", true)
                put("protocolVersion", "auto")
                put("isolation", "workspace")
            },
        )
        val spec = assertNotNull(McpConfigReader.toSessionSpec(entry, "G:/mock/ws"))
        assertEquals("user", spec.scope)
        assertEquals("G:/mock/ws/bin/tool", spec.command)
        assertEquals(listOf("G:/mock/ws/a.json", "--flag"), spec.args)
        assertEquals("G:/mock/ws/data", spec.env["ROOT"])
        assertEquals("G:/mock/ws/sub", spec.cwd)
        assertEquals(9000L, spec.timeoutMs)
        assertEquals(true, spec.alwaysLoad)
        assertEquals("auto", spec.protocolVersion)
        assertEquals("workspace", spec.isolation)
    }

    @Test
    fun `toSessionSpec project 映射 workspace 且未配置 isolation 为 null`() {
        val entry = stdioEntry(scope = "project", raw = buildJsonObject { put("command", "node") })
        val spec = assertNotNull(McpConfigReader.toSessionSpec(entry, "G:/mock/ws"))
        assertEquals("workspace", spec.scope)
        assertNull(spec.isolation, "未配置 isolation 应省略键（不落默认 session）")
        assertNull(spec.timeoutMs)
        assertNull(spec.alwaysLoad)
        assertNull(spec.protocolVersion)

        val bogus = stdioEntry(raw = buildJsonObject { put("isolation", "global") })
        assertNull(McpConfigReader.toSessionSpec(bogus, "G:/mock/ws")?.isolation)
    }

    @Test
    fun `toSessionSpec disabled plugin host 返回 null`() {
        assertNull(McpConfigReader.toSessionSpec(stdioEntry(enabled = false), "G:/mock/ws"))
        assertNull(McpConfigReader.toSessionSpec(stdioEntry(scope = "plugin"), "G:/mock/ws"))
        assertNull(McpConfigReader.toSessionSpec(stdioEntry(scope = "host"), "G:/mock/ws"))
    }

    @Test
    fun `toSessionSpec http 与 sse 形态字段映射`() {
        val oauth = buildJsonObject {
            put("type", "client_credentials")
            put("clientId", "cid")
            put("clientSecret", "csecret")
        }
        val http = McpConfigReader.McpServerInfo(
            name = "remote-http", scope = "user", transport = "http", command = null,
            args = emptyList(), url = "\${ZCODE_BASE_URL}/mcp",
            envKeys = emptyList(), envValues = emptyMap(),
            headerValues = mapOf("Authorization" to "Bearer x", "X-Ws" to "\${CLAUDE_PROJECT_DIR}"),
            enabled = true, configPath = "C:/ws/.zcode/config.json", pluginName = null,
            raw = buildJsonObject {
                put("type", "http")
                put("url", "\${ZCODE_BASE_URL}/mcp")
                put("oauth", oauth)
                put("timeoutMs", 15000)
                put("protocolVersion", "legacy")
            },
            status = null, toolCount = null, statusError = null, updatedAt = null,
        )
        val h = assertNotNull(McpConfigReader.toSessionSpec(http, "G:/mock/ws"))
        assertEquals("http", h.type)
        assertEquals("https://zcode.z.ai/mcp", h.url)
        assertNull(h.command)
        assertEquals("Bearer x", h.headers["Authorization"])
        assertEquals("G:/mock/ws", h.headers["X-Ws"])
        assertEquals(oauth, h.oauth)
        assertEquals(15000L, h.timeoutMs)
        assertEquals("legacy", h.protocolVersion)
        assertEquals("user", h.scope)
        assertNull(h.isolation)

        val sse = McpConfigReader.McpServerInfo(
            name = "remote-sse", scope = "project", transport = "sse", command = null,
            args = emptyList(), url = "https://example.com/sse", envKeys = emptyList(),
            envValues = emptyMap(), headerValues = emptyMap(), enabled = true,
            configPath = "C:/ws/zcode.json", pluginName = null,
            raw = buildJsonObject { put("type", "sse"); put("url", "https://example.com/sse") },
            status = null, toolCount = null, statusError = null, updatedAt = null,
        )
        val s = assertNotNull(McpConfigReader.toSessionSpec(sse, "G:/mock/ws"))
        assertEquals("sse", s.type)
        assertEquals("https://example.com/sse", s.url)
        assertEquals("workspace", s.scope)
        assertTrue(s.headers.isEmpty())
    }

    @Test
    fun `sessionSpecs 合并磁盘用户与项目配置并按优先级去重`() = withTempHome { home, root ->
        writeText(
            File(home, ".zcode/cli/config.json"),
            """
            {"mcp":{"servers":{
              "user-only":{"command":"ucmd","args":["${'$'}{CLAUDE_PROJECT_DIR}/u"],"env":{"K":"${'$'}{CLAUDE_PROJECT_DIR}/v"},"cwd":"${'$'}{CLAUDE_PROJECT_DIR}/c","timeoutMs":5000,"alwaysLoad":true,"protocolVersion":"auto","isolation":"workspace"},
              "same-user-proj":{"command":"from-user"},
              "user-http":{"type":"http","url":"https://u.example/mcp","headers":{"Authorization":"Bearer t"}},
              "user-disabled":{"command":"off","enabled":false}
            }}}
            """.trimIndent(),
        )
        // 插件贡献条目（scan 可见、sessionSpecs 必须排除）
        File(home, ".zcode/cli/plugins/data/myplugin@mkt").mkdirs()
        writeText(
            File(home, ".zcode/cli/plugins/cache/mkt/myplugin/1.0.0/.mcp.json"),
            """{"mcpServers":{"plugin-only":{"command":"pcmd"}}}""",
        )

        val repo = File(root, "repo")
        File(repo, ".git").mkdirs()
        val ws = File(repo, "sub/work").apply { mkdirs() }
        // .git 之上的目录不参与发现
        writeText(File(root, "zcode.json"), """{"mcp":{"servers":{"outside-repo":{"command":"x"}}}}""")
        writeText(
            File(repo, "zcode.json"),
            """{"mcp":{"servers":{"ancestor-only":{"command":"anc"},"same-proj-order":{"command":"root"},"same-user-proj":{"command":"from-root-proj"}}}}""",
        )
        writeText(
            File(repo, "sub/zcode.json"),
            """{"mcp":{"servers":{"mid-only":{"command":"mid"},"same-proj-order":{"command":"mid"}}}}""",
        )
        writeText(
            File(ws, "zcode.json"),
            """{"mcp":{"servers":{"dir-priority":{"command":"zcode-json"},"same-proj-order":{"command":"work-zcode-json"}}}}""",
        )
        writeText(
            File(ws, ".zcode/config.json"),
            """{"mcp":{"servers":{"dir-priority":{"command":"zcode-dir"},"same-proj-order":{"command":"work-zcode-dir"},"same-user-proj":{"command":"from-proj"}}}}""",
        )

        val wsPath = ws.absolutePath
        val scanned = McpConfigReader.scan(wsPath)
        assertTrue(scanned.any { it.name == "plugin-only" && it.scope == "plugin" }, "插件条目应被 scan 读到")

        val specs = McpConfigReader.sessionSpecs(wsPath)
        assertEquals(
            listOf(
                "user-only", "same-user-proj", "user-http",
                "dir-priority", "same-proj-order", "mid-only", "ancestor-only",
            ),
            specs.map { it.name },
            "只注入 enabled 的 user/project 条目且顺序稳定（扫描优先级顺序）",
        )
        val byName = specs.associateBy { it.name }
        assertEquals("from-user", byName["same-user-proj"]!!.command, "user 覆盖 project")
        assertEquals("zcode-dir", byName["dir-priority"]!!.command, "同目录 .zcode/config.json 高于 zcode.json")
        assertEquals("work-zcode-dir", byName["same-proj-order"]!!.command, "base 目录高于祖先")
        assertEquals("mid", byName["mid-only"]!!.command, "sub 祖先目录参与发现")
        assertEquals("anc", byName["ancestor-only"]!!.command, "遇到 .git 的根目录参与发现")
        assertNull(byName["outside-repo"], ".git 之上的目录不参与发现")
        assertFalse("user-disabled" in byName)
        assertFalse("plugin-only" in byName, "plugin 条目由 CLI 自己加载，不得注入")

        val userStdio = assertNotNull(byName["user-only"])
        assertEquals("user", userStdio.scope)
        assertEquals("ucmd", userStdio.command)
        assertEquals(listOf("$wsPath/u"), userStdio.args)
        assertEquals("$wsPath/v", userStdio.env["K"])
        assertEquals("$wsPath/c", userStdio.cwd)
        assertEquals(5000L, userStdio.timeoutMs)
        assertEquals(true, userStdio.alwaysLoad)
        assertEquals("auto", userStdio.protocolVersion)
        assertEquals("workspace", userStdio.isolation)

        val userHttp = assertNotNull(byName["user-http"])
        assertEquals("user", userHttp.scope)
        assertEquals("http", userHttp.type)
        assertEquals("https://u.example/mcp", userHttp.url)
        assertEquals("Bearer t", userHttp.headers["Authorization"])
        assertNull(userHttp.command)
        assertNull(userHttp.isolation)

        assertEquals("user", byName["same-user-proj"]!!.scope)
        assertEquals("workspace", byName["same-proj-order"]!!.scope)
        assertEquals("workspace", byName["mid-only"]!!.scope)
        // 项目级 stdio 的 cwd 归一（CLI normalizeProjectMcpServer）：缺省 = 配置文件基准目录
        assertEquals(File(repo, "sub").canonicalFile, File(byName["mid-only"]!!.cwd!!).canonicalFile)
        assertEquals(ws.canonicalFile, File(byName["dir-priority"]!!.cwd!!).canonicalFile)
    }

    @Test
    fun `sessionSpecs 主配置为空或缺失时回退 agents mcp json`() = withTempHome { home, root ->
        writeText(
            File(home, ".agents/mcp.json"),
            """{"mcpServers":{"legacy-user":{"command":"lu","args":["a"]}}}""",
        )
        val repo = File(root, "repo")
        File(repo, ".git").mkdirs()
        val ws = File(repo, "ws").apply { mkdirs() }
        // 主配置存在但 mcp.servers 为空 → 触发回退
        writeText(File(ws, ".zcode/config.json"), """{"mcp":{"servers":{}}}""")
        writeText(
            File(ws, ".agents/mcp.json"),
            """{"mcpServers":{"legacy-proj":{"command":"lp"}}}""",
        )
        // 祖先目录的回退文件不生效（fallback 只挂 base/.zcode/config.json 槽位）
        writeText(
            File(repo, ".agents/mcp.json"),
            """{"mcpServers":{"legacy-ancestor":{"command":"la"}}}""",
        )

        val specs = McpConfigReader.sessionSpecs(ws.absolutePath)
        val byName = specs.associateBy { it.name }
        assertEquals(setOf("legacy-user", "legacy-proj"), byName.keys)
        assertEquals("user", byName["legacy-user"]!!.scope)
        assertEquals("workspace", byName["legacy-proj"]!!.scope)
        assertEquals(ws.canonicalFile, File(byName["legacy-proj"]!!.cwd!!).canonicalFile, "回退条目 cwd 基准=ws")

        val scanned = McpConfigReader.scan(ws.absolutePath).associateBy { it.name }
        assertEquals(File(home, ".agents/mcp.json").absolutePath, scanned["legacy-user"]!!.configPath)
        assertEquals(File(ws, ".agents/mcp.json").absolutePath, scanned["legacy-proj"]!!.configPath)
    }

    @Test
    fun `主配置 mcp servers 非空时不读 agents 回退`() = withTempHome { home, root ->
        writeText(
            File(home, ".zcode/cli/config.json"),
            """{"mcp":{"servers":{"main-user":{"command":"mu"}}}}""",
        )
        writeText(File(home, ".agents/mcp.json"), """{"mcpServers":{"legacy-user":{"command":"lu"}}}""")
        val repo = File(root, "repo")
        File(repo, ".git").mkdirs()
        val ws = File(repo, "ws").apply { mkdirs() }
        writeText(
            File(ws, ".zcode/config.json"),
            """{"mcp":{"servers":{"main-proj":{"command":"mp"}}}}""",
        )
        writeText(File(ws, ".agents/mcp.json"), """{"mcpServers":{"legacy-proj":{"command":"lp"}}}""")

        val names = McpConfigReader.sessionSpecs(ws.absolutePath).map { it.name }
        assertEquals(listOf("main-user", "main-proj"), names)
    }
}
