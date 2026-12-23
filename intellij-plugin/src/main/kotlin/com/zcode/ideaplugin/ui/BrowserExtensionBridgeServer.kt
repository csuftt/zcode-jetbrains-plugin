package com.zcode.ideaplugin.ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.java_websocket.WebSocket
import org.java_websocket.WebSocketAdapter
import org.java_websocket.WebSocketImpl
import org.java_websocket.drafts.Draft
import org.java_websocket.drafts.Draft_6455
import org.java_websocket.enums.ReadyState
import org.java_websocket.exceptions.InvalidDataException
import org.java_websocket.extensions.IExtension
import org.java_websocket.framing.CloseFrame
import org.java_websocket.framing.Framedata
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.handshake.HandshakeImpl1Server
import org.java_websocket.handshake.ServerHandshakeBuilder
import org.java_websocket.protocols.IProtocol
import org.java_websocket.protocols.Protocol
import org.java_websocket.server.DefaultWebSocketServerFactory
import org.java_websocket.server.WebSocketServer
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.ByteChannel
import java.nio.channels.FileChannel
import java.nio.channels.ServerSocketChannel
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Error raised by a bridge request; mirrors the official extension bridge error semantics. */
open class BrowserExtensionBridgeRequestException(
    val code: String,
    override val message: String,
    val dispatched: Boolean,
    val owner: JsonObject? = null,
) : RuntimeException(message)

/** Snapshot of the local bridge server, suitable for polling from the settings page. */
data class BridgeStatus(
    val running: Boolean,
    val port: Int?,
    val error: String?,
    val connections: List<BrowserExtensionBridgeClient>,
)

internal data class BridgeHello(
    val protocolVersion: Int,
    val extensionVersion: String,
    val instanceId: String,
    val browserName: String?,
    val browserVersion: String?,
    val platform: String?,
    val clientNonce: String,
    val auth: String,
)

internal data class BridgeResponseFrame(
    val id: Long,
    val result: JsonElement?,
    val error: BridgeResponseError?,
)

internal data class BridgeResponseError(
    val code: String?,
    val message: String,
    val owner: JsonObject? = null,
)

/**
 * Local loopback WebSocket bridge for the ZCode Chrome/Edge MV3 extension.
 *
 * Protocol reference: ZCode Desktop 4.2.1 ChromeExtensionBridgeServer / service-worker.js.
 * - binds only 127.0.0.1 across the official port pool 47821..47824
 * - serves HTTP GET /zcode-browser-bridge/v1/ping for the extension pre-flight probe
 * - accepts WebSocket upgrades at /zcode-browser-bridge/v1 only from chrome-extension://<allowed id>
 * - mutually authenticates hello/welcome with HMAC-SHA256 over per-connection nonces using
 *   the installation token shared via ~/.zcgui/bridge-token and bridge-token.json
 * - validates the first hello frame, assigns a per-instanceId reconnect generation, tracks
 *   requests by numeric id with timeout/close cleanup, and heartbeats with WebSocket ping frames
 */
