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
 * 逐轮 / 会话聚合用量读取器（上下文明细「概览/活动/逐轮」数据源）
 *
 * 只读 `~/.zcode/cli/db/db.sqlite`：
 *   - turn_usage：每轮累计 token / 首字等待 / 耗时 / 模型请求与重试 / 工具调用与错误；
 *   - model_usage：按 turn_id 聚合 main_turn/completed 行（生成窗口/TPS），并按模型聚合
 *     token/请求/错误；error_type 分组给「错误与重试」卡；
 *   - tool_usage：按工具聚合调用/错误/耗时，P50/P95 在 JS 侧排序计算；
 *   - 会话级 timing：TTFT / 生成 / 工具执行 / 活跃时长，口径对齐 statusbar 的
 *     Timing Stats（三段相加≈总活跃，TPS=Σ输出÷Σ生成窗口）。
 *
 * 实现沿用 UsageByWorkspaceStore 的 node:sqlite 内联脚本模式（Node 22+ 内置，无 JVM
 * sqlite 依赖）；参数经环境变量传。schema fail-soft：
 *   - 库不存在 / 旧 CLI 没有 turn_usage 表 → 空快照（不是错误）；
 *   - turn_usage 表在但缺必需列 → [UnavailableException]；
 *   - model_usage/tool_usage 缺失或缺列 → 对应聚合为空，不影响逐轮主表。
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

    /** 按模型聚合（model_usage；当前会话）*/
    data class ModelRow(
        val modelId: String,
        val providerId: String?,
        val requests: Long,
        val inputTokens: Long,
        val outputTokens: Long,
        val cacheReadTokens: Long,
        val cacheCreationTokens: Long,
        val reasoningTokens: Long,
        val errorCount: Long,
        /** main_turn/completed 的生成输出与窗口（平均速度用）*/
        val generationOutputTokens: Long,
        val generationMs: Long,
    )

    /** 按工具聚合（tool_usage；当前会话）*/
    data class ToolRow(
        val toolName: String,
        val calls: Long,
        val errors: Long,
        val totalDurationMs: Long,
        val p50Ms: Long?,
        val p95Ms: Long?,
    )

    data class ErrorRow(val errorType: String, val count: Long)

    /** 会话级耗时三段（statusbar Timing Stats 同口径）*/
    data class Timing(
        val ttftMs: Long = 0,
        val genMs: Long = 0,
        val toolMs: Long = 0,
        /** turn_usage.duration_ms 合计（含工具等待的墙钟活跃时长）*/
        val totalDurationMs: Long = 0,
        val avgTtftMs: Long? = null,
        val tps: Double? = null,
    )

    data class Totals(
        val turns: Long = 0,
        val requests: Long = 0,
        val modelErrors: Long = 0,
        val toolCalls: Long = 0,
        val toolErrors: Long = 0,
    )

    data class Snapshot(
        val sessionId: String,
        /** 按 started_at 降序（最新在前）*/
        val turns: List<TurnRow>,
        val models: List<ModelRow> = emptyList(),
        val tools: List<ToolRow> = emptyList(),
        val errors: List<ErrorRow> = emptyList(),
        val timing: Timing = Timing(),
        val totals: Totals = Totals(),
    )

    /** 用量库结构与当前 CLI 不符（turn_usage 缺必需列），逐轮用量不可用。消息只作
     *  英文诊断；用户文案由宿主按此类型渲染（0.4.4 文案上移规则） */
    class UnavailableException : RuntimeException("usage database schema mismatch")

    /** 子进程超时；UI 按 reason=timeout 渲染本地化文案（异常文案只进日志） */
    class TimeoutException : RuntimeException("turn usage query timed out")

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

        val models = root["models"]?.jsonArray?.map { e ->
            val o = e.jsonObject
            ModelRow(
                modelId = str(o["modelId"]) ?: "unknown",
                providerId = str(o["providerId"]),
                requests = long(o["requests"]) ?: 0,
                inputTokens = long(o["inputTokens"]) ?: 0,
                outputTokens = long(o["outputTokens"]) ?: 0,
                cacheReadTokens = long(o["cacheReadTokens"]) ?: 0,
                cacheCreationTokens = long(o["cacheCreationTokens"]) ?: 0,
                reasoningTokens = long(o["reasoningTokens"]) ?: 0,
                errorCount = long(o["errorCount"]) ?: 0,
                generationOutputTokens = long(o["generationOutputTokens"]) ?: 0,
                generationMs = long(o["generationMs"]) ?: 0,
            )
        } ?: emptyList()

        val tools = root["tools"]?.jsonArray?.map { e ->
            val o = e.jsonObject
            ToolRow(
                toolName = str(o["toolName"]) ?: "unknown",
                calls = long(o["calls"]) ?: 0,
                errors = long(o["errors"]) ?: 0,
                totalDurationMs = long(o["totalDurationMs"]) ?: 0,
                p50Ms = long(o["p50Ms"]),
                p95Ms = long(o["p95Ms"]),
            )
        } ?: emptyList()

        val errors = root["errors"]?.jsonArray?.map { e ->
            val o = e.jsonObject
            ErrorRow(
                errorType = str(o["errorType"]) ?: "unknown",
                count = long(o["count"]) ?: 0,
            )
        } ?: emptyList()

        val t = root["timing"]?.jsonObject
        val timing = Timing(
            ttftMs = long(t?.get("ttftMs")) ?: 0,
            genMs = long(t?.get("genMs")) ?: 0,
            toolMs = long(t?.get("toolMs")) ?: 0,
            totalDurationMs = long(t?.get("totalDurationMs")) ?: 0,
            avgTtftMs = long(t?.get("avgTtftMs")),
            tps = double(t?.get("tps")),
        )
        val tt = root["totals"]?.jsonObject
        val totals = Totals(
            turns = long(tt?.get("turns")) ?: 0,
            requests = long(tt?.get("requests")) ?: 0,
            modelErrors = long(tt?.get("modelErrors")) ?: 0,
            toolCalls = long(tt?.get("toolCalls")) ?: 0,
            toolErrors = long(tt?.get("toolErrors")) ?: 0,
        )

        val snapshot = Snapshot(sid, turns, models, tools, errors, timing, totals)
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
        val r = try {
            SubprocessUtil.runForOutput(pb, 15, "turn usage query timed out")
        } catch (e: IllegalStateException) {
            // SubprocessUtil 对超时统一抛 IllegalStateException；收敛成可判类型给 UI 映射
            throw TimeoutException()
        }
        if (r.exitValue == 2) throw UnavailableException()
        if (r.exitValue != 0) {
            throw IllegalStateException("turn usage query failed: ${r.err.ifBlank { r.out }}")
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

    private fun double(e: JsonElement?): Double? {
        val p = e as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        return p.content.toDoubleOrNull()
    }

    private companion object {
        private const val CACHE_TTL_MS = 5_000L
    }
}

