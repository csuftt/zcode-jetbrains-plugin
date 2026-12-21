package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime
import java.util.concurrent.ConcurrentHashMap

/**
 * 共享回复语言设置（replyLanguage）只读存储：~/.zcode/v2/setting.json 顶层
 * `replyLanguage` 字段（与 `locale` 并排）。ZCode 3.19+ 在每个 main_turn 前反向请求
 * `session/readReplyLanguage`，宿主 2 秒内必须应答——桌面端设置页写什么语言，插件
 * 会话直接继承，不新增插件自己的语言配置/写入入口。
 *
 * 读取约定：
 * - 固定读 home 入口的 `~/.zcode/v2/setting.json`，不跟随 dataBaseDir 重定向
 *   （与凭证链/ProxyConfigStore 同判据，setting.json 恒在 home 入口）。
 * - 按 (路径, mtime, size) 缓存；桌面端原子替换或高频改写会推进 mtime，缓存随之失效。
 * - 解析失败（写一半/原子替换中间态/损坏 JSON）保留上次成功值，不误判成"清空语言"；
 *   首次读取失败、文件缺失或值非法才返回 null。
 * - 值归一对齐桌面端 schema `string().trim().min(1).max(256)`：trim 后空串、非字符串、
 *   超 256 字符均归一为 null。
 *
 * 写入入口为 intellij-plugin 的 ZCodeClientSettingStore.writeReplyLanguage（与
 * memoryEnabled/代理等共享键同一把写锁，保留其余键），落盘后调 [invalidate] 清缓存。
 * 一期不发 `reply-language-changed` 通知：运行中会话每个 main_turn 前都会重新反向
 * 请求读取，下一轮自然拿到新值（桌面端改完同理）。
 */
object ReplyLanguageStore {

    private val json = Json { ignoreUnknownKeys = true }

    /** 与桌面端 schema 上限一致（String.length 按 UTF-16 码元，与 JS 长度口径相同） */
    private const val MAX_LENGTH = 256

    /** setting 文件路径 → 上一次成功解析结果（含 mtime/size 指纹，FileTime 保留完整精度） */
    private data class CacheEntry(val mtime: FileTime, val size: Long, val language: String?)

    private val cache = ConcurrentHashMap<Path, CacheEntry>()

    /** 读 home 入口的 ~/.zcode/v2/setting.json 顶层 replyLanguage（测试可传临时 home） */
    fun read(home: String = System.getProperty("user.home") ?: "."): String? =
        read(Path.of(home, ".zcode", "v2", "setting.json"))

    /** 从指定 setting.json 读取（测试/多 home 隔离用） */
    fun read(settingPath: Path): String? {
        val attrs = try {
            Files.readAttributes(settingPath, BasicFileAttributes::class.java)
        } catch (_: NoSuchFileException) {
            // 文件缺失是明确的"未配置/已清空"状态，清掉旧缓存，不复用上次值
            cache.remove(settingPath)
            return null
        } catch (_: Exception) {
            // 读属性失败按瞬时读取失败处理：保留上次成功值；首次失败返回 null
            return cache[settingPath]?.language
        }
        if (!attrs.isRegularFile) {
            cache.remove(settingPath)
            return null
        }

        val mtime = attrs.lastModifiedTime()
        val size = attrs.size()
        val cached = cache[settingPath]
        if (cached != null && cached.mtime == mtime && cached.size == size) {
            return cached.language
        }

        return try {
            val root = json.parseToJsonElement(Files.readString(settingPath)).jsonObject
            val language = normalizeElement(root["replyLanguage"])
            cache[settingPath] = CacheEntry(mtime, size, language)
            language
        } catch (_: Exception) {
            // 解析失败（半写/原子替换中间态/非法 JSON）：保留上次成功值，不更新缓存指纹，
            // 下次调用继续重试；首次读取失败无上次值才返回 null
            cached?.language
        }
    }

    /** 清除缓存（插件侧写入 setting.json 后调用，保证同 JVM 立即读到新值） */
    fun invalidate(home: String = System.getProperty("user.home") ?: ".") {
        cache.remove(Path.of(home, ".zcode", "v2", "setting.json"))
    }

    /**
     * 字符串归一（供客户端 responder 出口二次防御）：
     * trim 后空串或超过 256 字符返回 null。
     */
    internal fun normalize(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        return trimmed.takeIf { it.isNotEmpty() && it.length <= MAX_LENGTH }
    }

    /** JSON 字段值归一：仅接受字符串（null/数字/布尔/对象/数组均按 null 处理） */
    private fun normalizeElement(raw: JsonElement?): String? {
        val prim = raw as? JsonPrimitive ?: return null
        if (!prim.isString) return null
        return normalize(prim.content)
    }
}
