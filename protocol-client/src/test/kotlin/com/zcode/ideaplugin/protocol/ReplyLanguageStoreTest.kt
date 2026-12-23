package com.zcode.ideaplugin.protocol

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import kotlin.io.path.writeText
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * ReplyLanguageStore 单测：共享 ~/.zcode/v2/setting.json 顶层 replyLanguage 读取。
 * 全部基于临时 home 构造，不依赖本机真实配置。
 */
class ReplyLanguageStoreTest {

    @TempDir
    lateinit var tempDir: Path

    private fun newHome(name: String): Path =
        tempDir.resolve(name).also { Files.createDirectories(it) }

    private fun settingPath(home: Path): Path = home.resolve(".zcode/v2/setting.json")

    private fun writeSetting(home: Path, content: String, mtimeMs: Long? = null): Path {
        val path = settingPath(home)
        Files.createDirectories(path.parent)
        path.writeText(content)
        if (mtimeMs != null) {
            Files.setLastModifiedTime(path, FileTime.fromMillis(mtimeMs))
        }
        return path
    }

    @Test
    fun `文件缺失返回 null`() {
        assertNull(ReplyLanguageStore.read(newHome("missing").toString()))
        assertNull(ReplyLanguageStore.read(settingPath(newHome("missing-path"))))
    }

    @Test
    fun `读取顶层 replyLanguage 并 trim`() {
        val home = newHome("valid")
        writeSetting(home, """{"locale":"zh","replyLanguage":"  简体中文  ","other":1}""")
        assertEquals("简体中文", ReplyLanguageStore.read(home.toString()))
        assertEquals("简体中文", ReplyLanguageStore.read(settingPath(home)))
    }

    @Test
    fun `长度边界 trim 后 1 到 256 有效 257 归一为 null`() {
        val exact = "a".repeat(256)
        val home = newHome("boundary-256")
        writeSetting(home, """{"replyLanguage":"  $exact  "}""")
        assertEquals(exact, ReplyLanguageStore.read(home.toString()))

        val over = newHome("boundary-257")
        writeSetting(over, """{"replyLanguage":"${"a".repeat(257)}"}""")
        assertNull(ReplyLanguageStore.read(over.toString()))
    }

    @Test
    fun `缺失 null 空白 非字符串 均归一为 null`() {
        val cases = listOf(
            "missing" to """{"locale":"zh"}""",
            "null" to """{"replyLanguage":null}""",
            "blank" to """{"replyLanguage":"   "}""",
            "empty" to """{"replyLanguage":""}""",
            "number" to """{"replyLanguage":123}""",
            "bool" to """{"replyLanguage":true}""",
            "object" to """{"replyLanguage":{"language":"zh"}}""",
            "array" to """{"replyLanguage":["zh"]}""",
        )
        cases.forEach { (name, content) ->
            val home = newHome("invalid-$name")
            writeSetting(home, content)
            assertNull(ReplyLanguageStore.read(home.toString()), "case=$name")
        }
    }

    @Test
    fun `非法 JSON 首次读取返回 null`() {
        val home = newHome("broken-first")
        writeSetting(home, """{"replyLanguage":""")
        assertNull(ReplyLanguageStore.read(home.toString()))
    }

    @Test
    fun `解析失败保留上次成功值，恢复后读取新值`() {
        val home = newHome("half-write")
        val base = 1_700_000_000_000L
        writeSetting(home, """{"replyLanguage":"简体中文"}""", base)
        assertEquals("简体中文", ReplyLanguageStore.read(home.toString()))

        // 模拟桌面端半写/原子替换中间态：非法 JSON 不得被误判成"清空语言"
        writeSetting(home, """{"replyLanguage":""", base + 1_000)
        assertEquals("简体中文", ReplyLanguageStore.read(home.toString()))

        // 恢复为有效 JSON 后按新值生效并刷新缓存
        writeSetting(home, """{"replyLanguage":"English"}""", base + 2_000)
        assertEquals("English", ReplyLanguageStore.read(home.toString()))
    }

    @Test
    fun `同长度快速改写按 mtime 失效缓存`() {
        val home = newHome("same-length")
        val base = 1_700_000_000_000L
        writeSetting(home, """{"replyLanguage":"中"}""", base)
        assertEquals("中", ReplyLanguageStore.read(home.toString()))

        // 字节长度完全相同，仅 mtime 推进：缓存必须失效并读到新值
        writeSetting(home, """{"replyLanguage":"英"}""", base + 1_000)
        assertEquals("英", ReplyLanguageStore.read(home.toString()))
    }

    @Test
    fun `不同 home 缓存互相隔离`() {
        val homeA = newHome("home-a")
        val homeB = newHome("home-b")
        writeSetting(homeA, """{"replyLanguage":"简体中文"}""")
        writeSetting(homeB, """{"replyLanguage":"English"}""")

        assertEquals("简体中文", ReplyLanguageStore.read(homeA.toString()))
        assertEquals("English", ReplyLanguageStore.read(homeB.toString()))
        assertEquals("简体中文", ReplyLanguageStore.read(homeA.toString()))
        assertNull(ReplyLanguageStore.read(newHome("home-c").toString()))
    }

    @Test
    fun `文件删除后返回 null 并清理缓存`() {
        val home = newHome("deleted")
        val path = writeSetting(home, """{"replyLanguage":"简体中文"}""")
        assertEquals("简体中文", ReplyLanguageStore.read(home.toString()))

        Files.delete(path)
        assertNull(ReplyLanguageStore.read(home.toString()))

        writeSetting(home, """{"replyLanguage":"English"}""")
        assertEquals("English", ReplyLanguageStore.read(home.toString()))
    }

    @Test
    fun `合法 JSON 值非法时返回 null 并更新缓存`() {
        val home = newHome("invalid-after-valid")
        val base = 1_700_000_000_000L
        writeSetting(home, """{"replyLanguage":"简体中文"}""", base)
        assertEquals("简体中文", ReplyLanguageStore.read(home.toString()))

        writeSetting(home, """{"replyLanguage":"   "}""", base + 1_000)
        assertNull(ReplyLanguageStore.read(home.toString()))
    }
}
