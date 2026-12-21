package com.zcode.ideaplugin.ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.java_websocket.client.WebSocketClient
import org.java_websocket.drafts.Draft_6455
import org.java_websocket.handshake.ServerHandshake
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BrowserExtensionBackendTest {
    private val json = Json { ignoreUnknownKeys = true }
    private companion object {
        const val TEST_TOKEN = "test-bridge-token-abcdefghijklmnop"
    }
    private val officialOrigin = "chrome-extension://${BrowserExtensionBridgeServer.DEFAULT_EXTENSION_ID}"

    private fun freePort(): Int {
        val socket = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val port = socket.localPort
        socket.close()
        return port
    }

    private fun newServer() = BrowserExtensionBridgeServer(
        authToken = TEST_TOKEN,
        appName = "TestZCode",
        ports = listOf(freePort()),
        heartbeatIntervalMs = 0L,
        requestTimeoutMs = 5_000L,
    )

    private class FakeExtension(
        port: Int,
        origin: String,
        private val json: Json,
    ) : WebSocketClient(
        URI("ws://127.0.0.1:$port${BrowserExtensionBridgeServer.BRIDGE_PATH}"),
        Draft_6455(),
        mapOf("Origin" to origin),
        3_000,
    ) {
        val opened = CountDownLatch(1)
        val messages = LinkedBlockingQueue<String>()
        val calls = CopyOnWriteArrayList<Pair<String, JsonObject>>()
        val tabs = java.util.concurrent.ConcurrentHashMap<Int, JsonObject>()
        @Volatile var failPageEnable: Boolean = false
        @Volatile var attachConflictOwner: JsonObject? = null
        @Volatile var forceReleaseError: Pair<String, String>? = null
        @Volatile var cdpResponder: ((String, JsonObject) -> JsonObject?)? = null
        @Volatile var nextTabId: Int = 100

        override fun onOpen(handshakedata: ServerHandshake) {
            opened.countDown()
        }

        override fun onClose(code: Int, reason: String, remote: Boolean) {}

        override fun onError(ex: Exception) {}

        override fun onMessage(message: String) {
            val obj = runCatching { json.parseToJsonElement(message).jsonObject }.getOrNull() ?: return
            if (obj["type"]?.jsonPrimitive?.contentOrNull == "welcome") return
            if (obj["type"]?.jsonPrimitive?.contentOrNull != "request") return
            val id = obj["id"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() ?: return
            val method = obj["method"]?.jsonPrimitive?.contentOrNull ?: return
            val params = obj["params"] as? JsonObject ?: JsonObject(emptyMap())
            calls.add(method to params)
            val tabId = params["tabId"]?.jsonPrimitive?.contentOrNull?.toIntOrNull()
            when (method) {
                "tabs.get" -> {
                    val tab = tabId?.let { tabs[it] }
                    if (tab == null) respondError(id, "tab_not_found", "Chrome tab $tabId no longer exists")
                    else respond(id, tab)
                }
                "tabs.list" -> respondArray(id, tabs.values.toList())
                "tabs.create" -> {
                    val id2 = nextTabId++
                    val tab = tabInfo(id2, "https://new.example.com", "New Tab", true)
                    tabs[id2] = tab
                    respond(id, tab)
                }
                "tabs.activate" -> {
                    val tab = tabId?.let { tabs[it] }
                    if (tab == null) respondError(id, "tab_not_found", "Chrome tab $tabId no longer exists")
                    else respond(id, tab)
                }
                "tabs.release", "tabs.close" -> {
                    if (method == "tabs.close") tabId?.let { tabs.remove(it) }
                    respond(id, buildJsonObject {})
                }
                "tabs.updateOwner" -> respond(id, buildJsonObject {})
                "tabs.openExtensions" -> respond(id, buildJsonObject { put("tabId", 999) })
                "tabs.forceRelease" -> {
                    val failure = forceReleaseError
                    if (failure != null) respondError(id, failure.first, failure.second)
                    else respond(id, buildJsonObject {})
                }
                "debugger.attach" -> {
                    val owner = attachConflictOwner
                    if (owner != null) {
                        respondError(id, "attach_failed", "Chrome tab $tabId is already controlled by another ZCode window", owner)
                    } else {
                        respond(id, buildJsonObject {})
                    }
                }
                "debugger.detach" -> respond(id, buildJsonObject {})
                "debugger.send" -> {
                    val cdpMethod = params["method"]?.jsonPrimitive?.contentOrNull
                    val cdpParams = params["params"] as? JsonObject ?: JsonObject(emptyMap())
                    val custom = cdpResponder?.invoke(cdpMethod.orEmpty(), cdpParams)
                    if (cdpMethod == "Page.enable" && failPageEnable) {
                        respondError(id, "execution_error", "Page.enable failed")
                    } else if (custom != null) {
                        respond(id, custom)
                    } else if (cdpMethod == "Runtime.evaluate") {
                        respond(id, buildJsonObject {
                            put("result", buildJsonObject {
                                put("value", buildJsonObject {
                                    put("ok", true)
                                    put("url", "https://example.com")
                                    put("title", "Example")
                                    put("w", 1280)
                                    put("h", 800)
                                    put("elements", JsonArray(emptyList()))
                                    put("truncated", false)
                                })
                            })
                        })
                    } else {
                        respond(id, buildJsonObject {})
                    }
                }
                else -> respondError(id, "bad_request", "Unknown method $method")
            }
        }

        fun tabInfo(tabId: Int, url: String, title: String, active: Boolean = false): JsonObject = buildJsonObject {
            put("tabId", tabId)
            put("url", url)
            put("title", title)
            put("active", active)
            put("width", 1280)
            put("height", 800)
        }

        fun sendHello(instanceId: String, browserName: String = "Chrome") {
            val nonce = "0123456789abcdef0123456789abcdef"
            val auth = BrowserExtensionBridgeServer.hmacSha256Hex(
                TEST_TOKEN,
                BrowserExtensionBridgeServer.helloAuthMessage(nonce, instanceId),
            )
            sendJson(buildJsonObject {
                put("type", "hello")
                put("protocolVersion", BrowserExtensionBridgeServer.PROTOCOL_VERSION)
                put("extensionVersion", "0.2.0")
                put("instanceId", instanceId)
                put("browserName", browserName)
                put("browserVersion", "125.0.0.0")
                put("platform", "Windows")
                put("clientNonce", nonce)
                put("auth", auth)
            })
        }

        fun sendDetached(tabId: Int, reason: String) {
            sendJson(buildJsonObject {
                put("type", "event")
                put("event", "debugger.detached")
                put("params", buildJsonObject { put("tabId", tabId); put("reason", reason) })
            })
        }

        fun sendReleased(tabId: Int, reason: String = "released_by_user") {
            sendJson(buildJsonObject {
                put("type", "event")
                put("event", "tabs.released")
                put("params", buildJsonObject { put("tabId", tabId); put("reason", reason) })
            })
        }

        fun sendRemoved(tabId: Int) {
            sendJson(buildJsonObject {
                put("type", "event")
                put("event", "tabs.removed")
                put("params", buildJsonObject { put("tabId", tabId) })
            })
        }

        fun sendDebuggerEvent(tabId: Int, method: String, eventParams: JsonObject) {
            sendJson(buildJsonObject {
                put("type", "event")
                put("event", "debugger.event")
                put("params", buildJsonObject {
                    put("tabId", tabId)
                    put("method", method)
                    put("params", eventParams)
                })
            })
        }

        fun sendJson(obj: JsonObject) {
            send(obj.toString())
        }

        private fun respond(id: Long, result: JsonObject) {
            sendJson(buildJsonObject {
                put("type", "response")
                put("id", id)
                put("result", result)
            })
        }

        private fun respondArray(id: Long, result: List<JsonObject>) {
            sendJson(buildJsonObject {
                put("type", "response")
                put("id", id)
                put("result", JsonArray(result))
            })
        }

        private fun respondError(id: Long, code: String, message: String, owner: JsonObject? = null) {
            sendJson(buildJsonObject {
                put("type", "response")
                put("id", id)
                put("error", buildJsonObject {
                    put("code", code)
                    put("message", message)
                    if (owner != null) put("owner", owner)
                })
            })
        }
    }

    private fun connect(port: Int, server: BrowserExtensionBridgeServer, instanceId: String, browserName: String = "Chrome"): FakeExtension {
        val ext = FakeExtension(port, officialOrigin, json)
        assertTrue(ext.connectBlocking(3, TimeUnit.SECONDS))
        assertTrue(ext.opened.await(3, TimeUnit.SECONDS))
        ext.sendHello(instanceId, browserName)
        val deadline = System.currentTimeMillis() + 3_000
        while (System.currentTimeMillis() < deadline) {
            if (server.connections().any { it.isOpen && it.instanceId == instanceId }) return ext
            Thread.sleep(10)
        }
        error("extension $instanceId did not connect")
    }

    private fun withBackend(block: (BrowserExtensionBackend, BrowserExtensionBridgeServer, Int) -> Unit) {
        val server = newServer()
        val port = server.start()
        try {
            val backend = BrowserExtensionBackend(server) { "({url:location.href,title:document.title,elements:[],truncated:false})" }
            block(backend, server, port)
        } finally {
            server.stop()
        }
    }

    private fun request(
        browserId: String,
        sessionId: String,
        command: JsonObject,
        workspaceKey: String = "ws",
        remoteSessionId: String = "remote-1",
    ): JsonObject = buildJsonObject {
        put("browserId", browserId)
        put("sessionId", sessionId)
        put("workspaceKey", workspaceKey)
        put("remoteSessionId", remoteSessionId)
        put("command", command)
    }

    private fun cmd(vararg pairs: Pair<String, String>): JsonObject = buildJsonObject {
        pairs.forEach { (k, v) -> put(k, JsonPrimitive(v)) }
    }

    @Test
    fun `settings claim response op matches frontend and unbound claim is adopted by session`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-claim-1")
        try {
            ext.tabs[11] = ext.tabInfo(11, "https://example.com", "Example")
            val browserId = "extension:instance-claim-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:11", "", "ws")
            assertNotNull(claim)
            assertEquals("browserExtensionClaimTab", claim["op"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, claim["ok"]?.jsonPrimitive?.booleanOrNull)

            // Session in the same workspace adopts the unbound claim; remoteSessionId need not match.
            val evaluate = backend.execute(request(
                browserId,
                "session-1",
                cmd("method" to "evaluate", "tabId" to "chrome-tab:11", "expression" to "1+1"),
                remoteSessionId = "remote-changed",
            ))
            assertNotNull(evaluate)
            assertEquals(true, evaluate["ok"]?.jsonPrimitive?.booleanOrNull, evaluate.toString())

            val status = backend.sessionStatus("session-1", "ws")
            assertEquals("browserExtensionSessionStatus", status["op"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, status["connected"]?.jsonPrimitive?.booleanOrNull)
            assertEquals("chrome-tab:11", status["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Example", status["title"]?.jsonPrimitive?.contentOrNull)
            assertEquals("https://example.com", status["url"]?.jsonPrimitive?.contentOrNull)
            assertEquals("active", status["lifecycle"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, status["debugging"]?.jsonPrimitive?.booleanOrNull)
            assertEquals(false, status["userCancelled"]?.jsonPrimitive?.booleanOrNull)

            val descriptor = backend.descriptors(buildJsonObject {
                put("sessionId", "session-1")
                put("workspaceKey", "ws")
            }).single()
            val metadata = descriptor["metadata"]!!.jsonObject
            assertEquals("chrome-tab:11", metadata["selectedTabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Example", metadata["selectedTabTitle"]?.jsonPrimitive?.contentOrNull)
            assertEquals("https://example.com", metadata["selectedTabUrl"]?.jsonPrimitive?.contentOrNull)
            assertEquals("true", metadata["selectedTabDebugging"]?.jsonPrimitive?.contentOrNull)

            val released = backend.releaseFromSettings(browserId, "chrome-tab:11", "session-1", "ws")
            assertNotNull(released)
            assertEquals("browserExtensionReleaseTab", released["op"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, released["ok"]?.jsonPrimitive?.booleanOrNull)
            assertTrue(ext.calls.none { it.first == "tabs.close" })
            assertTrue(ext.calls.any { it.first == "tabs.release" })
        } finally {
            ext.close()
        }
    }

    @Test
    fun `status polling from another session does not adopt an unbound claim`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-status-race")
        try {
            ext.tabs[13] = ext.tabInfo(13, "https://example.com", "Race")
            val browserId = "extension:instance-status-race"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:13", "", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull)

            val oldStatus = backend.sessionStatus("old-session", "ws")
            assertNull(oldStatus["tabId"]?.jsonPrimitive?.contentOrNull)

            val newClaim = backend.claimFromSettings(browserId, "chrome-tab:13", "new-session", "ws")
            assertEquals(true, newClaim?.get("ok")?.jsonPrimitive?.booleanOrNull)
            assertEquals("chrome-tab:13", backend.sessionStatus("new-session", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `same session claim reuses execute and failed claim is cleaned up`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-claim-2")
        try {
            ext.tabs[12] = ext.tabInfo(12, "https://example.com/2", "Second")
            val browserId = "extension:instance-claim-2"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:12", "session-a", "ws")
            assertNotNull(claim)
            assertEquals(true, claim["ok"]?.jsonPrimitive?.booleanOrNull)

            val evaluate = backend.execute(request(
                browserId,
                "session-a",
                cmd("method" to "evaluate", "tabId" to "chrome-tab:12", "expression" to "2"),
                workspaceKey = "different-ws",
                remoteSessionId = "different-remote",
            ))
            assertNotNull(evaluate)
            assertEquals(true, evaluate["ok"]?.jsonPrimitive?.booleanOrNull, evaluate.toString())

            // Another session cannot claim the same tab, and the failure leaves no stale marker.
            val failed = backend.claimFromSettings(browserId, "chrome-tab:12", "session-b", "ws")
            assertNotNull(failed)
            assertEquals("browserExtensionClaimTab", failed["op"]?.jsonPrimitive?.contentOrNull)
            assertEquals(false, failed["ok"]?.jsonPrimitive?.booleanOrNull)
            assertNotNull(failed["error"]?.jsonPrimitive?.contentOrNull)
            assertEquals("chrome-tab:12", backend.sessionStatus("session-a", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
            assertNull(backend.sessionStatus("session-b", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `sessionStatus returns every claimed tab of the session`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-claim-multi")
        try {
            ext.tabs[16] = ext.tabInfo(16, "https://a.example.com", "Tab A")
            ext.tabs[17] = ext.tabInfo(17, "https://b.example.com", "Tab B")
            val browserId = "extension:instance-claim-multi"
            val first = backend.claimFromSettings(browserId, "chrome-tab:16", "session-multi", "ws")
            val second = backend.claimFromSettings(browserId, "chrome-tab:17", "session-multi", "ws")
            assertEquals(true, first?.get("ok")?.jsonPrimitive?.booleanOrNull)
            assertEquals(true, second?.get("ok")?.jsonPrimitive?.booleanOrNull)

            val status = backend.sessionStatus("session-multi", "ws")
            assertEquals(2, status["claimCount"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            val claims = status["claims"]?.jsonArray.orEmpty()
            assertEquals(2, claims.size)
            val byTab = claims.associateBy { it.jsonObject["tabId"]?.jsonPrimitive?.contentOrNull }
            assertEquals("Tab A", byTab["chrome-tab:16"]?.jsonObject?.get("title")?.jsonPrimitive?.contentOrNull)
            assertEquals("Tab B", byTab["chrome-tab:17"]?.jsonObject?.get("title")?.jsonPrimitive?.contentOrNull)
            // 顶层兼容字段取选中项（最后认领的 B）
            assertEquals("chrome-tab:17", status["tabId"]?.jsonPrimitive?.contentOrNull)

            // 释放其中一个后，状态列表只剩另一个（横幅不会回退显示已释放的标签）
            backend.releaseFromSettings(browserId, "chrome-tab:17", "session-multi", "ws")
            val afterRelease = backend.sessionStatus("session-multi", "ws")
            val remaining = afterRelease["claims"]?.jsonArray.orEmpty()
            assertEquals(1, remaining.size)
            assertEquals("chrome-tab:16", remaining[0].jsonObject["tabId"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `chrome and edge same numeric tab id do not collide`() = withBackend { backend, server, port ->
        val chrome = connect(port, server, "instance-chrome", "Chrome")
        val edge = connect(port, server, "instance-edge", "Edge")
        try {
            chrome.tabs[7] = chrome.tabInfo(7, "https://chrome.example.com", "Chrome Tab")
            edge.tabs[7] = edge.tabInfo(7, "https://edge.example.com", "Edge Tab")
            val chromeId = "extension:instance-chrome"
            val edgeId = "extension:instance-edge"
            val c1 = backend.claimFromSettings(chromeId, "chrome-tab:7", "session-1", "ws")
            val c2 = backend.claimFromSettings(edgeId, "chrome-tab:7", "session-1", "ws")
            assertEquals(true, c1?.get("ok")?.jsonPrimitive?.booleanOrNull)
            assertEquals(true, c2?.get("ok")?.jsonPrimitive?.booleanOrNull)

            val e1 = backend.execute(request(chromeId, "session-1", cmd("method" to "evaluate", "tabId" to "chrome-tab:7", "expression" to "1")))
            val e2 = backend.execute(request(edgeId, "session-1", cmd("method" to "evaluate", "tabId" to "chrome-tab:7", "expression" to "1")))
            assertEquals(true, e1?.get("ok")?.jsonPrimitive?.booleanOrNull)
            assertEquals(true, e2?.get("ok")?.jsonPrimitive?.booleanOrNull)

            val released = backend.releaseFromSettings(chromeId, "chrome-tab:7", "session-1", "ws")
            assertEquals(true, released?.get("ok")?.jsonPrimitive?.booleanOrNull)
            // Releasing Chrome's tab must not remove Edge's marker/claim.
            val edgeStatus = backend.sessionStatus("session-1", "ws")
            assertEquals(true, edgeStatus["connected"]?.jsonPrimitive?.booleanOrNull)
        } finally {
            chrome.close()
            edge.close()
        }
    }

    @Test
    fun `user cancel and closeSession never close user tab`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-claim-4")
        try {
            ext.tabs[21] = ext.tabInfo(21, "https://example.com/21", "User Tab")
            val browserId = "extension:instance-claim-4"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:21", "session-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull)

            ext.sendDetached(21, "canceled_by_user")
            val deadline = System.currentTimeMillis() + 3_000
            var status = backend.sessionStatus("session-1", "ws")
            while (System.currentTimeMillis() < deadline && status["userCancelled"]?.jsonPrimitive?.booleanOrNull != true) {
                Thread.sleep(10)
                status = backend.sessionStatus("session-1", "ws")
            }
            assertEquals(true, status["userCancelled"]?.jsonPrimitive?.booleanOrNull, status.toString())
            assertEquals(false, status["debugging"]?.jsonPrimitive?.booleanOrNull, status.toString())

            val close = backend.execute(request(
                browserId,
                "session-1",
                cmd("method" to "closeSession", "closeTabs" to "true"),
            ))
            assertEquals(true, close?.get("ok")?.jsonPrimitive?.booleanOrNull)
            assertTrue(ext.calls.none { it.first == "tabs.close" }, ext.calls.toString())
            assertTrue(ext.calls.any { it.first == "tabs.release" })
            assertTrue(ext.tabs.containsKey(21))
        } finally {
            ext.close()
        }
    }

    @Test
    fun `page enable failure after attach rolls back debugger detach`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-claim-5")
        try {
            ext.tabs[31] = ext.tabInfo(31, "https://example.com/31", "Rollback Tab")
            ext.failPageEnable = true
            val browserId = "extension:instance-claim-5"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:31", "session-1", "ws")
            assertNotNull(claim)
            assertEquals(false, claim["ok"]?.jsonPrimitive?.booleanOrNull)
            assertTrue(ext.calls.any { it.first == "debugger.attach" })
            assertTrue(ext.calls.any { it.first == "debugger.detach" }, ext.calls.toString())
            assertTrue(ext.calls.none { it.first == "tabs.close" })
        } finally {
            ext.close()
        }
    }

    @Test
    fun `debugger attach carries short owner metadata and conflicts expose session and workspace names`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-owner-1")
        try {
            ext.tabs[41] = ext.tabInfo(41, "https://example.com/41", "Owner Tab")
            val browserId = "extension:instance-owner-1"
            val fullWorkspace = "C:/Users/secret/ClientWork/project-alpha"
            val longSession = "session-1234567890abcdef"

            val claim = backend.claimFromSettings(browserId, "chrome-tab:41", longSession, fullWorkspace)
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())

            val attach = ext.calls.last { it.first == "debugger.attach" }.second
            val owner = attach["owner"]!!.jsonObject
            assertEquals(browserId, owner["browserId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("…90abcdef", owner["sessionId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("project-alpha", owner["workspace"]?.jsonPrimitive?.contentOrNull)
            assertFalse(owner.toString().contains("C:/Users/secret"), owner.toString())

            // Current session sees the tab as claimed (for release), other sessions see its owner.
            val ownTabs = backend.userTabs(browserId, longSession, fullWorkspace).map { it.jsonObject }
            val ownRow = ownTabs.single { it["id"]?.jsonPrimitive?.contentOrNull == "chrome-tab:41" }
            assertEquals(true, ownRow["claimed"]?.jsonPrimitive?.booleanOrNull)
            assertNull(ownRow["occupiedBy"])

            val otherTabs = backend.userTabs(browserId, "other-session", "C:/Users/secret/OtherWork").map { it.jsonObject }
            val otherRow = otherTabs.single { it["id"]?.jsonPrimitive?.contentOrNull == "chrome-tab:41" }
            assertNull(otherRow["claimed"])
            val occupiedBy = otherRow["occupiedBy"]!!.jsonObject
            assertEquals("…90abcdef", occupiedBy["sessionId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("project-alpha", occupiedBy["workspace"]?.jsonPrimitive?.contentOrNull)
            assertFalse(otherRow.toString().contains("C:/Users/secret"), otherRow.toString())

            // A local settings conflict reports short session/workspace names, never the full path.
            val failed = backend.claimFromSettings(browserId, "chrome-tab:41", "session-other", "C:/Users/secret/OtherWork")
            assertEquals(false, failed?.get("ok")?.jsonPrimitive?.booleanOrNull)
            val message = failed?.get("error")?.jsonPrimitive?.contentOrNull.orEmpty()
            assertTrue(message.contains("…90abcdef"), message)
            assertTrue(message.contains("project-alpha"), message)
            assertFalse(message.contains("C:/Users/secret"), message)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `extension bridge conflict owner is surfaced by claim and execute without leaking local path`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-owner-2")
        try {
            ext.tabs[42] = ext.tabInfo(42, "https://example.com/42", "Busy Tab")
            ext.attachConflictOwner = buildJsonObject {
                put("browserId", "extension:other-instance")
                put("sessionId", "…1234abcd")
                put("workspace", "remote-project")
            }
            val browserId = "extension:instance-owner-2"

            val settingsClaim = backend.claimFromSettings(
                browserId,
                "chrome-tab:42",
                "session-local-12345678",
                "C:/Users/secret/local-ws",
            )
            assertEquals(false, settingsClaim?.get("ok")?.jsonPrimitive?.booleanOrNull)
            val settingsError = settingsClaim?.get("error")?.jsonPrimitive?.contentOrNull.orEmpty()
            assertTrue(settingsError.contains("…1234abcd"), settingsError)
            assertTrue(settingsError.contains("remote-project"), settingsError)
            assertFalse(settingsError.contains("C:/Users/secret"), settingsError)

            val execute = backend.execute(request(
                browserId,
                "session-local-12345678",
                cmd("method" to "claimTab", "tabId" to "chrome-tab:42"),
                workspaceKey = "C:/Users/secret/local-ws",
            ))
            assertEquals(false, execute?.get("ok")?.jsonPrimitive?.booleanOrNull, execute.toString())
            val error = execute!!["error"]!!.jsonObject
            val message = error["message"]?.jsonPrimitive?.contentOrNull.orEmpty()
            assertTrue(message.contains("…1234abcd"), message)
            assertTrue(message.contains("remote-project"), message)
            assertFalse(message.contains("C:/Users/secret"), message)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `bindUnboundClaims adopts settings claim and refreshes worker owner with short names`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-bind-1")
        try {
            ext.tabs[61] = ext.tabInfo(61, "https://example.com/61", "Bind Tab")
            val browserId = "extension:instance-bind-1"
            val longSession = "session-1234567890abcdef"
            val claimWorkspace = "C:/Users/secret/project-alpha"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:61", "", claimWorkspace)
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            // Windows path comparison is case-insensitive, slash-normalized and trailing-slash tolerant.
            backend.bindUnboundClaims(longSession, "c:\\users\\SECRET\\project-alpha\\")

            val update = ext.calls.last { it.first == "tabs.updateOwner" }.second
            assertEquals(61, update["tabId"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            val owner = update["owner"]!!.jsonObject
            assertEquals(browserId, owner["browserId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("…90abcdef", owner["sessionId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("project-alpha", owner["workspace"]?.jsonPrimitive?.contentOrNull)
            assertFalse(owner.toString().contains("C:/Users/secret"), owner.toString())
            assertTrue(ext.calls.none { it.first == "debugger.attach" }, "must not re-attach during bind")
            assertTrue(ext.calls.none { it.first == "debugger.send" }, "must not re-send CDP during bind")

            val status = backend.sessionStatus(longSession, claimWorkspace)
            assertEquals(longSession, status["sessionId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("chrome-tab:61", status["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Bind Tab", status["title"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `bindUnboundClaims does not migrate claim from a different workspace`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-bind-2")
        try {
            ext.tabs[62] = ext.tabInfo(62, "https://example.com/62", "Other Workspace")
            val browserId = "extension:instance-bind-2"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:62", "", "C:/ws/alpha")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            backend.bindUnboundClaims("session-other", "C:/ws/beta")
            assertTrue(ext.calls.none { it.first == "tabs.updateOwner" }, ext.calls.toString())
            val status = backend.sessionStatus("session-other", "C:/ws/beta")
            assertNull(status["tabId"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `force release sends tabs forceRelease only when there is no local claim`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-force-1")
        try {
            ext.tabs[63] = ext.tabInfo(63, "https://example.com/63", "Busy")
            val browserId = "extension:instance-force-1"

            val nonForced = backend.releaseFromSettings(browserId, "chrome-tab:63", "session-force", "ws")
            assertEquals(true, nonForced?.get("ok")?.jsonPrimitive?.booleanOrNull, nonForced.toString())
            assertEquals(false, nonForced?.get("forced")?.jsonPrimitive?.booleanOrNull)
            assertTrue(ext.calls.none { it.first == "tabs.forceRelease" }, ext.calls.toString())

            val forced = backend.releaseFromSettings(browserId, "chrome-tab:63", "session-force", "ws", force = true)
            assertEquals(true, forced?.get("ok")?.jsonPrimitive?.booleanOrNull, forced.toString())
            assertEquals(true, forced?.get("forced")?.jsonPrimitive?.booleanOrNull)
            val call = ext.calls.last { it.first == "tabs.forceRelease" }.second
            assertEquals(63, call["tabId"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())

            ext.forceReleaseError = "attach_failed" to "Chrome tab 63 is controlled by another ZCode task"
            val failed = backend.releaseFromSettings(browserId, "chrome-tab:63", "session-force", "ws", force = true)
            assertEquals(false, failed?.get("ok")?.jsonPrimitive?.booleanOrNull, failed.toString())
            assertEquals(false, failed?.get("forced")?.jsonPrimitive?.booleanOrNull)
            assertNotNull(failed?.get("error")?.jsonPrimitive?.contentOrNull)

            // Local claims keep their normal release path even when force=true.
            ext.forceReleaseError = null
            ext.tabs[64] = ext.tabInfo(64, "https://example.com/64", "Owned")
            val claim = backend.claimFromSettings(browserId, "chrome-tab:64", "session-force", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()
            val released = backend.releaseFromSettings(browserId, "chrome-tab:64", "session-force", "ws", force = true)
            assertEquals(true, released?.get("ok")?.jsonPrimitive?.booleanOrNull, released.toString())
            assertEquals(false, released?.get("forced")?.jsonPrimitive?.booleanOrNull)
            assertTrue(ext.calls.none { it.first == "tabs.forceRelease" }, ext.calls.toString())
            assertTrue(ext.calls.any { it.first == "tabs.release" }, ext.calls.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `tabs released event clears local claim and marker`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-released-1")
        try {
            ext.tabs[65] = ext.tabInfo(65, "https://example.com/65", "Released")
            val browserId = "extension:instance-released-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:65", "session-released", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            assertEquals("chrome-tab:65", backend.sessionStatus("session-released", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)

            ext.sendReleased(65, "released_by_user")
            val deadline = System.currentTimeMillis() + 3_000
            var status = backend.sessionStatus("session-released", "ws")
            while (System.currentTimeMillis() < deadline && status["tabId"]?.jsonPrimitive?.contentOrNull != null) {
                Thread.sleep(10)
                status = backend.sessionStatus("session-released", "ws")
            }
            assertNull(status["tabId"]?.jsonPrimitive?.contentOrNull, status.toString())
            // Marker is gone as well: claiming the tab again succeeds.
            val reclaimed = backend.claimFromSettings(browserId, "chrome-tab:65", "session-released", "ws")
            assertEquals(true, reclaimed?.get("ok")?.jsonPrimitive?.booleanOrNull, reclaimed.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `browserExecute listUserTabs rows are strict schema and navigate omits loaderId`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-strict-1")
        try {
            ext.tabs[66] = buildJsonObject {
                put("tabId", 66)
                put("url", "https://example.com/66")
                put("title", "Strict")
                put("active", false)
                put("lastAccessed", 1700000000000L)
                put("groupTitle", "Work")
            }
            val browserId = "extension:instance-strict-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:66", "session-strict", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())

            val listed = backend.execute(request(browserId, "session-strict", cmd("method" to "listUserTabs")))
            assertNotNull(listed)
            assertEquals(true, listed["ok"]?.jsonPrimitive?.booleanOrNull, listed.toString())
            val rows = listed["userTabs"] as JsonArray
            assertEquals(1, rows.size)
            val row = rows.single().jsonObject
            val allowedKeys = setOf("id", "lastOpened", "tabGroup", "title", "url")
            assertTrue(allowedKeys.containsAll(row.keys), "unexpected listUserTabs keys: ${row.keys}")
            assertEquals("chrome-tab:66", row["id"]?.jsonPrimitive?.contentOrNull)
            assertEquals("https://example.com/66", row["url"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Work", row["tabGroup"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Strict", row["title"]?.jsonPrimitive?.contentOrNull)
            assertNotNull(row["lastOpened"]?.jsonPrimitive?.contentOrNull)

            // Settings IPC rows keep the rich ownership fields.
            val rich = backend.userTabs(browserId, "session-strict", "ws").single().jsonObject
            assertEquals(true, rich["claimed"]?.jsonPrimitive?.booleanOrNull, rich.toString())

            ext.cdpResponder = { method, _ ->
                if (method == "Page.navigate") buildJsonObject { put("loaderId", "LOADER-1") } else null
            }
            val nav = backend.execute(request(
                browserId,
                "session-strict",
                cmd("method" to "navigate", "tabId" to "chrome-tab:66", "url" to "https://example.com/next"),
            ))
            assertNotNull(nav)
            assertEquals(true, nav["ok"]?.jsonPrimitive?.booleanOrNull, nav.toString())
            assertNull(nav["loaderId"], nav.toString())
            assertEquals(
                "https://example.com/next",
                nav["tab"]?.jsonObject?.get("url")?.jsonPrimitive?.contentOrNull,
            )

            val meta = backend.meta(buildJsonObject {
                put("browserId", browserId)
                put("sessionId", "session-strict")
                put("workspaceKey", "ws")
            })
            val allowedMetaKeys = setOf(
                "browserUse", "backendType", "browserId", "browserGeneration",
                "openTabIds", "tabId", "currentUrl", "lifecycle",
            )
            assertTrue(allowedMetaKeys.containsAll(meta.keys), "unexpected meta keys: ${meta.keys}")
        } finally {
            ext.close()
        }
    }

    @Test
    fun `explicit idea-iab is not routed to extension backend`() {
        assertTrue(ZCodeBrowserExecutor.isExtensionBrowserId("extension:abc"))
        assertFalse(ZCodeBrowserExecutor.isExtensionBrowserId("idea-iab"))
        assertFalse(ZCodeBrowserExecutor.isExtensionBrowserId(null))
    }

    private fun cdpCalls(ext: FakeExtension, method: String): List<JsonObject> =
        ext.calls.filter { it.first == "debugger.send" }
            .map { it.second }
            .filter { it["method"]?.jsonPrimitive?.contentOrNull == method }
            .map { it["params"] as? JsonObject ?: JsonObject(emptyMap()) }

    private fun runtimeExpressions(ext: FakeExtension): List<String> =
        cdpCalls(ext, "Runtime.evaluate").mapNotNull { it["expression"]?.jsonPrimitive?.contentOrNull }

    private fun playwrightCommand(tabId: String, action: JsonObject): JsonObject = buildJsonObject {
        put("method", "playwright")
        put("tabId", tabId)
        put("action", action)
    }

    @Test
    fun `playwright parses nested command action and reuses selector engine and aria snapshot`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-pw-1")
        try {
            ext.tabs[51] = ext.tabInfo(51, "https://example.com/pw", "PW")
            val browserId = "extension:instance-pw-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:51", "session-pw-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()
            ext.cdpResponder = { method, cdpParams ->
                if (method != "Runtime.evaluate") null
                else {
                    val expr = cdpParams["expression"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    when {
                        expr == ZCodeBrowserExecutor.PW_ARIA_SNAPSHOT_SCRIPT -> buildJsonObject {
                            put("result", buildJsonObject { put("value", JsonPrimitive("- button \"Go\"")) })
                        }
                        expr.contains("__pwq") && expr.contains(".length") -> buildJsonObject {
                            put("result", buildJsonObject { put("value", JsonPrimitive(2)) })
                        }
                        else -> null
                    }
                }
            }

            val snapshot = backend.execute(request(
                browserId,
                "session-pw-1",
                playwrightCommand("chrome-tab:51", buildJsonObject { put("name", "domSnapshot") }),
            ))
            assertNotNull(snapshot)
            assertEquals(true, snapshot["ok"]?.jsonPrimitive?.booleanOrNull, snapshot.toString())
            assertEquals("- button \"Go\"", snapshot["value"]?.jsonPrimitive?.contentOrNull)

            val count = backend.execute(request(
                browserId,
                "session-pw-1",
                playwrightCommand("chrome-tab:51", buildJsonObject {
                    put("name", "locator")
                    put("selector", "internal:role=button[name=\"Go\"]")
                    put("operation", "count")
                }),
            ))
            assertNotNull(count)
            assertEquals(true, count["ok"]?.jsonPrimitive?.booleanOrNull, count.toString())
            assertEquals("2", count["value"]?.jsonPrimitive?.contentOrNull)

            val exprs = runtimeExpressions(ext)
            assertTrue(exprs.any { it == ZCodeBrowserExecutor.PW_ARIA_SNAPSHOT_SCRIPT }, "snapshot script must be reused")
            assertTrue(exprs.any { it.contains("window.__pwq") && it.contains("internal:role=button") }, exprs.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `playwright locator click and fill perform real CDP actions`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-pw-2")
        try {
            ext.tabs[52] = ext.tabInfo(52, "https://example.com/pw2", "PW2")
            val browserId = "extension:instance-pw-2"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:52", "session-pw-2", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()
            ext.cdpResponder = { method, cdpParams ->
                if (method != "Runtime.evaluate") null
                else {
                    val expr = cdpParams["expression"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    when {
                        expr.contains("__pwq") && expr.contains("cx:r.left") -> buildJsonObject {
                            put("result", buildJsonObject {
                                put("value", buildJsonObject {
                                    put("x", 10); put("y", 20); put("w", 100); put("h", 40); put("cx", 60); put("cy", 40)
                                })
                            })
                        }
                        expr.contains("__pwq") && expr.contains("dispatchEvent") -> buildJsonObject {
                            put("result", buildJsonObject { put("value", buildJsonObject { put("ok", true) }) })
                        }
                        else -> null
                    }
                }
            }

            val click = backend.execute(request(
                browserId,
                "session-pw-2",
                playwrightCommand("chrome-tab:52", buildJsonObject {
                    put("name", "locator")
                    put("selector", "internal:text=\"提交\"")
                    put("operation", "click")
                }),
            ))
            assertNotNull(click)
            assertEquals(true, click["ok"]?.jsonPrimitive?.booleanOrNull, click.toString())
            val mouse = cdpCalls(ext, "Input.dispatchMouseEvent")
            assertEquals(listOf("mousePressed", "mouseReleased"), mouse.map { it["type"]?.jsonPrimitive?.contentOrNull })
            mouse.forEach { event ->
                assertEquals(60.0, event["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
                assertEquals(40.0, event["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
            }

            ext.calls.clear()
            val fill = backend.execute(request(
                browserId,
                "session-pw-2",
                playwrightCommand("chrome-tab:52", buildJsonObject {
                    put("name", "locator")
                    put("selector", "internal:role=textbox[name=\"Name\"]")
                    put("operation", "fill")
                    put("value", "hello")
                }),
            ))
            assertNotNull(fill)
            assertEquals(true, fill["ok"]?.jsonPrimitive?.booleanOrNull, fill.toString())
            val fillExpr = runtimeExpressions(ext).single { it.contains("dispatchEvent") }
            assertTrue(fillExpr.contains("__pwq"), fillExpr)
            assertTrue(fillExpr.contains("internal:role=textbox"), fillExpr)
            assertTrue(fillExpr.contains("\"hello\""), fillExpr)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `cua keypress scroll and drag dispatch real CDP input events`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-cua-1")
        try {
            ext.tabs[55] = ext.tabInfo(55, "https://example.com/cua", "CUA")
            val browserId = "extension:instance-cua-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:55", "session-cua-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            val scroll = backend.execute(request(
                browserId, "session-cua-1",
                buildJsonObject {
                    put("method", "cuaScroll"); put("tabId", "chrome-tab:55")
                    put("x", 100); put("y", 200); put("scrollX", 0); put("scrollY", 600)
                },
            ))
            assertEquals(true, scroll?.get("ok")?.jsonPrimitive?.booleanOrNull, scroll.toString())
            val mouse = cdpCalls(ext, "Input.dispatchMouseEvent")
            assertEquals(listOf("mouseMoved", "mouseWheel"), mouse.map { it["type"]?.jsonPrimitive?.contentOrNull })
            assertEquals(100.0, mouse[1]["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
            assertEquals(600.0, mouse[1]["deltaY"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())

            ext.calls.clear()
            val keypress = backend.execute(request(
                browserId, "session-cua-1",
                buildJsonObject {
                    put("method", "cuaKeypress"); put("tabId", "chrome-tab:55")
                    put("keys", JsonArray(listOf(JsonPrimitive("Control"), JsonPrimitive("a"))))
                },
            ))
            assertEquals(true, keypress?.get("ok")?.jsonPrimitive?.booleanOrNull, keypress.toString())
            val keys = cdpCalls(ext, "Input.dispatchKeyEvent")
            assertEquals(listOf("keyDown", "keyDown", "keyUp", "keyUp"), keys.map { it["type"]?.jsonPrimitive?.contentOrNull })
            assertEquals(listOf("Control", "a", "a", "Control"), keys.map { it["key"]?.jsonPrimitive?.contentOrNull })
            val letterDown = keys[1]
            assertEquals("KeyA", letterDown["code"]?.jsonPrimitive?.contentOrNull)
            assertEquals(65, letterDown["windowsVirtualKeyCode"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            assertEquals(2, letterDown["modifiers"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            assertNull(letterDown["text"]?.jsonPrimitive?.contentOrNull, "Ctrl+A must not send text")

            ext.calls.clear()
            ext.cdpResponder = { method, _ ->
                if (method != "Runtime.evaluate") null
                else buildJsonObject {
                    put("result", buildJsonObject {
                        put("value", buildJsonObject { put("x", 640); put("y", 400) })
                    })
                }
            }
            val domScroll = backend.execute(request(
                browserId, "session-cua-1",
                buildJsonObject {
                    put("method", "domCuaScroll"); put("tabId", "chrome-tab:55")
                    put("scrollX", 0); put("scrollY", 300)
                },
            ))
            assertEquals(true, domScroll?.get("ok")?.jsonPrimitive?.booleanOrNull, domScroll.toString())
            val wheel = cdpCalls(ext, "Input.dispatchMouseEvent").last()
            assertEquals("mouseWheel", wheel["type"]?.jsonPrimitive?.contentOrNull)
            assertEquals(640.0, wheel["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
            assertEquals(400.0, wheel["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())

            ext.calls.clear()
            val drag = backend.execute(request(
                browserId, "session-cua-1",
                buildJsonObject {
                    put("method", "cuaDrag"); put("tabId", "chrome-tab:55")
                    put("path", JsonArray(listOf(
                        buildJsonObject { put("x", 10); put("y", 20) },
                        buildJsonObject { put("x", 30); put("y", 40) },
                    )))
                },
            ))
            assertEquals(true, drag?.get("ok")?.jsonPrimitive?.booleanOrNull, drag.toString())
            val dragMouse = cdpCalls(ext, "Input.dispatchMouseEvent")
            assertEquals("mousePressed", dragMouse.first()["type"]?.jsonPrimitive?.contentOrNull)
            assertEquals("mouseReleased", dragMouse.last()["type"]?.jsonPrimitive?.contentOrNull)
            assertTrue(dragMouse.count { it["type"]?.jsonPrimitive?.contentOrNull == "mouseMoved" } >= 4)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `playwright locator press parses modifier chords and direct press maps key codes`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-keys-1")
        try {
            ext.tabs[56] = ext.tabInfo(56, "https://example.com/keys", "Keys")
            val browserId = "extension:instance-keys-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:56", "session-keys-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            val pressCtrlA = backend.execute(request(
                browserId, "session-keys-1",
                playwrightCommand("chrome-tab:56", buildJsonObject {
                    put("name", "locator")
                    put("selector", "internal:role=textbox[name=\"Name\"]")
                    put("operation", "press")
                    put("value", "Control+a")
                }),
            ))
            assertEquals(true, pressCtrlA?.get("ok")?.jsonPrimitive?.booleanOrNull, pressCtrlA.toString())
            val ctrlKeys = cdpCalls(ext, "Input.dispatchKeyEvent")
            assertEquals(listOf("Control", "a", "a", "Control"), ctrlKeys.map { it["key"]?.jsonPrimitive?.contentOrNull })
            val aDown = ctrlKeys[1]
            assertEquals("KeyA", aDown["code"]?.jsonPrimitive?.contentOrNull)
            assertEquals(65, aDown["windowsVirtualKeyCode"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            assertEquals(2, aDown["modifiers"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            assertNull(aDown["text"]?.jsonPrimitive?.contentOrNull, "Control+a must not send text")
            ext.calls.clear()

            val pressShiftTab = backend.execute(request(
                browserId, "session-keys-1",
                playwrightCommand("chrome-tab:56", buildJsonObject {
                    put("name", "locator")
                    put("selector", "internal:role=textbox[name=\"Name\"]")
                    put("operation", "press")
                    put("value", "Shift+Tab")
                }),
            ))
            assertEquals(true, pressShiftTab?.get("ok")?.jsonPrimitive?.booleanOrNull, pressShiftTab.toString())

            // Direct press with key field also accepts chords and maps letters to real key codes.
            ext.calls.clear()
            val directShiftTab = backend.execute(request(
                browserId, "session-keys-1",
                cmd("method" to "press", "tabId" to "chrome-tab:56", "key" to "Shift+Tab"),
            ))
            assertEquals(true, directShiftTab?.get("ok")?.jsonPrimitive?.booleanOrNull, directShiftTab.toString())
            val directKeys = cdpCalls(ext, "Input.dispatchKeyEvent")
            assertEquals(listOf("Shift", "Tab", "Tab", "Shift"), directKeys.map { it["key"]?.jsonPrimitive?.contentOrNull })
            assertEquals("Tab", directKeys[1]["code"]?.jsonPrimitive?.contentOrNull)
            assertEquals(9, directKeys[1]["windowsVirtualKeyCode"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
            assertEquals(8, directKeys[1]["modifiers"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `direct xpath click resolves ref and sends mouse press and release`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-xpath-1")
        try {
            ext.tabs[53] = ext.tabInfo(53, "https://example.com/xpath", "XPath")
            val browserId = "extension:instance-xpath-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:53", "session-xpath-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()
            ext.cdpResponder = { method, cdpParams ->
                if (method != "Runtime.evaluate") null
                else {
                    val expr = cdpParams["expression"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    when {
                        expr.contains("document.evaluate") && expr.contains("//*[@id='go']") -> buildJsonObject {
                            put("result", buildJsonObject {
                                put("value", buildJsonObject {
                                    put("x", 10); put("y", 20); put("w", 100); put("h", 40); put("cx", 60); put("cy", 40)
                                })
                            })
                        }
                        expr.contains("document.evaluate") && expr.contains("//*[@id='field']") && expr.contains("ok:false") -> buildJsonObject {
                            put("result", buildJsonObject { put("value", buildJsonObject { put("ok", false) }) })
                        }
                        expr.contains("document.evaluate") && expr.contains("//*[@id='field']") && expr.contains("e.focus()") -> buildJsonObject {
                            put("result", buildJsonObject { put("value", buildJsonObject { put("ok", true) }) })
                        }
                        expr.contains("document.evaluate") && expr.contains("//*[@id='box']") -> buildJsonObject {
                            put("result", buildJsonObject {
                                put("value", buildJsonObject {
                                    put("tag", "div"); put("name", ""); put("text", "Box")
                                    put("rect", buildJsonObject { put("x", 1); put("y", 2); put("width", 30); put("height", 40) })
                                })
                            })
                        }
                        else -> null
                    }
                }
            }

            val click = backend.execute(request(
                browserId,
                "session-xpath-1",
                cmd("method" to "click", "tabId" to "chrome-tab:53", "ref" to "//*[@id='go']"),
            ))
            assertNotNull(click)
            assertEquals(true, click["ok"]?.jsonPrimitive?.booleanOrNull, click.toString())
            assertTrue(runtimeExpressions(ext).any { it.contains("document.evaluate") && it.contains("//*[@id='go']") })
            val mouse = cdpCalls(ext, "Input.dispatchMouseEvent")
            assertEquals(listOf("mousePressed", "mouseReleased"), mouse.map { it["type"]?.jsonPrimitive?.contentOrNull })
            mouse.forEach { event ->
                assertEquals(60.0, event["x"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
                assertEquals(40.0, event["y"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull())
            }

            // Missing target / evaluate exception must fail instead of returning ok.
            val missingFill = backend.execute(request(
                browserId,
                "session-xpath-1",
                cmd("method" to "fill", "tabId" to "chrome-tab:53", "ref" to "//*[@id='field']", "value" to "x"),
            ))
            assertEquals(false, missingFill?.get("ok")?.jsonPrimitive?.booleanOrNull, missingFill.toString())
            assertEquals("ref_not_found", missingFill?.get("error")?.jsonObject?.get("code")?.jsonPrimitive?.contentOrNull)
            assertTrue(runtimeExpressions(ext).any { it.contains("document.evaluate") && it.contains("//*[@id='field']") })

            ext.cdpResponder = { method, _ ->
                if (method == "Runtime.evaluate") buildJsonObject {
                    put("result", buildJsonObject { put("subtype", "error"); put("description", "boom") })
                } else null
            }
            val evaluateError = backend.execute(request(
                browserId,
                "session-xpath-1",
                cmd("method" to "evaluate", "tabId" to "chrome-tab:53", "expression" to "throw new Error('boom')"),
            ))
            assertEquals(false, evaluateError?.get("ok")?.jsonPrimitive?.booleanOrNull, evaluateError.toString())
            assertEquals("execution_error", evaluateError?.get("error")?.jsonObject?.get("code")?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `turnEnded detaches user claim but keeps it and next command reattaches`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-turn-1")
        try {
            ext.tabs[54] = ext.tabInfo(54, "https://example.com/turn", "Turn")
            val browserId = "extension:instance-turn-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:54", "session-turn-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            val ended = backend.execute(request(
                browserId,
                "session-turn-1",
                cmd("method" to "turnEnded"),
            ))
            assertNotNull(ended)
            assertEquals(true, ended["ok"]?.jsonPrimitive?.booleanOrNull, ended.toString())
            assertTrue(ext.calls.any { it.first == "debugger.detach" }, ext.calls.toString())
            assertTrue(ext.calls.none { it.first == "tabs.release" || it.first == "tabs.close" }, ext.calls.toString())

            val afterEnd = backend.sessionStatus("session-turn-1", "ws")
            assertEquals("chrome-tab:54", afterEnd["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals(false, afterEnd["debugging"]?.jsonPrimitive?.booleanOrNull, afterEnd.toString())

            ext.calls.clear()
            val evaluate = backend.execute(request(
                browserId,
                "session-turn-1",
                cmd("method" to "evaluate", "tabId" to "chrome-tab:54", "expression" to "1+1"),
            ))
            assertNotNull(evaluate)
            assertEquals(true, evaluate["ok"]?.jsonPrimitive?.booleanOrNull, evaluate.toString())
            assertTrue(ext.calls.any { it.first == "debugger.attach" }, ext.calls.toString())
            assertTrue(ext.calls.any { it.first == "debugger.send" && it.second["method"]?.jsonPrimitive?.contentOrNull == "Page.enable" }, ext.calls.toString())
            val afterReattach = backend.sessionStatus("session-turn-1", "ws")
            assertEquals("chrome-tab:54", afterReattach["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, afterReattach["debugging"]?.jsonPrimitive?.booleanOrNull, afterReattach.toString())

            // Explicit release still removes the logical claim.
            val released = backend.releaseFromSettings(browserId, "chrome-tab:54", "session-turn-1", "ws")
            assertNotNull(released)
            assertTrue(ext.calls.any { it.first == "tabs.release" }, ext.calls.toString())
            assertNull(backend.sessionStatus("session-turn-1", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `claim installs page debug capture for current and future documents`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-capture-1")
        try {
            ext.tabs[61] = ext.tabInfo(61, "https://example.com/capture", "Capture")
            val browserId = "extension:instance-capture-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:61", "session-capture-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())

            val addScript = cdpCalls(ext, "Page.addScriptToEvaluateOnNewDocument")
            assertTrue(addScript.isNotEmpty(), "must register capture for future documents: ${ext.calls}")
            assertTrue(
                addScript.any { it["source"]?.jsonPrimitive?.contentOrNull?.contains("__zcodeDebug") == true },
                addScript.toString(),
            )
            val injected = runtimeExpressions(ext).filter { it.contains("__zcodeDebug") }
            assertTrue(injected.isNotEmpty(), "must inject capture into the already loaded document: ${runtimeExpressions(ext).size}")
        } finally {
            ext.close()
        }
    }

    @Test
    fun `dialog events surface via getDialog and handleDialog resolves them without hanging`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-dialog-1")
        try {
            ext.tabs[62] = ext.tabInfo(62, "https://example.com/dialog", "Dialog")
            val browserId = "extension:instance-dialog-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:62", "session-dialog-1", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.calls.clear()

            ext.sendDebuggerEvent(62, "Page.javascriptDialogOpening", buildJsonObject {
                put("type", "confirm")
                put("message", "Proceed?")
            })

            var getDialog: JsonObject? = null
            val deadline = System.currentTimeMillis() + 2_000
            while (System.currentTimeMillis() < deadline) {
                getDialog = backend.execute(request(
                    browserId, "session-dialog-1",
                    cmd("method" to "getDialog", "tabId" to "chrome-tab:62"),
                ))
                if (getDialog?.get("dialog") != null) break
                Thread.sleep(20)
            }
            assertNotNull(getDialog)
            assertEquals("confirm", getDialog["dialog"]?.jsonObject?.get("type")?.jsonPrimitive?.contentOrNull)
            assertEquals("Proceed?", getDialog["dialog"]?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull)

            // While the dialog is pending, page commands must fail fast instead of hanging.
            val blocked = backend.execute(request(
                browserId, "session-dialog-1",
                cmd("method" to "getState", "tabId" to "chrome-tab:62"),
            ))
            assertEquals(false, blocked?.get("ok")?.jsonPrimitive?.booleanOrNull, blocked.toString())
            assertTrue(
                blocked?.get("error")?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull.orEmpty().contains("对话框"),
                blocked.toString(),
            )

            val handled = backend.execute(request(
                browserId, "session-dialog-1",
                cmd("method" to "handleDialog", "tabId" to "chrome-tab:62", "accept" to "false"),
            ))
            assertEquals(true, handled?.get("ok")?.jsonPrimitive?.booleanOrNull, handled.toString())
            val sent = cdpCalls(ext, "Page.handleJavaScriptDialog")
            assertEquals(1, sent.size, ext.calls.toString())
            assertEquals(false, sent.single()["accept"]?.jsonPrimitive?.booleanOrNull)

            val after = backend.execute(request(
                browserId, "session-dialog-1",
                cmd("method" to "getDialog", "tabId" to "chrome-tab:62"),
            ))
            assertEquals(true, after?.get("ok")?.jsonPrimitive?.booleanOrNull, after.toString())
            assertNull(after?.get("dialog"))

            val noDialog = backend.execute(request(
                browserId, "session-dialog-1",
                cmd("method" to "handleDialog", "tabId" to "chrome-tab:62", "accept" to "true"),
            ))
            assertEquals(false, noDialog?.get("ok")?.jsonPrimitive?.booleanOrNull, noDialog.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `dialog marker from CDP fails evaluate fast instead of hanging`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-dialog-2")
        try {
            ext.tabs[63] = ext.tabInfo(63, "https://example.com/dialog2", "Dialog2")
            val browserId = "extension:instance-dialog-2"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:63", "session-dialog-2", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            ext.cdpResponder = { method, _ ->
                if (method == "Runtime.evaluate") buildJsonObject { put("dialogPending", true) } else null
            }
            val result = backend.execute(request(
                browserId, "session-dialog-2",
                cmd("method" to "evaluate", "tabId" to "chrome-tab:63", "expression" to "confirm('x')"),
            ))
            assertEquals(false, result?.get("ok")?.jsonPrimitive?.booleanOrNull, result.toString())
            assertTrue(
                result?.get("error")?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull.orEmpty().contains("dialog"),
                result.toString(),
            )
        } finally {
            ext.close()
        }
    }

    @Test
    fun `extension descriptor exposes browser and tab capabilities`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-caps-1")
        try {
            val descriptor = backend.descriptors().single()
            val caps = descriptor["capabilities"]!!.jsonObject
            val browserIds = caps["browser"]!!.jsonArray.mapNotNull { it.jsonObject["id"]?.jsonPrimitive?.contentOrNull }
            val tabIds = caps["tab"]!!.jsonArray.mapNotNull { it.jsonObject["id"]?.jsonPrimitive?.contentOrNull }
            assertTrue(browserIds.containsAll(listOf("evaluate", "click", "getDialog", "handleDialog")), browserIds.toString())
            assertTrue(tabIds.containsAll(listOf("snapshot", "screenshot", "getDialog", "handleDialog")), tabIds.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `settings ownership exposes full session and workspace only for managed local claims`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-owner-full-1")
        try {
            ext.tabs[67] = ext.tabInfo(67, "https://example.com/67", "Owner")
            val browserId = "extension:instance-owner-full-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:67", "sess_owner_full_1234", "G:/linked-project")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())

            val row = backend.userTabs(
                browserId,
                "sess_viewer",
                "G:/other",
                managedWorkspaces = listOf("G:/linked-project", "G:/other"),
            ).single().jsonObject
            val owner = row["occupiedBy"]?.jsonObject
            assertNotNull(owner, row.toString())
            assertEquals("…" + "sess_owner_full_1234".takeLast(8), owner["sessionId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("linked-project", owner["workspace"]?.jsonPrimitive?.contentOrNull)
            assertEquals("sess_owner_full_1234", owner["sessionIdFull"]?.jsonPrimitive?.contentOrNull)
            assertEquals("G:/linked-project", owner["workspacePath"]?.jsonPrimitive?.contentOrNull)
            assertEquals(listOf("sess_owner_full_1234"), backend.claimedSessionIds())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `session delete release detaches owned tabs while other sessions keep theirs`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-session-release-1")
        try {
            ext.tabs[68] = ext.tabInfo(68, "https://example.com/68", "A")
            ext.tabs[69] = ext.tabInfo(69, "https://example.com/69", "B")
            val browserId = "extension:instance-session-release-1"
            val a = backend.claimFromSettings(browserId, "chrome-tab:68", "sess_delete", "ws")
            val b = backend.claimFromSettings(browserId, "chrome-tab:69", "sess_keep", "ws")
            assertEquals(true, a?.get("ok")?.jsonPrimitive?.booleanOrNull, a.toString())
            assertEquals(true, b?.get("ok")?.jsonPrimitive?.booleanOrNull, b.toString())
            ext.calls.clear()

            val released = backend.releaseSessionClaims("sess_delete")
            assertEquals(1, released)
            assertTrue(ext.calls.any { it.first == "tabs.release" && it.second["tabId"]?.jsonPrimitive?.contentOrNull?.toIntOrNull() == 68 }, ext.calls.toString())
            assertNull(backend.sessionStatus("sess_delete", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("chrome-tab:69", backend.sessionStatus("sess_keep", "ws")["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals(listOf("sess_keep"), backend.claimedSessionIds())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `tabs removed event clears claim and frees the tab`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-removed-1")
        try {
            ext.tabs[70] = ext.tabInfo(70, "https://example.com/70", "Removed")
            val browserId = "extension:instance-removed-1"
            val claim = backend.claimFromSettings(browserId, "chrome-tab:70", "sess_removed", "ws")
            assertEquals(true, claim?.get("ok")?.jsonPrimitive?.booleanOrNull, claim.toString())
            assertTrue(backend.claimedSessionIds().contains("sess_removed"))

            ext.sendRemoved(70)
            val deadline = System.currentTimeMillis() + 3_000
            var status = backend.sessionStatus("sess_removed", "ws")
            while (System.currentTimeMillis() < deadline && status["tabId"]?.jsonPrimitive?.contentOrNull != null) {
                Thread.sleep(10)
                status = backend.sessionStatus("sess_removed", "ws")
            }
            assertNull(status["tabId"]?.jsonPrimitive?.contentOrNull, status.toString())
            assertFalse(backend.claimedSessionIds().contains("sess_removed"))
            ext.tabs[70] = ext.tabInfo(70, "https://example.com/70", "Reopened")
            val reclaimed = backend.claimFromSettings(browserId, "chrome-tab:70", "sess_removed", "ws")
            assertEquals(true, reclaimed?.get("ok")?.jsonPrimitive?.booleanOrNull, reclaimed.toString())
        } finally {
            ext.close()
        }
    }

    @Test
    fun `newTab auto claims created tab and session status feeds the banner`() = withBackend { backend, server, port ->
        val ext = connect(port, server, "instance-newtab-1")
        try {
            val browserId = "extension:instance-newtab-1"
            val created = backend.execute(request(
                browserId, "session-newtab",
                cmd("method" to "newTab"),
                workspaceKey = "ws",
            ))
            assertNotNull(created)
            assertEquals(true, created["ok"]?.jsonPrimitive?.booleanOrNull, created.toString())
            val tabRef = created["tab"]?.jsonObject?.get("tabId")?.jsonPrimitive?.contentOrNull
            assertNotNull(tabRef)
            assertTrue(tabRef.startsWith("chrome-tab:"), tabRef)
            assertTrue(ext.calls.any { it.first == "debugger.attach" }, ext.calls.toString())
            assertTrue(
                ext.calls.any {
                    it.first == "debugger.send" &&
                        it.second["method"]?.jsonPrimitive?.contentOrNull == "Page.enable"
                },
                ext.calls.toString(),
            )

            val status = backend.sessionStatus("session-newtab", "ws")
            assertEquals("browserExtensionSessionStatus", status["op"]?.jsonPrimitive?.contentOrNull)
            assertEquals(tabRef, status["tabId"]?.jsonPrimitive?.contentOrNull)
            assertEquals("New Tab", status["title"]?.jsonPrimitive?.contentOrNull)
            assertEquals(true, status["debugging"]?.jsonPrimitive?.booleanOrNull)
        } finally {
            ext.close()
        }
    }

    @Test
    fun `open extensions page goes through the matching connected browser extension`() = withBackend { backend, server, port ->
        val chrome = connect(port, server, "instance-open-chrome", browserName = "Google Chrome")
        val edge = connect(port, server, "instance-open-edge", browserName = "Microsoft Edge")
        try {
            assertNull(backend.openExtensionsPage("Google Chrome"))
            val chromeCall = chrome.calls.last { it.first == "tabs.openExtensions" }
            assertEquals("chrome", chromeCall.second["browser"]?.jsonPrimitive?.contentOrNull)

            assertNull(backend.openExtensionsPage("Microsoft Edge"))
            val edgeCall = edge.calls.last { it.first == "tabs.openExtensions" }
            assertEquals("edge", edgeCall.second["browser"]?.jsonPrimitive?.contentOrNull)
        } finally {
            chrome.close()
            edge.close()
        }
    }
}
