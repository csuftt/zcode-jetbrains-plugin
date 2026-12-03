package com.zcode.ideaplugin.ui

import java.io.File
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.io.TempDir

/**
 * ZCodeBrowserSettingStore（内置浏览器设置，与 ZCode 客户端共用配置）单元测试。
 * 启用判据 = 插件已安装 + config.json 未显式禁用（官方 `enabledPlugins[id] ?? defaultEnabled`，
 * browser-use 默认启用）；data/ 目录只是初始化残留，不参与判定。
 */
class ZCodeBrowserSettingStoreTest {

    @TempDir
    lateinit var home: File

    private fun installPlugin(version: String = "0.3.0") {
        val dir = File(
            File(File(File(File(File(home, ".zcode"), "cli"), "plugins"), "cache"), "zcode-plugins-official"),
            "browser-use/$version"
        )
        dir.mkdirs()
        File(dir, "plugin.json").writeText("{}", Charsets.UTF_8)
    }

    /** 写 config.json 的 plugins.enabledPlugins 显式开关（与客户端/CLI 同文件）*/
    private fun writeEnabled(value: Boolean) {
        val cfg = File(File(File(home, ".zcode"), "cli"), "config.json")
        cfg.parentFile.mkdirs()
        cfg.writeText(
            """{"plugins":{"enabledPlugins":{"browser-use@zcode-plugins-official":$value}}}""",
            Charsets.UTF_8
        )
    }

    @Test
    fun `启用判据：安装后默认启用，显式 false 停用`() {
        assertFalse(ZCodeBrowserSettingStore.isBrowserControlEnabled(home.absolutePath))
        installPlugin()
        // 缺省（config 无该键）= 官方默认启用
        assertTrue(ZCodeBrowserSettingStore.isBrowserControlEnabled(home.absolutePath))
        writeEnabled(false)
        assertFalse(ZCodeBrowserSettingStore.isBrowserControlEnabled(home.absolutePath))
        writeEnabled(true)
        assertTrue(ZCodeBrowserSettingStore.isBrowserControlEnabled(home.absolutePath))
    }

    @Test
    fun `安装判据：cache 下有版本目录才算已安装`() {
        assertFalse(ZCodeBrowserSettingStore.isPluginInstalled(home.absolutePath))
        installPlugin()
        assertTrue(ZCodeBrowserSettingStore.isPluginInstalled(home.absolutePath))
    }
}