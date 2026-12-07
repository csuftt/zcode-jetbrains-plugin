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
 * TurnUsageStore 单元测试：临时目录造库，真实 node:sqlite 进程执行（走生产 ProcessBuilder
 * → node -e 路径，顺带守住 Windows 引号转义坑）。
 *
 * 覆盖：按 started_at 降序 / limit / model_usage 聚合生成窗口（TPS 分母）/
 * turn_usage 表缺失返回空 / 缺必需列报不可用 / TTL 内缓存 / 库不存在返回空。
 */
class TurnUsageStoreTest {

    @TempDir
    lateinit var tmp: Path

    private lateinit var db: Path
    private lateinit var store: TurnUsageStore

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

    private fun createDb() {
        db = tmp.resolve("db.sqlite")
        node(
            """
            const {DatabaseSync} = require('node:sqlite');
            const db = new DatabaseSync(process.env.DB);
            db.exec(`CREATE TABLE turn_usage (
              session_id TEXT NOT NULL, turn_id TEXT NOT NULL, user_message_id TEXT,
              status TEXT, started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
              duration_ms INTEGER, time_to_first_token_ms INTEGER,
              model_request_count INTEGER DEFAULT 0, model_retry_count INTEGER DEFAULT 0,
              tool_call_count INTEGER DEFAULT 0, tool_error_count INTEGER DEFAULT 0,
              input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
              reasoning_tokens INTEGER DEFAULT 0, cache_creation_input_tokens INTEGER DEFAULT 0,
              cache_read_input_tokens INTEGER DEFAULT 0, computed_total_tokens INTEGER,
              error_type TEXT)`);
            db.exec(`CREATE TABLE model_usage (
              session_id TEXT NOT NULL, turn_id TEXT, query_source TEXT, status TEXT,
              output_tokens INTEGER DEFAULT 0, duration_ms INTEGER, time_to_first_token_ms INTEGER)`);
            const tu = db.prepare('INSERT INTO turn_usage (session_id, turn_id, user_message_id, status, started_at, duration_ms, time_to_first_token_ms, model_request_count, model_retry_count, tool_call_count, tool_error_count, input_tokens, output_tokens, reasoning_tokens, cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens, error_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
            tu.run('s1', 't1', 'm1', 'completed', 1000, 5000, 200, 2, 0, 3, 0, 500, 120, 20, 10, 300, 620, null);
            tu.run('s1', 't2', 'm2', 'completed', 2000, 3000, 100, 1, 0, 1, 0, 200, 50, 0, 0, 100, 250, null);
            tu.run('s1', 't3', 'm3', 'error', 3000, 900, 0, 1, 2, 0, 1, 100, 0, 0, 0, 0, 100, 'unknown_error');
            tu.run('s2', 't9', 'm9', 'completed', 4000, 1000, 100, 1, 0, 0, 0, 1, 2, 0, 0, 0, 3, null);
            const mu = db.prepare('INSERT INTO model_usage (session_id, turn_id, query_source, status, output_tokens, duration_ms, time_to_first_token_ms) VALUES (?, ?, ?, ?, ?, ?, ?)');
            mu.run('s1', 't1', 'main_turn', 'completed', 100, 1000, 200);
            mu.run('s1', 't1', 'main_turn', 'completed', 20, 500, 100);
            mu.run('s1', 't1', 'compact', 'completed', 999, 1000, 0);
            mu.run('s1', 't2', 'main_turn', 'completed', 50, 600, 100);
            """.trimIndent(),
            env = mapOf("DB" to db.toString()),
        )
        store = TurnUsageStore("node", db)
    }

    @Test
    fun `按 started_at 降序，聚合 main_turn 生成窗口`() {
        createDb()
        val snap = store.query("s1")
        assertEquals(listOf("t3", "t2", "t1"), snap.turns.map { it.turnId })
        val t1 = snap.turns[2]
        assertEquals(500L, t1.inputTokens)
        assertEquals(120L, t1.outputTokens)
        assertEquals(200L, t1.timeToFirstTokenMs)
        assertEquals(3L, t1.toolCallCount)
        assertEquals(120L, t1.generationOutputTokens, "只算 main_turn，不含 compact 的 999")
        assertEquals(1200L, t1.generationMs, "(1000-200)+(500-100)")
        assertEquals(100L, t1.generationOutputTokens * 1000 / t1.generationMs, "TPS=100")
        assertEquals(620L, t1.totalTokens)
        val t3 = snap.turns[0]
        assertEquals("error", t3.status)
        assertEquals("unknown_error", t3.errorType)
        assertEquals(0L, t3.generationMs)
    }

    @Test
    fun `limit 只取最近 N 轮`() {
        createDb()
        val snap = store.query("s1", 2)
        assertEquals(listOf("t3", "t2"), snap.turns.map { it.turnId })
    }

    @Test
    fun `其它会话不混入`() {
        createDb()
        assertEquals(listOf("t9"), store.query("s2").turns.map { it.turnId })
        assertTrue(store.query("nope").turns.isEmpty())
    }

    @Test
    fun `TTL 内命中缓存`() {
        createDb()
        val first = store.query("s1")
        assertSame(first, store.query("s1"), "库指纹未变且在 TTL 内应复用")
    }

    @Test
    fun `turn_usage 表缺失返回空而不是报错`() {
        val old = tmp.resolve("old").resolve("db.sqlite")
        java.nio.file.Files.createDirectories(old.parent)
        node(
            """
            const {DatabaseSync} = require('node:sqlite');
            const db = new DatabaseSync(process.env.DB);
            db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY)`);
            """.trimIndent(),
            env = mapOf("DB" to old.toString()),
        )
        store = TurnUsageStore("node", old)
        assertTrue(store.query("s1").turns.isEmpty())
    }

    @Test
    fun `缺必需列报不可用`() {
        val old = tmp.resolve("bad").resolve("db.sqlite")
        java.nio.file.Files.createDirectories(old.parent)
        node(
            """
            const {DatabaseSync} = require('node:sqlite');
            const db = new DatabaseSync(process.env.DB);
            db.exec(`CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT)`);
            """.trimIndent(),
            env = mapOf("DB" to old.toString()),
        )
        store = TurnUsageStore("node", old)
        assertFailsWith<TurnUsageStore.UnavailableException> {
            store.query("s1")
        }
    }

    @Test
    fun `库不存在返回空快照`() {
        store = TurnUsageStore("node", tmp.resolve("nope").resolve("db.sqlite"))
        assertTrue(store.query("s1").turns.isEmpty())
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
            assumeTrue(ok, "node 不在 PATH，跳过 TurnUsageStore 测试")
        }
    }
}