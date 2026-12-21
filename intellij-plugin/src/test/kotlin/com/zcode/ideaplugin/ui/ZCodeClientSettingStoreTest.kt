package com.zcode.ideaplugin.ui

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.io.TempDir

/**
 * ZCodeClientSettingStore（~/.zcode/v2/setting.json 读写）单元测试
 *
 * 临时目录替代用户 home，验证：默认值、字段读取、只改 memoryEnabled
 * 其余键原样保留、文件缺失/损坏时的降级行为
 */
class ZCodeClientSettingStoreTest {

    @TempDir
    lateinit var home: File

    private fun writeSetting(content: String) {
        val f = ZCodeClientSettingStore.settingPath(home.absolutePath)
        f.parentFile!!.mkdirs()
        f.writeText(content, Charsets.UTF_8)
    }

    @Test
    fun `文件缺失时读默认值（对齐 CLI schema：memory 关、native 开）`() {
        val prefs = ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath)
        assertFalse(prefs.memoryEnabled)
        assertTrue(prefs.nativeSearchEnhancementsEnabled)
    }

    @Test
    fun `读取客户端写出的两项开关（askUser 自动继续等无关键忽略）`() {
        writeSetting(
            """
            {
              "locale": "zh-CN",
              "memoryEnabled": true,
              "nativeSearchEnhancementsEnabled": false,
              "askUserQuestionAutoResolutionEnabled": false
            }
            """.trimIndent()
        )
        val prefs = ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath)
        assertTrue(prefs.memoryEnabled)
        assertFalse(prefs.nativeSearchEnhancementsEnabled)
    }

    @Test
    fun `写 memoryEnabled 只改目标字段，其余键（含嵌套对象）原样保留`() {
        writeSetting(
            """
            {
              "locale": "zh-CN",
              "desktopWindowSize": { "width": 1200, "height": 800 },
              "memoryEnabled": false,
              "lastActiveTabIndex": 0
            }
            """.trimIndent()
        )
        assertTrue(ZCodeClientSettingStore.writeMemoryEnabled(true, home.absolutePath))

        val root = Json.parseToJsonElement(
            ZCodeClientSettingStore.settingPath(home.absolutePath).readText(Charsets.UTF_8)
        ).jsonObject
        assertEquals("true", root["memoryEnabled"]?.jsonPrimitive?.content)
        assertEquals("zh-CN", root["locale"]?.jsonPrimitive?.content)
        assertEquals("0", root["lastActiveTabIndex"]?.jsonPrimitive?.content)
        assertEquals(
            """{"width":1200,"height":800}""",
            root["desktopWindowSize"].toString()
        )
        assertTrue(ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath).memoryEnabled)
    }

    @Test
    fun `文件缺失时写入最小片段，可再读回`() {
        assertTrue(ZCodeClientSettingStore.writeMemoryEnabled(true, home.absolutePath))
        val f = ZCodeClientSettingStore.settingPath(home.absolutePath)
        assertTrue(f.isFile, "应创建 setting.json")
        assertTrue(ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath).memoryEnabled)
        // 关回去
        assertTrue(ZCodeClientSettingStore.writeMemoryEnabled(false, home.absolutePath))
        assertFalse(ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath).memoryEnabled)
    }

    @Test
    fun `文件损坏（非法 JSON）时读默认值，写入降级为最小片段`() {
        writeSetting("{ not valid json !!")
        val prefs = ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath)
        assertFalse(prefs.memoryEnabled)
        assertTrue(ZCodeClientSettingStore.writeMemoryEnabled(true, home.absolutePath))
        assertTrue(ZCodeClientSettingStore.readRuntimePrefs(home.absolutePath).memoryEnabled)
    }

    // ============ 代理三键（issue #12，与客户端设置页同一 schema）============

    @Test
    fun `写代理三键并可经 protocol-client 读回（插件两端同文件闭环）`() {
        assertTrue(
            ZCodeClientSettingStore.writeProxyConfig(
                httpProxy = "http://127.0.0.1:7890",
                noProxy = "localhost,127.0.0.1",
                caCertPath = "C:/corp/ca.pem",
                home = home.absolutePath,
            )
        )
        val cfg = com.zcode.ideaplugin.protocol.ProxyConfigStore.read(home.absolutePath)
        assertEquals("http://127.0.0.1:7890", cfg.httpProxy)
        assertEquals("localhost,127.0.0.1", cfg.noProxy)
        assertEquals("C:/corp/ca.pem", cfg.caCertPath)
    }

    @Test
    fun `写代理只改三键，其余键原样保留`() {
        writeSetting(
            """
            {
              "locale": "zh-CN",
              "httpProxy": "http://old:1",
              "memoryEnabled": true
            }
            """.trimIndent()
        )
        assertTrue(
            ZCodeClientSettingStore.writeProxyConfig(
                httpProxy = "http://127.0.0.1:7890",
                noProxy = "",
                caCertPath = "",
                home = home.absolutePath,
            )
        )
        val root = Json.parseToJsonElement(
            ZCodeClientSettingStore.settingPath(home.absolutePath).readText(Charsets.UTF_8)
        ).jsonObject
        assertEquals("http://127.0.0.1:7890", root["httpProxy"]?.jsonPrimitive?.content)
        assertEquals("zh-CN", root["locale"]?.jsonPrimitive?.content)
        assertEquals("true", root["memoryEnabled"]?.jsonPrimitive?.content)
        // 空串 = 清除：noProxy / caCert 键不存在（客户端 normalizeSettingsPatch 语义）
        assertTrue(root["httpProxyNoProxy"] == null)
        assertTrue(root["httpProxyCaCertPath"] == null)
    }

    @Test
    fun `代理全清空删三键（回直连）`() {
        writeSetting("""{"httpProxy": "http://old:1", "httpProxyNoProxy": "x", "httpProxyCaCertPath": "y"}""")
        assertTrue(
            ZCodeClientSettingStore.writeProxyConfig("", "", "", home = home.absolutePath)
        )
        val root = Json.parseToJsonElement(
            ZCodeClientSettingStore.settingPath(home.absolutePath).readText(Charsets.UTF_8)
        ).jsonObject
        assertTrue(root["httpProxy"] == null)
        assertTrue(root["httpProxyNoProxy"] == null)
        assertTrue(root["httpProxyCaCertPath"] == null)
    }

    // ============ 回复语言 replyLanguage（与客户端设置页同一 schema）============

    @Test
    fun `写回复语言 trim 落盘并可经 ReplyLanguageStore 读回（缓存失效闭环）`() {
        writeSetting("""{"locale": "zh-CN", "memoryEnabled": true}""")
        // 先读一次填充 ReplyLanguageStore 缓存，验证写入后同 JVM 立即看到新值（不依赖 mtime 精度）
        assertEquals(null, com.zcode.ideaplugin.protocol.ReplyLanguageStore.read(home.absolutePath))

        assertTrue(ZCodeClientSettingStore.writeReplyLanguage("  简体中文  ", home.absolutePath))
        assertEquals("简体中文", com.zcode.ideaplugin.protocol.ReplyLanguageStore.read(home.absolutePath))

        val root = Json.parseToJsonElement(
            ZCodeClientSettingStore.settingPath(home.absolutePath).readText(Charsets.UTF_8)
        ).jsonObject
        assertEquals("简体中文", root["replyLanguage"]?.jsonPrimitive?.content)
        assertEquals("zh-CN", root["locale"]?.jsonPrimitive?.content)
        assertEquals("true", root["memoryEnabled"]?.jsonPrimitive?.content)
    }

    @Test
    fun `清空回复语言删键并回到跟随对话语言（null）`() {
        writeSetting("""{"replyLanguage": "English", "locale": "en"}""")
        assertEquals("English", com.zcode.ideaplugin.protocol.ReplyLanguageStore.read(home.absolutePath))

        assertTrue(ZCodeClientSettingStore.writeReplyLanguage("   ", home.absolutePath))
        val root = Json.parseToJsonElement(
            ZCodeClientSettingStore.settingPath(home.absolutePath).readText(Charsets.UTF_8)
        ).jsonObject
        assertTrue(root["replyLanguage"] == null)
        assertEquals("en", root["locale"]?.jsonPrimitive?.content)
        assertTrue(com.zcode.ideaplugin.protocol.ReplyLanguageStore.read(home.absolutePath) == null)
    }

    @Test
    fun `回复语言超过 256 字符拒绝写入`() {
        writeSetting("""{"replyLanguage": "简体中文"}""")
        assertFalse(ZCodeClientSettingStore.writeReplyLanguage("a".repeat(257), home.absolutePath))
        assertEquals("简体中文", com.zcode.ideaplugin.protocol.ReplyLanguageStore.read(home.absolutePath))
    }
}