/**
 * 逐轮/会话聚合 node:sqlite 内联脚本（只读），输出单行 JSON。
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
    const uHas = (c) => usageCols.includes(c);
    const uNum = (c) => (uHas(c) ? 'COALESCE(m.' + c + ', 0)' : '0');
    const mainCond = uHas('query_source')
      ? `(m.query_source = 'main_turn' AND m.status = 'completed')`
      : '0';
    const genOutExpr = usageReady
      ? `(SELECT COALESCE(SUM(m.output_tokens), 0) FROM model_usage m WHERE m.session_id = t.session_id AND m.turn_id = t.turn_id AND m.query_source = 'main_turn' AND m.status = 'completed')`
      : '0';
    const genMsExpr = usageReady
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
      genOutExpr + ' AS generationOutputTokens',
      genMsExpr + ' AS generationMs',
      totalExpr,
      expr('error_type', 'errorType', 'NULL')
    ].join(', ') + ' FROM turn_usage t WHERE t.session_id = ? ORDER BY t.started_at DESC LIMIT ?';
    let turns = [];
    try { turns = db.prepare(sql).all(sessionId, limit); } catch (e) { turns = []; }

    let models = [];
    let errors = [];
    let timing = {ttftMs: 0, genMs: 0, toolMs: 0, totalDurationMs: 0, avgTtftMs: null, tps: null};
    let totals = {turns: 0, requests: 0, modelErrors: 0, toolCalls: 0, toolErrors: 0};
    try { totals.turns = db.prepare('SELECT COUNT(*) AS c FROM turn_usage WHERE session_id = ?').get(sessionId).c; } catch (e) { }
    try { timing.totalDurationMs = db.prepare('SELECT COALESCE(SUM(duration_ms), 0) AS d FROM turn_usage WHERE session_id = ?').get(sessionId).d; } catch (e) { }

    if (usageReady) {
      const modelIdExpr = uHas('model_id') ? `COALESCE(m.model_id, 'unknown')` : `'unknown'`;
      const providerExpr = uHas('provider_id') ? `COALESCE(m.provider_id, '')` : `''`;
      const statusCond = uHas('status') ? `m.status != 'completed'` : '0';
      const modelSql = 'SELECT ' + modelIdExpr + ' AS modelId, ' + providerExpr + ' AS providerId, ' +
        'COUNT(*) AS requests, ' +
        'COALESCE(SUM(' + uNum('input_tokens') + '), 0) AS inputTokens, ' +
        'COALESCE(SUM(' + uNum('output_tokens') + '), 0) AS outputTokens, ' +
        'COALESCE(SUM(' + uNum('cache_read_input_tokens') + '), 0) AS cacheReadTokens, ' +
        'COALESCE(SUM(' + uNum('cache_creation_input_tokens') + '), 0) AS cacheCreationTokens, ' +
        'COALESCE(SUM(' + uNum('reasoning_tokens') + '), 0) AS reasoningTokens, ' +
        'COALESCE(SUM(CASE WHEN ' + statusCond + ' THEN 1 ELSE 0 END), 0) AS errorCount, ' +
        'COALESCE(SUM(CASE WHEN ' + mainCond + ' THEN ' + uNum('output_tokens') + ' ELSE 0 END), 0) AS generationOutputTokens, ' +
        'COALESCE(SUM(CASE WHEN ' + mainCond + ' AND COALESCE(m.duration_ms, 0) > COALESCE(m.time_to_first_token_ms, 0) THEN m.duration_ms - m.time_to_first_token_ms ELSE 0 END), 0) AS generationMs ' +
        'FROM model_usage m WHERE m.session_id = ? GROUP BY modelId, providerId ' +
        'ORDER BY COALESCE(SUM(' + uNum('computed_total_tokens') + '), 0) DESC';
      try { models = db.prepare(modelSql).all(sessionId); } catch (e) { models = []; }

      if (uHas('error_type')) {
        try {
          errors = db.prepare(`SELECT COALESCE(m.error_type, 'unknown') AS errorType, COUNT(*) AS count FROM model_usage m WHERE m.session_id = ? AND m.error_type IS NOT NULL GROUP BY m.error_type ORDER BY count DESC`).all(sessionId);
        } catch (e) { errors = []; }
      }

      try {
        const t = db.prepare('SELECT ' +
          'COALESCE(SUM(CASE WHEN ' + mainCond + ' THEN COALESCE(m.time_to_first_token_ms, 0) ELSE 0 END), 0) AS ttftMs, ' +
          'COALESCE(SUM(CASE WHEN ' + mainCond + ' AND COALESCE(m.duration_ms, 0) > COALESCE(m.time_to_first_token_ms, 0) THEN m.duration_ms - m.time_to_first_token_ms ELSE 0 END), 0) AS genMs, ' +
          'COALESCE(SUM(CASE WHEN ' + mainCond + ' THEN COALESCE(m.output_tokens, 0) ELSE 0 END), 0) AS genOut, ' +
          'COALESCE(AVG(CASE WHEN ' + mainCond + ' THEN m.time_to_first_token_ms END), 0) AS avgTtftMs ' +
          'FROM model_usage m WHERE m.session_id = ?').get(sessionId);
        timing.ttftMs = t.ttftMs || 0;
        timing.genMs = t.genMs || 0;
        timing.avgTtftMs = Math.round(t.avgTtftMs || 0) || null;
        if (t.genMs > 0) timing.tps = Math.round((t.genOut / (t.genMs / 1000)) * 10) / 10;
        totals.requests = db.prepare('SELECT COUNT(*) AS c FROM model_usage WHERE session_id = ?').get(sessionId).c || 0;
        totals.modelErrors = db.prepare(`SELECT COUNT(*) AS c FROM model_usage m WHERE m.session_id = ? AND (m.status != 'completed' OR m.error_type IS NOT NULL)`).get(sessionId).c || 0;
      } catch (e) { }
    }

    const toolCols = cols('tool_usage');
    const toolReady = toolCols.length > 0 && ['session_id', 'tool_name'].every((c) => toolCols.includes(c));
    let tools = [];
    if (toolReady) {
      const durationExpr = toolCols.includes('duration_ms') ? 'COALESCE(duration_ms, 0)' : '0';
      const statusExpr = toolCols.includes('status') ? 'status' : `''`;
      const errExpr = toolCols.includes('error_type') ? 'error_type' : 'NULL';
      let rows = [];
      try {
        rows = db.prepare('SELECT tool_name AS toolName, ' + durationExpr + ' AS durationMs, ' + statusExpr + ' AS status, ' + errExpr + ' AS errorType FROM tool_usage WHERE session_id = ?').all(sessionId);
      } catch (e) { rows = []; }
      const map = new Map();
      for (const r of rows) {
        const name = String(r.toolName || 'unknown');
        let e = map.get(name);
        if (!e) { e = {toolName: name, calls: 0, errors: 0, totalDurationMs: 0, durations: []}; map.set(name, e); }
        e.calls += 1;
        if ((r.status && r.status !== 'completed') || r.errorType) e.errors += 1;
        const d = Number(r.durationMs) || 0;
        e.totalDurationMs += d;
        e.durations.push(d);
      }
      const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : null;
      tools = Array.from(map.values()).map((e) => {
        const sorted = e.durations.slice().sort((a, b) => a - b);
        return {toolName: e.toolName, calls: e.calls, errors: e.errors, totalDurationMs: e.totalDurationMs, p50Ms: pct(sorted, 0.5), p95Ms: pct(sorted, 0.95)};
      }).sort((a, b) => b.calls - a.calls || b.totalDurationMs - a.totalDurationMs);
      totals.toolCalls = tools.reduce((s, x) => s + x.calls, 0);
      totals.toolErrors = tools.reduce((s, x) => s + x.errors, 0);
      timing.toolMs = tools.reduce((s, x) => s + x.totalDurationMs, 0);
    }

    console.log(JSON.stringify({sessionId: sessionId, turns: turns, models: models, tools: tools, errors: errors, timing: timing, totals: totals}));
""".trimIndent()