package com.zcode.ideaplugin.ui

import com.intellij.openapi.diagnostic.Logger
import com.zcode.ideaplugin.protocol.LogRedactor
import com.zcode.ideaplugin.protocol.ZCodeProtocolClient
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * 插件市场 handler 族（设置页「插件」tab，官方 app-server plugins 系列 RPC）。
 *
 * 从 ZCodeToolWindowPanel 拆出（Divergent Change：面板不再为插件市场这一独立能力
 * 持续膨胀）。只依赖三个注入缝：客户端供给、工作区解析、日志；应答形状与拆分前逐字节一致。
 */
internal class PluginMarketController(
    private val clientProvider: () -> ZCodeProtocolClient,
    private val workspacePathOf: (JsonObject) -> String,
    private val log: Logger,
) {

    // ============ 插件市场（设置页「插件」tab，官方 app-server plugins/* RPC）============

    /** 在途可取消插件操作的 operationId（UI busy 门保证同一时刻至多一个写操作）。
     *  仅 install/setEnabled 发起时登记；取消回执后由 runPluginMutation 的 finally 清空。*/
    @Volatile
    private var activePluginOperationId: String? = null

    /** 插件市场操作失败回执（前端在卡片/工具栏内提示，不进全局错误条）*/
    private fun pluginOpResult(action: String, ok: Boolean, error: String? = null): JsonObject = buildJsonObject {
        put("op", "pluginsOperation")
        put("action", action)
        put("ok", ok)
        error?.let { put("error", it) }
    }

    /**
     * op=pluginsOverview — 插件市场总览（plugins/overview）。
     *
     * 能力位 pluginDiscoveryUi 为 false（老 CLI）时返回 supported=false，
     * 前端显示“当前 CLI 不支持插件市场”，不把 -32601 当故障弹错。
     * 市场刷新/远程 Git 可能较慢，RPC 给 60s；失败保留已安装列表不覆盖。
     */
    /** 老 CLI 无插件市场能力时，把 plugins/list 的已安装清单投影成市场 installedPlugins 形态（只读）*/
    private fun pluginInstalledFromList(el: JsonElement): JsonObject? {
        val p = el as? JsonObject ?: return null
        val id = p["id"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return buildJsonObject {
            put("id", id)
            put("name", p["name"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: id)
            put("marketplace", p["marketplace"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: "unknown")
            p["description"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { put("description", it) }
            p["version"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { put("version", it) }
            put("enabled", p["enabled"]?.jsonPrimitive?.booleanOrNull ?: true)
            put("scope", "user")
            val types = (p["components"] as? JsonArray)
                ?.mapNotNull { (it as? JsonObject)?.get("kind")?.jsonPrimitive?.contentOrNull?.trim() }
                ?.filter { it.isNotEmpty() }
                ?.distinct()
            if (!types.isNullOrEmpty()) put("componentTypes", JsonArray(types.map { JsonPrimitive(it) }))
            put("updateStatus", "none")
        }
    }

    /** plugins/list 已装清单（overview 不支持/补充内置分组共用；失败只记日志回空）*/
    private fun fetchListedPlugins(client: ZCodeProtocolClient, workspace: String): JsonArray =
        runCatching { client.listPlugins(workspace)["plugins"]?.jsonArray }
            .onFailure { log.warn("plugins/list failed: ${LogRedactor.redact(it.message ?: "")}") }
            .getOrNull()
            ?: JsonArray(emptyList())

    fun overview(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        if (workspace.isBlank()) {
            return buildJsonObject {
                put("op", "pluginsOverview")
                put("supported", false)
                put("error", "缺少工作区路径")
            }
        }
        val client = clientProvider()
        if (!client.isPluginMarketplaceSupported()) {
            // 规范要求老 CLI 仍能看已安装列表：退回 plugins/list（只读，不提供安装/启停）
            val listedPlugins = fetchListedPlugins(client, workspace)
            val installed = listedPlugins.mapNotNull { pluginInstalledFromList(it) }
            val data = buildJsonObject {
                put("marketplaces", JsonArray(emptyList()))
                put("availablePlugins", JsonArray(emptyList()))
                put("installedPlugins", JsonArray(installed))
                put("restorableBuiltins", JsonArray(emptyList()))
                put("diagnostics", JsonArray(emptyList()))
                // 内置插件清单（source != cache）：设置页「已装插件」页的内置分组与启停
                put("plugins", listedPlugins)
                put("capability", buildJsonObject {
                    put("supported", false)
                    put("reason", "pluginDiscoveryUi")
                })
            }
            return buildJsonObject {
                put("op", "pluginsOverview")
                put("supported", false)
                put("error", "当前 ZCode CLI 版本不支持插件市场，已回退到已安装列表")
                put("data", data)
            }
        }
        return try {
            val data = client.pluginsOverview(workspace)
            // 内置插件清单（含 enabled 状态）：与桌面端一致，插件管理列表来自 plugins/list，
            // 非 cache 源即内置；市场安装项的 source 为 cache，不在此列。
            val listedPlugins = fetchListedPlugins(client, workspace)
            buildJsonObject {
                put("op", "pluginsOverview")
                put("supported", true)
                put("data", JsonObject(data + ("plugins" to listedPlugins)))
            }
        } catch (e: Exception) {
            log.warn("pluginsOverview failed: ${LogRedactor.redact(e.message ?: "")}")
            buildJsonObject {
                put("op", "pluginsOverview")
                put("supported", true)
                put("error", e.message ?: "读取插件市场失败")
            }
        }
    }

    /**
     * op=pluginMeta — 插件展示元数据（MCP/技能设置页按插件分组用）
     *
     * 从 plugins/overview 的 installed/available 条目投影 {name, marketplace,
     * displayName, displayNameI18n, icon}，按插件名去重。只读；老 CLI 无市场能力
     * 或 RPC 失败时回空数组（页面退回原始插件名与默认图标）。
     */
    fun meta(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val client = clientProvider()
        return try {
            val data = client.pluginsOverview(workspace)
            val seen = LinkedHashSet<String>()
            val meta = buildJsonArray {
                for (key in listOf("installedPlugins", "availablePlugins")) {
                    val list = runCatching { data[key]?.jsonArray }.getOrNull() ?: continue
                    for (el in list) {
                        val p = runCatching { el.jsonObject }.getOrNull() ?: continue
                        val name = p["name"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: continue
                        if (!seen.add(name)) continue
                        val listing = runCatching { p["listing"]?.jsonObject }.getOrNull()
                        add(buildJsonObject {
                            put("name", name)
                            put("marketplace", p["marketplace"]?.jsonPrimitive?.contentOrNull ?: "")
                            listing?.get("displayName")?.let { put("displayName", it) }
                            listing?.get("displayNameI18n")?.let { put("displayNameI18n", it) }
                            listing?.get("icon")?.let { put("icon", it) }
                        })
                    }
                }
            }
            buildJsonObject {
                put("op", "pluginMeta")
                put("meta", meta)
            }
        } catch (e: Exception) {
            log.warn("pluginMeta failed: ${LogRedactor.redact(e.message ?: "")}")
            buildJsonObject {
                put("op", "pluginMeta")
                put("error", e.message ?: "读取插件元数据失败")
            }
        }
    }

    /**
     * op=pluginsDescribe — 单个插件的组件明细（详情页 MCP/技能/命令/子智能体/Hooks 分区）。
     *
     * 复用 plugins/describe 公共 RPC（已安装与市场候选都支持，候选从缓存清单解析）。
     * 老 CLI 无插件市场能力时回 unsupported=true，前端只展示 listing 信息（不弹错）。
     */
    fun describe(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginName = msg["pluginName"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val marketplace = msg["marketplace"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (workspace.isBlank() || pluginName.isEmpty() || marketplace.isEmpty()) {
            return buildJsonObject {
                put("op", "pluginsDescribe")
                put("pluginName", pluginName)
                put("ok", false)
                put("error", "缺少插件名或市场标识")
            }
        }
        val client = clientProvider()
        if (!client.isPluginMarketplaceSupported()) {
            return buildJsonObject {
                put("op", "pluginsDescribe")
                put("pluginName", pluginName)
                put("ok", false)
                put("unsupported", true)
            }
        }
        return try {
            val data = client.pluginsDescribe(workspace, pluginName, marketplace)
            buildJsonObject {
                put("op", "pluginsDescribe")
                // 回显归属：前端可能已切到别的插件详情，按名字丢弃过期应答
                put("pluginName", pluginName)
                put("ok", true)
                put("result", data)
            }
        } catch (e: Exception) {
            log.warn("pluginsDescribe failed: ${LogRedactor.redact(e.message ?: "")}")
            buildJsonObject {
                put("op", "pluginsDescribe")
                put("pluginName", pluginName)
                put("ok", false)
                put("error", e.message ?: "读取插件详情失败")
            }
        }
    }

    /** 所有写操作共用的能力门控 + 回执（插件安装/启停/卸载/更新/恢复内置）*/
    private fun runPluginMutation(
        action: String,
        workspace: String,
        cancellable: Boolean = false,
        block: (ZCodeProtocolClient, String?) -> Unit,
    ): JsonObject {
        if (workspace.isBlank()) return pluginOpResult(action, false, "缺少工作区路径")
        val client = clientProvider()
        if (!client.isPluginMarketplaceSupported()) {
            return pluginOpResult(action, false, "当前 ZCode CLI 版本不支持插件市场，请升级后重试")
        }
        // 可取消操作（install/setEnabled）生成 operationId 交服务端登记 AbortController，
        // 在途期间允许 plugins/cancelOperation 中止；update/uninstall/restore 无取消通道。
        val opId = if (cancellable) "zcgui-${java.util.UUID.randomUUID()}" else null
        activePluginOperationId = opId
        return try {
            block(client, opId)
            log.info("plugins/$action ok: workspace=${LogRedactor.redact(workspace)}")
            pluginOpResult(action, true)
        } catch (e: Exception) {
            log.warn("plugins/$action failed: ${LogRedactor.redact(e.message ?: "")}")
            pluginOpResult(action, false, e.message ?: "操作失败")
        } finally {
            activePluginOperationId = null
        }
    }

    fun install(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginName = msg["pluginName"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val marketplace = msg["marketplace"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val scope = msg["scope"]?.jsonPrimitive?.contentOrNull?.takeIf { it == "workspace" } ?: "user"
        if (pluginName.isBlank() || marketplace.isBlank()) {
            return pluginOpResult("install", false, "缺少插件名或市场名")
        }
        return runPluginMutation("install", workspace, cancellable = true) { client, opId ->
            client.pluginsInstall(workspace, pluginName, marketplace, scope, operationId = opId)
        }
    }

    fun setEnabled(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginId = msg["pluginId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val enabled = msg["enabled"]?.jsonPrimitive?.booleanOrNull
            ?: return pluginOpResult("setEnabled", false, "缺少 enabled")
        val scope = msg["scope"]?.jsonPrimitive?.contentOrNull?.takeIf { it == "workspace" } ?: "user"
        if (pluginId.isBlank()) return pluginOpResult("setEnabled", false, "缺少 pluginId")
        return runPluginMutation("setEnabled", workspace, cancellable = true) { client, opId ->
            client.pluginsSetEnabled(workspace, pluginId, enabled, scope, operationId = opId)
        }
    }

    fun uninstall(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginId = msg["pluginId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (pluginId.isBlank()) return pluginOpResult("uninstall", false, "缺少 pluginId")
        return runPluginMutation("uninstall", workspace) { client, _ ->
            client.pluginsUninstall(workspace, pluginId)
        }
    }

    fun update(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginId = msg["pluginId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (pluginId.isBlank()) return pluginOpResult("update", false, "缺少 pluginId")
        return runPluginMutation("update", workspace) { client, _ ->
            client.pluginsUpdate(workspace, pluginId)
        }
    }

    fun restoreBuiltin(msg: JsonObject): JsonObject {
        val workspace = workspacePathOf(msg)
        val pluginId = msg["pluginId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (pluginId.isBlank()) return pluginOpResult("restoreBuiltin", false, "缺少 pluginId")
        return runPluginMutation("restoreBuiltin", workspace) { client, _ ->
            client.pluginsRestoreBuiltin(workspace, pluginId)
        }
    }

    /** op=pluginsCancelOperation — 中止在途可取消插件操作（install/setEnabled）。
     *  无在途操作（已完成/不存在）回 cancelled=false，前端据此提示。*/
    fun cancelOperation(msg: JsonObject): JsonObject {
        val opId = activePluginOperationId
            ?: return buildJsonObject {
                put("op", "pluginsOperationCancelled")
                put("cancelled", false)
            }
        return try {
            val r = clientProvider().pluginsCancelOperation(opId)
            val cancelled = r["cancelled"]?.jsonPrimitive?.booleanOrNull ?: false
            log.info("plugins/cancelOperation $opId cancelled=$cancelled")
            buildJsonObject {
                put("op", "pluginsOperationCancelled")
                put("cancelled", cancelled)
            }
        } catch (e: Exception) {
            log.warn("plugins/cancelOperation failed: ${LogRedactor.redact(e.message ?: "")}")
            buildJsonObject {
                put("op", "pluginsOperationCancelled")
                put("cancelled", false)
                put("error", e.message ?: "取消失败")
            }
        }
    }
}
