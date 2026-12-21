package com.zcode.ideaplugin.ui

import com.intellij.openapi.diagnostic.Logger
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.concurrent.ConcurrentHashMap

/** BrowserUse adapter for the official Chrome/Edge extension bridge. */
class BrowserExtensionBackend(
    private val bridge: BrowserExtensionBridgeServer,
    private val captureScript: () -> String = { ZCodeBrowserExecutor.captureScript() },
    private val snapshotScript: () -> String,
) {
    companion object {
        private const val CLAIM_PREFIX = "chrome-tab:"
        private val log = Logger.getInstance(BrowserExtensionBackend::class.java)
    }

    /**
     * Stable session ownership for extension claims: browserId + sessionId.
     * workspaceKey and remoteSessionId are kept on the claim as diagnostics /
     * unbound-claim matching hints, never as part of the bucket key.
     */
    private data class SessionScope(val browserId: String, val sessionId: String)

    /** Tab reference must include browserId: numeric Chrome/Edge tab ids collide. */
    private data class TabRef(val browserId: String, val tabId: String)

    private data class Claim(
        val numericTabId: Int,
        val client: BrowserExtensionBridgeClient,
        val browserId: String,
        var scope: SessionScope,
        var workspaceKey: String,
        var remoteSessionId: String,
        var lifecycle: String = "active",
        var userCancelled: Boolean = false,
        var debugging: Boolean = true,
        var selected: Boolean = false,
    )

    private val claims = ConcurrentHashMap<SessionScope, ConcurrentHashMap<String, Claim>>()
    private val hookedClients = ConcurrentHashMap.newKeySet<BrowserExtensionBridgeClient>()
    private data class PendingDialog(val type: String, val message: String, val defaultPrompt: String?)
    private data class DialogKey(val browserId: String, val numericTabId: Int)
    private val pendingDialogs = ConcurrentHashMap<DialogKey, PendingDialog>()

    private fun dialogKey(claim: Claim): DialogKey = DialogKey(claim.browserId, claim.numericTabId)
    private val lastSessionStatusLog = ConcurrentHashMap<String, String>()
    @Volatile private var extensionUnpacked = false

    /** Tabs claimed from the settings page / user side (must never be closed by lifecycle cleanup). */
    private val sharedUserEndpoint = ConcurrentHashMap<TabRef, SessionScope>()

    fun bridgeStatus(): BridgeStatus = bridge.status()

    fun meta(request: JsonObject?): JsonObject {
        val req = request ?: JsonObject(emptyMap())
        val browserId = req.string("browserId") ?: ""
        val client = clients().firstOrNull { it.browserId == browserId }
        val command = req["command"]?.jsonObject
        val ref = command?.string("tabId")
        val scope = if (browserId.isNotEmpty()) {
            resolveScope(browserId, req.string("sessionId").orEmpty(), workspaceOf(req))
        } else null
        val owned: Map<String, Claim> = scope?.let { claims[it] } ?: emptyMap()
        val selectedEntry: Pair<String, Claim>? = if (ref != null) {
            owned[ref]?.let { ref to it }
        } else {
            (owned.entries.firstOrNull { it.value.selected } ?: owned.entries.firstOrNull())?.let { it.key to it.value }
        }
        val claim = selectedEntry?.second
        val currentUrl = claim?.let { claimUrl(it) }
        return buildJsonObject {
            put("browserUse", true)
            put("backendType", "extension")
            put("browserId", browserId)
            put(
                "browserGeneration",
                client?.generation
                    ?: req.get("browserGeneration")?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                    ?: 0L,
            )
            put("openTabIds", JsonArray(owned.keys.toList().map { JsonPrimitive(it) }))
            selectedEntry?.let { put("tabId", it.first) }
            currentUrl?.takeIf { it.isNotBlank() }?.let { put("currentUrl", it) }
            claim?.let { put("lifecycle", it.lifecycle) }
        }
    }

    fun ensureStarted(): BridgeStatus {
        ensureExtensionUnpacked()
        runCatching { bridge.start() }.onFailure { log.warn("[browser-extension-bridge] ${it.message}") }
        return bridge.status()
    }

    /** Keep the unpacked extension directory (and legacy cleanup) in sync with the installed plugin. */
    private fun ensureExtensionUnpacked() {
        if (extensionUnpacked) return
        synchronized(this) {
            if (extensionUnpacked) return
            runCatching { BrowserExtensionInstaller.unpack() }
                .onSuccess { extensionUnpacked = true }
                .onFailure { log.warn("[browser-extension] auto unpack failed: ${it.message}") }
        }
    }

    fun userTabs(
        browserId: String,
        sessionId: String,
        workspaceKey: String,
        managedWorkspaces: List<String>? = null,
    ): JsonArray {
        val client = bridge.clientForBrowserId(browserId) ?: throw IllegalStateException("Chrome extension is not connected")
        val scope = resolveScope(browserId, sessionId, workspaceKey)
        val owned = claims[scope]
        val managed = managedWorkspaces ?: listOf(workspaceKey)
        return listUserTabs(client, owned, includeOwnership = true, managedWorkspaces = managed)
            .getValue("userTabs").jsonArray
    }

    fun extensionDirectory(): java.io.File {
        ensureExtensionUnpacked()
        return BrowserExtensionInstaller.directory()
    }

    fun unpackExtension(): java.io.File = BrowserExtensionInstaller.unpack()

    /** Open the browser extensions page via the matching connected extension; returns an error message on failure. */
    fun openExtensionsPage(browserName: String): String? {
        val wantEdge = browserName.equals("Microsoft Edge", ignoreCase = true)
        val scheme = if (wantEdge) "edge://extensions" else "chrome://extensions"
        val label = if (wantEdge) "Edge" else "Chrome"
        val client = clients().firstOrNull { c ->
            if (!c.isOpen) return@firstOrNull false
            val connected = c.browserName.orEmpty()
            if (wantEdge) connected.contains("Edge", ignoreCase = true)
            else connected.contains("Chrome", ignoreCase = true) && !connected.contains("Edge", ignoreCase = true)
        }
        if (client != null) {
            if (!extensionSupportsOpenExtensions(client.extensionVersion)) {
                return "已连接 $label 扩展 ${client.extensionVersion}，版本过旧；请在 $scheme 中对 ZCode 扩展点击「重新加载」后再试"
            }
            try {
                client.request(
                    "tabs.openExtensions",
                    obj("browser" to JsonPrimitive(if (wantEdge) "edge" else "chrome")),
                )
                log.info("[browser-extension] opened extensions page via extension browser=${client.browserId}")
                return null
            } catch (e: Exception) {
                log.warn("[browser-extension] open extensions page via extension failed: ${e.message}")
                return "已连接 $label 扩展，但扩展未响应打开扩展页请求；请在 $scheme 中点击「重新加载」后再试"
            }
        }
        val launched = BrowserExtensionInstaller.launchBrowser(browserName)
        return if (launched) {
            "已启动 $label，但未检测到 $label 中的 ZCode 扩展连接；请在地址栏打开 $scheme 手动加载扩展目录"
        } else {
            "未找到 $label 浏览器可执行文件，请手动打开 $scheme"
        }
    }

    fun openExtensionDirectory(): Boolean = BrowserExtensionInstaller.openDirectory()

    private fun extensionSupportsOpenExtensions(version: String): Boolean {
        val parts = version.substringBefore('-').split('.').mapNotNull { it.toIntOrNull() }
        val required = listOf(0, 1, 4)
        for (index in required.indices) {
            val actual = parts.getOrElse(index) { 0 }
            if (actual != required[index]) return actual > required[index]
        }
        return parts.size >= required.size
    }

    private fun clients(): List<BrowserExtensionBridgeClient> = bridge.connections()

    private fun capJson(id: String, description: String): JsonObject = buildJsonObject {
        put("id", id)
        put("description", description)
    }

    /** Same browser/tab capability catalog as the embedded browser, restricted to extension backend support. */
    private fun extensionCapabilities(): JsonObject = buildJsonObject {
        val browser = listOf(
            "navigate" to "加载 URL（等待导航生效）",
            "back" to "后退",
            "forward" to "前进",
            "reload" to "刷新",
            "getState" to "当前页面状态（url/title/viewport）",
            "snapshot" to "页面可交互元素快照",
            "screenshot" to "页面截图（PNG base64）",
            "evaluate" to "在页面执行 JS 表达式；调试缓冲 window.__zcodeDebug 可读最近的 console 输出/接口请求(fetch、XHR，含请求响应体)/未捕获异常——用 window.__zcodeDebug.dump() 取摘要，dump({level:'error'}) 只看错误",
            "click" to "点击元素或坐标",
            "fill" to "填充输入框（React 受控兼容）",
            "type" to "键入文本（可先聚焦 ref）",
            "press" to "按键",
            "scroll" to "滚动页面或元素",
            "hover" to "悬停",
            "waitFor" to "等待 selector/text 出现",
            "elementInfo" to "坐标处元素信息",
            "list" to "tab 列表",
            "select" to "下拉选择（原生 select）",
            "check" to "勾选/取消 checkbox（trusted click）",
            "drag" to "拖拽（mousedown→插值 mousemove→mouseup）",
            "cuaScroll" to "坐标处滚轮滚动",
            "domCuaScroll" to "DOM 节点处滚轮滚动（nodeId=ref）",
            "cuaKeypress" to "组合按键（keys 数组：末位击键、其余按住）",
            "cuaDrag" to "显式路径拖拽（path 坐标序列）",
            "getDialog" to "查询挂起的 JS 对话框",
            "handleDialog" to "处置 JS 对话框（accept/dismiss）",
        ).map { capJson(it.first, it.second) }
        val tab = listOf(
            "navigate", "snapshot", "screenshot", "evaluate", "click", "fill", "type",
            "press", "scroll", "hover", "waitFor", "elementInfo", "select", "check",
            "drag", "getDialog", "handleDialog", "close",
            "cuaScroll", "domCuaScroll", "cuaKeypress", "cuaDrag",
            "finalize", "markDeliverable", "markHandoff",
        ).map { capJson(it, it) }
        put("browser", JsonArray(browser))
        put("tab", JsonArray(tab))
    }

    /**
     * `interaction/browserList` descriptors. Extension metadata carries the current
     * session's selected claimed tab summary so browser-use can discover/keep it.
     */
    fun descriptors(params: JsonObject = JsonObject(emptyMap())): List<JsonObject> = clients().filter { it.isOpen }.map { client ->
        val sessionId = params.string("sessionId").orEmpty()
        val workspaceKey = workspaceOf(params)
        val scope = resolveScope(client.browserId, sessionId, workspaceKey)
        val owned: Map<String, Claim> = claims[scope] ?: emptyMap()
        val selectedEntry = owned.entries.firstOrNull { it.value.selected && it.value.client == client }
            ?: owned.entries.firstOrNull { it.value.client == client }
        val selectedClaim = selectedEntry?.value
        var selectedTitle = ""
        var selectedUrl = ""
        if (selectedClaim != null) {
            runCatching {
                val info = selectedClaim.client.request("tabs.get", obj("tabId" to JsonPrimitive(selectedClaim.numericTabId))).asObject()
                selectedTitle = info.string("title").orEmpty()
                selectedUrl = info.string("url").orEmpty()
            }
        }
        val selectedDebugging = selectedClaim?.let { it.debugging && !it.userCancelled && it.client.isOpen } ?: false
        buildJsonObject {
            put("id", client.browserId)
            put("generation", client.generation)
            put("type", "extension")
            put("name", "${client.browserName ?: "Chrome"} (ZCode extension)")
            put("capabilities", extensionCapabilities())
            put("apiSupportOverrides", buildJsonObject {
                put("BrowserUser.openTabs", true)
                put("BrowserUser.claimTab", true)
                put("BrowserUser.history", false)
                put("PlaywrightAPI.waitForEvent", false)
                put("PlaywrightDownload.path", false)
                put("PlaywrightFileChooser.setFiles", false)
                put("PlaywrightLocator.downloadMedia", false)
                put("CUAAPI.downloadMedia", false)
                put("DomCUAAPI.downloadMedia", false)
            })
            put("metadata", buildJsonObject {
                put("provider", "zcode-chrome-extension")
                put("extensionVersion", client.extensionVersion)
                client.browserName?.let { put("browserName", it) }
                client.browserVersion?.let { put("browserVersion", it) }
                put("instanceId", client.instanceId)
                selectedEntry?.let { entry -> val ref = entry.key; val claim = entry.value
                    put("selectedTabId", ref)
                    put("selectedTabTitle", selectedTitle)
                    put("selectedTabUrl", selectedUrl)
                    put("selectedTabLifecycle", claim.lifecycle)
                    put("selectedTabDebugging", selectedDebugging.toString())
                    put("selectedTabUserCancelled", claim.userCancelled.toString())
                }
            })
        }
    }

    /** Current-session extension status for the chat banner / settings refresh polling. */
    fun sessionStatus(sessionId: String, workspaceKey: String): JsonObject {
        val connections = clients().filter { it.isOpen }
        // 收集当前会话全部认领（跨浏览器、同浏览器多标签），横幅据此一次显示所有标签；
        // 选中项排最前，顶层兼容字段取它（单选语义旧消费方不破坏）
        val rows = ArrayList<Triple<BrowserExtensionBridgeClient, String, Claim>>()
        for (conn in connections) {
            val scope = resolveScope(conn.browserId, sessionId, workspaceKey)
            claims[scope].orEmpty().forEach { (ref, claim) ->
                if (claim.client == conn) rows.add(Triple(conn, ref, claim))
            }
        }
        val ordered = rows.sortedBy { if (it.third.selected) 0 else 1 }
        val chosenRow = ordered.firstOrNull()
        val client = chosenRow?.first ?: connections.firstOrNull()
        val chosenRef = chosenRow?.second
        val claim = chosenRow?.third
        var title = ""
        var url = ""
        var debugging = false
        val claimJsons = ArrayList<JsonObject>()
        ordered.forEachIndexed { index, (conn, ref, item) ->
            var itemTitle = ""
            var itemUrl = ""
            runCatching {
                val info = item.client.request("tabs.get", obj("tabId" to JsonPrimitive(item.numericTabId))).asObject()
                itemTitle = info.string("title").orEmpty()
                itemUrl = info.string("url").orEmpty()
            }
            val itemDebugging = item.debugging && !item.userCancelled && item.client.isOpen
            if (index == 0) {
                title = itemTitle
                url = itemUrl
                debugging = itemDebugging
            }
            claimJsons.add(buildJsonObject {
                put("browserId", item.browserId)
                put("browserName", conn.browserName ?: "Chrome")
                conn.browserVersion?.let { put("browserVersion", it) }
                put("extensionVersion", conn.extensionVersion)
                put("tabId", ref)
                put("title", itemTitle)
                put("url", itemUrl)
                put("lifecycle", item.lifecycle)
                put("debuggerAttached", itemDebugging)
                put("userCancelled", item.userCancelled)
            })
        }
        val stateKey = if (ordered.isNotEmpty()) {
            ordered.joinToString(";") { (conn, ref, item) ->
                "${conn.browserId}:$ref:${item.debugging && !item.userCancelled}:${item.selected}"
            } + "|${client?.browserId.orEmpty()}"
        } else {
            "none|${client?.browserId.orEmpty()}"
        }
        if (lastSessionStatusLog.put(sessionId, stateKey) != stateKey) {
            val refs = ordered.joinToString(",") { it.second }.ifEmpty { "none" }
            log.info(
                "[browser-extension] session status session=${shortSessionName(sessionId)} " +
                    "browser=${client?.browserId ?: "disconnected"} claims=$refs " +
                    "debugging=$debugging cancelled=${claim?.userCancelled ?: false}",
            )
        }
        return buildJsonObject {
            put("op", "browserExtensionSessionStatus")
            put("sessionId", sessionId)
            put("connected", client != null)
            put("claimCount", ordered.size)
            put("claims", JsonArray(claimJsons))
            client?.let { c ->
                put("browser", buildJsonObject {
                    put("browserId", c.browserId)
                    put("browserName", c.browserName ?: "Chrome")
                    c.browserVersion?.let { put("browserVersion", it) }
                    put("extensionVersion", c.extensionVersion)
                    put("instanceId", c.instanceId)
                    put("generation", c.generation)
                })
                put("browserId", c.browserId)
                put("browserName", c.browserName ?: "Chrome")
                c.browserVersion?.let { put("browserVersion", it) }
                put("extensionVersion", c.extensionVersion)
                put("instanceId", c.instanceId)
                put("generation", c.generation)
            }
            claim?.let {
                val ref = chosenRef ?: "$CLAIM_PREFIX${it.numericTabId}"
                put("tab", buildJsonObject {
                    put("tabId", ref)
                    put("title", title)
                    put("url", url)
                    put("lifecycle", it.lifecycle)
                    put("debugging", debugging)
                    put("userCancelled", it.userCancelled)
                })
                put("tabId", ref)
                put("title", title)
                put("url", url)
                put("lifecycle", it.lifecycle)
            }
            put("debugging", debugging)
            put("userCancelled", claim?.userCancelled ?: false)
        }
    }

    fun claimFromSettings(browserId: String, tabId: String, sessionId: String, workspaceKey: String): JsonObject? {
        val client = clients().firstOrNull { it.browserId == browserId }
        if (client == null) {
            log.info(
                "[browser-extension] claim tab=$tabId rejected: extension not connected " +
                    "browser=$browserId session=${shortSessionName(sessionId)}",
            )
            return null
        }
        val scope = SessionScope(browserId, sessionId)
        if (sessionId.isNotBlank()) adoptUnboundClaims(browserId, scope, workspaceKey)
        val owned = bucketFor(scope)
        bindClientEvents(client)
        val ref = TabRef(browserId, tabId)
        val result = try {
            claimTab(client, obj("tabId" to JsonPrimitive(tabId)), scope, workspaceKey, "", owned)
        } catch (e: Exception) {
            sharedUserEndpoint.remove(ref, scope)
            if (owned.isEmpty()) claims.remove(scope, owned)
            log.info(
                "[browser-extension] claim tab=$tabId failed: ${e.javaClass.simpleName}: ${e.message} " +
                    "session=${shortSessionName(sessionId)} workspace=${shortWorkspaceName(workspaceKey)}",
            )
            return buildJsonObject {
                put("op", "browserExtensionClaimTab")
                put("ok", false)
                put("error", bridgeConflictMessage(tabId, e) ?: e.message ?: "claim failed")
            }
        }
        val ok = result["ok"]?.jsonPrimitive?.booleanOrNull == true
        if (ok) {
            sharedUserEndpoint[ref] = scope
        } else {
            sharedUserEndpoint.remove(ref, scope)
            if (owned.isEmpty()) claims.remove(scope, owned)
        }
        log.info(
            "[browser-extension] claim tab=$tabId ok=$ok session=${shortSessionName(sessionId)} " +
                "workspace=${shortWorkspaceName(workspaceKey)}" +
                if (ok) "" else " error=${result["error"]}",
        )
        return buildJsonObject {
            put("op", "browserExtensionClaimTab")
            put("ok", ok)
            result["tab"]?.let { put("tab", it) }
            if (!ok) {
                put("error", result["error"]?.jsonObject?.get("message") ?: JsonPrimitive("claim failed"))
            }
        }
    }

    /** Move settings-claimed (unbound) tabs into a freshly created session before it emits status. */
    fun bindUnboundClaims(sessionId: String, workspaceKey: String) {
        if (sessionId.isBlank()) return
        val browserIds = LinkedHashSet<String>()
        browserIds += claims.keys.filter { it.sessionId.isEmpty() }.map { it.browserId }
        browserIds += clients().map { it.browserId }
        var moved = 0
        for (browserId in browserIds) {
            moved += adoptUnboundClaims(browserId, SessionScope(browserId, sessionId), workspaceKey)
        }
        log.info(
            "[browser-extension] bind session=${shortSessionName(sessionId)} " +
                "workspace=${shortWorkspaceName(workspaceKey)} moved=$moved browsers=${browserIds.size}",
        )
    }

    fun releaseFromSettings(
        browserId: String,
        tabId: String,
        sessionId: String,
        workspaceKey: String,
        force: Boolean = false,
    ): JsonObject? {
        val client = clients().firstOrNull { it.browserId == browserId } ?: return null
        val ref = TabRef(browserId, tabId)
        val markerScope = sharedUserEndpoint.remove(ref)
        val scope = markerScope ?: resolveScope(browserId, sessionId, workspaceKey)
        val owned = claims[scope]
        val claim = owned?.get(tabId)?.takeIf { it.client == client }
        var hadLocalClaim = false
        if (claim != null && owned != null) {
            releaseClaim(claim, tabId, owned)
            hadLocalClaim = true
        } else {
            val found = claims.entries.firstOrNull { (s, map) ->
                s.browserId == browserId && map[tabId]?.client == client
            }
            val local = found?.value?.get(tabId)
            if (found != null && local != null) {
                releaseClaim(local, tabId, found.value)
                hadLocalClaim = true
            }
        }
        if (hadLocalClaim || !force) {
            sharedUserEndpoint.remove(ref)
            return buildJsonObject {
                put("op", "browserExtensionReleaseTab"); put("ok", true); put("forced", false)
            }
        }
        sharedUserEndpoint.remove(ref)
        val numeric = parseTabId(tabId)
            ?: return buildJsonObject {
                put("op", "browserExtensionReleaseTab"); put("ok", false); put("forced", false)
                put("error", JsonPrimitive("Unknown Chrome tab id '$tabId'"))
            }
        return try {
            client.request("tabs.forceRelease", obj("tabId" to JsonPrimitive(numeric)))
            buildJsonObject {
                put("op", "browserExtensionReleaseTab"); put("ok", true); put("forced", true)
            }
        } catch (e: Exception) {
            buildJsonObject {
                put("op", "browserExtensionReleaseTab"); put("ok", false); put("forced", false)
                put(
                    "error",
                    JsonPrimitive(bridgeConflictMessage(tabId, e) ?: e.message ?: "force release failed"),
                )
            }
        }
    }

    fun execute(request: JsonObject): JsonObject? {
        val command = request["command"]?.jsonObject ?: return null
        val method = command["method"]?.jsonPrimitive?.contentOrNull ?: return null
        val browserId = request["browserId"]?.jsonPrimitive?.contentOrNull ?: return null
        val client = clients().firstOrNull { it.browserId == browserId }
            ?: return error("backend_unavailable", "Chrome extension backend is disconnected", false)
        val expectedGeneration = request["browserGeneration"]?.jsonPrimitive?.contentOrNull?.toLongOrNull()
        if (expectedGeneration != null && expectedGeneration != client.generation) {
            return error("backend_unavailable", "Chrome backend '$browserId' generation $expectedGeneration is stale; list browsers again", false)
        }
        val workspaceKey = workspaceOf(request)
        val remoteSessionId = request.string("remoteSessionId").orEmpty()
        val sessionId = request.string("sessionId").orEmpty()
        val scope = resolveScope(browserId, sessionId, workspaceKey)
        // 仅在当前会话真正执行浏览器命令时兜底迁移，状态轮询不会触发迁移。
        if (sessionId.isNotBlank()) adoptUnboundClaims(browserId, scope, workspaceKey)
        val owned = bucketFor(scope)
        bindClientEvents(client)
        return try {
            when (method) {
                "listUserTabs" -> listUserTabs(client, owned, includeOwnership = false)
                "closeSession" -> closeSession(client, scope, owned, command)
                "claimTab" -> {
                    val result = claimTab(client, command, scope, workspaceKey, remoteSessionId, owned)
                    if (result["ok"]?.jsonPrimitive?.booleanOrNull == true) {
                        command.string("tabId")?.let { ref ->
                            owned[ref]?.let {
                                it.scope = scope
                                it.workspaceKey = workspaceKey
                                it.remoteSessionId = remoteSessionId
                            }
                            sharedUserEndpoint[TabRef(browserId, ref)] = scope
                        }
                    } else {
                        command.string("tabId")?.let { sharedUserEndpoint.remove(TabRef(browserId, it), scope) }
                    }
                    result
                }
                "list" -> listTabs(client, owned)
                "newTab" -> createTab(client, scope, workspaceKey, remoteSessionId, owned)
                "activateTab" -> activateTab(client, command, owned)
                "activateUserTab" -> activateUserTab(client, command)
                "navigate" -> navigate(client, command, owned)
                "back", "forward", "reload", "getState", "snapshot", "screenshot", "evaluate", "click", "fill", "type", "press", "scroll", "hover", "waitFor", "select", "check", "drag", "cuaScroll", "domCuaScroll", "cuaKeypress", "cuaDrag", "getDialog", "handleDialog", "playwright", "elementInfo" -> tabCommand(client, method, command, owned)
                "playwrightWaitForTimeout" -> playwrightWaitTimeout(command)
                "close" -> closeTab(command, owned)
                "finalize" -> finalizeTab(command, owned)
                "finalizeTabs" -> finalizeTabs(command, owned)
                "turnEnded" -> turnEnded(client, scope, owned)
                "cancelRequest", "capabilities" -> ok()
                "tabs.updated" -> ok()
                else -> unsupported(method)
            }
        } catch (e: EvaluateFailure) {
            error("execution_error", e.message ?: "evaluate 异常", false)
        } catch (e: BrowserExtensionBridgeClient.BridgeRequestException) {
            val message = bridgeConflictMessage(command.string("tabId"), e)
                ?: e.message
                ?: "Browser extension request failed"
            error(mapBridgeCode(e.code), message, e.dispatched)
        } catch (e: Exception) {
            log.warn("[browser-extension] $method failed: ${e.javaClass.simpleName}: ${e.message}")
            error("execution_error", e.message ?: "Browser extension command failed", false)
        } finally {
            if (owned.isEmpty()) claims.remove(scope, owned)
        }
    }

    private fun listTabs(client: BrowserExtensionBridgeClient, owned: Map<String, Claim>): JsonObject {
        val rows = client.request("tabs.list").arrayOrEmpty()
        val result = rows.mapNotNull { element ->
            val row = element as? JsonObject ?: return@mapNotNull null
            val id = row.int("tabId")?.let { "$CLAIM_PREFIX$it" } ?: return@mapNotNull null
            if (id !in owned) null else tabView(row, id)
        }
        return buildJsonObject { put("ok", true); put("tabs", JsonArray(result)) }
    }

    /**
     * [includeOwnership] is only for the settings IPC (rich rows with claimed/occupiedBy).
     * browserExecute `listUserTabs` results are validated by the official strict
     * browserUserTabInfoSchema and must carry only id/lastOpened/tabGroup/title/url.
     */
    private fun listUserTabs(
        client: BrowserExtensionBridgeClient,
        owned: Map<String, Claim>?,
        includeOwnership: Boolean = false,
        managedWorkspaces: List<String> = emptyList(),
    ): JsonObject {
        val rows = client.request("tabs.list", JsonObject(emptyMap())).arrayOrEmpty()
        val result = rows.mapNotNull { el ->
            val row = el as? JsonObject ?: return@mapNotNull null
            val numericId = row.int("tabId") ?: return@mapNotNull null
            val url = row.string("url").orEmpty()
            val id = "$CLAIM_PREFIX$numericId"
            if (!isAllowedUrl(url)) return@mapNotNull null
            val ownedHere = owned?.containsKey(id) == true
            val localOwner = claimElsewhere(client.browserId, id, owned)
            val extensionControlled = row.boolean("controlled") == true
            buildJsonObject {
                put("id", id)
                row["lastAccessed"]?.jsonPrimitive?.contentOrNull?.toLongOrNull()?.let { put("lastOpened", java.time.Instant.ofEpochMilli(it).toString()) }
                row["groupTitle"]?.let { put("tabGroup", it.jsonPrimitive.contentOrNull ?: "") }
                row["title"]?.let { put("title", it.jsonPrimitive.contentOrNull ?: "") }
                put("url", url)
                if (includeOwnership) {
                    when {
                        ownedHere -> put("claimed", true)
                        localOwner != null -> put("occupiedBy", settingsOwnerView(localOwner, managedWorkspaces))
                        extensionControlled -> put("occupiedBy", sanitizeOwnerView(row["owner"] as? JsonObject))
                    }
                }
            }
        }
        return buildJsonObject { put("ok", true); put("userTabs", JsonArray(result)) }
    }

    private fun activateUserTab(client: BrowserExtensionBridgeClient, command: JsonObject): JsonObject {
        val ref = command.string("tabId") ?: return error("ref_not_found", "Missing tabId", false)
        val numeric = parseTabId(ref) ?: return error("backend_unavailable", "Unknown Chrome tab id '$ref'", false)
        val info = client.request("tabs.activate", obj("tabId" to JsonPrimitive(numeric))).asObject()
        return buildJsonObject { put("ok", true); put("tab", tabView(info, ref)) }
    }

    private fun claimTab(
        client: BrowserExtensionBridgeClient,
        command: JsonObject,
        scope: SessionScope,
        workspaceKey: String,
        remoteSessionId: String,
        owned: ConcurrentHashMap<String, Claim>,
    ): JsonObject {
        val ref = command.string("tabId") ?: return error("backend_unavailable", "claimTab requires tabId", false)
        val numericId = parseTabId(ref) ?: return error("backend_unavailable", "Unknown Chrome tab id '$ref'", false)
        val conflict = claimElsewhere(client.browserId, ref, owned)
        if (conflict != null) {
            return error("backend_unavailable", ownerConflictMessage(ref, ownerView(conflict)), false)
        }
        val existing = owned[ref]
        if (existing != null && existing.client == client) {
            existing.scope = scope
            if (workspaceKey.isNotBlank()) existing.workspaceKey = workspaceKey
            existing.remoteSessionId = remoteSessionId
            markSelected(owned, ref)
            val info = client.request("tabs.get", obj("tabId" to JsonPrimitive(numericId))).asObject()
            return buildJsonObject { put("ok", true); put("tab", tabView(info, ref)) }
        }
        if (existing != null) {
            runCatching { existing.client.request("debugger.detach", obj("tabId" to JsonPrimitive(existing.numericTabId))) }
            owned.remove(ref, existing)
            sharedUserEndpoint.remove(TabRef(client.browserId, ref))
        }
        val info = client.request("tabs.get", obj("tabId" to JsonPrimitive(numericId))).asObject()
        val url = info.string("url").orEmpty()
        if (!isAllowedUrl(url)) return error("navigation_blocked", "Chrome does not allow controlling this page", false)
        attachAndEnable(client, numericId, ownerView(client.browserId, scope.sessionId, workspaceKey))
        val claim = Claim(
            numericTabId = numericId,
            client = client,
            browserId = client.browserId,
            scope = scope,
            workspaceKey = workspaceKey,
            remoteSessionId = remoteSessionId,
        )
        owned[ref] = claim
        markSelected(owned, ref)
        bindClientEvents(client)
        return buildJsonObject { put("ok", true); put("tab", tabView(info, ref)) }
    }

    private fun createTab(
        client: BrowserExtensionBridgeClient,
        scope: SessionScope,
        workspaceKey: String,
        remoteSessionId: String,
        owned: ConcurrentHashMap<String, Claim>,
    ): JsonObject {
        val info = client.request("tabs.create").asObject()
        val numericId = info.int("tabId") ?: throw IllegalStateException("Extension returned invalid tab")
        val ref = "$CLAIM_PREFIX$numericId"
        attachAndEnable(client, numericId, ownerView(client.browserId, scope.sessionId, workspaceKey))
        owned[ref] = Claim(
            numericTabId = numericId,
            client = client,
            browserId = client.browserId,
            scope = scope,
            workspaceKey = workspaceKey,
            remoteSessionId = remoteSessionId,
        )
        markSelected(owned, ref)
        bindClientEvents(client)
        return buildJsonObject { put("ok", true); put("tab", tabView(info, ref)) }
    }

    /** Attach debugger with short owner metadata, then roll back with detach if Page.enable fails. */
    private fun attachAndEnable(
        client: BrowserExtensionBridgeClient,
        numericId: Int,
        owner: JsonObject = JsonObject(emptyMap()),
    ) {
        val attachParams = buildJsonObject {
            put("tabId", JsonPrimitive(numericId))
            if (owner.isNotEmpty()) put("owner", owner)
        }
        client.request("debugger.attach", attachParams)
        try {
            client.request("debugger.send", obj("tabId" to JsonPrimitive(numericId), "method" to JsonPrimitive("Page.enable")))
        } catch (e: Exception) {
            runCatching { client.request("debugger.detach", obj("tabId" to JsonPrimitive(numericId))) }
            throw e
        }
        installDebugCapture(client, numericId)
    }

    /**
     * Inject the page-side debug capture script (console/fetch/XHR/uncaught) so
     * `window.__zcodeDebug.dump()` works on extension-controlled tabs. Registration
     * for future documents covers SPA/hard navigations; evaluating the script now
     * covers the document already loaded when the tab was claimed. Fail-soft.
     */
    private fun installDebugCapture(client: BrowserExtensionBridgeClient, numericId: Int) {
        val script = captureScript()
        if (script.isBlank()) return
        try {
            client.request(
                "debugger.send",
                buildJsonObject {
                    put("tabId", numericId)
                    put("method", "Page.addScriptToEvaluateOnNewDocument")
                    put("params", buildJsonObject { put("source", script) })
                },
            )
            client.request(
                "debugger.send",
                buildJsonObject {
                    put("tabId", numericId)
                    put("method", "Runtime.evaluate")
                    put("params", buildJsonObject { put("expression", script) })
                },
            )
        } catch (e: Exception) {
            log.warn("[browser-extension] debug capture install failed tab=$numericId: ${e.message}")
        }
    }

    private fun activateTab(client: BrowserExtensionBridgeClient, command: JsonObject, owned: ConcurrentHashMap<String, Claim>): JsonObject {
        val ref = command.string("tabId") ?: return error("ref_not_found", "Missing tabId", false)
        val claim = owned[ref] ?: return error("ref_not_found", "Tab is not controlled by this session", false)
        val info = client.request("tabs.activate", obj("tabId" to JsonPrimitive(claim.numericTabId))).asObject()
        markSelected(owned, ref)
        return buildJsonObject { put("ok", true); put("tab", tabView(info, ref)) }
    }

    private fun navigate(client: BrowserExtensionBridgeClient, command: JsonObject, owned: ConcurrentHashMap<String, Claim>): JsonObject {
        val claim = findClaim(command, owned) ?: return error("ref_not_found", "Tab is not controlled by this session", false)
        val url = command.string("url") ?: return error("execution_error", "navigate requires url", false)
        if (!isAllowedUrl(url)) return error("navigation_blocked", "Chrome does not allow navigating to this URL", false)
        debugger(client, claim, "Page.navigate", obj("url" to JsonPrimitive(url)))
        return buildJsonObject {
            put("ok", true)
            put("tab", buildJsonObject {
                put("tabId", command.string("tabId") ?: "$CLAIM_PREFIX${claim.numericTabId}")
                put("url", url); put("title", ""); put("viewport", buildJsonObject { put("width", 1280); put("height", 900) }); put("active", true); put("lifecycle", "active")
            })
        }
    }

    private fun tabCommand(client: BrowserExtensionBridgeClient, method: String, command: JsonObject, owned: ConcurrentHashMap<String, Claim>): JsonObject {
        val claim = findClaim(command, owned) ?: return error("ref_not_found", "Tab is not controlled by this session", false)
        return when (method) {
            "screenshot" -> {
                val result = debugger(client, claim, "Page.captureScreenshot", obj("format" to JsonPrimitive("png")))
                result.string("data")?.let { base64 -> buildJsonObject { put("ok", true); put("image", obj("base64" to JsonPrimitive(base64), "mimeType" to JsonPrimitive("image/png"))) } }
                    ?: error("renderer_unreachable", "Screenshot data missing", true)
            }
            "getState" -> cmdGetState(client, claim)
            "snapshot" -> cmdSnapshot(client, claim)
            "evaluate" -> cmdEvaluate(client, claim, command)
            "click" -> cmdClick(client, claim, command)
            "fill" -> cmdFill(client, claim, command)
            "type" -> cmdType(client, claim, command)
            "press" -> cmdPress(client, claim, command)
            "hover" -> cmdHover(client, claim, command)
            "waitFor" -> cmdWaitFor(client, claim, command)
            "scroll" -> cmdScroll(client, claim, command)
            "back" -> cmdHistoryStep(client, claim, -1)
            "forward" -> cmdHistoryStep(client, claim, 1)
            "reload" -> {
                cdpCommand(client, claim, "Page.reload")
                ok()
            }
            "select" -> cmdSelect(client, claim, command)
            "check" -> cmdCheck(client, claim, command)
            "drag" -> cmdDrag(client, claim, command)
            "cuaScroll" -> cmdCuaScroll(client, claim, command)
            "domCuaScroll" -> cmdDomCuaScroll(client, claim, command)
            "cuaKeypress" -> cmdCuaKeypress(client, claim, command)
            "cuaDrag" -> cmdCuaDrag(client, claim, command)
            "elementInfo" -> cmdElementInfo(client, claim, command)
            "playwright" -> cmdPlaywright(client, claim, command)
            "getDialog" -> cmdGetDialog(claim)
            "handleDialog" -> cmdHandleDialog(client, claim, command)
            else -> {
                val cdp = toCdp(method, command)
                debugger(client, claim, cdp.first, cdp.second)
                ok()
            }
        }
    }

    private fun playwrightWaitTimeout(command: JsonObject): JsonObject {
        val timeoutMs = command.string("timeoutMs")?.toLongOrNull() ?: 0L
        if (timeoutMs > 0) Thread.sleep(timeoutMs.coerceAtMost(30_000))
        return ok()
    }

    // ============ CDP evaluate / direct tab commands ============

    private class EvaluateFailure(message: String) : RuntimeException(message)

    private fun exceptionMessage(details: JsonElement): String {
        val obj = details as? JsonObject ?: return details.toString()
        val exc = obj["exception"] as? JsonObject
        return exc?.string("description")
            ?: exc?.string("value")
            ?: obj.string("text")
            ?: obj.string("message")
            ?: "JavaScript exception"
    }

    /** Runtime.evaluate 原始响应；页面 JS 异常 / 目标不可用显式抛错，绝不假成功。 */
    private fun evaluateRaw(client: BrowserExtensionBridgeClient, claim: Claim, expression: String, awaitPromise: Boolean = false): JsonObject {
        val response = cdpCommand(client, claim, "Runtime.evaluate", buildJsonObject {
            put("expression", expression)
            put("returnByValue", true)
            if (awaitPromise) put("awaitPromise", true)
        })
        if (response.string("dialogPending") == "true") {
            throw EvaluateFailure("JS dialog opened during evaluate; call getDialog/handleDialog first")
        }
        response["exceptionDetails"]?.let { throw EvaluateFailure(exceptionMessage(it)) }
        val result = response["result"] as? JsonObject
        if (result?.string("subtype") == "error") {
            throw EvaluateFailure(result.string("description") ?: "JavaScript exception")
        }
        return response
    }

    private fun cdpValue(client: BrowserExtensionBridgeClient, claim: Claim, expression: String, awaitPromise: Boolean = false): JsonElement? =
        evaluateRaw(client, claim, expression, awaitPromise)["result"]?.jsonObject?.get("value")

    private fun cdpCommand(client: BrowserExtensionBridgeClient, claim: Claim, method: String, params: JsonObject = JsonObject(emptyMap())): JsonObject =
        debugger(client, claim, method, params)

    private fun cmdGetState(client: BrowserExtensionBridgeClient, claim: Claim): JsonObject {
        val state = cdpValue(client, claim, "({url:location.href,title:document.title,w:innerWidth,h:innerHeight})") as? JsonObject
            ?: return error("execution_error", "getState 返回非对象", false)
        return buildJsonObject {
            put("ok", true)
            put("state", buildJsonObject {
                put("url", state["url"] ?: JsonPrimitive(""))
                put("title", state["title"] ?: JsonPrimitive(""))
                put("canGoBack", false)
                put("canGoForward", false)
                state["w"]?.let { put("viewportWidth", it) }
                state["h"]?.let { put("viewportHeight", it) }
            })
        }
    }

    private fun cmdSnapshot(client: BrowserExtensionBridgeClient, claim: Claim): JsonObject {
        val value = cdpValue(client, claim, snapshotScript()) as? JsonObject ?: JsonObject(emptyMap())
        return buildJsonObject {
            put("ok", true)
            put("snapshot", buildJsonObject {
                put("url", value["url"] ?: JsonPrimitive(""))
                put("title", value["title"] ?: JsonPrimitive(""))
                put("elements", value["elements"] ?: JsonArray(emptyList()))
                put("truncated", value["truncated"] ?: JsonPrimitive(false))
            })
        }
    }

    /** evaluate：包 async try/catch 对齐 IAB；exceptionDetails/subtype=error/非对象均返回错误。 */
    private fun cmdEvaluate(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val expression = command.string("expression")
            ?: return error("execution_error", "evaluate 缺少 expression", false)
        val value = cdpValue(
            client,
            claim,
            "(async()=>{ try { const r = await (${expression}); return {ok:true, value:r}; } catch(e) { return {ok:false, error:String(e)}; } })()",
            awaitPromise = true,
        )
        val obj = value as? JsonObject
            ?: return error("execution_error", "非对象返回", false)
        return if (obj.string("ok") == "true") {
            buildJsonObject {
                put("ok", true)
                obj["value"]?.let { put("value", it) }
            }
        } else {
            error("execution_error", obj.string("error") ?: "evaluate 失败", false)
        }
    }

    private data class Rect(val x: Double, val y: Double, val w: Double, val h: Double, val centerX: Double, val centerY: Double)

    private fun rectOf(o: JsonObject): Rect {
        fun d(key: String) = o[key]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull() ?: 0.0
        return Rect(d("x"), d("y"), d("w"), d("h"), d("cx"), d("cy"))
    }

    private fun xpathRect(client: BrowserExtensionBridgeClient, claim: Claim, ref: String): Rect? {
        val v = cdpValue(
            client, claim,
            "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                "if(!e)return null;var r=e.getBoundingClientRect();" +
                "return {x:r.left,y:r.top,w:r.width,h:r.height,cx:r.left+r.width/2,cy:r.top+r.height/2};})()",
        )
        val o = v as? JsonObject ?: return null
        return rectOf(o)
    }

    private fun xpathFocus(client: BrowserExtensionBridgeClient, claim: Claim, ref: String): Boolean {
        val v = cdpValue(
            client, claim,
            "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                "if(!e)return {ok:false,error:'element not found'};e.focus();return {ok:true};})()",
        )
        return when (v) {
            is JsonObject -> v.string("ok") == "true"
            is JsonPrimitive -> v.booleanOrNull == true || v.contentOrNull == "true"
            else -> false
        }
    }

    private fun cmdClick(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref")
        val center: Pair<Double, Double> = if (ref != null) {
            val rect = xpathRect(client, claim, ref)
                ?: return error("ref_not_found", "ref 元素未找到: $ref", false)
            rect.centerX to rect.centerY
        } else {
            val x = command["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
            val y = command["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
            if (x == null || y == null) return error("execution_error", "click 需要 ref 或 x/y", false)
            x to y
        }
        val modifiers = modifierMask(command["modifiers"])
        val doubleClick = command.flag("doubleClick")
        if (doubleClick) {
            dispatchDoubleClick(client, claim, center.first, center.second, modifiers)
        } else {
            dispatchClick(client, claim, center.first, center.second, modifiers)
        }
        return ok()
    }

    private fun cmdFill(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref")
            ?: return error("execution_error", "fill 缺少 ref", false)
        val value = command.string("value")
            ?: return error("execution_error", "fill 缺少 value", false)
        val r = cdpValue(
            client, claim,
            "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                "if(!e)return {ok:false,error:'element not found'};e.focus();" +
                "if(e.isContentEditable){var g=document.createRange();g.selectNodeContents(e);var sl=window.getSelection();sl.removeAllRanges();sl.addRange(g);" +
                "if(!document.execCommand('insertText',false,${quote(value)})){e.textContent=${quote(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}return {ok:true};}" +
                "var p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype);" +
                "var s=Object.getOwnPropertyDescriptor(p,'value');if(s&&s.set)s.set.call(e,${quote(value)});else e.value=${quote(value)};" +
                "e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return {ok:true};})()",
        )
        return if ((r as? JsonObject)?.string("ok") == "true") {
            ok()
        } else {
            error("ref_not_found", "fill 目标未找到: $ref", false)
        }
    }

    private fun cmdType(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val text = command.string("text")
            ?: return error("execution_error", "type 缺少 text", false)
        command.string("ref")?.let { ref ->
            if (!xpathFocus(client, claim, ref)) return error("ref_not_found", "type 目标未找到: $ref", false)
        }
        cdpCommand(client, claim, "Input.insertText", obj("text" to JsonPrimitive(text)))
        return ok()
    }

    private fun cmdPress(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val key = command.string("key")
            ?: return error("execution_error", "press 缺少 key", false)
        command.string("ref")?.let { ref ->
            if (!xpathFocus(client, claim, ref)) return error("ref_not_found", "press 目标未找到: $ref", false)
        }
        val error = pressKeyNotation(client, claim, key, modifierMask(command["modifiers"]))
        if (error != null) return error("execution_error", error, false)
        return ok()
    }

    private fun cmdHover(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref")
        val center: Pair<Double, Double> = if (ref != null) {
            val rect = xpathRect(client, claim, ref)
                ?: return error("ref_not_found", "ref 元素未找到: $ref", false)
            rect.centerX to rect.centerY
        } else {
            val x = command["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
            val y = command["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
            if (x == null || y == null) return error("execution_error", "hover 需要 ref 或 x/y", false)
            x to y
        }
        cdpCommand(
            client, claim, "Input.dispatchMouseEvent",
            buildJsonObject {
                put("type", "mouseMoved")
                put("x", center.first)
                put("y", center.second)
                put("button", "left")
                put("pointerType", "mouse")
                put("modifiers", modifierMask(command["modifiers"]))
            },
        )
        return ok()
    }

    private fun cmdElementInfo(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref")
        if (ref != null) {
            val target = "document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue"
            val v = cdpValue(client, claim, elementInfoExpression(target)) as? JsonObject
                ?: return error("ref_not_found", "ref 元素未找到: $ref", false)
            return elementInfoResult(v, ref, ref)
        }
        val x = command["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
        val y = command["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()
        if (x == null || y == null) return error("execution_error", "elementInfo 缺少 x/y", false)
        val v = cdpValue(client, claim, elementInfoExpression("document.elementFromPoint($x,$y)")) as? JsonObject
            ?: return error("execution_error", "坐标 ($x,$y) 处无元素", false)
        return elementInfoResult(v, "", "")
    }

    private fun elementInfoExpression(targetExpr: String): String =
        "(function(){var e=${targetExpr};if(!e)return null;var r=e.getBoundingClientRect();" +
            "return {tag:e.tagName.toLowerCase(),name:e.getAttribute('aria-label')||(e.innerText||'').slice(0,80)," +
            "text:(e.innerText||'').slice(0,120),rect:{x:r.left,y:r.top,width:r.width,height:r.height}};})()"

    private fun elementInfoResult(o: JsonObject, ref: String, xpath: String): JsonObject = buildJsonObject {
        put("ok", true)
        put("element", buildJsonObject {
            put("ref", ref)
            put("tag", o["tag"] ?: JsonPrimitive(""))
            put("name", o["name"] ?: JsonPrimitive(""))
            put("text", o["text"] ?: JsonPrimitive(""))
            put("selector", "")
            put("xpath", xpath)
            put("rect", buildJsonObject {
                put("x", o["rect"]?.jsonObject?.get("x") ?: JsonPrimitive(0))
                put("y", o["rect"]?.jsonObject?.get("y") ?: JsonPrimitive(0))
                put("width", o["rect"]?.jsonObject?.get("width") ?: JsonPrimitive(0))
                put("height", o["rect"]?.jsonObject?.get("height") ?: JsonPrimitive(0))
            })
            put("inViewport", true)
        })
    }

    private fun dispatchClick(client: BrowserExtensionBridgeClient, claim: Claim, cx: Double, cy: Double, modifiers: Int) {
        for (type in listOf("mousePressed", "mouseReleased")) {
            cdpCommand(
                client, claim, "Input.dispatchMouseEvent",
                buildJsonObject {
                    put("type", type)
                    put("x", cx)
                    put("y", cy)
                    put("button", "left")
                    put("clickCount", 1)
                    put("pointerType", "mouse")
                    put("modifiers", modifiers)
                },
            )
        }
    }

    private fun dispatchDoubleClick(client: BrowserExtensionBridgeClient, claim: Claim, cx: Double, cy: Double, modifiers: Int) {
        for (type in listOf("mousePressed", "mouseReleased")) {
            cdpCommand(
                client, claim, "Input.dispatchMouseEvent",
                buildJsonObject {
                    put("type", type)
                    put("x", cx)
                    put("y", cy)
                    put("button", "left")
                    put("clickCount", 2)
                    put("pointerType", "mouse")
                    put("modifiers", modifiers)
                },
            )
        }
    }

    private fun modifierMask(element: JsonElement?): Int {
        val modifiers = element as? JsonArray ?: return 0
        val isMac = System.getProperty("os.name", "").lowercase().contains("mac")
        var mask = 0
        for (el in modifiers) {
            when (el.jsonPrimitive.contentOrNull) {
                "Alt" -> mask = mask or 1
                "Control" -> mask = mask or 2
                "ControlOrMeta" -> mask = mask or (if (isMac) 4 else 2)
                "Meta" -> mask = mask or 4
                "Shift" -> mask = mask or 8
            }
        }
        return mask
    }

    private data class KeySpec(val key: String, val code: String, val vk: Int, val text: String? = null)

    /** Resolve a Playwright/DOM key name to CDP key/code/windowsVirtualKeyCode. */
    private fun keySpec(raw: String, modifiers: Int): KeySpec {
        val lower = raw.lowercase()
        val shift = (modifiers and 8) != 0
        val commandMod = (modifiers and (1 or 2 or 4)) != 0
        when (lower) {
            "enter" -> return KeySpec("Enter", "Enter", 13)
            "tab" -> return KeySpec("Tab", "Tab", 9)
            "escape", "esc" -> return KeySpec("Escape", "Escape", 27)
            "backspace" -> return KeySpec("Backspace", "Backspace", 8)
            "delete" -> return KeySpec("Delete", "Delete", 46)
            "arrowdown" -> return KeySpec("ArrowDown", "ArrowDown", 40)
            "arrowup" -> return KeySpec("ArrowUp", "ArrowUp", 38)
            "arrowleft" -> return KeySpec("ArrowLeft", "ArrowLeft", 37)
            "arrowright" -> return KeySpec("ArrowRight", "ArrowRight", 39)
            "home" -> return KeySpec("Home", "Home", 36)
            "end" -> return KeySpec("End", "End", 35)
            "pageup" -> return KeySpec("PageUp", "PageUp", 33)
            "pagedown" -> return KeySpec("PageDown", "PageDown", 34)
            "insert" -> return KeySpec("Insert", "Insert", 45)
            "space", " " -> return KeySpec(" ", "Space", 32, if (commandMod) null else " ")
            "control" -> return KeySpec("Control", "ControlLeft", 17)
            "shift" -> return KeySpec("Shift", "ShiftLeft", 16)
            "alt", "option" -> return KeySpec("Alt", "AltLeft", 18)
            "meta", "command", "cmd" -> return KeySpec("Meta", "MetaLeft", 91)
        }
        if (lower.matches(Regex("f([1-9]|1[0-2])"))) {
            val n = lower.substring(1).toInt()
            return KeySpec("F$n", "F$n", 111 + n)
        }
        if (raw.length == 1) {
            val ch = raw[0]
            if (ch.isLetter()) {
                val upper = ch.uppercaseChar()
                val hasShift = shift || ch.isUpperCase()
                val keyName = if (hasShift) upper.toString() else lower
                val text = if (!commandMod) keyName else null
                return KeySpec(keyName, "Key$upper", upper.code, text)
            }
            if (ch.isDigit()) {
                return KeySpec(ch.toString(), "Digit$ch", ch.code, if (commandMod) null else ch.toString())
            }
            val punct = mapOf(
                '+' to KeySpec("+", "Equal", 187, if (commandMod) null else "+"),
                '-' to KeySpec("-", "Minus", 189, if (commandMod) null else "-"),
                '=' to KeySpec("=", "Equal", 187, if (commandMod) null else "="),
                '/' to KeySpec("/", "Slash", 191, if (commandMod) null else "/"),
                '.' to KeySpec(".", "Period", 190, if (commandMod) null else "."),
                ',' to KeySpec(",", "Comma", 188, if (commandMod) null else ","),
                ';' to KeySpec(";", "Semicolon", 186, if (commandMod) null else ";"),
                '\'' to KeySpec("'", "Quote", 222, if (commandMod) null else "'"),
                '[' to KeySpec("[", "BracketLeft", 219, if (commandMod) null else "["),
                ']' to KeySpec("]", "BracketRight", 221, if (commandMod) null else "]"),
                '\\' to KeySpec("\\", "Backslash", 220, if (commandMod) null else "\\"),
                '`' to KeySpec("`", "Backquote", 192, if (commandMod) null else "`"),
            )
            punct[ch]?.let { return it }
        }
        // KeyCode names such as "KeyA", "Digit1", "Numpad0".
        val codeMatch = Regex("^(Key([A-Za-z])|Digit([0-9]))$").matchEntire(raw)
        if (codeMatch != null) {
            val letter = codeMatch.groupValues[2]
            if (letter.isNotEmpty()) {
                return keySpec(if (shift) letter.uppercase() else letter.lowercase(), modifiers)
            }
            val digit = codeMatch.groupValues[3]
            return KeySpec(digit, raw, digit[0].code, if (commandMod) null else digit)
        }
        val fallback = raw.firstOrNull()?.uppercaseChar()?.code ?: 0
        return KeySpec(raw, raw, fallback)
    }

    /**
     * Accept either a single key ("a", "Enter", "Tab") or a Playwright chord
     * ("Control+a", "Shift+Tab", "Control+Shift+K"), holding modifiers around the final key.
     */
    private fun pressKeyNotation(client: BrowserExtensionBridgeClient, claim: Claim, notation: String, extraModifiers: Int): String? {
        val keys = when {
            notation == "+" -> listOf("+")
            // "Control++" means Control plus the "+" key itself.
            notation.endsWith("++") -> notation.dropLast(2).split('+').filter { it.isNotEmpty() } + "+"
            else -> notation.split('+').filter { it.isNotEmpty() }
        }
        if (keys.size <= 1) {
            pressKey(client, claim, keys.firstOrNull() ?: notation, extraModifiers)
            return null
        }
        val isMac = System.getProperty("os.name", "").lowercase().contains("mac")
        val norm = keys.map {
            when {
                it == "ControlOrMeta" && isMac -> "Meta"
                it == "ControlOrMeta" -> "Control"
                else -> it
            }
        }
        val mods = norm.dropLast(1)
        val finalKey = norm.lastOrNull().orEmpty()
        if (finalKey.isEmpty()) return "按键组合缺少主键: $notation"
        var mask = extraModifiers
        val held = ArrayList<ModKeySpec>()
        for (m in mods) {
            val spec = modKeySpec(m) ?: return "不支持的修饰键: $m"
            mask = mask or modKeyBit(m)
            dispatchModifier(client, claim, "keyDown", spec, mask)
            held += spec
        }
        val finalSpec = modKeySpec(finalKey)
        if (finalSpec != null) {
            val m = mask or modKeyBit(finalKey)
            dispatchModifier(client, claim, "keyDown", finalSpec, m)
            dispatchModifier(client, claim, "keyUp", finalSpec, m)
        } else {
            pressKey(client, claim, finalKey, mask)
        }
        var remaining = mask
        for (spec in held.asReversed()) {
            val bit = modKeyBit(spec.key)
            dispatchModifier(client, claim, "keyUp", spec, remaining)
            remaining = remaining and bit.inv()
        }
        return null
    }

    private fun pressKey(client: BrowserExtensionBridgeClient, claim: Claim, key: String, modifiers: Int) {
        val lower = key.lowercase()
        val spec = keySpec(key, modifiers)
        val down = buildJsonObject {
            put("type", "keyDown")
            put("key", spec.key)
            put("code", spec.code)
            put("windowsVirtualKeyCode", spec.vk)
            put("nativeVirtualKeyCode", spec.vk)
            put("modifiers", modifiers)
            spec.text?.let { put("text", it); put("unmodifiedText", it) }
        }
        cdpCommand(client, claim, "Input.dispatchKeyEvent", down)
        val up = buildJsonObject {
            put("type", "keyUp")
            put("key", spec.key)
            put("code", spec.code)
            put("windowsVirtualKeyCode", spec.vk)
            put("nativeVirtualKeyCode", spec.vk)
            put("modifiers", modifiers)
        }
        cdpCommand(client, claim, "Input.dispatchKeyEvent", up)
        if (lower == "enter") {
            cdpCommand(
                client, claim, "Input.dispatchKeyEvent",
                buildJsonObject { put("type", "char"); put("text", "\r"); put("modifiers", modifiers) },
            )
        }
    }

    // ============ CUA 坐标族 / 输入命令（与 IAB 后端同语义） ============

    private fun numberArg(command: JsonObject, key: String): Double? =
        command[key]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()

    private fun wheelAt(
        client: BrowserExtensionBridgeClient,
        claim: Claim,
        x: Double,
        y: Double,
        scrollX: Double,
        scrollY: Double,
        modifiers: Int,
    ) {
        cdpCommand(
            client, claim, "Input.dispatchMouseEvent",
            buildJsonObject {
                put("type", "mouseMoved")
                put("x", x)
                put("y", y)
                put("pointerType", "mouse")
                put("modifiers", modifiers)
            },
        )
        cdpCommand(
            client, claim, "Input.dispatchMouseEvent",
            buildJsonObject {
                put("type", "mouseWheel")
                put("x", x)
                put("y", y)
                put("deltaX", scrollX)
                put("deltaY", scrollY)
                put("modifiers", modifiers)
            },
        )
    }

    private fun cmdCuaScroll(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val x = numberArg(command, "x") ?: return error("execution_error", "cuaScroll 缺少 x", false)
        val y = numberArg(command, "y") ?: return error("execution_error", "cuaScroll 缺少 y", false)
        val scrollX = numberArg(command, "scrollX") ?: 0.0
        val scrollY = numberArg(command, "scrollY") ?: 0.0
        wheelAt(client, claim, x, y, scrollX, scrollY, modifierMask(command["modifiers"]))
        return ok()
    }

    private fun cmdDomCuaScroll(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val nodeId = command.string("nodeId")
        val scrollX = numberArg(command, "scrollX") ?: 0.0
        val scrollY = numberArg(command, "scrollY") ?: 0.0
        val center: Pair<Double, Double> = if (nodeId != null) {
            val rect = xpathRect(client, claim, nodeId)
                ?: return error("ref_not_found", "nodeId 元素未找到: $nodeId", false)
            rect.centerX to rect.centerY
        } else {
            val v = cdpValue(
                client, claim,
                "({x:window.innerWidth/2,y:window.innerHeight/2})",
            ) as? JsonObject
            (v?.string("x")?.toDoubleOrNull() ?: 0.0) to (v?.string("y")?.toDoubleOrNull() ?: 0.0)
        }
        wheelAt(client, claim, center.first, center.second, scrollX, scrollY, 0)
        return ok()
    }

    private data class ModKeySpec(val key: String, val code: String, val vk: Int)

    private fun modKeySpec(name: String): ModKeySpec? = when (name) {
        "Control", "Ctrl" -> ModKeySpec("Control", "ControlLeft", 0x11)
        "Shift" -> ModKeySpec("Shift", "ShiftLeft", 0x10)
        "Alt", "Option" -> ModKeySpec("Alt", "AltLeft", 0x12)
        "Meta", "Command", "Cmd" -> ModKeySpec("Meta", "MetaLeft", 0x5B)
        else -> null
    }

    private fun modKeyBit(name: String): Int = when (name) {
        "Alt", "Option" -> 1
        "Control", "Ctrl" -> 2
        "Meta", "Command", "Cmd" -> 4
        "Shift" -> 8
        else -> 0
    }

    private fun dispatchModifier(client: BrowserExtensionBridgeClient, claim: Claim, type: String, spec: ModKeySpec, modifiers: Int) {
        cdpCommand(
            client, claim, "Input.dispatchKeyEvent",
            buildJsonObject {
                put("type", type)
                put("key", spec.key)
                put("code", spec.code)
                put("windowsVirtualKeyCode", spec.vk)
                put("nativeVirtualKeyCode", spec.vk)
                put("modifiers", modifiers)
            },
        )
    }

    /** cuaKeypress：组合键（末位为击键键、其余按住；逐键真实 keyDown/keyUp，不压成末键+bitmask）*/
    private fun cmdCuaKeypress(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val keys = (command["keys"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            ?.takeIf { it.isNotEmpty() }
            ?: return error("execution_error", "cuaKeypress 缺少 keys", false)
        val isMac = System.getProperty("os.name", "").lowercase().contains("mac")
        val norm = keys.map {
            when {
                it == "ControlOrMeta" && isMac -> "Meta"
                it == "ControlOrMeta" -> "Control"
                else -> it
            }
        }
        val mods = norm.dropLast(1)
        val finalKey = norm.last()
        var mask = 0
        for (m in mods) {
            val spec = modKeySpec(m) ?: return error("execution_error", "cuaKeypress 不支持的修饰键: $m", false)
            mask = mask or modKeyBit(m)
            dispatchModifier(client, claim, "keyDown", spec, mask)
        }
        val finalSpec = modKeySpec(finalKey)
        if (finalSpec != null) {
            val m = mask or modKeyBit(finalKey)
            dispatchModifier(client, claim, "keyDown", finalSpec, m)
            dispatchModifier(client, claim, "keyUp", finalSpec, m)
        } else {
            pressKey(client, claim, finalKey, mask)
        }
        var remaining = mask
        for (m in mods.asReversed()) {
            val spec = modKeySpec(m) ?: continue
            dispatchModifier(client, claim, "keyUp", spec, remaining)
            remaining = remaining and modKeyBit(m).inv()
        }
        return ok()
    }

    private fun mouseDrag(
        client: BrowserExtensionBridgeClient,
        claim: Claim,
        from: Pair<Double, Double>,
        to: Pair<Double, Double>,
        steps: Int,
        modifiers: Int,
    ) {
        fun mouse(type: String, x: Double, y: Double, clickCount: Int? = null) {
            cdpCommand(
                client, claim, "Input.dispatchMouseEvent",
                buildJsonObject {
                    put("type", type)
                    put("x", x)
                    put("y", y)
                    put("button", "left")
                    clickCount?.let { put("clickCount", it) }
                    put("pointerType", "mouse")
                    put("modifiers", modifiers)
                },
            )
        }
        mouse("mousePressed", from.first, from.second, 1)
        for (i in 1..steps) {
            val t = i.toDouble() / steps
            mouse("mouseMoved", from.first + (to.first - from.first) * t, from.second + (to.second - from.second) * t)
            Thread.sleep(16)
        }
        mouse("mouseReleased", to.first, to.second, 1)
    }

    private fun cmdCuaDrag(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val path = (command["path"] as? JsonArray)?.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val px = numberArg(o, "x") ?: return@mapNotNull null
            val py = numberArg(o, "y") ?: return@mapNotNull null
            px to py
        }?.takeIf { it.isNotEmpty() }
            ?: return error("execution_error", "cuaDrag 缺少 path（至少一个坐标点）", false)
        val modifiers = modifierMask(command["modifiers"])
        fun mouse(type: String, x: Double, y: Double, clickCount: Int? = null) {
            cdpCommand(
                client, claim, "Input.dispatchMouseEvent",
                buildJsonObject {
                    put("type", type)
                    put("x", x)
                    put("y", y)
                    put("button", "left")
                    clickCount?.let { put("clickCount", it) }
                    put("pointerType", "mouse")
                    put("modifiers", modifiers)
                },
            )
        }
        val first = path.first()
        mouse("mousePressed", first.first, first.second, 1)
        for (i in 1 until path.size) {
            val from = path[i - 1]
            val to = path[i]
            val steps = 4
            for (s in 1..steps) {
                val t = s.toDouble() / steps
                mouse("mouseMoved", from.first + (to.first - from.first) * t, from.second + (to.second - from.second) * t)
                Thread.sleep(16)
            }
        }
        val last = path.last()
        mouse("mouseReleased", last.first, last.second, 1)
        return ok()
    }

    private fun cmdDrag(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val fromRef = command.string("fromRef")
        val toRef = command.string("toRef")
        val fromObj = command["from"] as? JsonObject
        val toObj = command["to"] as? JsonObject
        val from: Pair<Double, Double> = when {
            fromRef != null -> xpathRect(client, claim, fromRef)?.let { it.centerX to it.centerY }
                ?: return error("ref_not_found", "fromRef 元素未找到: $fromRef", false)
            fromObj != null -> {
                val x = numberArg(fromObj, "x") ?: return error("execution_error", "drag from.x 缺少", false)
                val y = numberArg(fromObj, "y") ?: return error("execution_error", "drag from.y 缺少", false)
                x to y
            }
            else -> return error("execution_error", "drag 需要 fromRef 或 from", false)
        }
        val to: Pair<Double, Double> = when {
            toRef != null -> xpathRect(client, claim, toRef)?.let { it.centerX to it.centerY }
                ?: return error("ref_not_found", "toRef 元素未找到: $toRef", false)
            toObj != null -> {
                val x = numberArg(toObj, "x") ?: return error("execution_error", "drag to.x 缺少", false)
                val y = numberArg(toObj, "y") ?: return error("execution_error", "drag to.y 缺少", false)
                x to y
            }
            else -> return error("execution_error", "drag 需要 toRef 或 to", false)
        }
        mouseDrag(client, claim, from, to, 10, modifierMask(command["modifiers"]))
        return ok()
    }

    private fun cmdSelect(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref") ?: return error("execution_error", "select 缺少 ref", false)
        val values = (command["values"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            ?.takeIf { it.isNotEmpty() }
            ?: return error("execution_error", "select 缺少 values（至少一项）", false)
        val valuesJson = "[" + values.joinToString(",") { quote(it) } + "]"
        val r = cdpValue(
            client, claim,
            "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                "if(!e)return {ok:false,error:'element not found'};" +
                "if(e.tagName!=='SELECT')return {ok:false,error:'not a select element: '+e.tagName};" +
                "var values=$valuesJson;" +
                "var d=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');" +
                "if(e.multiple){for(var i=0;i<e.options.length;i++){e.options[i].selected=values.indexOf(e.options[i].value)>=0;}}" +
                "else{var v=values[values.length-1];if(d&&d.set)d.set.call(e,v);else e.value=v;}" +
                "e.dispatchEvent(new Event('input',{bubbles:true}));" +
                "e.dispatchEvent(new Event('change',{bubbles:true}));" +
                "return {ok:true};})()",
        )
        val obj = r as? JsonObject
        return if (obj?.string("ok") == "true") {
            ok()
        } else {
            error("ref_not_found", obj?.string("error") ?: "select 失败: $ref", false)
        }
    }

    private fun cmdCheck(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref") ?: return error("execution_error", "check 缺少 ref", false)
        val checked = command.flagOrNull("checked") ?: true
        val current = cdpValue(
            client, claim,
            "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                "if(!e)return {ok:false,error:'element not found'};" +
                "var t=(e.getAttribute('type')||'').toLowerCase();" +
                "if(t!=='checkbox'&&t!=='radio')return {ok:false,error:'not a checkbox or radio: '+e.tagName+':'+t};" +
                "return {ok:true,checked:e.checked===true};})()",
        )
        val obj = current as? JsonObject
        if (obj?.string("ok") != "true") {
            return error("ref_not_found", obj?.string("error") ?: "check 目标未找到: $ref", false)
        }
        val isChecked = obj["checked"]?.jsonPrimitive?.booleanOrNull == true
        if (isChecked == checked) return ok()
        val rect = xpathRect(client, claim, ref)
            ?: return error("ref_not_found", "ref 元素未找到: $ref", false)
        dispatchClick(client, claim, rect.centerX, rect.centerY, 0)
        return ok()
    }

    private fun cmdScroll(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val ref = command.string("ref")
        if (ref != null) {
            cdpValue(
                client, claim,
                "(function(){var e=document.evaluate(${quote(ref)},document,null,9,null).singleNodeValue;" +
                    "if(e)e.scrollIntoView({block:'center'});return true;})()",
            )
            return ok()
        }
        val x = numberArg(command, "x") ?: 0.0
        val y = numberArg(command, "y") ?: 0.0
        cdpValue(client, claim, "(function(){window.scrollBy($x,$y);return true;})()")
        return ok()
    }

    private fun cmdWaitFor(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val timeoutMs = command.string("timeoutMs")?.toLongOrNull() ?: 5000L
        val selector = command.string("selector")
        val text = command.string("text")
        val textGone = command.string("textGone")
        if (selector == null && text == null && textGone == null) {
            return error("execution_error", "waitFor 需要 selector/text/textGone 之一", false)
        }
        val v = cdpValue(
            client, claim,
            "(async function(){var deadline=Date.now()+$timeoutMs;" +
                "while(Date.now()<deadline){var pass=true;" +
                (if (selector != null) "if(!document.querySelector(${quote(selector)}))pass=false;" else "") +
                (if (text != null) "if(document.body.innerText.indexOf(${quote(text)})<0)pass=false;" else "") +
                (if (textGone != null) "if(document.body.innerText.indexOf(${quote(textGone)})>=0)pass=false;" else "") +
                "if(pass)return {ok:true};await new Promise(function(r){setTimeout(r,150);});}" +
                "return {ok:false,error:'timeout after '+$timeoutMs+'ms'};})()",
            awaitPromise = true,
        )
        return if ((v as? JsonObject)?.string("ok") == "true") {
            ok()
        } else {
            error("timeout", (v as? JsonObject)?.string("error") ?: "waitFor 超时", false)
        }
    }

    private fun cmdHistoryStep(client: BrowserExtensionBridgeClient, claim: Claim, delta: Int): JsonObject {
        val history = cdpCommand(client, claim, "Page.getNavigationHistory")
        val current = history.int("currentIndex") ?: return ok()
        val entries = history["entries"] as? JsonArray ?: return ok()
        val target = current + delta
        if (target !in entries.indices) return ok()
        val entry = entries[target] as? JsonObject ?: return ok()
        val entryId = entry.int("id") ?: return ok()
        cdpCommand(client, claim, "Page.navigateToHistoryEntry", obj("entryId" to JsonPrimitive(entryId)))
        return ok()
    }

    // ============ JS dialogs (CDP events from Page.javascriptDialogOpening) ============

    private fun cmdGetDialog(claim: Claim): JsonObject {
        val dialog = pendingDialogs[dialogKey(claim)]
        return buildJsonObject {
            put("ok", true)
            if (dialog != null) {
                put("dialog", buildJsonObject {
                    put("type", dialog.type)
                    put("message", dialog.message)
                    dialog.defaultPrompt?.let { put("defaultPrompt", it) }
                })
            }
        }
    }

    private fun cmdHandleDialog(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val accept = command["accept"]?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull()
            ?: return error("execution_error", "handleDialog 缺少 accept", false)
        val dialog = pendingDialogs[dialogKey(claim)]
            ?: return error("execution_error", "无挂起的对话框（tabId=${claim.numericTabId}）", false)
        val params = buildJsonObject {
            put("accept", accept)
            command.string("promptText")?.let { put("promptText", it) }
        }
        return try {
            debugger(client, claim, "Page.handleJavaScriptDialog", params, allowDialog = true)
            pendingDialogs.remove(dialogKey(claim), dialog)
            ok()
        } catch (e: Exception) {
            pendingDialogs.remove(dialogKey(claim), dialog)
            error("execution_error", e.message ?: "handleDialog 失败", false)
        }
    }

    // ============ Playwright passthrough (standard command.action) ============

    private fun cmdPlaywright(client: BrowserExtensionBridgeClient, claim: Claim, command: JsonObject): JsonObject {
        val action = command["action"] as? JsonObject
            ?: return error("execution_error", "playwright 缺少 action", false)
        val name = action.string("name")
            ?: return error("execution_error", "playwright action 缺少 name", false)
        return when (name) {
            "domSnapshot" -> pwOkValue(cdpValue(client, claim, ZCodeBrowserExecutor.PW_ARIA_SNAPSHOT_SCRIPT) ?: JsonPrimitive(""))
            "elementInfo" -> pwElementInfo(client, claim, action)
            "elementScreenshot" -> pwElementScreenshot(client, claim, action)
            "evaluate" -> pwEvaluate(client, claim, action)
            "waitForLoadState" -> pwWaitForLoadState(client, claim, action)
            "waitForURL" -> pwWaitForUrl(client, claim, action)
            "locator" -> pwLocator(client, claim, action)
            "waitForEvent", "downloadPath", "fileChooserSetFiles" -> pwUnavailable(name)
            else -> pwUnavailable(name)
        }
    }

    private fun pwUnavailable(what: String): JsonObject = error(
        "capability_unsupported",
        "Playwright action '$what' is not supported by the Chrome extension backend",
        false,
    )

    private fun pwTimeoutMs(action: JsonObject): Long =
        action.string("timeoutMs")?.toLongOrNull() ?: 3000L

    private fun pwOkValue(value: JsonElement?): JsonObject = buildJsonObject {
        put("ok", true)
        value?.let { put("value", it) }
    }

    private fun pwErrorResult(message: String, code: String = "execution_error"): JsonObject =
        error(code, message, false)

    private fun pwElementInfo(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val x = action.string("x")?.toDoubleOrNull()
            ?: return error("execution_error", "elementInfo 缺少 x", false)
        val y = action.string("y")?.toDoubleOrNull()
            ?: return error("execution_error", "elementInfo 缺少 y", false)
        val includeAll = action.flag("includeNonInteractable")
        val v = cdpValue(
            client, claim,
            "(function(){var out=[];var els=document.elementsFromPoint($x,$y);" +
                "var INTER='a[href],button,input,textarea,select,[role],[onclick],[tabindex],summary,label';" +
                "for(var i=0;i<els.length&&i<12;i++){var e=els[i];" +
                "if(!${includeAll}&&!e.matches(INTER))continue;" +
                "var r=e.getBoundingClientRect();" +
                "out.push({tag:e.tagName.toLowerCase(),name:(e.getAttribute('aria-label')||e.innerText||'').trim().slice(0,80)," +
                "text:(e.innerText||'').trim().slice(0,120)," +
                "rect:{x:r.left,y:r.top,width:r.width,height:r.height}});}" +
                "return out;})()",
        )
        return pwOkValue(v ?: JsonArray(emptyList()))
    }

    private fun pwElementScreenshot(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val x = action.string("x")?.toDoubleOrNull()
            ?: return error("execution_error", "elementScreenshot 缺少 x", false)
        val y = action.string("y")?.toDoubleOrNull()
            ?: return error("execution_error", "elementScreenshot 缺少 y", false)
        val v = cdpValue(
            client, claim,
            "(function(){var e=document.elementFromPoint($x,$y);if(!e)return null;var r=e.getBoundingClientRect();" +
                "return {x:r.left,y:r.top,w:r.width,h:r.height};})()",
        )
        val o = v as? JsonObject ?: return error("execution_error", "坐标 ($x,$y) 处无元素", false)
        val result = cdpCommand(client, claim, "Page.captureScreenshot", obj("format" to JsonPrimitive("png")))
        val base64 = result.string("data")
            ?: return error("renderer_unreachable", "Screenshot data missing", true)
        val rx = (o.string("x")?.toDoubleOrNull() ?: 0.0).toInt()
        val ry = (o.string("y")?.toDoubleOrNull() ?: 0.0).toInt()
        val rw = (o.string("w")?.toDoubleOrNull() ?: 0.0).toInt().coerceAtLeast(1)
        val rh = (o.string("h")?.toDoubleOrNull() ?: 0.0).toInt().coerceAtLeast(1)
        val cropped = cropPngBase64(base64, rx, ry, rw, rh)
        return buildJsonObject {
            put("ok", true)
            put("image", buildJsonObject {
                put("base64", cropped)
                put("mimeType", "image/png")
            })
        }
    }

    private fun cropPngBase64(base64: String, x: Int, y: Int, w: Int, h: Int): String = try {
        val img = javax.imageio.ImageIO.read(java.io.ByteArrayInputStream(java.util.Base64.getDecoder().decode(base64)))
        val cx = x.coerceIn(0, img.width - 1)
        val cy = y.coerceIn(0, img.height - 1)
        val cw = w.coerceIn(1, img.width - cx)
        val ch = h.coerceIn(1, img.height - cy)
        val baos = java.io.ByteArrayOutputStream()
        javax.imageio.ImageIO.write(img.getSubimage(cx, cy, cw, ch), "png", baos)
        java.util.Base64.getEncoder().encodeToString(baos.toByteArray())
    } catch (e: Exception) {
        log.warn("[browser-extension] elementScreenshot crop failed, falling back to full image: ${e.message}")
        base64
    }

    private fun pwEvaluate(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val expression = action.string("expression")
            ?: return error("execution_error", "playwright evaluate 缺少 expression", false)
        val kind = action.string("expressionKind") ?: "string"
        val timeout = pwTimeoutMs(action)
        val argJson = action["arg"]?.let { Json.encodeToString(JsonElement.serializer(), it) } ?: "null"
        val call0 = if (kind == "function") "(${expression})(${argJson})" else "(${expression})"
        val value = cdpValue(
            client, claim,
            "(async function(){var p=Promise.resolve().then(function(){return " + call0 + ";});" +
                "var t=new Promise(function(_,rej){setTimeout(function(){rej(new Error('timeout after ' + $timeout + 'ms'));},$timeout);});" +
                "try{var r=await Promise.race([p,t]);return {ok:true,value:r};}" +
                "catch(e){return {ok:false,error:String(e)};}})()",
            awaitPromise = true,
        ) as? JsonObject ?: return pwErrorResult("evaluate 非对象返回")
        return if (value.string("ok") == "true") {
            pwOkValue(value["value"])
        } else {
            val reason = value.string("error") ?: "evaluate 失败"
            log.info(
                "[browser-extension] playwright evaluate failed: $reason " +
                    "kind=$kind timeoutMs=$timeout expr=${expression.replace('\n', ' ').take(160)}",
            )
            pwErrorResult(reason)
        }
    }

    private fun pwWaitForLoadState(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val state = action.string("state") ?: "load"
        if (state == "networkidle") {
            return error("execution_error", "playwright_wait_for_load_state does not support networkidle", false)
        }
        val timeout = pwTimeoutMs(action)
        val want = if (state == "domcontentloaded") "'interactive','complete'" else "'complete'"
        val v = cdpValue(
            client, claim,
            "(async function(){var want=[$want];var deadline=Date.now()+$timeout;" +
                "while(Date.now()<deadline){if(want.indexOf(document.readyState)>=0)return {ok:true};" +
                "await new Promise(function(r){setTimeout(r,100);});}" +
                "return {ok:false,error:'timeout: readyState='+document.readyState};})()",
            awaitPromise = true,
        )
        return if ((v as? JsonObject)?.string("ok") == "true") {
            ok()
        } else {
            pwErrorResult((v as? JsonObject)?.string("error") ?: "waitForLoadState 超时", "timeout")
        }
    }

    private fun pwWaitForUrl(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val url = action.string("url")
            ?: return error("execution_error", "waitForURL 缺少 url", false)
        if (action.string("waitUntil") == "networkidle") {
            return error("execution_error", "playwright_wait_for_url does not support networkidle", false)
        }
        val timeout = pwTimeoutMs(action)
        val v = cdpValue(
            client, claim,
            "(async function(){var deadline=Date.now()+$timeout;" +
                "while(Date.now()<deadline){var u=location.href;" +
                "if(u===${quote(url)}||u.indexOf(${quote(url)})===0)return {ok:true};" +
                "await new Promise(function(r){setTimeout(r,100);});}" +
                "return {ok:false,error:'timeout: url='+location.href};})()",
            awaitPromise = true,
        )
        return if ((v as? JsonObject)?.string("ok") == "true") {
            ok()
        } else {
            pwErrorResult((v as? JsonObject)?.string("error") ?: "waitForURL 超时", "timeout")
        }
    }

    private fun pwLocator(client: BrowserExtensionBridgeClient, claim: Claim, action: JsonObject): JsonObject {
        val selector = action.string("selector")
            ?: return error("execution_error", "locator 缺少 selector", false)
        val op = action.string("operation")
            ?: return error("execution_error", "locator 缺少 operation", false)
        val timeout = pwTimeoutMs(action)
        val engine = ZCodeBrowserExecutor.PW_SELECTOR_ENGINE
        val selJson = quote(selector)

        fun queryFirstRectOnce(): Rect? {
            val v = cdpValue(
                client, claim,
                "(function(){" + engine + "var els=__pwq(" + selJson + ");" +
                    "if(!els.length)return null;var e=els[0];var r=e.getBoundingClientRect();" +
                    "if((r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth)&&e.scrollIntoView){" +
                    "e.scrollIntoView({block:'center',inline:'center'});r=e.getBoundingClientRect();}" +
                    "return {x:r.left,y:r.top,w:r.width,h:r.height,cx:r.left+r.width/2,cy:r.top+r.height/2};})()",
            )
            val o = v as? JsonObject ?: return null
            return rectOf(o)
        }

        fun queryFirstRect(): Rect? {
            val deadline = System.currentTimeMillis() + timeout
            var rect = queryFirstRectOnce()
            while (rect == null && System.currentTimeMillis() < deadline) {
                Thread.sleep(120)
                rect = queryFirstRectOnce()
            }
            return rect
        }

        fun queryRead(readExpr: String, firstOnly: Boolean): JsonElement? = cdpValue(
            client, claim,
            "(function(){" + engine + "var els=__pwq(" + selJson + ");" +
                "if(!els.length)return null;" +
                (if (firstOnly) "var EL=els[0];return " + readExpr + ";"
                else "var out=[];for(var i=0;i<els.length;i++){var EL=els[i];out.push(" + readExpr + ");}return out;") +
                "})()",
        )

        return when (op) {
            "count" -> pwOkValue(
                cdpValue(
                    client, claim,
                    "(function(){" + engine + "return __pwq(" + selJson + ").length;})()",
                )?.takeUnless { it is JsonNull } ?: JsonPrimitive(0),
            )

            "click", "dblclick" -> {
                val rect = queryFirstRect()
                    ?: return pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                val modifiers = modifierMask(action["modifiers"])
                if (op == "dblclick") {
                    dispatchDoubleClick(client, claim, rect.centerX, rect.centerY, modifiers)
                } else {
                    dispatchClick(client, claim, rect.centerX, rect.centerY, modifiers)
                }
                ok()
            }

            "fill" -> {
                val value = action.string("value")
                    ?: return error("execution_error", "locator fill 缺少 value", false)
                val r = cdpValue(
                    client, claim,
                    "(function(){" + engine + "var els=__pwq(" + selJson + ");" +
                        "if(!els.length)return {ok:false,error:'no match'};var e=els[0];e.focus();" +
                        "if(e.isContentEditable){var g=document.createRange();g.selectNodeContents(e);var sl=window.getSelection();sl.removeAllRanges();sl.addRange(g);if(!document.execCommand('insertText',false," + quote(value) + ")){e.textContent=" + quote(value) + ";e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}return {ok:true};}" +
                        "var p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype);" +
                        "var s=Object.getOwnPropertyDescriptor(p,'value');" +
                        "if(s&&s.set)s.set.call(e," + quote(value) + ");else e.value=" + quote(value) + ";" +
                        "e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));" +
                        "return {ok:true};})()",
                )
                val filled = (r as? JsonObject)?.get("ok")?.jsonPrimitive?.let {
                    it.booleanOrNull == true || it.contentOrNull == "true"
                } == true
                if (filled) {
                    ok()
                } else {
                    pwErrorResult("locator fill 未匹配到元素: $selector", "ref_not_found")
                }
            }

            "press" -> {
                val key = action.string("value") ?: action.string("key")
                    ?: return error("execution_error", "locator press 缺少 key", false)
                val focused = cdpValue(
                    client, claim,
                    "(function(){" + engine + "var els=__pwq(" + selJson + ");" +
                        "if(!els.length)return {ok:false,error:'no match'};els[0].focus();return {ok:true};})()",
                )
                val focusedOk = when (focused) {
                    is JsonObject -> focused.string("ok") == "true"
                    is JsonPrimitive -> focused.booleanOrNull == true || focused.contentOrNull == "true"
                    else -> false
                }
                if (!focusedOk) return pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                val error = pressKeyNotation(client, claim, key, modifierMask(action["modifiers"]))
                if (error != null) return error("execution_error", error, false)
                ok()
            }

            "innerText" -> {
                val v = queryRead("(EL.innerText||'')", true)
                if (v == null || v is JsonNull) pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                else pwOkValue(v)
            }
            "textContent" -> {
                val v = queryRead("(EL.textContent||'')", true)
                if (v == null || v is JsonNull) pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                else pwOkValue(v)
            }
            "getAttribute" -> {
                val attr = action.string("attribute")
                    ?: return error("execution_error", "locator getAttribute 缺少 attribute", false)
                val v = queryRead("EL.getAttribute(" + quote(attr) + ")", true)
                if (v == null) pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                else pwOkValue(v)
            }
            "allTextContents" -> {
                val v = queryRead("(EL.innerText||'')", false)
                pwOkValue(if (v == null || v is JsonNull) JsonArray(emptyList()) else v)
            }
            "isEnabled" -> {
                val v = queryRead("(!EL.disabled&&EL.getAttribute('aria-disabled')!=='true')", true)
                val bool = (v as? JsonPrimitive)?.booleanOrNull ?: (v?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: false)
                pwOkValue(JsonPrimitive(bool))
            }
            "isVisible" -> {
                val v = queryRead("(function(){var r=EL.getBoundingClientRect();if(r.width<=0&&r.height<=0)return false;var s=getComputedStyle(EL);return s.visibility!=='hidden'&&s.display!=='none';})()", true)
                val bool = (v as? JsonPrimitive)?.booleanOrNull ?: (v?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: false)
                pwOkValue(JsonPrimitive(bool))
            }

            "setChecked" -> {
                val checked = action.flagOrNull("checked") ?: true
                val cur = queryRead("(EL.checked===true)", true)
                if (cur == null || cur is JsonNull) return pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                val isChecked = (cur as? JsonPrimitive)?.booleanOrNull ?: (cur.jsonPrimitive.contentOrNull == "true")
                if (isChecked != checked) {
                    val rect = queryFirstRect()
                        ?: return pwErrorResult("locator 未匹配到元素: $selector", "ref_not_found")
                    dispatchClick(client, claim, rect.centerX, rect.centerY, 0)
                }
                ok()
            }

            "selectOption" -> {
                val selections = action["selections"] as? JsonArray
                    ?: return error("execution_error", "locator selectOption 缺少 selections", false)
                val selArr = Json.encodeToString(JsonArray.serializer(), selections)
                val r = cdpValue(
                    client, claim,
                    "(function(){" + engine + "var els=__pwq(" + selJson + ");" +
                        "if(!els.length)return {ok:false,error:'no match'};var e=els[0];" +
                        "if(e.tagName!=='SELECT')return {ok:false,error:'not a select'};" +
                        "var sels=$selArr;var values=[];" +
                        "for(var j=0;j<sels.length;j++){var s=sels[j];" +
                        "for(var i=0;i<e.options.length;i++){var o=e.options[i];" +
                        "if((s.value!==undefined&&o.value===s.value)||(s.label!==undefined&&o.text===s.label)||(s.index!==undefined&&i===s.index)){values.push(o.value);break;}}}" +
                        "var d=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');" +
                        "if(e.multiple){for(var k=0;k<e.options.length;k++){e.options[k].selected=values.indexOf(e.options[k].value)>=0;}}" +
                        "else{if(values.length){if(d&&d.set)d.set.call(e,values[values.length-1]);else e.value=values[values.length-1];}}" +
                        "e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));" +
                        "return {ok:true};})()",
                )
                if ((r as? JsonObject)?.string("ok") == "true") {
                    ok()
                } else {
                    pwErrorResult(
                        (r as? JsonObject)?.string("error") ?: "selectOption 失败",
                        "ref_not_found",
                    )
                }
            }

            "evaluate" -> {
                val expression = action.string("expression")
                    ?: return error("execution_error", "locator evaluate 缺少 expression", false)
                val argJson = action["arg"]?.let { Json.encodeToString(JsonElement.serializer(), it) } ?: "null"
                val v = cdpValue(
                    client, claim,
                    "(async function(){" + engine + "var els=__pwq(" + selJson + ");" +
                        "if(!els.length)return {ok:false,error:'no match'};" +
                        "var EL=els[0];try{var r=await (" + expression + ")(EL," + argJson + ");" +
                        "return {ok:true,value:r};}catch(e){return {ok:false,error:String(e)};}})()",
                    awaitPromise = true,
                )
                val obj = v as? JsonObject ?: return pwErrorResult("locator evaluate 失败")
                if (obj.string("ok") != "true") {
                    return pwErrorResult(obj.string("error") ?: "未匹配元素", "ref_not_found")
                }
                pwOkValue(obj["value"])
            }

            "waitFor" -> {
                val state = action.string("state") ?: "visible"
                val v = cdpValue(
                    client, claim,
                    "(async function(){" + engine + "var deadline=Date.now()+$timeout;" +
                        "function check(){var els=__pwq(" + selJson + ");" +
                        "if('$state'==='attached')return els.length>0;" +
                        "if('$state'==='detached')return els.length===0;" +
                        "var vis=false;if(els.length){var r=els[0].getBoundingClientRect();" +
                        "vis=r.width>0||r.height>0;var s=getComputedStyle(els[0]);vis=vis&&s.visibility!=='hidden'&&s.display!=='none';}" +
                        "return '$state'==='hidden'?!vis:vis;}" +
                        "while(Date.now()<deadline){if(check())return {ok:true};" +
                        "await new Promise(function(r){setTimeout(r,100);});}" +
                        "return {ok:false,error:'timeout waiting for state=$state'};})()",
                    awaitPromise = true,
                )
                if ((v as? JsonObject)?.string("ok") == "true") {
                    ok()
                } else {
                    pwErrorResult((v as? JsonObject)?.string("error") ?: "waitFor 超时", "timeout")
                }
            }

            else -> pwUnavailable("locator operation '$op'")
        }
    }

    private fun toCdp(method: String, command: JsonObject): Pair<String, JsonObject> = when (method) {
        "back" -> "Page.getNavigationHistory" to obj("__zcodeAction" to JsonPrimitive("back"))
        "forward" -> "Page.getNavigationHistory" to obj("__zcodeAction" to JsonPrimitive("forward"))
        "reload" -> "Page.reload" to JsonObject(emptyMap())
        "scroll" -> "Runtime.evaluate" to obj("expression" to JsonPrimitive("window.scrollBy(${command["x"] ?: JsonPrimitive(0)},${command["y"] ?: JsonPrimitive(0)});true"), "returnByValue" to JsonPrimitive(true))
        "select", "check" -> "Runtime.evaluate" to obj("expression" to JsonPrimitive("true"), "returnByValue" to JsonPrimitive(true))
        "drag", "cuaDrag", "cuaScroll", "domCuaScroll", "cuaKeypress" -> "Input.dispatchMouseEvent" to obj("type" to JsonPrimitive("mouseMoved"), "x" to (command["x"] ?: JsonPrimitive(0)), "y" to (command["y"] ?: JsonPrimitive(0)))
        else -> method to JsonObject(emptyMap())
    }

    private fun closeTab(command: JsonObject, owned: ConcurrentHashMap<String, Claim>): JsonObject {
        val ref = command.string("tabId") ?: return ok()
        val claim = owned[ref] ?: return ok()
        if (isUserTab(claim, ref)) {
            releaseClaim(claim, ref, owned)
        } else {
            closeOwnedClaim(claim, ref, owned)
        }
        return ok()
    }

    private fun finalizeTab(command: JsonObject, owned: Map<String, Claim>): JsonObject {
        val ref = command.string("tabId") ?: return ok()
        command.string("lifecycle")?.let { owned[ref]?.lifecycle = it }
        return ok()
    }

    private fun finalizeTabs(command: JsonObject, owned: Map<String, Claim>): JsonObject {
        (command["keep"] as? JsonArray).orEmpty().forEach { element ->
            val item = element as? JsonObject ?: return@forEach
            val ref = item.string("tabId") ?: return@forEach
            item.string("status")?.let { owned[ref]?.lifecycle = it }
        }
        return ok()
    }

    private fun turnEnded(client: BrowserExtensionBridgeClient, scope: SessionScope, owned: ConcurrentHashMap<String, Claim>): JsonObject {
        owned.entries.toList().forEach { (_, claim) ->
            if (claim.client == client) {
                // User claims keep their logical ownership across turns: only detach the
                // debugger here, release/closeSession/tab-close/disconnect removes them.
                detachClaim(claim)
            }
        }
        return ok()
    }

    private fun closeSession(
        client: BrowserExtensionBridgeClient,
        scope: SessionScope,
        owned: ConcurrentHashMap<String, Claim>,
        command: JsonObject,
    ): JsonObject {
        val closeTabs = command.boolean("closeTabs") == true
        owned.entries.toList().forEach { (ref, claim) ->
            if (claim.client == client) {
                when {
                    // User-claimed tabs are only detached/released, never closed.
                    isUserTab(claim, ref) -> releaseClaim(claim, ref, owned)
                    closeTabs && claim.lifecycle == "active" -> closeOwnedClaim(claim, ref, owned)
                    else -> releaseClaim(claim, ref, owned)
                }
            }
        }
        owned.clear()
        claims.remove(scope, owned)
        return ok()
    }

    private fun releaseClaim(claim: Claim, ref: String, owned: ConcurrentHashMap<String, Claim>) {
        runCatching { claim.client.request("tabs.release", obj("tabId" to JsonPrimitive(claim.numericTabId))) }
        removeClaim(claim, ref, owned)
    }

    private fun detachClaim(claim: Claim) {
        runCatching { claim.client.request("debugger.detach", obj("tabId" to JsonPrimitive(claim.numericTabId))) }
        claim.debugging = false
        pendingDialogs.remove(dialogKey(claim))
    }

    private fun closeOwnedClaim(claim: Claim, ref: String, owned: ConcurrentHashMap<String, Claim>) {
        if (isUserTab(claim, ref)) {
            releaseClaim(claim, ref, owned)
            return
        }
        runCatching { claim.client.request("tabs.close", obj("tabId" to JsonPrimitive(claim.numericTabId))) }
        removeClaim(claim, ref, owned)
    }

    private fun removeClaim(claim: Claim, ref: String, owned: ConcurrentHashMap<String, Claim>) {
        pendingDialogs.remove(dialogKey(claim))
        owned.remove(ref, claim)
        sharedUserEndpoint.remove(TabRef(claim.browserId, ref))
        val bucket = claims[claim.scope]
        if (bucket != null && bucket !== owned) bucket.remove(ref, claim)
        if (owned.isEmpty()) claims.remove(claim.scope, owned)
    }

    private fun bindClientEvents(client: BrowserExtensionBridgeClient) {
        if (!hookedClients.add(client)) return
        client.onEvent { event, params ->
            if (event == "debugger.event") {
                val p = params as? JsonObject ?: return@onEvent
                val numeric = p.int("tabId") ?: return@onEvent
                val cdpMethod = p.string("method") ?: return@onEvent
                val dialogParams = p["params"] as? JsonObject ?: JsonObject(emptyMap())
                val key = DialogKey(client.browserId, numeric)
                when (cdpMethod) {
                    "Page.javascriptDialogOpening" -> {
                        val type = dialogParams.string("type") ?: "alert"
                        val message = dialogParams.string("message").orEmpty()
                        val defaultPrompt = dialogParams.string("defaultPrompt")
                        pendingDialogs[key] = PendingDialog(type, message, defaultPrompt)
                        log.info("[browser-extension] dialog opened tab=$numeric type=$type message=${message.take(80)}")
                    }
                    "Page.javascriptDialogClosed" -> {
                        pendingDialogs.remove(key)
                        log.info("[browser-extension] dialog closed tab=$numeric")
                    }
                }
            } else if (event == "debugger.detached") {
                val numeric = (params as? JsonObject)?.int("tabId") ?: return@onEvent
                val reason = (params as? JsonObject)?.string("reason")
                log.info("[browser-extension] debugger detached tab=$numeric reason=${reason ?: "?"}")
                claims.values.forEach { map ->
                    map.forEach { (_, claim) ->
                        if (claim.client == client && claim.numericTabId == numeric) {
                            claim.debugging = false
                            claim.userCancelled = reason == "canceled_by_user"
                            pendingDialogs.remove(DialogKey(client.browserId, numeric))
                        }
                    }
                }
            } else if (event == "tabs.removed" || event == "tabs.released") {
                val numeric = (params as? JsonObject)?.int("tabId") ?: return@onEvent
                log.info("[browser-extension] event=$event tab=$numeric")
                pendingDialogs.remove(DialogKey(client.browserId, numeric))
                claims.entries.forEach { (_, map) ->
                    val refs = map.entries.filter { it.value.client == client && it.value.numericTabId == numeric }.map { it.key }
                    refs.forEach { ref ->
                        val claim = map.remove(ref)
                        if (claim != null) {
                            sharedUserEndpoint.remove(TabRef(claim.browserId, ref))
                        }
                    }
                }
                claims.entries.filter { it.value.isEmpty() }.map { it.key }.forEach { claims.remove(it) }
            }
        }
        client.onClose {
            log.info("[browser-extension] client closed browserId=${client.browserId}; dropping its claims")
            claims.entries.forEach { (_, map) ->
                val removed = map.entries.filter { it.value.client == client }
                removed.forEach { (ref, claim) ->
                    map.remove(ref, claim)
                    sharedUserEndpoint.remove(TabRef(claim.browserId, ref))
                }
            }
            claims.entries.filter { it.value.isEmpty() }.map { it.key }.forEach { claims.remove(it) }
            pendingDialogs.keys.removeIf { it.browserId == client.browserId }
            hookedClients.remove(client)
        }
    }

    private fun debugger(
        client: BrowserExtensionBridgeClient,
        claim: Claim,
        method: String,
        params: JsonObject = JsonObject(emptyMap()),
        allowDialog: Boolean = false,
    ): JsonObject {
        if (claim.userCancelled) throw BrowserExtensionBridgeClient.BridgeRequestException("cancelled", "The user stopped controlling this browser tab", false)
        if (!allowDialog && method != "Page.handleJavaScriptDialog" && pendingDialogs.containsKey(dialogKey(claim))) {
            throw RuntimeException("页面有挂起的 JS 对话框，请先调用 getDialog/handleDialog 处理")
        }
        if (!claim.debugging) {
            attachAndEnable(client, claim.numericTabId, ownerView(claim))
            claim.debugging = true
        }
        return client.request("debugger.send", buildJsonObject {
            put("tabId", claim.numericTabId); put("method", method); if (params.isNotEmpty()) put("params", params)
        }).asObject()
    }

    private fun findClaim(command: JsonObject, owned: ConcurrentHashMap<String, Claim>): Claim? {
        val ref = command.string("tabId")
        if (ref != null) {
            val claim = owned[ref] ?: return null
            markSelected(owned, ref)
            return claim
        }
        return owned.values.firstOrNull { it.selected } ?: owned.values.firstOrNull()
    }

    private fun markSelected(owned: Map<String, Claim>, ref: String) {
        owned.forEach { (key, claim) -> claim.selected = key == ref }
    }

    private fun claimUrl(claim: Claim): String? = runCatching {
        val info = claim.client.request("tabs.get", obj("tabId" to JsonPrimitive(claim.numericTabId))).asObject()
        info.string("url")
    }.getOrNull()

    private fun resolveScope(browserId: String, sessionId: String, workspaceKey: String): SessionScope =
        SessionScope(browserId, sessionId)

    /**
     * A claim made from settings without a current session lives in the unbound
     * `(browserId, "")` bucket. It is moved only by an explicit current-session
     * claim, browser command, or create-session binding, never by status polling.
     */
    private fun adoptUnboundClaims(browserId: String, target: SessionScope, workspaceKey: String): Int {
        val unboundKey = SessionScope(browserId, "")
        val source = claims[unboundKey] ?: return 0
        val targetMap = bucketFor(target)
        val moved = ArrayList<Pair<String, Claim>>()
        var mismatched = 0
        source.toList().forEach { (ref, claim) ->
            if (claim.scope.sessionId.isNotEmpty()) return@forEach
            if (!workspaceMatches(claim.workspaceKey, workspaceKey)) {
                mismatched++
                return@forEach
            }
            val existing = targetMap.putIfAbsent(ref, claim)
            if (existing == null) {
                claim.scope = target
                if (workspaceKey.isNotBlank()) claim.workspaceKey = workspaceKey
                source.remove(ref, claim)
                moved += ref to claim
            } else {
                source.remove(ref, claim)
                sharedUserEndpoint[TabRef(browserId, ref)] = target
            }
        }
        moved.forEach { (ref, claim) ->
            val marker = TabRef(browserId, ref)
            if (sharedUserEndpoint[marker] == unboundKey) sharedUserEndpoint[marker] = target
            refreshWorkerOwner(claim)
        }
        if (source.isEmpty()) claims.remove(unboundKey, source)
        if (moved.isNotEmpty() || mismatched > 0) {
            log.info(
                "[browser-extension] adopt unbound browser=$browserId targetSession=${shortSessionName(target.sessionId)} " +
                    "targetWorkspace=${shortWorkspaceName(workspaceKey)} moved=${moved.map { it.first }} " +
                    "workspaceMismatch=$mismatched",
            )
        }
        return moved.size
    }

    /**
     * Refresh the worker-side short owner metadata after a claim changes hands from the
     * settings (unbound) bucket to a session. Does not re-attach; best-effort.
     */
    private fun refreshWorkerOwner(claim: Claim) {
        runCatching {
            val owner = ownerView(claim)
            claim.client.request(
                "tabs.updateOwner",
                obj("tabId" to JsonPrimitive(claim.numericTabId), "owner" to owner),
            )
        }.onSuccess {
            log.info(
                "[browser-extension] owner updated tab=${claim.numericTabId} " +
                    "session=${shortSessionName(claim.scope.sessionId)}",
            )
        }.onFailure {
            log.warn("[browser-extension] tabs.updateOwner failed for tab ${claim.numericTabId}: ${it.message}")
        }
    }

    private fun bucketFor(scope: SessionScope): ConcurrentHashMap<String, Claim> =
        claims.computeIfAbsent(scope) { ConcurrentHashMap() }

    private fun sessionIdOf(request: JsonObject): String = request.string("sessionId").orEmpty()

    private fun workspaceOf(request: JsonObject): String =
        request.string("workspaceKey") ?: request.string("workspacePath").orEmpty()

    private fun workspaceMatches(claimWorkspace: String, incomingWorkspace: String): Boolean {
        val a = normalizeWorkspaceKey(claimWorkspace)
        val b = normalizeWorkspaceKey(incomingWorkspace)
        if (a.isEmpty() || b.isEmpty()) return true
        if (a == b) return true
        val windowsStyle = isWindowsWorkspacePath(a) || isWindowsWorkspacePath(b)
        return windowsStyle && a.equals(b, ignoreCase = true)
    }

    private fun normalizeWorkspaceKey(raw: String): String {
        val slashed = raw.trim().replace('\\', '/')
        var end = slashed.length
        while (end > 1 && slashed[end - 1] == '/') end--
        return slashed.substring(0, end)
    }

    private fun isWindowsWorkspacePath(path: String): Boolean =
        (path.length >= 3 && path[0].isLetter() && path[1] == ':' && path[2] == '/') ||
            path.startsWith("//")

    private fun isUserTab(claim: Claim, ref: String): Boolean =
        sharedUserEndpoint.containsKey(TabRef(claim.browserId, ref))

    private fun claimElsewhere(browserId: String, ref: String, owned: Map<String, Claim>?): Claim? =
        claims.entries.firstNotNullOfOrNull { (scope, map) ->
            if (scope.browserId == browserId && map !== owned) map[ref] else null
        }

    /**
     * Short owner metadata for extension conflict reporting. Workspace is reduced
     * to its basename and session ids are shortened so errors never leak full paths.
     */
    private fun ownerView(browserId: String, sessionId: String, workspaceKey: String): JsonObject = buildJsonObject {
        if (browserId.isNotBlank()) put("browserId", browserId)
        shortSessionName(sessionId).takeIf { it.isNotEmpty() }?.let { put("sessionId", it) }
        shortWorkspaceName(workspaceKey).takeIf { it.isNotEmpty() }?.let { put("workspace", it) }
    }

    private fun ownerView(claim: Claim): JsonObject =
        ownerView(claim.browserId, claim.scope.sessionId, claim.workspaceKey)

    /**
     * Settings-page ownership rows include the full session id and workspace path so the
     * local UI can offer "open session" for sessions managed by this project / linked
     * workspaces. Display text still uses the sanitized short fields from ownerView.
     * Remote-window owners arrive via worker metadata and stay short-only.
     */
    private fun settingsOwnerView(claim: Claim, managedWorkspaces: List<String>): JsonObject = buildJsonObject {
        ownerView(claim).forEach { (key, value) -> put(key, value) }
        val managed = claim.workspaceKey.isNotBlank() && managedWorkspaces.any { workspaceMatches(claim.workspaceKey, it) }
        if (managed) {
            claim.scope.sessionId.trim().takeIf { it.isNotEmpty() }?.let { put("sessionIdFull", it) }
            claim.workspaceKey.trim().takeIf { it.isNotEmpty() }?.let { put("workspacePath", it) }
        }
    }

    /** Active browser-claim session ids in this project, used by the history list badge. */
    fun claimedSessionIds(): List<String> {
        val ids = LinkedHashSet<String>()
        claims.forEach { (scope, map) ->
            if (scope.sessionId.isNotBlank() && map.isNotEmpty()) ids.add(scope.sessionId)
        }
        return ids.toList()
    }

    /**
     * Detach and release every browser claim owned by a deleted/archived session so its
     * tabs do not stay occupied forever in the extension worker.
     */
    fun releaseSessionClaims(sessionId: String): Int {
        if (sessionId.isBlank()) return 0
        var released = 0
        val scopes = claims.keys.filter { it.sessionId == sessionId }
        for (scope in scopes) {
            val map = claims.remove(scope) ?: continue
            map.forEach { (ref, claim) ->
                pendingDialogs.remove(dialogKey(claim))
                runCatching {
                    if (claim.client.isOpen) {
                        claim.client.request("tabs.release", obj("tabId" to JsonPrimitive(claim.numericTabId)))
                    }
                }
                sharedUserEndpoint.remove(TabRef(claim.browserId, ref))
                released++
            }
        }
        sharedUserEndpoint.entries.filter { it.value.sessionId == sessionId }.forEach { (key, _) ->
            sharedUserEndpoint.remove(key)
        }
        if (released > 0) {
            log.info(
                "[browser-extension] released session claims session=${shortSessionName(sessionId)} count=$released",
            )
        }
        return released
    }

    private fun sanitizeOwnerView(raw: JsonObject?): JsonObject = buildJsonObject {
        val browserId = raw?.string("browserId")?.trim().orEmpty()
        if (browserId.isNotEmpty()) put("browserId", browserId)
        shortSessionName(raw?.string("sessionId").orEmpty()).takeIf { it.isNotEmpty() }?.let { put("sessionId", it) }
        shortWorkspaceName(raw?.string("workspace").orEmpty()).takeIf { it.isNotEmpty() }?.let { put("workspace", it) }
    }

    private fun shortSessionName(sessionId: String): String {
        val trimmed = sessionId.trim()
        if (trimmed.isEmpty()) return ""
        return if (trimmed.length <= 12) trimmed else "…" + trimmed.takeLast(8)
    }

    private fun shortWorkspaceName(workspaceKey: String): String {
        val normalized = workspaceKey.trim().replace('\\', '/').trimEnd('/')
        if (normalized.isEmpty()) return ""
        val base = normalized.substringAfterLast('/')
        return if (base.isBlank()) "" else base.take(48)
    }

    private fun ownerConflictMessage(tabRef: String?, owner: JsonObject?): String {
        val session = shortSessionName(owner?.string("sessionId").orEmpty())
        val workspace = shortWorkspaceName(owner?.string("workspace").orEmpty())
        val details = buildList {
            if (session.isNotEmpty()) add("session $session")
            if (workspace.isNotEmpty()) add("workspace $workspace")
        }
        val target = if (tabRef.isNullOrBlank()) "Chrome tab" else "Chrome tab '$tabRef'"
        val ownerLabel = if (details.isEmpty()) "another ZCode task"
        else "another ZCode task (${details.joinToString(", ")})"
        return "$target is already controlled by $ownerLabel"
    }

    private fun bridgeConflictMessage(tabRef: String?, error: Throwable): String? {
        if (error !is BrowserExtensionBridgeClient.BridgeRequestException) return null
        val owner = error.owner ?: return null
        return ownerConflictMessage(tabRef, owner)
    }

    private fun parseTabId(id: String): Int? = id.removePrefix(CLAIM_PREFIX).toIntOrNull()?.takeIf { it >= 0 }
    private fun isAllowedUrl(url: String): Boolean = url == "about:blank" || url.startsWith("http:") || url.startsWith("https:")

    private fun tabView(info: JsonObject, id: String): JsonObject {
        val width = info.int("width")?.coerceAtLeast(1) ?: 1280
        val height = info.int("height")?.coerceAtLeast(1) ?: 900
        return buildJsonObject {
            put("tabId", id); put("url", info["url"] ?: JsonPrimitive("")); put("title", info["title"] ?: JsonPrimitive(""))
            put("viewport", obj("width" to JsonPrimitive(width), "height" to JsonPrimitive(height)))
            put("active", info["active"] ?: JsonPrimitive(false)); put("lifecycle", "active")
        }
    }

    private fun mapBridgeCode(code: String): String = when (code) {
        "tab_not_found" -> "ref_not_found"
        "restricted_url" -> "navigation_blocked"
        "not_attached", "attach_failed", "disconnected" -> "backend_unavailable"
        "timeout" -> "timeout"
        "cancelled" -> "cancelled"
        "duplicate_request_id" -> "duplicate_request_id"
        "bad_request" -> "execution_error"
        else -> "execution_error"
    }

    private fun ok(): JsonObject = buildJsonObject { put("ok", true) }
    private fun unsupported(method: String): JsonObject = error("capability_unsupported", "Chrome extension does not support command '$method'", false)
    private fun error(code: String, message: String, dispatched: Boolean): JsonObject = buildJsonObject {
        put("ok", false)
        put("error", obj("code" to JsonPrimitive(code), "message" to JsonPrimitive(message), "sideEffect" to JsonPrimitive(if (dispatched) "uncertain" else "none")))
    }

    private fun obj(vararg entries: Pair<String, JsonElement>): JsonObject = buildJsonObject { entries.forEach { (key, value) -> put(key, value) } }
    private fun quote(value: String): String = kotlinx.serialization.json.Json.encodeToString(JsonPrimitive.serializer(), JsonPrimitive(value))
    private fun JsonObject.string(key: String): String? = this[key]?.jsonPrimitive?.contentOrNull
    private fun JsonObject.int(key: String): Int? = string(key)?.toIntOrNull()
    private fun JsonObject.boolean(key: String): Boolean? = this[key]?.jsonPrimitive?.booleanOrNull
    private fun JsonObject.flag(key: String): Boolean = flagOrNull(key) ?: false
    private fun JsonObject.flagOrNull(key: String): Boolean? = this[key]?.jsonPrimitive?.let {
        it.booleanOrNull ?: it.contentOrNull?.toBooleanStrictOrNull()
    }
    private fun JsonElement?.asObject(): JsonObject = this as? JsonObject ?: throw IllegalStateException("Invalid bridge result")
    private fun JsonElement?.arrayOrEmpty(): JsonArray = this as? JsonArray ?: JsonArray(emptyList())
}
