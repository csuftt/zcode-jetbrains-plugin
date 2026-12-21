package com.zcode.ideaplugin.ui

import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.util.io.FileUtil
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

/** Unpacks the bundled MV3 extension into a stable user-owned directory for load-unpacked. */
object BrowserExtensionInstaller {
    private val log = Logger.getInstance(BrowserExtensionInstaller::class.java)
    private const val VERSION = "0.2.0"
    private val tokenLock = Any()

    fun directory(): File = File(System.getProperty("user.home"), ".zcgui/browser-extension")

    private fun tokenFile(): File = File(System.getProperty("user.home"), ".zcgui/bridge-token")

    /**
     * Installation token shared with the unpacked extension (bridge-token.json).
     * It authenticates the mutual HMAC handshake, preventing web pages and unrelated
     * local processes from speaking the bridge protocol or squatting a bridge port.
     * Stored in the user's ~/.zcgui directory; restart/reload the extension after rotation.
     */
    fun bridgeToken(): String {
        synchronized(tokenLock) {
            val file = tokenFile()
            val existing = runCatching { if (file.isFile) file.readText().trim() else "" }.getOrDefault("")
            if (existing.length >= 32) return existing
            val bytes = ByteArray(32)
            SecureRandom().nextBytes(bytes)
            val token = bytes.joinToString("") { "%02x".format(it) }
            file.parentFile?.mkdirs()
            file.writeText(token)
            runCatching {
                Files.setPosixFilePermissions(file.toPath(), PosixFilePermissions.fromString("rw-------"))
            }
            log.info("[browser-extension] generated bridge auth token at ${file.absolutePath}")
            return token
        }
    }

    private fun tokenPayload(token: String): String = "{\"token\":\"$token\"}"

    private fun writeTokenFile(dir: File, token: String) {
        val file = File(dir, "bridge-token.json")
        val payload = tokenPayload(token)
        val current = runCatching { if (file.isFile) file.readText() else "" }.getOrDefault("")
        if (current == payload) return
        file.parentFile?.mkdirs()
        file.writeText(payload)
    }

    private fun installedVersion(target: File): String? {
        val manifest = File(target, "manifest.json")
        val manifestText = runCatching { if (manifest.isFile) manifest.readText() else "" }.getOrDefault("")
        Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(manifestText)?.groupValues?.get(1)
            ?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        val marker = File(target, ".zcode-extension-version")
        return runCatching {
            if (marker.isFile) marker.readText().trim().takeIf { it.isNotEmpty() } else null
        }.getOrNull()
    }

    private fun compareVersions(a: String, b: String): Int {
        fun parts(v: String): List<Int> = v.trim().substringBefore('-').split('.').mapNotNull { it.toIntOrNull() }
        val pa = parts(a)
        val pb = parts(b)
        for (i in 0 until maxOf(pa.size, pb.size)) {
            val x = pa.getOrElse(i) { 0 }
            val y = pb.getOrElse(i) { 0 }
            if (x != y) return x.compareTo(y)
        }
        return 0
    }

