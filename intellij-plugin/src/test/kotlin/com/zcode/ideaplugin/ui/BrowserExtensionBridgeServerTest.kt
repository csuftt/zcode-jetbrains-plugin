package com.zcode.ideaplugin.ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.java_websocket.client.WebSocketClient
import org.java_websocket.drafts.Draft_6455
import org.java_websocket.handshake.ServerHandshake
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BrowserExtensionBridgeServerTest {
    private val json = Json { ignoreUnknownKeys = true }
    private companion object {
        const val TEST_TOKEN = "test-bridge-token-abcdefghijklmnop"
    }
    private val officialOrigin = "chrome-extension://${BrowserExtensionBridgeServer.DEFAULT_EXTENSION_ID}"

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------

    private fun freePorts(count: Int): List<Int> {
        val sockets = (1..count).map {
            ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        }
        val ports = sockets.map { it.localPort }
        sockets.forEach { it.close() }
        return ports
    }

    private fun newServer(
        ports: List<Int> = freePorts(1),
        helloTimeoutMs: Long = 5_000L,
        heartbeatIntervalMs: Long = 0L,
        requestTimeoutMs: Long = 5_000L,
        maxMessageBytes: Int = BrowserExtensionBridgeServer.DEFAULT_MAX_MESSAGE_BYTES,
        allowedExtensionIds: Set<String> = setOf(BrowserExtensionBridgeServer.DEFAULT_EXTENSION_ID),
        logger: (String) -> Unit = {},
        authToken: String = TEST_TOKEN,
    ) = BrowserExtensionBridgeServer(
        authToken = authToken,
        appName = "TestZCode",
        allowedExtensionIds = allowedExtensionIds,
        ports = ports,
        logger = logger,
        helloTimeoutMs = helloTimeoutMs,
        heartbeatIntervalMs = heartbeatIntervalMs,
        requestTimeoutMs = requestTimeoutMs,
        maxMessageBytes = maxMessageBytes,
    )

    private fun rawHttp(port: Int, request: String): String {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3_000
            socket.getOutputStream().write(request.toByteArray(Charsets.ISO_8859_1))
            socket.getOutputStream().flush()
            return socket.getInputStream().readBytes().toString(Charsets.UTF_8)
        }
    }

    private fun withServer(
        server: BrowserExtensionBridgeServer = newServer(),
        block: (BrowserExtensionBridgeServer, Int) -> Unit,
    ) {
        val port = server.start()
        try {
            block(server, port)
        } finally {
            server.stop()
        }
    }

    private class FakeExtension(
        port: Int,
        origin: String,
        private val json: Json,
        private val token: String = TEST_TOKEN,
    ) : WebSocketClient(
        URI("ws://127.0.0.1:$port${BrowserExtensionBridgeServer.BRIDGE_PATH}"),
        Draft_6455(),
        mapOf("Origin" to origin),
        3_000,
    ) {
        val opened = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val messages = LinkedBlockingQueue<String>()
        val requests = CopyOnWriteArrayList<JsonObject>()
        @Volatile var closeCode: Int? = null
        @Volatile var closeReason: String? = null
        @Volatile var error: Exception? = null
        @Volatile var autoPong: Boolean = true
        @Volatile var requestHandler: ((id: Long, method: String, params: JsonObject) -> Unit)? = null

        override fun onOpen(handshakedata: ServerHandshake) {
            opened.countDown()
        }

        override fun onMessage(message: String) {
            messages.add(message)
            val obj = runCatching { json.parseToJsonElement(message).jsonObject }.getOrNull() ?: return
            if (obj["type"]?.jsonPrimitive?.contentOrNull != "request") return
            val id = obj["id"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() ?: return
            val method = obj["method"]?.jsonPrimitive?.contentOrNull ?: return
            val params = obj["params"] as? JsonObject ?: JsonObject(emptyMap())
            requests.add(obj)
            requestHandler?.invoke(id, method, params)
        }

        override fun onClose(code: Int, reason: String, remote: Boolean) {
            closeCode = code
            closeReason = reason
            closed.countDown()
        }

        override fun onError(ex: Exception) {
            error = ex
        }

        override fun onWebsocketPing(conn: org.java_websocket.WebSocket?, f: org.java_websocket.framing.Framedata?) {
            if (autoPong) {
                super.onWebsocketPing(conn, f)
            }
        }

        fun sendJson(obj: JsonObject) {
            send(obj.toString())
        }

        fun sendHello(
            instanceId: String = "instance-12345678",
            protocolVersion: Int = BrowserExtensionBridgeServer.PROTOCOL_VERSION,
            extensionVersion: String = "0.1.3",
            browserName: String? = "Chrome",
            browserVersion: String? = "125.0.0.0",
            platform: String? = "Windows",
            clientNonce: String = "0123456789abcdef0123456789abcdef",
            authToken: String = token,
            authOverride: String? = null,
        ): JsonObject {
            val auth = authOverride ?: BrowserExtensionBridgeServer.hmacSha256Hex(
                authToken,
                BrowserExtensionBridgeServer.helloAuthMessage(clientNonce, instanceId),
            )
            val hello = buildJsonObject {
                put("type", "hello")
                put("protocolVersion", protocolVersion)
                put("extensionVersion", extensionVersion)
                put("instanceId", instanceId)
                if (browserName != null) put("browserName", browserName)
                if (browserVersion != null) put("browserVersion", browserVersion)
                if (platform != null) put("platform", platform)
                put("clientNonce", clientNonce)
                put("auth", auth)
            }
            sendJson(hello)
            return hello
        }

        fun awaitWelcome(timeoutMs: Long = 3_000): JsonObject? {
            val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
            while (true) {
                val remaining = deadline - System.nanoTime()
                if (remaining <= 0) return null
                val message = messages.poll(remaining, TimeUnit.NANOSECONDS) ?: return null
                val obj = runCatching { json.parseToJsonElement(message).jsonObject }.getOrNull() ?: continue
                if (obj["type"]?.jsonPrimitive?.contentOrNull == "welcome") return obj
                // Put non-welcome messages back at the end so tests can observe them later.
                messages.add(message)
                return null
            }
        }

        fun respond(id: Long, result: JsonObject? = null, error: JsonObject? = null) {
            val obj = buildJsonObject {
                put("type", "response")
                put("id", id)
                if (error != null) put("error", error)
                else if (result != null) put("result", result)
            }
            sendJson(obj)
        }

        fun awaitMessageOfType(type: String, timeoutMs: Long = 3_000): JsonObject? {
            val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
            while (true) {
                val remaining = deadline - System.nanoTime()
                if (remaining <= 0) return null
                val message = messages.poll(remaining, TimeUnit.NANOSECONDS) ?: return null
                val obj = runCatching { json.parseToJsonElement(message).jsonObject }.getOrNull() ?: continue
                if (obj["type"]?.jsonPrimitive?.contentOrNull == type) return obj
            }
        }
    }

    private fun connectExtension(port: Int, origin: String = officialOrigin, token: String = TEST_TOKEN): FakeExtension {
        val client = FakeExtension(port, origin, json, token)
        assertTrue(client.connectBlocking(3, TimeUnit.SECONDS), "WebSocket handshake should succeed")
        assertTrue(client.opened.await(3, TimeUnit.SECONDS))
        return client
    }

    private fun waitUntil(timeoutMs: Long = 3_000, condition: () -> Boolean): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            if (condition()) return true
            Thread.sleep(10)
        }
        return condition()
    }

    // ---------------------------------------------------------------------
    // Constants / ping / HTTP validation
    // ---------------------------------------------------------------------

    @Test
    fun `official constants and browser id prefix`() {
        assertEquals("zcode", BrowserExtensionBridgeServer.APP_ID)
        assertEquals(1, BrowserExtensionBridgeServer.PROTOCOL_VERSION)
        assertEquals("/zcode-browser-bridge/v1", BrowserExtensionBridgeServer.BRIDGE_PATH)
        assertEquals("/zcode-browser-bridge/v1/ping", BrowserExtensionBridgeServer.PING_PATH)
        assertEquals(listOf(47821, 47822, 47823, 47824), BrowserExtensionBridgeServer.DEFAULT_PORTS)
        assertEquals("ofnaepbiekfnncjlhlplgnoiogkcjhpg", BrowserExtensionBridgeServer.DEFAULT_EXTENSION_ID)
        assertEquals("extension:abc", BrowserExtensionBridgeServer.browserIdFor("abc"))
    }

    @Test
    fun `ping returns official payload with no-store headers and default origin is optional`() = withServer { server, port ->
        val response = rawHttp(
            port,
            "GET ${BrowserExtensionBridgeServer.PING_PATH} HTTP/1.1\r\n" +
                "Host: 127.0.0.1:$port\r\n" +
                "Connection: close\r\n\r\n",
        )
        assertTrue(response.startsWith("HTTP/1.1 200 OK"), response)
        assertTrue(response.contains("content-type: application/json", ignoreCase = true), response)
        assertTrue(response.contains("cache-control: no-store", ignoreCase = true), response)
        val body = response.substringAfter("\r\n\r\n")
        val parsed = json.parseToJsonElement(body).jsonObject
        assertEquals("zcode", parsed["app"]?.jsonPrimitive?.contentOrNull)
        assertEquals(1, parsed["protocolVersion"]?.jsonPrimitive?.contentOrNull?.toInt())
        assertEquals("TestZCode", parsed["appName"]?.jsonPrimitive?.contentOrNull)
        assertEquals(parsed, server.pingInfo())
    }

    @Test
    fun `ping accepts allowed extension origin`() = withServer { _, port ->
        val response = rawHttp(
            port,
            "GET ${BrowserExtensionBridgeServer.PING_PATH} HTTP/1.1\r\n" +
                "Host: 127.0.0.1:$port\r\n" +
                "Origin: $officialOrigin\r\n" +
                "Connection: close\r\n\r\n",
        )
        assertTrue(response.startsWith("HTTP/1.1 200 OK"), response)
    }

    @Test
    fun `ping rejects wrong host origin path and method with 404`() = withServer { _, port ->
        val wrongHost = rawHttp(
            port,
            "GET ${BrowserExtensionBridgeServer.PING_PATH} HTTP/1.1\r\n" +
                "Host: 127.0.0.1:${port + 1}\r\nConnection: close\r\n\r\n",
        )
        assertTrue(wrongHost.startsWith("HTTP/1.1 404"), wrongHost)

        val wrongOrigin = rawHttp(
            port,
            "GET ${BrowserExtensionBridgeServer.PING_PATH} HTTP/1.1\r\n" +
                "Host: 127.0.0.1:$port\r\n" +
                "Origin: chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n" +
                "Connection: close\r\n\r\n",
        )
        assertTrue(wrongOrigin.startsWith("HTTP/1.1 404"), wrongOrigin)

        val wrongPath = rawHttp(
            port,
            "GET /zcode-browser-bridge/v1/pong HTTP/1.1\r\n" +
                "Host: 127.0.0.1:$port\r\nConnection: close\r\n\r\n",
        )
        assertTrue(wrongPath.startsWith("HTTP/1.1 404"), wrongPath)

        val post = rawHttp(
            port,
            "POST ${BrowserExtensionBridgeServer.PING_PATH} HTTP/1.1\r\n" +
                "Host: 127.0.0.1:$port\r\nConnection: close\r\n\r\n",
        )
        assertTrue(post.startsWith("HTTP/1.1 404"), post)
    }

    @Test
    fun `websocket upgrade rejects unknown origin missing origin wrong path and wrong host with 403`() = withServer { _, port ->
        fun upgrade(path: String, host: String, origin: String?): String {
            val originLine = if (origin != null) "Origin: $origin\r\n" else ""
            return rawHttp(
                port,
                "GET $path HTTP/1.1\r\n" +
                    "Host: $host\r\n" +
                    originLine +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
                    "Sec-WebSocket-Version: 13\r\n\r\n",
            )
        }
        assertTrue(upgrade(BrowserExtensionBridgeServer.BRIDGE_PATH, "127.0.0.1:$port", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").startsWith("HTTP/1.1 403"))
        assertTrue(upgrade(BrowserExtensionBridgeServer.BRIDGE_PATH, "127.0.0.1:$port", null).startsWith("HTTP/1.1 403"))
        assertTrue(upgrade("/wrong", "127.0.0.1:$port", officialOrigin).startsWith("HTTP/1.1 403"))
        assertTrue(upgrade(BrowserExtensionBridgeServer.BRIDGE_PATH, "localhost:$port", officialOrigin).startsWith("HTTP/1.1 403"))
        assertTrue(upgrade(BrowserExtensionBridgeServer.PING_PATH, "127.0.0.1:$port", officialOrigin).startsWith("HTTP/1.1 403"))
    }

    // ---------------------------------------------------------------------
    // Port pool
    // ---------------------------------------------------------------------

    @Test
    fun `port pool picks next free port and reports all occupied`() {
        val ports = freePorts(2)
        val blocker = ServerSocket(ports[0], 1, InetAddress.getByName("127.0.0.1"))
        try {
            val logs = CopyOnWriteArrayList<String>()
            val server = newServer(ports = ports, logger = { logs.add(it) })
            try {
                assertEquals(ports[1], server.start())
                assertEquals(ports[1], server.start()) // idempotent
                assertTrue(server.isRunning)
                assertEquals(ports[1], server.port)
                assertEquals(ports[1], server.status().port)
                assertTrue(server.status().running)
                assertTrue(logs.any { it.contains("port=${ports[0]} unavailable before start") })
                assertFalse(logs.any { it.contains("error conn=false") }, logs.toString())
            } finally {
                server.stop()
            }
        } finally {
            blocker.close()
        }
    }

    @Test
    fun `concurrent IDE bridges select distinct ports and concurrent start is idempotent`() {
        val ports = freePorts(2)
        val guardDir = java.nio.file.Files.createTempDirectory("zcgui-bridge-bind-test")
        val guardFile = guardDir.resolve("bridge.lock").toFile()
        val logs = CopyOnWriteArrayList<String>()
        val first = BrowserExtensionBridgeServer(authToken = TEST_TOKEN, ports = ports, logger = { logs.add(it) }, bindLockFile = guardFile)
        val second = BrowserExtensionBridgeServer(authToken = TEST_TOKEN, ports = ports, logger = { logs.add(it) }, bindLockFile = guardFile)
        val pool = Executors.newFixedThreadPool(3)
        val ready = CountDownLatch(1)
        try {
            val a = pool.submit<Int> { ready.await(); first.start() }
            val b = pool.submit<Int> { ready.await(); second.start() }
            val c = pool.submit<Int> { ready.await(); first.start() }
            ready.countDown()
            val firstPort = a.get(10, TimeUnit.SECONDS)
            val secondPort = b.get(10, TimeUnit.SECONDS)
            assertEquals(firstPort, c.get(10, TimeUnit.SECONDS))
            assertEquals(ports.toSet(), setOf(firstPort, secondPort))
            assertTrue(first.isRunning && second.isRunning)
            assertFalse(logs.any { it.contains("error conn=false") }, logs.toString())
        } finally {
            pool.shutdownNow()
            first.stop()
            second.stop()
            guardDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `start throws when every port is occupied`() {
        val ports = freePorts(2)
        val blockers = ports.map { ServerSocket(it, 1, InetAddress.getByName("127.0.0.1")) }
        try {
            val server = newServer(ports = ports)
            val error = assertFailsWith<IllegalStateException> { server.start() }
            assertTrue(error.message!!.contains("127.0.0.1"), error.message)
            assertFalse(server.isRunning)
            assertNull(server.port)
            assertNotNull(server.status().error)
        } finally {
            blockers.forEach { it.close() }
        }
    }

    // ---------------------------------------------------------------------
    // Hello / connection registry / reconnect generation
    // ---------------------------------------------------------------------

    @Test
    fun `hello gets welcome and publishes connection info and status`() = withServer { server, port ->
        val events = CopyOnWriteArrayList<List<BrowserExtensionBridgeClient>>()
        val subscription = server.onConnectionChanged { events.add(it) }
        val extension = connectExtension(port)
        try {
            val hello = extension.sendHello(instanceId = "instance-abcdefgh", browserName = "Edge", browserVersion = "126.0.0.1", platform = "Windows")
            val welcome = extension.awaitWelcome()
            assertNotNull(welcome)
            assertEquals("zcode", welcome["app"]?.jsonPrimitive?.contentOrNull)
            assertEquals(1, welcome["protocolVersion"]?.jsonPrimitive?.contentOrNull?.toInt())
            assertEquals("TestZCode", welcome["appName"]?.jsonPrimitive?.contentOrNull)
            val nonce = hello["clientNonce"]?.jsonPrimitive?.contentOrNull.orEmpty()
            assertEquals(
                BrowserExtensionBridgeServer.hmacSha256Hex(TEST_TOKEN, BrowserExtensionBridgeServer.welcomeAuthMessage(nonce)),
                welcome["auth"]?.jsonPrimitive?.contentOrNull,
            )

            assertTrue(waitUntil { server.connections().size == 1 })
            val client = server.connections().single()
            assertEquals("instance-abcdefgh", client.instanceId)
            assertEquals("extension:instance-abcdefgh", client.browserId)
            assertEquals(1L, client.generation)
            assertEquals("0.1.3", client.extensionVersion)
            assertEquals("Edge", client.browserName)
            assertEquals("126.0.0.1", client.browserVersion)
            assertEquals("Windows", client.platform)
            assertTrue(client.isOpen)
            assertFalse(client.closed)
            assertNotNull(client.sessionId)
            assertTrue(client.connectedAtMs > 0)
            assertNotNull(client.remoteAddress)
            assertEquals(client, server.connection(client.sessionId))
            assertNull(server.connection("missing"))

            val status = server.status()
            assertTrue(status.running)
            assertEquals(port, status.port)
            assertNull(status.error)
            assertEquals(listOf(client), status.connections)
            assertTrue(waitUntil { events.isNotEmpty() && events.last().size == 1 })
        } finally {
            extension.close()
        }

        assertTrue(waitUntil { server.connections().isEmpty() })
        assertTrue(extension.closed.await(3, TimeUnit.SECONDS))
        assertEquals(1000, extension.closeCode)
    }

    @Test
    fun `hello with a forged auth proof closes with 1008 and never registers`() = withServer { server, port ->
        fun rejectHello(block: (FakeExtension) -> Unit) {
            val extension = connectExtension(port)
            try {
                block(extension)
                assertTrue(extension.closed.await(3, TimeUnit.SECONDS), "connection should close")
                assertEquals(1008, extension.closeCode)
                assertEquals("unauthorized", extension.closeReason)
            } finally {
                extension.close()
            }
        }
        rejectHello { it.sendHello(instanceId = "instance-badauth", authOverride = "0".repeat(64)) }
        rejectHello { it.sendHello(instanceId = "instance-badtoken", authToken = "wrong-bridge-token-abcdefghijklmnop") }
        assertTrue(waitUntil { server.connections().isEmpty() })
    }

    @Test
    fun `invalid hello variants close with 1002 and never register`() = withServer { server, port ->
        fun connectAndSend(raw: String, expectedReason: String? = null) {
            val extension = connectExtension(port)
            try {
                extension.send(raw)
                assertTrue(extension.closed.await(3, TimeUnit.SECONDS), "connection should close")
                assertEquals(1002, extension.closeCode)
                if (expectedReason != null) assertEquals(expectedReason, extension.closeReason)
            } finally {
                extension.close()
            }
        }
        connectAndSend("{not json", "invalid hello")
        connectAndSend("[]")
        connectAndSend("""{"type":"hello","protocolVersion":2,"extensionVersion":"0.1.3","instanceId":"instance-12345678"}""", "incompatible hello")
        connectAndSend("""{"type":"hello","protocolVersion":1,"extensionVersion":"","instanceId":"instance-12345678"}""", "incompatible hello")
        connectAndSend("""{"type":"hello","protocolVersion":1,"extensionVersion":"0.1.3","instanceId":"short"}""", "incompatible hello")
        connectAndSend("""{"type":"hello","protocolVersion":1,"extensionVersion":"0.1.3","instanceId":"instance-12345678","browserName":123}""", "incompatible hello")
        connectAndSend("""{"type":"ping"}""", "incompatible hello")
        assertTrue(waitUntil { server.connections().isEmpty() })
    }

    @Test
    fun `hello timeout closes unauthenticated socket`() {
        val server = newServer(helloTimeoutMs = 150L)
        withServer(server) { _, port ->
            val extension = connectExtension(port)
            try {
                assertTrue(extension.closed.await(3, TimeUnit.SECONDS))
                assertTrue(server.connections().isEmpty())
            } finally {
                extension.close()
            }
        }
    }

    @Test
    fun `reconnect with same instance increments generation and closes old connection`() = withServer { server, port ->
        val first = connectExtension(port)
        val second = connectExtension(port)
        try {
            first.sendHello(instanceId = "reconnect-instance")
            assertNotNull(first.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 })
            val firstClient = server.connections().single()
            assertEquals(1L, firstClient.generation)
            val firstClosed = CountDownLatch(1)
            firstClient.onClose { firstClosed.countDown() }

            second.sendHello(instanceId = "reconnect-instance")
            assertNotNull(second.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 && server.connections().single().generation == 2L })
            val secondClient = server.connections().single()
            assertEquals(2L, secondClient.generation)
            assertEquals("extension:reconnect-instance", secondClient.browserId)
            assertTrue(waitUntil { firstClient.closed })
            assertTrue(firstClosed.await(3, TimeUnit.SECONDS))
            assertTrue(waitUntil { first.closed.count == 0L })
        } finally {
            first.close()
            second.close()
        }

        // A later reconnect after a full disconnect continues to increment the generation.
        val third = connectExtension(port)
        try {
            third.sendHello(instanceId = "reconnect-instance")
            assertNotNull(third.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 && server.connections().single().generation == 3L })
        } finally {
            third.close()
        }
    }

    // ---------------------------------------------------------------------
    // Request / response / events / heartbeat / message limit
    // ---------------------------------------------------------------------

    @Test
    fun `concurrent request ids resolve out of order and errors map to bridge exception`() = withServer { server, port ->
        val extension = connectExtension(port)
        try {
            extension.sendHello(instanceId = "request-instance")
            assertNotNull(extension.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 })
            val client = server.connections().single()

            val executor = Executors.newFixedThreadPool(2)
            val results = mutableMapOf<String, Result<kotlinx.serialization.json.JsonElement?>>()
            val futures = listOf(
                executor.submit<Result<kotlinx.serialization.json.JsonElement?>> {
                    runCatching { client.request("tabs.get", buildJsonObject { put("tabId", 1) }) }
                },
                executor.submit<Result<kotlinx.serialization.json.JsonElement?>> {
                    runCatching { client.request("tabs.list") }
                },
            )
            assertTrue(waitUntil { extension.requests.size == 2 })
            val requests = extension.requests.toList()
            val tabsGet = requests.first { it["method"]?.jsonPrimitive?.contentOrNull == "tabs.get" }
            val tabsList = requests.first { it["method"]?.jsonPrimitive?.contentOrNull == "tabs.list" }
            val getJson = tabsGet["id"]!!.jsonPrimitive.content.toLong()
            val listJson = tabsList["id"]!!.jsonPrimitive.content.toLong()
            assertTrue(getJson >= 1 && listJson >= 1 && getJson != listJson)

            // Respond out of order: tabs.list first (array result), then tabs.get.
            extension.respond(listJson, result = null)
            extension.sendJson(buildJsonObject {
                put("type", "response")
                put("id", listJson)
                put("result", kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("a"))))
            })
            extension.respond(getJson, result = buildJsonObject { put("tabId", 1); put("url", "https://example.com") })

            futures.forEach { it.get(3, TimeUnit.SECONDS) }
            executor.shutdownNow()

            // The first list response above had no result; that request resolved to null. Send a fresh
            // request to assert the array result is returned verbatim.
            val arrayResult = AtomicReference<kotlinx.serialization.json.JsonElement?>()
            val arrayFuture = executorSubmit { arrayResult.set(client.request("tabs.list")) }
            assertTrue(waitUntil { extension.requests.size == 3 })
            val thirdReq = extension.requests.last()
            val thirdId = thirdReq["id"]!!.jsonPrimitive.content.toLong()
            extension.sendJson(buildJsonObject {
                put("type", "response")
                put("id", thirdId)
                put("result", kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("x"), JsonPrimitive("y"))))
            })
            arrayFuture.get(3, TimeUnit.SECONDS)
            assertEquals(2, (arrayResult.get() as kotlinx.serialization.json.JsonArray).size)

            // Error response maps code/message/dispatched.
            val errorFuture = executorSubmit { runCatching { client.request("tabs.get", buildJsonObject { put("tabId", 99) }) } }
            assertTrue(waitUntil { extension.requests.size == 4 })
            val errorId = extension.requests.last()["id"]!!.jsonPrimitive.content.toLong()
            extension.respond(errorId, error = buildJsonObject { put("code", "tab_not_found"); put("message", "Chrome tab 99 no longer exists") })
            val errorResult = errorFuture.get(3, TimeUnit.SECONDS)
            val exception = errorResult.exceptionOrNull()
            assertTrue(exception is BrowserExtensionBridgeClient.BridgeException, "got $exception")
            exception as BrowserExtensionBridgeClient.BridgeException
            assertEquals("tab_not_found", exception.code)
            assertEquals("Chrome tab 99 no longer exists", exception.message)
            assertTrue(exception.dispatched)
        } finally {
            extension.close()
        }
    }

    private fun <T> executorSubmit(block: () -> T): java.util.concurrent.Future<T> {
        val executor = Executors.newSingleThreadExecutor()
        return executor.submit<T> { block() }.also { executor.shutdown() }
    }

    @Test
    fun `request timeout and disconnect both fail pending requests`() = withServer { server, port ->
        val extension = connectExtension(port)
        try {
            extension.sendHello(instanceId = "timeout-instance")
            assertNotNull(extension.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 })
            val client = server.connections().single()

            val timeoutException = assertFailsWith<BrowserExtensionBridgeClient.BridgeException> {
                client.request("tabs.list", timeoutMs = 150L)
            }
            assertEquals("timeout", timeoutException.code)
            assertTrue(timeoutException.dispatched)
            assertTrue(timeoutException.message!!.contains("timed out"))

            val pending = executorSubmit { runCatching { client.request("tabs.get", buildJsonObject { put("tabId", 1) }, 5_000L) } }
            assertTrue(waitUntil { extension.requests.size == 1 })
            extension.close()
            val disconnected = pending.get(3, TimeUnit.SECONDS).exceptionOrNull()
            assertTrue(disconnected is BrowserExtensionBridgeClient.BridgeException, "got $disconnected")
            disconnected as BrowserExtensionBridgeClient.BridgeException
            assertEquals("disconnected", disconnected.code)
            assertTrue(disconnected.dispatched)
            assertTrue(waitUntil { server.connections().isEmpty() })
            assertTrue(client.closed)
            assertNotNull(client.closeReason)
            // Requests after disconnect fail immediately without being sent.
            val afterClose = assertFailsWith<BrowserExtensionBridgeClient.BridgeException> {
                client.request("tabs.list")
            }
            assertEquals("disconnected", afterClose.code)
            assertFalse(afterClose.dispatched)
        } finally {
            extension.close()
        }
    }

    @Test
    fun `application ping pong and events are routed`() = withServer { server, port ->
        val extension = connectExtension(port)
        try {
            extension.sendHello(instanceId = "event-instance")
            assertNotNull(extension.awaitWelcome())
            assertTrue(waitUntil { server.connections().size == 1 })
            val client = server.connections().single()

            val events = CopyOnWriteArrayList<Pair<String, kotlinx.serialization.json.JsonElement?>>()
            val sub = client.onEvent { event, params -> events.add(event to params) }
            extension.sendJson(buildJsonObject { put("type", "ping") })
            val pong = extension.awaitMessageOfType("pong")
            assertNotNull(pong)

            extension.sendJson(buildJsonObject {
                put("type", "event")
                put("event", "debugger.detached")
                put("params", buildJsonObject { put("tabId", 7); put("reason", "canceled_by_user") })
            })
            assertTrue(waitUntil { events.size == 1 })
            assertEquals("debugger.detached", events[0].first)
            val params = events[0].second as JsonObject
            assertEquals(7, params["tabId"]?.jsonPrimitive?.contentOrNull?.toInt())
            assertEquals("canceled_by_user", params["reason"]?.jsonPrimitive?.contentOrNull)
            sub.close()

            // Malformed events and unknown messages are ignored without killing the connection.
            extension.send("not json")
            extension.sendJson(buildJsonObject { put("type", "event"); put("event", "") })
            extension.sendJson(buildJsonObject { put("type", "unknown") })
            extension.sendJson(buildJsonObject { put("type", "ping") })
            assertNotNull(extension.awaitMessageOfType("pong"))
            assertTrue(client.isOpen)
            assertTrue(server.connections().contains(client))
        } finally {
            extension.close()
        }
    }

    @Test
    fun `missing websocket pong triggers heartbeat timeout`() {
        val server = newServer(heartbeatIntervalMs = 120L)
        withServer(server) { server, port ->
            val extension = connectExtension(port)
            extension.autoPong = false
            try {
                extension.sendHello(instanceId = "heartbeat-instance")
                assertNotNull(extension.awaitWelcome())
                assertTrue(waitUntil { server.connections().size == 1 })
                val client = server.connections().single()
                val closedLatch = CountDownLatch(1)
                client.onClose { closedLatch.countDown() }
                assertTrue(closedLatch.await(4, TimeUnit.SECONDS), "heartbeat timeout should close client")
                assertTrue(client.closed)
                assertEquals("heartbeat timeout", client.closeReason)
                assertTrue(waitUntil { server.connections().isEmpty() })
            } finally {
                extension.close()
            }
        }
    }

    @Test
    fun `pong keeps heartbeat alive`() {
        val server = newServer(heartbeatIntervalMs = 100L)
        withServer(server) { server, port ->
            val extension = connectExtension(port)
            try {
                extension.sendHello(instanceId = "heartbeat-ok-instance")
                assertNotNull(extension.awaitWelcome())
                assertTrue(waitUntil { server.connections().size == 1 })
                Thread.sleep(450)
                assertTrue(server.connections().isNotEmpty(), "client replying to pings must stay connected")
                assertFalse(server.connections().single().closed)
            } finally {
                extension.close()
            }
        }
    }

    @Test
    fun `oversized message is rejected by max message limit`() {
        val server = newServer(maxMessageBytes = 512)
        withServer(server) { server, port ->
            val extension = connectExtension(port)
            try {
                extension.sendHello(instanceId = "size-instance")
                assertNotNull(extension.awaitWelcome())
                assertTrue(waitUntil { server.connections().size == 1 })
                extension.send("x".repeat(2_000))
                assertTrue(extension.closed.await(3, TimeUnit.SECONDS))
                assertTrue(waitUntil { server.connections().isEmpty() })
            } finally {
                extension.close()
            }
        }
    }

    @Test
    fun `stop is idempotent closes clients and clears connections`() {
        val server = newServer(ports = freePorts(1))
        val port = server.start()
        val extension = connectExtension(port)
        extension.sendHello(instanceId = "stop-instance")
        assertNotNull(extension.awaitWelcome())
        assertTrue(waitUntil { server.connections().size == 1 })
        val client = server.connections().single()
        val statusSub = server.status()
        assertEquals(1, statusSub.connections.size)

        server.stop()
        server.stop()
        assertFalse(server.isRunning)
        assertNull(server.port)
        assertTrue(server.connections().isEmpty())
        assertTrue(client.closed)
        assertTrue(waitUntil { extension.closed.count == 0L })
        assertFalse(server.status().running)

        // A server may be restarted after stop and binds again.
        val restartedPort = server.start()
        assertTrue(restartedPort > 0)
        server.stop()
        extension.close()
    }
}