class BrowserExtensionBridgeServer(
    private val authToken: String,
    private val appName: String = "ZCode",
    private val allowedExtensionIds: Set<String> = setOf(DEFAULT_EXTENSION_ID),
    private val ports: List<Int> = DEFAULT_PORTS,
    private val logger: (String) -> Unit = {},
    private val helloTimeoutMs: Long = 5_000L,
    private val heartbeatIntervalMs: Long = 15_000L,
    private val requestTimeoutMs: Long = 30_000L,
    private val maxMessageBytes: Int = DEFAULT_MAX_MESSAGE_BYTES,
    private val bindLockFile: File? = if (ports.any { it in DEFAULT_PORTS }) {
        File(System.getProperty("user.home"), ".zcgui/browser-extension-bridge.lock")
    } else null,
) : AutoCloseable {
    companion object {
        const val APP_ID = "zcode"
        const val PROTOCOL_VERSION = 1
        const val BRIDGE_PATH = "/zcode-browser-bridge/v1"
        const val PING_PATH = "/zcode-browser-bridge/v1/ping"
        const val HELLO_AUTH_PREFIX = "zcode-bridge:v1:hello:"
        const val WELCOME_AUTH_PREFIX = "zcode-bridge:v1:welcome:"
        val DEFAULT_PORTS: List<Int> = listOf(47821, 47822, 47823, 47824)
        const val DEFAULT_EXTENSION_ID = "ofnaepbiekfnncjlhlplgnoiogkcjhpg"
        const val DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024 * 1024
        private const val MAX_HTTP_HEADER_BYTES = 16 * 1024
        private const val BIND_WAIT_MS = 3_000L
        private const val LOOPBACK_HOST = "127.0.0.1"
        private const val BROWSER_ID_PREFIX = "extension:"
        private val portSelectionLock = Any()

        fun browserIdFor(instanceId: String): String = "$BROWSER_ID_PREFIX$instanceId"

        fun helloAuthMessage(clientNonce: String, instanceId: String): String =
            "$HELLO_AUTH_PREFIX$clientNonce:$instanceId"

        fun welcomeAuthMessage(clientNonce: String): String = "$WELCOME_AUTH_PREFIX$clientNonce"

        fun hmacSha256Hex(token: String, message: String): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(token.toByteArray(Charsets.UTF_8), "HmacSHA256"))
            val digest = mac.doFinal(message.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }
    }

    init {
        require(authToken.length >= 16) { "browser bridge authToken is required" }
    }

    private val json = Json { ignoreUnknownKeys = true }
    private val lock = Any()
    private val listeners = CopyOnWriteArrayList<(List<BrowserExtensionBridgeClient>) -> Unit>()

    private var server: BridgeWebSocketServer? = null
    private var boundPort: Int? = null
    private var running = false
    private var lastError: String? = null
    private var scheduler: ScheduledExecutorService? = null

    private val generationByInstanceId = HashMap<String, Long>()
    private val activeBySessionId = LinkedHashMap<String, BrowserExtensionBridgeClient>()
    private val activeByBrowserId = HashMap<String, BrowserExtensionBridgeClient>()

    private val clientByConn = ConcurrentHashMap<WebSocket, BrowserExtensionBridgeClient>()
    private val pendingHelloByConn = ConcurrentHashMap<WebSocket, PendingHello>()

    val port: Int? get() = synchronized(lock) { boundPort }
    val isRunning: Boolean get() = synchronized(lock) { running }

    /** Payload served by GET /zcode-browser-bridge/v1/ping (same fields as the official server). */
    fun pingInfo(): JsonObject = buildJsonObject {
        put("app", APP_ID)
        put("protocolVersion", PROTOCOL_VERSION)
        put("appName", appName)
    }

    /**
     * Bind the first free loopback port. Returns the port; throws when every port is occupied.
     * Calling start() while already running is a no-op returning the bound port.
     */
    @Synchronized
    fun start(): Int {
        synchronized(lock) {
            if (running && boundPort != null) return boundPort!!
            lastError = null
        }
        return synchronized(portSelectionLock) {
            val guard = bindLockFile
            if (guard == null) {
                startOnAvailablePort()
            } else {
                // Only hold the lock while selecting/binding. Each IDE still owns its own bridge.
                guard.parentFile?.mkdirs()
                FileChannel.open(guard.toPath(), StandardOpenOption.CREATE, StandardOpenOption.WRITE).use { channel ->
                    channel.lock().use { startOnAvailablePort() }
                }
            }
        }
    }

    private fun startOnAvailablePort(): Int {
        val timer = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "zcode-browser-bridge-timer").apply { isDaemon = true }
        }
        synchronized(lock) { scheduler = timer }
        val failures = mutableListOf<String>()
        for (port in ports) {
            if (port !in 1..65535) {
                failures += "$port (invalid port)"
                continue
            }
            // Java-WebSocket logs a failed bind at ERROR before invoking onError. Probe
            // with the same exclusive loopback bind first, so ordinary port contention
            // never reaches that asynchronous fatal-error path.
            val probeError = runCatching {
                ServerSocketChannel.open().use { channel ->
                    channel.socket().reuseAddress = false
                    channel.bind(InetSocketAddress(InetAddress.getByName(LOOPBACK_HOST), port))
                }
            }.exceptionOrNull()
            if (probeError != null) {
                failures += "$port (${probeError.message ?: probeError.javaClass.simpleName})"
                log("[chrome-extension-bridge] port=$port unavailable before start: ${probeError.message}")
                continue
            }
            val candidate = createServer(port)
            val error = candidate.startAndAwait(port)
            if (error == null) {
                synchronized(lock) {
                    server = candidate
                    boundPort = port
                    running = true
                    lastError = null
                }
                log("[chrome-extension-bridge] listening port=$port")
                return port
            }
            failures += "$port (${error.message ?: error.javaClass.simpleName})"
            runCatching { candidate.stop(100) }
            log("[chrome-extension-bridge] port=$port unavailable: ${error.message}")
        }
        synchronized(lock) {
            scheduler = null
            running = false
            boundPort = null
            server = null
        }
        timer.shutdownNow()
        val message = "Unable to bind local browser bridge on 127.0.0.1 ports ${ports.joinToString(",")}: " +
            failures.joinToString("; ")
        synchronized(lock) { lastError = message }
        throw IllegalStateException(message)
    }

    /** Stop the listener and close every extension connection. Idempotent. */
    @Synchronized
    fun stop() {
        val oldClients = connections()
        val oldServer: BridgeWebSocketServer?
        val oldScheduler: ScheduledExecutorService?
        synchronized(lock) {
            oldServer = server
            oldScheduler = scheduler
            server = null
            scheduler = null
            boundPort = null
            running = false
            generationByInstanceId.clear()
            activeBySessionId.clear()
            activeByBrowserId.clear()
        }
        pendingHelloByConn.values.forEach { it.timer?.cancel(false) }
        pendingHelloByConn.clear()
        oldClients.forEach { runCatching { it.close() } }
        if (oldServer != null) {
            runCatching { oldServer.stop(1_000) }
        }
        oldScheduler?.shutdownNow()
        clientByConn.clear()
        runCatching { notifyConnectionChanged() }
        log("[chrome-extension-bridge] stopped")
    }

    override fun close() = stop()

    fun connections(): List<BrowserExtensionBridgeClient> =
        synchronized(lock) { activeBySessionId.values.toList() }

    fun clientForBrowserId(browserId: String): BrowserExtensionBridgeClient? =
        synchronized(lock) { activeByBrowserId[browserId] }

    fun connection(sessionId: String): BrowserExtensionBridgeClient? =
        synchronized(lock) { activeBySessionId[sessionId] }

    fun status(): BridgeStatus {
        val currentPort: Int?
        val currentRunning: Boolean
        val error: String?
        val clients: List<BrowserExtensionBridgeClient>
        synchronized(lock) {
            currentPort = boundPort
            currentRunning = running
            error = lastError
            clients = activeBySessionId.values.toList()
        }
        return BridgeStatus(currentRunning, currentPort, error, clients)
    }

    /** Register a listener notified with a connection snapshot whenever connections change. */
    fun onConnectionChanged(listener: (List<BrowserExtensionBridgeClient>) -> Unit): AutoCloseable {
        listeners.add(listener)
        return AutoCloseable { listeners.remove(listener) }
    }

    internal fun defaultRequestTimeoutMs(): Long = requestTimeoutMs

    internal fun log(message: String) {
        runCatching { logger(message) }
    }

    internal fun onClientClosed(client: BrowserExtensionBridgeClient) {
        val removed: Boolean
        synchronized(lock) {
            val bySession = activeBySessionId.remove(client.sessionId) != null
            val byBrowser = if (activeByBrowserId[client.browserId] === client) {
                activeByBrowserId.remove(client.browserId)
                true
            } else false
            removed = bySession || byBrowser
        }
        if (removed) {
            log("[chrome-extension-bridge] disconnected browserId=${client.browserId} generation=${client.generation} reason=${client.closeReason ?: "?"}")
            notifyConnectionChanged()
        }
    }

    private fun notifyConnectionChanged() {
        val snapshot = connections()
        for (listener in listeners) {
            runCatching { listener(snapshot) }
                .onFailure { log("[chrome-extension-bridge] connection listener failed: ${it.message}") }
        }
    }

    private fun createServer(port: Int): BridgeWebSocketServer {
        val maxFrame = maxMessageBytes.coerceAtLeast(1)
        val drafts = listOf<Draft>(
            Draft_6455(emptyList<IExtension>(), listOf<IProtocol>(Protocol("")), maxFrame)
        )
        val allowedOrigins = allowedExtensionIds.map { "chrome-extension://$it" }.toSet()
        return BridgeWebSocketServer(port, drafts, allowedOrigins, pingInfo().toString())
    }

    private inner class BridgeWebSocketServer(
        private val port: Int,
        drafts: List<Draft>,
        private val allowedOrigins: Set<String>,
        private val pingBody: String,
    ) : WebSocketServer(
        InetSocketAddress(InetAddress.getByName(LOOPBACK_HOST), port),
        2,
        drafts
    ) {
        private val startLatch = CountDownLatch(1)
        @Volatile private var startError: Throwable? = null
        @Volatile private var bindSettled = false

        init {
            isDaemon = true
            connectionLostTimeout = 0 // we own the official 15s heartbeat semantics
            setWebSocketFactory(object : DefaultWebSocketServerFactory() {
                override fun createWebSocket(a: WebSocketAdapter, d: List<Draft>): WebSocketImpl =
                    BridgeHttpAwareWebSocket(a, d, port, allowedOrigins, pingBody)

                override fun createWebSocket(a: WebSocketAdapter, d: Draft): WebSocketImpl =
                    BridgeHttpAwareWebSocket(a, listOf(d), port, allowedOrigins, pingBody)
            })
        }

        fun startAndAwait(port: Int): Throwable? {
            try {
                start()
            } catch (e: Exception) {
                return e
            }
            val ok = runCatching { startLatch.await(BIND_WAIT_MS, TimeUnit.MILLISECONDS) }.getOrDefault(false)
            if (!ok) return IllegalStateException("timed out waiting to bind 127.0.0.1:$port")
            return startError
        }

        override fun onStart() {
            bindSettled = true
            startLatch.countDown()
        }

        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            val pending = PendingHello(conn)
            pendingHelloByConn[conn] = pending
            val task = scheduler?.schedule({
                if (pendingHelloByConn[conn] === pending) {
                    pendingHelloByConn.remove(conn, pending)
                    log("[chrome-extension-bridge] hello timeout")
                    conn.terminateConnection(CloseFrame.ABNORMAL_CLOSE, "hello timeout")
                }
            }, helloTimeoutMs, TimeUnit.MILLISECONDS)
            pending.timer = task
        }

        override fun onMessage(conn: WebSocket, message: String) {
            val pending = pendingHelloByConn[conn]
            if (pending != null) {
                handleHello(conn, pending, message)
                return
            }
            val client = clientByConn[conn] ?: return
            handleClientMessage(client, message)
        }

        override fun onMessage(conn: WebSocket, message: ByteBuffer) {
            // Binary frames are not part of the bridge protocol.
        }

        override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
            pendingHelloByConn.remove(conn)?.timer?.cancel(false)
            val client = clientByConn.remove(conn) ?: return
            val protocolReason = "$code${if (reason.isNotEmpty()) " $reason" else ""}"
            client.markClosed(protocolReason)
            onClientClosed(client)
        }

        override fun onError(conn: WebSocket?, ex: Exception) {
            if (conn == null && !bindSettled) {
                startError = ex
                startLatch.countDown()
            }
            log("[chrome-extension-bridge] error conn=${conn != null}: ${ex.message ?: ex.javaClass.simpleName}")
        }

        override fun onWebsocketHandshakeReceivedAsServer(
            conn: WebSocket,
            draft: Draft,
            request: ClientHandshake,
        ): ServerHandshakeBuilder {
            val path = request.resourceDescriptor
            val host = request.getFieldValue("Host")
            val origin = request.getFieldValue("Origin")
            if (path != BRIDGE_PATH || host != "$LOOPBACK_HOST:$port" || origin == null || origin !in allowedOrigins) {
                log("[chrome-extension-bridge] rejected upgrade path=${path ?: ""} origin=${origin ?: "<none>"}")
                throw InvalidDataException(CloseFrame.POLICY_VALIDATION, "forbidden")
            }
            return HandshakeImpl1Server()
        }

        override fun onWebsocketPong(conn: WebSocket, f: Framedata) {
            clientByConn[conn]?.onPong()
        }

        private fun handleHello(conn: WebSocket, pending: PendingHello, raw: String) {
            pendingHelloByConn.remove(conn, pending)
            pending.timer?.cancel(false)
            pending.timer = null

            val parsed = runCatching { json.parseToJsonElement(raw) }.getOrNull()
            val obj = parsed as? JsonObject
            if (obj == null) {
                if (parsed == null) conn.close(CloseFrame.PROTOCOL_ERROR, "invalid hello")
                else conn.close(CloseFrame.PROTOCOL_ERROR, "incompatible hello")
                return
            }
            val hello = parseHello(obj)
            if (hello == null || hello.protocolVersion != PROTOCOL_VERSION) {
                conn.close(CloseFrame.PROTOCOL_ERROR, "incompatible hello")
                return
            }
            if (!verifyHelloAuth(hello)) {
                log("[chrome-extension-bridge] rejected hello: unauthorized instance=${hello.instanceId.take(24)}")
                conn.close(CloseFrame.POLICY_VALIDATION, "unauthorized")
                return
            }

            val welcome = buildJsonObject {
                put("type", "welcome")
                put("app", APP_ID)
                put("protocolVersion", PROTOCOL_VERSION)
                put("appName", appName)
                put("auth", hmacSha256Hex(authToken, welcomeAuthMessage(hello.clientNonce)))
            }.toString()
            var sendFailed = false
            runCatching { conn.send(welcome) }.onFailure {
                sendFailed = true
                conn.terminateConnection(CloseFrame.ABNORMAL_CLOSE, "welcome failed")
            }
            if (sendFailed) return
            attachClient(conn, hello)
        }

        private fun attachClient(conn: WebSocket, hello: BridgeHello) {
            val browserId = browserIdFor(hello.instanceId)
            var oldClient: BrowserExtensionBridgeClient? = null
            val client: BrowserExtensionBridgeClient
            synchronized(lock) {
                val generation = (generationByInstanceId[hello.instanceId] ?: 0L) + 1L
                generationByInstanceId[hello.instanceId] = generation
                oldClient = activeByBrowserId[browserId]
                client = BrowserExtensionBridgeClient(this@BrowserExtensionBridgeServer, conn, hello, generation)
                activeBySessionId[client.sessionId] = client
                activeByBrowserId[browserId] = client
                clientByConn[conn] = client
            }
            log("[chrome-extension-bridge] connected browser=${hello.browserName ?: "?"} extension=${hello.extensionVersion} browserId=$browserId generation=${client.generation}")
            client.startHeartbeat()
            oldClient?.let { old ->
                log("[chrome-extension-bridge] replacing existing connection browserId=$browserId generation=${old.generation}")
                runCatching { old.close() }
            }
            notifyConnectionChanged()
        }

        private fun handleClientMessage(client: BrowserExtensionBridgeClient, raw: String) {
            val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return
            when (obj.stringField("type")) {
                "response" -> parseResponse(obj)?.let { frame -> client.deliverResponse(frame) }
                "event" -> parseEvent(obj)?.let { (event, params) -> client.deliverEvent(event, params) }
                "ping" -> client.sendText("""{"type":"pong"}""")
                "pong" -> Unit
                else -> Unit
            }
        }

        private fun verifyHelloAuth(hello: BridgeHello): Boolean {
            val expected = hmacSha256Hex(authToken, helloAuthMessage(hello.clientNonce, hello.instanceId))
            return MessageDigest.isEqual(
                expected.toByteArray(Charsets.UTF_8),
                hello.auth.toByteArray(Charsets.UTF_8),
            )
        }

        private fun parseHello(obj: JsonObject): BridgeHello? {
            if (obj.stringField("type") != "hello") return null
            val protocolVersion = obj.intField("protocolVersion") ?: return null
            val extensionVersion = obj.requiredString("extensionVersion", 1, 64) ?: return null
            val instanceId = obj.requiredString("instanceId", 8, 128) ?: return null
            val browserName = obj.optionalString("browserName", 64) ?: return null
            val browserVersion = obj.optionalString("browserVersion", 64) ?: return null
            val platform = obj.optionalString("platform", 32) ?: return null
            val clientNonce = obj.requiredString("clientNonce", 32, 32) ?: return null
            val auth = obj.requiredString("auth", 64, 64) ?: return null
            return BridgeHello(
                protocolVersion = protocolVersion,
                extensionVersion = extensionVersion,
                instanceId = instanceId,
                browserName = browserName.getOrNull(),
                browserVersion = browserVersion.getOrNull(),
                platform = platform.getOrNull(),
                clientNonce = clientNonce,
                auth = auth,
            )
        }

        private fun parseResponse(obj: JsonObject): BridgeResponseFrame? {
            if (obj.stringField("type") != "response") return null
            val id = obj.longField("id") ?: return null
            if (id < 0) return null
            var error: BridgeResponseError? = null
            if (obj.containsKey("error")) {
                val errorEl = obj["error"] as? JsonObject ?: return null
                val message = errorEl.stringField("message") ?: return null
                val code: String?
                if (errorEl.containsKey("code")) {
                    val codeEl = errorEl["code"] as? JsonPrimitive ?: return null
                    if (!codeEl.isString) return null
                    code = codeEl.content
                } else code = null
                val owner = (errorEl["owner"] as? JsonObject)?.takeIf { it.isNotEmpty() }
                error = BridgeResponseError(code, message, owner)
            }
            val result = if (obj.containsKey("result")) obj["result"] else null
            return BridgeResponseFrame(id, result, error)
        }

        private fun parseEvent(obj: JsonObject): Pair<String, JsonElement?>? {
            if (obj.stringField("type") != "event") return null
            val event = obj.stringField("event") ?: return null
            if (event.isEmpty()) return null
            val params = if (obj.containsKey("params")) obj["params"] else null
            return event to params
        }
    }

    internal fun startHeartbeat(client: BrowserExtensionBridgeClient) {
        if (heartbeatIntervalMs <= 0) return
        val timer = scheduler ?: return
        val missed = AtomicInteger(0)
        val task = timer.scheduleAtFixedRate({
            if (client.closed) return@scheduleAtFixedRate
            if (missed.get() >= 2) {
                client.forceTerminate("heartbeat timeout")
                return@scheduleAtFixedRate
            }
            missed.incrementAndGet()
            runCatching { client.sendWebSocketPing() }.onFailure {
                client.forceTerminate("heartbeat timeout")
            }
        }, heartbeatIntervalMs, heartbeatIntervalMs, TimeUnit.MILLISECONDS)
        client.setHeartbeat(task, missed)
    }

    private class PendingHello(val conn: WebSocket) {
        @Volatile var timer: ScheduledFuture<*>? = null
    }

    private fun JsonObject.stringField(key: String): String? {
        val el = this[key] as? JsonPrimitive ?: return null
        return if (el.isString) el.content else null
    }

    private fun JsonObject.intField(key: String): Int? {
        val el = this[key] as? JsonPrimitive ?: return null
        if (el.isString) return null
        return el.intOrNull
    }

    private fun JsonObject.longField(key: String): Long? {
        val el = this[key] as? JsonPrimitive ?: return null
        if (el.isString) return null
        return el.longOrNull
    }

    private fun JsonObject.requiredString(key: String, min: Int, max: Int): String? {
        val value = stringField(key) ?: return null
        if (value.length !in min..max) return null
        return value
    }

    /** Result.success(null) = absent, Result.success(value) = present, null = malformed. */
    private fun JsonObject.optionalString(key: String, maxLen: Int): Result<String?>? {
        if (!containsKey(key)) return Result.success(null)
        val prim = this[key] as? JsonPrimitive ?: return null
        if (!prim.isString) return null
        val value = prim.content
        if (value.length > maxLen) return null
        return Result.success(value)
    }

    private class BridgeHttpAwareWebSocket(
        listener: WebSocketAdapter,
        drafts: List<Draft>,
        private val port: Int,
        private val allowedOrigins: Set<String>,
        private val pingBody: String,
    ) : WebSocketImpl(listener, drafts) {
        private val pendingHeaders = ByteArrayOutputStream()
        private var headerDecided = false

        override fun decode(socketBuffer: ByteBuffer) {
            if (headerDecided || readyState != ReadyState.NOT_YET_CONNECTED) {
                super.decode(socketBuffer)
                return
            }
            if (!socketBuffer.hasRemaining()) return
            val chunk = ByteArray(socketBuffer.remaining())
            socketBuffer.get(chunk)
            pendingHeaders.write(chunk)
            if (pendingHeaders.size() > MAX_HTTP_HEADER_BYTES) {
                headerDecided = true
                respondAndClose(HttpReply(431, "Request Header Fields Too Large"))
                return
            }
            val data = pendingHeaders.toByteArray()
            val headerEnd = findHeaderEnd(data)
            if (headerEnd < 0) return
            headerDecided = true
            val headerText = String(data, 0, headerEnd - 4, Charsets.ISO_8859_1)
            val parsed = parseHttpRequest(headerText)
            if (parsed == null) {
                respondAndClose(HttpReply(404, "Not Found"))
                return
            }
            val (method, target, headers) = parsed
            val host = headers["host"]
            val origin = headers["origin"]
            val hasUpgrade = headers.containsKey("upgrade")
            if (hasUpgrade) {
                val valid = method == "GET" &&
                    target == BRIDGE_PATH &&
                    host == "$LOOPBACK_HOST:$port" &&
                    origin != null && origin in allowedOrigins &&
                    headers["upgrade"]?.equals("websocket", ignoreCase = true) == true
                if (!valid) {
                    respondAndClose(HttpReply(403, "Forbidden"))
                    return
                }
                super.decode(ByteBuffer.wrap(data))
                return
            }
            val reply = if (method == "GET" &&
                target == PING_PATH &&
                host == "$LOOPBACK_HOST:$port" &&
                (origin == null || origin in allowedOrigins)
            ) {
                HttpReply(200, "OK", "application/json", true, pingBody)
            } else {
                HttpReply(404, "Not Found")
            }
            respondAndClose(reply)
        }

        private fun respondAndClose(reply: HttpReply) {
            writeAll(channel, reply.encode())
            closeConnection(CloseFrame.NORMAL, "http", false)
        }

        private fun writeAll(channel: ByteChannel?, bytes: ByteArray) {
            if (channel == null) return
            val buffer = ByteBuffer.wrap(bytes)
            val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(1_000)
            while (buffer.hasRemaining()) {
                val written = try {
                    channel.write(buffer)
                } catch (_: IOException) {
                    return
                }
                if (written > 0) continue
                if (System.nanoTime() >= deadline) return
                try {
                    Thread.sleep(1)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    return
                }
            }
        }

        private fun findHeaderEnd(data: ByteArray): Int {
            for (i in 0..data.size - 4) {
                if (data[i] == '\r'.code.toByte() &&
                    data[i + 1] == '\n'.code.toByte() &&
                    data[i + 2] == '\r'.code.toByte() &&
                    data[i + 3] == '\n'.code.toByte()
                ) return i + 4
            }
            return -1
        }

        private fun parseHttpRequest(headerText: String): Triple<String, String, Map<String, String>>? {
            val lines = headerText.split("\r\n")
            if (lines.isEmpty()) return null
            val parts = lines[0].split(" ", limit = 3)
            if (parts.size != 3 || !parts[2].startsWith("HTTP/")) return null
            val headers = HashMap<String, String>()
            for (line in lines.drop(1)) {
                if (line.isEmpty()) continue
                val idx = line.indexOf(':')
                if (idx <= 0) continue
                val name = line.substring(0, idx).trim().lowercase(Locale.ROOT)
                val value = line.substring(idx + 1).trim()
                headers[name] = if (headers.containsKey(name)) headers[name] + ", " + value else value
            }
            return Triple(parts[0], parts[1], headers)
        }
    }

    private data class HttpReply(
        val status: Int,
        val reason: String,
        val contentType: String? = null,
        val noStore: Boolean = false,
        val body: String = "",
    ) {
        fun encode(): ByteArray {
            val bodyBytes = body.toByteArray(Charsets.UTF_8)
            val head = buildString {
                append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
                if (contentType != null) append("content-type: ").append(contentType).append("\r\n")
                if (noStore) append("cache-control: no-store\r\n")
                append("content-length: ").append(bodyBytes.size).append("\r\n")
                append("connection: close\r\n\r\n")
            }.toByteArray(Charsets.ISO_8859_1)
            return head + bodyBytes
        }
    }
}