    @Synchronized
    fun unpack(): File {
        val target = directory()
        val installed = installedVersion(target)
        val hasManifest = File(target, "manifest.json").isFile
        // Multiple IDE windows ship different plugin versions; the shared unpacked
        // extension directory is monotonic — never let an older plugin downgrade a
        // newer extension (newer protocol/auth features must stay intact).
        if (installed != null && hasManifest && compareVersions(installed, VERSION) > 0) {
            log.info("[browser-extension] keep newer installed extension version=$installed (bundled=$VERSION)")
            return target
        }
        val token = bridgeToken()
        if (installed == VERSION && hasManifest) {
            writeTokenFile(target, token)
            return target
        }

        val staging = File(target.parentFile, target.name + ".tmp")
        FileUtil.delete(staging)
        if (!staging.mkdirs()) throw IllegalStateException("无法创建 Chrome 扩展临时目录")
        val entries = listOf(
            "manifest.json", "service-worker.js", "popup.html", "popup.js", "popup.css",
            "lib/protocol.js", "lib/auth.js", "lib/url-policy.js", "lib/worker.js",
            "icons/action16.png", "icons/action24.png", "icons/action32.png",
            "icons/icon16.png", "icons/icon32.png", "icons/icon48.png", "icons/icon128.png",
            "_locales/en/messages.json", "_locales/zh_CN/messages.json",
            "package.json",
        )
        try {
            for (entry in entries) {
                val input = javaClass.getResourceAsStream("/browser-extension/$entry")
                    ?: throw IllegalStateException("扩展资源缺失: $entry")
                val output = File(staging, entry)
                output.parentFile?.mkdirs()
                input.use { Files.copy(it, output.toPath(), StandardCopyOption.REPLACE_EXISTING) }
            }
            writeTokenFile(staging, token)
            File(staging, ".zcode-extension-version").writeText(VERSION)
            // Replace files in place instead of deleting the whole directory: Chrome may be
            // reading the unpacked extension concurrently, and a missing directory briefly
            // makes its service worker fail with "An unknown error occurred when fetching the script".
            if (!target.isDirectory && !target.mkdirs()) {
                throw IllegalStateException("无法创建 Chrome 扩展目录")
            }
            for (entry in entries + listOf("bridge-token.json", ".zcode-extension-version")) {
                val source = File(staging, entry).toPath()
                val dest = File(target, entry).toPath()
                dest.parent?.let { Files.createDirectories(it) }
                try {
                    Files.move(source, dest, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
                } catch (_: Exception) {
                    Files.move(source, dest, StandardCopyOption.REPLACE_EXISTING)
                }
            }
            FileUtil.delete(staging)
            log.info("[browser-extension] unpacked extension version=$VERSION to ${target.absolutePath}")
            return target
        } catch (e: Exception) {
            FileUtil.delete(staging)
            throw e
        }
    }

    fun openDirectory(): Boolean {
        val dir = unpack()
        return try {
            java.awt.Desktop.getDesktop().open(dir)
            true
        } catch (e: Exception) {
            log.warn("[browser-extension] open extension directory failed: ${e.message}")
            false
        }
    }

    /**
     * Launch the matching browser window. Chromium browsers ignore internal
     * chrome:///edge:// URLs supplied on the command line (they open a blank new tab),
     * so the extensions page itself must be opened from the extension context via
     * the bridge; this is only the fallback when that browser has no extension connected.
     */
    fun launchBrowser(browserName: String): Boolean {
        val isEdge = browserName.equals("Microsoft Edge", ignoreCase = true)
        val exe = findBrowserExecutable(isEdge)
        if (exe == null) {
            log.warn("[browser-extension] ${if (isEdge) "Edge" else "Chrome"} executable not found")
            return false
        }
        return try {
            ProcessBuilder(exe.absolutePath).start()
            log.info("[browser-extension] launched ${exe.absolutePath}")
            true
        } catch (e: Exception) {
            log.warn("[browser-extension] launch browser failed: ${e.message}")
            false
        }
    }

    private fun isWindows(): Boolean = System.getProperty("os.name", "").lowercase().contains("win")
    private fun isMac(): Boolean = System.getProperty("os.name", "").lowercase().contains("mac")

    private fun findBrowserExecutable(isEdge: Boolean): File? {
        val candidates = ArrayList<File>()
        if (isMac()) {
            if (isEdge) {
                candidates += File("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
                System.getProperty("user.home")?.let {
                    candidates += File(it, "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
                }
            } else {
                candidates += File("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
                System.getProperty("user.home")?.let {
                    candidates += File(it, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
                }
            }
        } else if (isWindows()) {
            val env = System.getenv()
            fun envDir(name: String): File? = env[name]?.takeIf { it.isNotBlank() }?.let(::File)
            if (isEdge) {
                envDir("LOCALAPPDATA")?.let { candidates += File(it, "Microsoft/Edge/Application/msedge.exe") }
                envDir("PROGRAMFILES")?.let { candidates += File(it, "Microsoft/Edge/Application/msedge.exe") }
                envDir("PROGRAMFILES(X86)")?.let { candidates += File(it, "Microsoft/Edge/Application/msedge.exe") }
                windowsAppPath("msedge.exe")?.let { candidates += it }
            } else {
                envDir("LOCALAPPDATA")?.let { candidates += File(it, "Google/Chrome/Application/chrome.exe") }
                envDir("PROGRAMFILES")?.let { candidates += File(it, "Google/Chrome/Application/chrome.exe") }
                envDir("PROGRAMFILES(X86)")?.let { candidates += File(it, "Google/Chrome/Application/chrome.exe") }
                windowsAppPath("chrome.exe")?.let { candidates += it }
            }
        } else {
            candidates += if (isEdge) {
                listOf(
                    File("/usr/bin/microsoft-edge"),
                    File("/usr/bin/microsoft-edge-stable"),
                    File("/opt/microsoft/msedge/msedge"),
                )
            } else {
                listOf(
                    File("/usr/bin/google-chrome"),
                    File("/usr/bin/google-chrome-stable"),
                    File("/usr/bin/chromium"),
                    File("/usr/bin/chromium-browser"),
                    File("/opt/google/chrome/chrome"),
                )
            }
        }
        // PATH lookup fallback (custom installs / wrapper scripts)
        val pathNames = if (isEdge) {
            if (isWindows()) listOf("msedge.exe") else listOf("microsoft-edge", "microsoft-edge-stable")
        } else {
            if (isWindows()) listOf("chrome.exe")
            else listOf("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")
        }
        val pathDirs = System.getenv("PATH").orEmpty().split(File.pathSeparatorChar).filter { it.isNotBlank() }
        for (name in pathNames) {
            for (dir in pathDirs) candidates += File(dir, name)
        }
        return candidates.firstOrNull { it.isFile }
    }

    private fun windowsAppPath(exeName: String): File? {
        if (!isWindows()) return null
        val keys = listOf(
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName",
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$exeName",
        )
        for (key in keys) {
            try {
                val proc = ProcessBuilder("reg", "query", key, "/ve")
                    .redirectErrorStream(true)
                    .start()
                val out = proc.inputStream.bufferedReader().use { it.readText() }
                proc.waitFor(2, TimeUnit.SECONDS)
                val line = out.lines().firstOrNull { it.contains("REG_SZ") } ?: continue
                val value = line.substringAfter("REG_SZ").trim().trim('"')
                val file = File(value)
                if (file.isFile) return file
            } catch (_: Exception) {
                // registry lookup is best-effort
            }
        }
        return null
    }
}
