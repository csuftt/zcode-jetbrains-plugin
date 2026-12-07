package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import java.nio.file.Files
import java.nio.file.Path

/**
 * 逐轮用量读取器（上下文明细「逐轮」页数据源）
 *
 * 只读 `~/.zcode/cli/db/db.sqlite`：
 *   - turn_usage：一轮的累计 token / 首字等待 / 耗时 / 模型请求与重试 / 工具调用与错误；
 *   - model_usage：按 turn_id 聚合 main_turn/completed 行，算出生成窗口与输出 token，
 *     供前端算 TPS（Σoutput ÷ Σ(duration − ttft)，与官方/statusbar 同口径，不含工具等待）。
 *
 * 实现沿用 UsageByWorkspaceStore 的 node:sqlite 内联脚本模式（Node 22+ 内置，无 JVM
 * sqlite 依赖）；参数经环境变量传。schema fail-soft：
 *   - 库不存在 / 旧 CLI 没有 turn_usage 表 → 空快照（不是错误）；
 *   - 表在但缺必需列 → [UnavailableException]（前端提示库结构不符）。
 */
class TurnUsageStore(
    private val nodePath: String,
    private val dbPath: Path,
) {

    data class TurnRow(
        val turnId: String,
        val userMessageId: String?,
        val status: String?,
        val startedAt: Long?,
        val completedAt: Long?,
        val durationMs: Long?,
        val timeToFirstTokenMs: Long?,
        val modelRequestCount: Long,
        val modelRetryCount: Long,
        val toolCallCount: Long,
        val toolErrorCount: Long,
        val inputTokens: Long,
        val outputTokens: Long,
        val reasoningTokens: Long,
        val cacheCreationTokens: Long,
        val cacheReadTokens: Long,
        val totalTokens: Long,
        val errorType: String?,
        /** 生成窗口内的输出 token（TPS 分子）*/
        val generationOutputTokens: Long,
        /** 生成窗口累计毫秒（扣除首 token 等待；TPS 分母）*/
        val generationMs: Long,
    )

    data class Snapshot(
        val sessionId: String,
        /** 按 started_at 降序（最新在前）*/
        val turns: List<TurnRow>,
    )

    /** 用量库结构与当前 CLI 不符（缺必需列），逐轮用量不可用。消息只作英文诊断；
     *  用户文案由宿主按此类型渲染（0.4.4 文案上移规则） */
    class UnavailableException : RuntimeException("usage database schema mismatch")

    // 读缓存：库指纹（主库+WAL 的 mtime:size）+ 会话/limit → 快照，TTL 内复用。
    // 一轮结束会写库/改 WAL，指纹变化即绕过缓存；指纹不变时 5s 内不重复起 node 进程。
    @Volatile
    private var cacheKey: String? = null
    @Volatile
    private var cachedAt = 0L
    @Volatile
    private var cached: Snapshot? = null

    fun query(sessionId: String, limit: Int = 100): Snapshot {
        val sid = sessionId.trim()
        if (sid.isEmpty()) return Snapshot(sessionId, emptyList())
        val safeLimit = limit.coerceIn(1, 500)
        if (!Files.exists(dbPath)) return Snapshot(sid, emptyList())
        val now = System.currentTimeMillis()
        val key = "${fingerprint()}|$sid|$safeLimit"
        cached?.let { if (key == cacheKey && now - cachedAt < CACHE_TTL_MS) return it }
        val root = Json.parseToJsonElement(runNode(sid, safeLimit).trim()).jsonObject
        val turns = root["turns"]?.jsonArray?.map { e ->
            val o = e.jsonObject
            TurnRow(
                turnId = str(o["turnId"]) ?: "",
                userMessageId = str(o["userMessageId"]),
                status = str(o["status"]),
                startedAt = long(o["startedAt"]),
                completedAt = long(o["completedAt"]),
                durationMs = long(o["durationMs"]),
                timeToFirstTokenMs = long(o["timeToFirstTokenMs"]),
                modelRequestCount = long(o["modelRequestCount"]) ?: 0,
                modelRetryCount = long(o["modelRetryCount"]) ?: 0,
                toolCallCount = long(o["toolCallCount"]) ?: 0,
                toolErrorCount = long(o["toolErrorCount"]) ?: 0,
                inputTokens = long(o["inputTokens"]) ?: 0,
                outputTokens = long(o["outputTokens"]) ?: 0,
                reasoningTokens = long(o["reasoningTokens"]) ?: 0,
                cacheCreationTokens = long(o["cacheCreationTokens"]) ?: 0,
                cacheReadTokens = long(o["cacheReadTokens"]) ?: 0,
                totalTokens = long(o["totalTokens"]) ?: 0,
                errorType = str(o["errorType"]),
                generationOutputTokens = long(o["generationOutputTokens"]) ?: 0,
                generationMs = long(o["generationMs"]) ?: 0,
            )
        } ?: emptyList()
        val snapshot = Snapshot(sid, turns)
        cacheKey = key
        cachedAt = now
        cached = snapshot
        return snapshot
    }

    /** 主库 + WAL 双文件指纹；wal 不存在（库刚 checkpoint/测试临时库）用 absent 占位 */
    private fun fingerprint(): String {
        val wal = dbPath.resolveSibling(dbPath.fileName.toString() + "-wal")
        return listOf(dbPath, wal).joinToString("|") { p ->
            if (!Files.exists(p)) "absent"
            else {
                val attr = Files.readAttributes(p, java.nio.file.attribute.BasicFileAttributes::class.java)
                "${attr.lastModifiedTime().toMillis()}:${attr.size()}"
            }
        }
    }

    /** node 执行器：exit 0 返回 stdout；exit 2（schema 不兼容）转 [UnavailableException] */
    private fun runNode(sessionId: String, limit: Int): String {
        val pb = ProcessBuilder(nodePath, "-e", TURN_USAGE_JS)
        pb.environment()["ZCODE_USAGE_DB"] = dbPath.toString()
        pb.environment()["ZCODE_SESSION_ID"] = sessionId
        pb.environment()["ZCODE_TURN_LIMIT"] = limit.toString()
        val r = SubprocessUtil.runForOutput(pb, 15, "逐轮用量查询超时")
        if (r.exitValue == 2) throw UnavailableException()
        if (r.exitValue != 0) {
            throw IllegalStateException("逐轮用量查询失败: ${r.err.ifBlank { r.out }}")
        }
        return r.out
    }

    private fun str(e: JsonElement?): String? =
        (e as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content

    private fun long(e: JsonElement?): Long? {
        val p = e as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        return p.content.toLongOrNull()
    }

    private companion object {
        private const val CACHE_TTL_MS = 5_000L
    }
}

/**
 * 逐轮用量 node:sqlite 内联脚本（只读），输出单行 JSON：
 * `{sessionId, turns:[{turnId, userMessageId, status, startedAt, …}]}`。
 * 参数经环境变量 ZCODE_USAGE_DB / ZCODE_SESSION_ID / ZCODE_TURN_LIMIT 传入。
 * JS 字符串一律单引号/反引号、SQL 用拼接（不用模板字符串：Kotlin 原始字符串里 `${}` 会被当模板）；
 * 禁止双引号——Windows 下 node -e 的实参会被提前闭合，脚本从首个双引号处截断
 * （2026-12-07 本 store 实测：`? "(SELECT …` 被拆成 `? (SELECT` 后语法错误）。
 */
private val TURN_USAGE_JS = """
    const {DatabaseSync} = require('node:sqlite');
    const dbPath = process.env.ZCODE_USAGE_DB;
    const sessionId = process.env.ZCODE_SESSION_ID || '';
    const limit = Math.max(1, Math.min(500, Number(process.env.ZCODE_TURN_LIMIT || '100')));
    let db;
    try { db = new DatabaseSync(dbPath, {readOnly: true}); } catch (e) { db = new DatabaseSync(dbPath); }
    db.exec('PRAGMA busy_timeout = 5000');
    const cols = (t) => db.prepare('PRAGMA table_info(' + t + ')').all().map((c) => c.name);
    const turnCols = cols('turn_usage');
    if (!turnCols.length) { console.log(JSON.stringify({sessionId: sessionId, turns: []})); process.exit(0); }
    const required = ['session_id', 'turn_id', 'started_at', 'input_tokens', 'output_tokens'];
    if (!required.every((c) => turnCols.includes(c))) { console.error('schema mismatch'); process.exit(2); }
    const has = (c) => turnCols.includes(c);
    const expr = (c, alias, dflt) => (has(c) ? 't.' + c : dflt) + ' AS ' + alias;
    const usageCols = cols('model_usage');
    const usageReady = usageCols.length > 0 && ['session_id', 'turn_id', 'output_tokens', 'duration_ms',
      'time_to_first_token_ms', 'query_source', 'status'].every((c) => usageCols.includes(c));
    const genOut = usageReady
      ? `(SELECT COALESCE(SUM(m.output_tokens), 0) FROM model_usage m WHERE m.session_id = t.session_id AND m.turn_id = t.turn_id AND m.query_source = 'main_turn' AND m.status = 'completed')`
      : '0';
    const genMs = usageReady
      ? `(SELECT COALESCE(SUM(CASE WHEN COALESCE(m.duration_ms, 0) > COALESCE(m.time_to_first_token_ms, 0) THEN m.duration_ms - m.time_to_first_token_ms ELSE 0 END), 0) FROM model_usage m WHERE m.session_id = t.session_id AND m.turn_id = t.turn_id AND m.query_source = 'main_turn' AND m.status = 'completed')`
      : '0';
    const totalExpr = has('computed_total_tokens')
      ? 'COALESCE(t.computed_total_tokens, COALESCE(t.input_tokens, 0) + COALESCE(t.output_tokens, 0)) AS totalTokens'
      : 'COALESCE(t.input_tokens, 0) + COALESCE(t.output_tokens, 0) AS totalTokens';
    const sql = 'SELECT ' + [
      't.turn_id AS turnId',
      expr('user_message_id', 'userMessageId', 'NULL'),
      expr('status', 'status', 'NULL'),
      't.started_at AS startedAt',
      expr('completed_at', 'completedAt', 'NULL'),
      expr('duration_ms', 'durationMs', 'NULL'),
      expr('time_to_first_token_ms', 'timeToFirstTokenMs', 'NULL'),
      expr('model_request_count', 'modelRequestCount', '0'),
      expr('model_retry_count', 'modelRetryCount', '0'),
      expr('tool_call_count', 'toolCallCount', '0'),
      expr('tool_error_count', 'toolErrorCount', '0'),
      expr('input_tokens', 'inputTokens', '0'),
      expr('output_tokens', 'outputTokens', '0'),
      expr('reasoning_tokens', 'reasoningTokens', '0'),
      expr('cache_creation_input_tokens', 'cacheCreationTokens', '0'),
      expr('cache_read_input_tokens', 'cacheReadTokens', '0'),
      totalExpr,
      expr('error_type', 'errorType', 'NULL'),
      genOut + ' AS generationOutputTokens',
      genMs + ' AS generationMs'
    ].join(', ') + ' FROM turn_usage t WHERE t.session_id = ? ORDER BY t.started_at DESC LIMIT ?';
    const rows = db.prepare(sql).all(sessionId, limit);
    console.log(JSON.stringify({sessionId: sessionId, turns: rows}));
""".trimIndent()