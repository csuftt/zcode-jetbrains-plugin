package com.zcode.ideaplugin.ui

import org.junit.jupiter.api.Test
import java.io.File
import java.nio.file.Files
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class BrowserExtensionInstallerTest {
    @Test
    fun `unpack keeps a newer installed extension and upgrades an older one`() {
        val originalHome = System.getProperty("user.home")
        val tempHome = Files.createTempDirectory("zcgui-extension-installer-test").toFile()
        try {
            System.setProperty("user.home", tempHome.absolutePath)
            val dir = BrowserExtensionInstaller.directory()
            dir.mkdirs()
            File(dir, "manifest.json").writeText("{\"version\":\"9.0.0\"}")
            File(dir, ".zcode-extension-version").writeText("9.0.0")
            File(dir, "service-worker.js").writeText("newer-installed")

            // A plugin bundling an older extension must not downgrade the shared directory.
            val kept = BrowserExtensionInstaller.unpack()
            assertEquals(dir.absolutePath, kept.absolutePath)
            assertTrue(File(dir, "manifest.json").readText().contains("\"9.0.0\""))
            assertEquals("newer-installed", File(dir, "service-worker.js").readText())
            assertFalse(File(dir, "lib/auth.js").isFile, "older bundled files must not overwrite a newer install")

            // An older installed extension is upgraded in place to the bundled version.
            File(dir, "manifest.json").writeText("{\"version\":\"0.1.3\"}")
            File(dir, ".zcode-extension-version").writeText("0.1.3")
            BrowserExtensionInstaller.unpack()
            val manifest = File(dir, "manifest.json").readText()
            assertTrue(manifest.contains("\"version\": \"0.2.0\""), manifest)
            assertTrue(File(dir, "lib/auth.js").isFile)
            assertTrue(File(dir, "bridge-token.json").isFile)
            val token = BrowserExtensionInstaller.bridgeToken()
            assertTrue(File(dir, "bridge-token.json").readText().contains(token))
        } finally {
            System.setProperty("user.home", originalHome)
            tempHome.deleteRecursively()
        }
    }
}