/** One authenticated MV3 extension connection to the local bridge. */
class BrowserExtensionBridgeClient internal constructor(
    private val server: BrowserExtensionBridgeServer,
    internal val conn: WebSocket,
    private val hello: BridgeHello,
    val generation: Long,
) {
    val sessionId: String = UUID.randomUUID().toString()
    val instanceId: String = hello.instanceId
    val browserId: String = BrowserExtensionBridgeServer.browserIdFor(hello.instanceId)
    val extensionVersion: String = hello.extensionVersion
    val browserName: String? = hello.browserName
    val browserVersion: String? = hello.browserVersion
    val platform: String? = hello.platform
    val connectedAtMs: Long = System.currentTimeMillis()

    @Volatile private var closedFlag = false
    @Volatile private var closeReasonValue: String? = null

    val isOpen: Boolean get() = !closedFlag && conn.isOpen
    val closed: Boolean get() = closedFlag
    val closeReason: String? get() = closeReasonValue

    private val nextRequestId = AtomicLong(0)
    private val pendingRequests = ConcurrentHashMap<Long, PendingRequest>()
    private val eventListeners = CopyOnWriteArrayList<(String, JsonElement?) -> Unit>()
    private val closeListeners = CopyOnWriteArrayList<(String?) -> Unit>()
    private val closeLock = Any()
    private val heartbeatLock = Any()
    private var heartbeatTask: ScheduledFuture<*>? = null
    private var missedPongs: AtomicInteger? = null

    /** Raw WebSocket remote socket address, useful for diagnostics/status. */
    val remoteAddress: String? get() = runCatching { conn.remoteSocketAddress?.toString() }.getOrNull()

    fun sendText(text: String): Boolean {
        if (!isOpen) return false
        return try {
            conn.send(text)
            true
        } catch (_: Throwable) {
            false
        }
    }

    /**
     * Send a bridge request and wait for the matching response. The result is the extension's
     * official per-method result (object, array, or absent => null).
     */
    fun request(
        method: String,
        params: JsonObject = JsonObject(emptyMap()),
        timeoutMs: Long? = null,
    ): JsonElement? {
        if (closedFlag) {
            throw BridgeException("disconnected", "Chrome extension is disconnected", false)
        }
        val id = nextRequestId.incrementAndGet()
        val pending = PendingRequest(method)
        pendingRequests[id] = pending
        if (closedFlag) {
            pendingRequests.remove(id, pending)
            throw BridgeException("disconnected", "Chrome extension is disconnected", false)
        }
        val payload = buildJsonObject {
            put("type", "request")
            put("id", id)
            put("method", method)
            put("params", params)
        }.toString()
        if (!sendText(payload)) {
            pendingRequests.remove(id, pending)
            throw BridgeException("disconnected", "Chrome extension is disconnected", false)
        }
        val effectiveTimeout = timeoutMs ?: server.defaultRequestTimeoutMs()
        return try {
            pending.future.get(effectiveTimeout, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            if (pendingRequests.remove(id, pending)) {
                val error = BridgeException(
                    "timeout",
                    "Chrome extension request $method timed out after ${effectiveTimeout}ms",
                    true,
                )
                pending.fail(error)
                throw error
            }
            // A response/disconnect raced the timeout and already claimed the pending entry.
            try {
                pending.future.get(100, TimeUnit.MILLISECONDS)
            } catch (e: Exception) {
                throw unwrapRequestException(e, method) ?: BridgeException(
                    "timeout",
                    "Chrome extension request $method timed out after ${effectiveTimeout}ms",
                    true,
                )
            }
        } catch (_: InterruptedException) {
            pendingRequests.remove(id, pending)
            pending.fail(BridgeException("cancelled", "Chrome extension request cancelled", true))
            Thread.currentThread().interrupt()
            throw BridgeException("cancelled", "Chrome extension request cancelled", true)
        } catch (e: ExecutionException) {
            throw unwrapRequestException(e, method)
                ?: BridgeException("disconnected", "Chrome extension disconnected during $method", true)
        }
    }

    private fun unwrapRequestException(e: Throwable, method: String): BridgeException? {
        val cause = when (e) {
            is ExecutionException -> e.cause
            else -> e
        }
        return when (cause) {
            is BridgeException -> cause
            is BrowserExtensionBridgeRequestException -> BridgeException(cause.code, cause.message, cause.dispatched, cause.owner)
            else -> if (cause != null) BridgeException(
                "execution_error",
                cause.message ?: "Chrome extension request $method failed",
                true,
            ) else null
        }
    }

    fun onEvent(listener: (event: String, params: JsonElement?) -> Unit): AutoCloseable {
        eventListeners.add(listener)
        return AutoCloseable { eventListeners.remove(listener) }
    }

    fun onClose(listener: (reason: String?) -> Unit): AutoCloseable {
        var invokeNow = false
        synchronized(closeLock) {
            if (closedFlag) invokeNow = true else closeListeners.add(listener)
        }
        if (invokeNow) {
            runCatching { listener(closeReasonValue) }
                .onFailure { server.log("[chrome-extension-bridge] close listener failed: ${it.message}") }
            return AutoCloseable {}
        }
        return AutoCloseable { closeListeners.remove(listener) }
    }

    fun close() {
        val changed = markClosed("closed by ZCode")
        try {
            conn.close()
        } catch (_: Throwable) {
            try {
                conn.terminateConnection(CloseFrame.ABNORMAL_CLOSE, "closed by ZCode")
            } catch (_: Throwable) {
                // already gone
            }
        }
        if (changed) server.onClientClosed(this)
    }

    internal fun forceTerminate(reason: String) {
        val changed = markClosed(reason)
        try {
            conn.terminateConnection(CloseFrame.ABNORMAL_CLOSE, reason)
        } catch (_: Throwable) {
            // already gone
        }
        if (changed) server.onClientClosed(this)
    }

    internal fun markClosed(reason: String): Boolean {
        val listeners: List<(String?) -> Unit>
        synchronized(closeLock) {
            if (closedFlag) return false
            closedFlag = true
            if (closeReasonValue == null) closeReasonValue = reason
            listeners = closeListeners.toList()
            closeListeners.clear()
        }
        eventListeners.clear()
        cancelHeartbeat()
        for (entry in pendingRequests.entries.toList()) {
            if (pendingRequests.remove(entry.key, entry.value)) {
                entry.value.fail(
                    BridgeException("disconnected", "Chrome extension disconnected during ${entry.value.method}", true)
                )
            }
        }
        for (listener in listeners) {
            runCatching { listener(closeReasonValue) }
                .onFailure { server.log("[chrome-extension-bridge] close listener failed: ${it.message}") }
        }
        return true
    }

    internal fun deliverResponse(frame: BridgeResponseFrame) {
        val pending = pendingRequests.remove(frame.id) ?: return
        val error = frame.error
        if (error != null) {
            pending.fail(BridgeException(error.code ?: "execution_error", error.message, true, error.owner))
        } else {
            pending.resolve(frame.result)
        }
    }

    internal fun deliverEvent(event: String, params: JsonElement?) {
        for (listener in eventListeners) {
            runCatching { listener(event, params) }
                .onFailure { server.log("[chrome-extension-bridge] event listener failed: ${it.message}") }
        }
    }

    internal fun startHeartbeat() {
        server.startHeartbeat(this)
    }

    internal fun setHeartbeat(task: ScheduledFuture<*>, missed: AtomicInteger) {
        synchronized(heartbeatLock) {
            heartbeatTask?.cancel(false)
            heartbeatTask = task
            missedPongs = missed
        }
        if (closedFlag) cancelHeartbeat()
    }

    internal fun onPong() {
        missedPongs?.set(0)
    }

    internal fun sendWebSocketPing() {
        if (closedFlag) return
        conn.sendPing()
    }

    private fun cancelHeartbeat() {
        synchronized(heartbeatLock) {
            heartbeatTask?.cancel(false)
            heartbeatTask = null
            missedPongs = null
        }
    }

    private class PendingRequest(val method: String) {
        val future = CompletableFuture<JsonElement?>()
        private val done = AtomicBoolean(false)
        fun resolve(value: JsonElement?) {
            if (done.compareAndSet(false, true)) future.complete(value)
        }
        fun fail(error: Throwable) {
            if (done.compareAndSet(false, true)) future.completeExceptionally(error)
        }
    }

    open class BridgeRequestException(
        code: String,
        message: String,
        dispatched: Boolean = false,
        owner: JsonObject? = null,
    ) : BrowserExtensionBridgeRequestException(code, message, dispatched, owner)

    class BridgeException(
        code: String,
        message: String,
        dispatched: Boolean = false,
        owner: JsonObject? = null,
    ) : BridgeRequestException(code, message, dispatched, owner)
}

private fun WebSocket.terminateConnection(code: Int, message: String) {
    val impl = this as? WebSocketImpl
    if (impl != null) {
        runCatching { impl.closeConnection(code, message, false) }
    } else {
        runCatching { close(code, message) }
    }
}

/** Compatibility helper so callers can index a nullable JSON result without casts. */
internal operator fun JsonElement?.get(key: String): JsonElement? = (this as? JsonObject)?.get(key)
