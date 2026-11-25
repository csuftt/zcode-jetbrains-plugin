package com.zcode.ideaplugin.protocol

import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Path
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * UsageByWorkspaceStore 单元测试：临时目录造用量库，真实 node:sqlite 进程执行
 * （走生产的 ProcessBuilder → node -e 路径，顺带守住 Windows 引号转义坑）
 *
 * 覆盖：时间窗过滤（7d/30d/all，口径同官方 usage/stats：不过滤 status / query_source）/
 * 同一目录两种斜杠写法合并（展示用请求多的写法）/ 子目录是独立工作区 / 没有 session 行的
 * 孤儿请求只进总量 / 按合计降序 / TTL 内命中缓存 / 库不存在返回空快照 / 缺必需列报不可用
 */
class UsageByWorkspaceStoreTest {

    @TempDir
    lateinit var tmp: Path

    private lateinit var db: Path
    private lateinit var store: UsageByWorkspaceStore

    // ============ 建库工具（测试自身直跑 node，不经过被测代码） ============

    private fun node(script: String, env: Map<String, String> = emptyMap()): String {
        val pb = ProcessBuilder("node", "-e", script)
        env.forEach { (k, v) -> pb.environment()[k] = v }
        val p = pb.start()
        val out = p.inputStream.bufferedReader().readText()
        val err = p.errorStream.bufferedReader().readText()
        assertTrue(p.waitFor(30, TimeUnit.SECONDS), "node 超时: $err")
        assertEquals(0, p.exitValue(), "node 失败: $out$err")
        return out
    }

    private val hour = 3_600_000L
    private val day = 86_400_000L

    /** 建库并灌入夹具：alpha 目录两种斜杠写法、beta、beta 的子目录、一条孤儿请求 */
    private fun createDb(now: Long = System.currentTimeMillis()) {
        db = tmp.resolve("db.sqlite")
        node(
            """
            const {DatabaseSync} = require('node:sqlite');
            const db = new DatabaseSync(process.env.DB);
            db.exec(`CREATE TABLE model_usage (
              id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, started_at INTEGER NOT NULL,
              status TEXT NOT NULL DEFAULT 'completed', query_source TEXT NOT NULL DEFAULT 'main_turn',
              input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
              cache_read_input_tokens INTEGER NOT NULL DEFAULT 0, computed_total_tokens INTEGER NOT NULL DEFAULT 0)`);
            db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, path TEXT, directory TEXT, parent_id TEXT)`);
            const sess = db.prepare('INSERT INTO session (id, path, directory) VALUES (?, ?, ?)');
            sess.run('s1', 'C:\\proj\\alpha', 'C:\\proj\\alpha');
            sess.run('s2', 'C:/proj/alpha', 'C:/proj/alpha');
            sess.run('s3', 'C:\\proj\\beta', 'C:\\proj\\beta');
            sess.run('s4', 'C:\\proj\\beta\\sub', 'C:\\proj\\beta\\sub');
            const ins = db.prepare('INSERT INTO model_usage (session_id, started_at, status, query_source, input_tokens, output_tokens, cache_read_input_tokens, computed_total_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            ins.run('s1', ${now - hour}, 'completed', 'main_turn', 80, 20, 50, 100);
            ins.run('s1', ${now - 2 * hour}, 'completed', 'main_turn', 40, 10, 10, 50);
            ins.run('s2', ${now - 3 * hour}, 'error', 'main_turn', 25, 5, 0, 30);
            ins.run('s3', ${now - 10 * day}, 'completed', 'subagent', 900, 100, 0, 1000);
            ins.run('s4', ${now - day}, 'completed', 'main_turn', 4, 1, 0, 5);
            ins.run('sess_orphan', ${now - hour}, 'completed', 'main_turn', 5, 2, 0, 7);
            ins.run('s1', ${now - 40 * day}, 'completed', 'main_turn', 900, 99, 0, 999);
            """.trimIndent(),
            env = mapOf("DB" to db.toString()),
        )
        store = UsageByWorkspaceStore("node", db)
    }

    // ============ 用例 ============

    @Test
    fun `近 7 天：斜杠两种写法合并，孤儿请求只进总量，不过滤状态与请求类型`() {
        createDb()
        val snap = store.query(7)
        assertEquals(192, snap.totalTokens, "100+50+30+5+7")
        assertEquals(5, snap.requests)
        assertEquals(listOf("C:\\proj\\alpha", "C:\\proj\\beta\\sub"), snap.workspaces.map { it.path })
        val alpha = snap.workspaces[0]
        assertEquals(180, alpha.totalTokens)
        assertEquals(3, alpha.requests)
        assertEquals(2, alpha.sessions, "两种写法下是两个会话")
        assertEquals(145, alpha.inputTokens)
        assertEquals(35, alpha.outputTokens)
        assertEquals(60, alpha.cacheReadTokens)
        assertEquals(5, snap.workspaces[1].totalTokens)
    }

    @Test
    fun `近 30 天含 10 天前的请求，全部含 40 天前的请求，按合计降序`() {
        createDb()
        val m30 = store.query(30)
        assertEquals(1192, m30.totalTokens)
        assertEquals(6, m30.requests)
        assertEquals(listOf("C:\\proj\\beta", "C:\\proj\\alpha", "C:\\proj\\beta\\sub"), m30.workspaces.map { it.path })

        val all = store.query(0)
        assertEquals(2191, all.totalTokens)
        assertEquals(7, all.requests)
        assertEquals(1179, all.workspaces[0].totalTokens, "alpha：180 + 40 天前的 999，升到第一")
        assertEquals(0, all.since)
    }

    @Test
    fun `TTL 内同范围命中缓存，换范围重新查询`() {
        createDb()
        val first = store.query(7)
        assertSame(first, store.query(7), "库指纹未变且在 TTL 内应复用")
        assertTrue(store.query(30) !== first)
    }

    @Test
    fun `库不存在返回空快照`() {
        store = UsageByWorkspaceStore("node", tmp.resolve("nope").resolve("db.sqlite"))
        val snap = store.query(7)
        assertEquals(0, snap.totalTokens)
        assertTrue(snap.workspaces.isEmpty())
    }

    @Test
    fun `缺必需列报不可用而不是抛栈`() {
        val old = tmp.resolve("old").resolve("db.sqlite")
        java.nio.file.Files.createDirectories(old.parent)
        node(
            """
            const {DatabaseSync} = require('node:sqlite');
            const db = new DatabaseSync(process.env.DB);
            db.exec(`CREATE TABLE model_usage (id INTEGER PRIMARY KEY, session_id TEXT, started_at INTEGER)`);
            db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, path TEXT)`);
            """.trimIndent(),
            env = mapOf("DB" to old.toString()),
        )
        store = UsageByWorkspaceStore("node", old)
        assertFailsWith<UsageByWorkspaceStore.UnavailableException>("缺 computed_total_tokens 应判不可用") {
            store.query(7)
        }
    }

    companion object {
        @JvmStatic
        @BeforeAll
        fun requireNode() {
            val ok = try {
                val p = ProcessBuilder("node", "--version").start()
                p.waitFor(10, TimeUnit.SECONDS) && p.exitValue() == 0
            } catch (e: Exception) {
                false
            }
            assumeTrue(ok, "node 不在 PATH，跳过 UsageByWorkspaceStore 测试")
        }
    }
}
