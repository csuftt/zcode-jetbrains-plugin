package com.zcode.ideaplugin.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.nio.file.Files
import java.nio.file.Path

/**
 * 按工作区聚合 token 用量：只读 `~/.zcode/cli/db/db.sqlite` 的 model_usage + session
 *
 * 官方应用用量（usage/stats）没有工作区维度，协议也不暴露，这里是插件侧的补充视图。
 * 口径对齐官方 queryAppUsage（adapters usage.ts；2026-11-25 diag-usage-by-workspace 三档
 * 逐 token 对账一致）：started_at 落在 [since, until] 的全部 model_usage 行，不过滤
 * status / query_source，token 取 computed_total_tokens；7d/30d 为滚动窗口（now − N 天）。
 * 各工作区之和等于同窗口的总量（没有 session 行的孤儿请求只进总量）。
 *
 * 分组键 = session.path（本机实库与 directory 列全等）。同一目录的两种斜杠写法与大小写
 * 先归一再合并，展示用请求最多的那种原始写法。子代理会话的 path 与父会话相同，消耗计入
 * 所在目录。
 *
 * 实现沿用 node:sqlite 内联脚本模式（Node 22+ 内置，无 JVM sqlite 依赖）；参数经环境变量
 * 传（Windows node -e 命令行参数坑）。schema fail-soft：CLI 升级删了必需列时抛
 * [UnavailableException]，由调用方在视图内提示。
 */
class UsageByWorkspaceStore(
    private val nodePath: String,
    private val dbPath: Path,
) {

    /** 一个工作区（目录）在时间窗内的用量 */
    data class WorkspaceUsage(
        /** 展示用目录（请求最多的原始写法）*/
        val path: String,
        val requests: Long,
        val sessions: Long,
        val totalTokens: Long,
        val inputTokens: Long,
        val outputTokens: Long,
        val cacheReadTokens: Long,
    )

    data class Snapshot(
        /** 窗口内全部请求的 token 合计（含没有 session 行的孤儿请求）*/
        val totalTokens: Long,
        val requests: Long,
        val since: Long,
        val until: Long,
        /** 按 token 合计降序 */
        val workspaces: List<WorkspaceUsage>,
    )

    /** 用量库结构与当前 CLI 不符（缺必需列），按工作区聚合不可用。
     *  消息只作英文诊断；用户文案由宿主按此类型/原因渲染（0.4.4 文案上移规则）。 */
    class UnavailableException : RuntimeException("usage database schema mismatch")

    // 读缓存：库指纹（主库+WAL 的 mtime:size）+ 范围 → 快照，TTL 内复用。CLI 每次写库都变
    // 指纹（在跑的会话不会被缓存挡住）；指纹不变时同一范围 30s 内不重复起 node 进程
    @Volatile
    private var cacheKey: String? = null
    @Volatile
    private var cachedAt = 0L
    @Volatile
    private var cached: Snapshot? = null

    /**
     * 按工作区聚合。[rangeDays]=0 表示全部，否则取最近 N 天（滚动窗口，对齐官方 usage/stats）。
     * 库不存在（CLI 未初始化）返回空快照；结构不符抛 [UnavailableException]。
     */
    fun query(rangeDays: Int): Snapshot {
        val now = System.currentTimeMillis()
        val since = if (rangeDays <= 0) 0L else now - rangeDays * DAY_MS
        if (!Files.exists(dbPath)) return Snapshot(0, 0, since, now, emptyList())
        val key = "${fingerprint()}|$rangeDays"
        cached?.let { if (key == cacheKey && now - cachedAt < CACHE_TTL_MS) return it }
        val root = Json.parseToJsonElement(runNode(since, now).trim()).jsonObject
        val workspaces = root["workspaces"]!!.jsonArray.map { e ->
            val o = e.jsonObject
            WorkspaceUsage(
                path = o["path"]!!.jsonPrimitive.content,
                requests = o["requests"]!!.jsonPrimitive.long,
                sessions = o["sessions"]!!.jsonPrimitive.long,
                totalTokens = o["totalTokens"]!!.jsonPrimitive.long,
                inputTokens = o["inputTokens"]!!.jsonPrimitive.long,
                outputTokens = o["outputTokens"]!!.jsonPrimitive.long,
                cacheReadTokens = o["cacheReadTokens"]!!.jsonPrimitive.long,
            )
        }
        val snapshot = Snapshot(
            totalTokens = root["totalTokens"]!!.jsonPrimitive.long,
            requests = root["requests"]!!.jsonPrimitive.long,
            since = since,
            until = now,
            workspaces = workspaces,
        )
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
    private fun runNode(since: Long, until: Long): String {
        val pb = ProcessBuilder(nodePath, "-e", USAGE_BY_WORKSPACE_JS)
        pb.environment()["ZCODE_USAGE_DB"] = dbPath.toString()
        pb.environment()["ZCODE_USAGE_SINCE"] = since.toString()
        pb.environment()["ZCODE_USAGE_UNTIL"] = until.toString()
        // 统一执行器：stdout 并发读 + stderr 异步 drain（同 TaskIndexStore）
        val r = SubprocessUtil.runForOutput(pb, 15, "按工作区聚合用量超时")
        if (r.exitValue == 2) throw UnavailableException()
        if (r.exitValue != 0) {
            throw IllegalStateException("按工作区聚合用量失败: ${r.err.ifBlank { r.out }}")
        }
        return r.out
    }

    private companion object {
        private const val DAY_MS = 86_400_000L
        private const val CACHE_TTL_MS = 30_000L
    }
}

/**
 * 按工作区聚合的 node:sqlite 内联脚本（只读），输出单行 JSON：
 * `{totalTokens, requests, workspaces:[{path, requests, sessions, totalTokens, inputTokens,
 * outputTokens, cacheReadTokens}]}`。参数经环境变量 ZCODE_USAGE_DB / _SINCE / _UNTIL 传入。
 * JS 字符串一律单引号、SQL 用拼接（不用模板字符串：Kotlin 原始字符串里 `${}` 会被当模板）。
 */
private val USAGE_BY_WORKSPACE_JS = """
    const {DatabaseSync} = require('node:sqlite');
    const dbPath = process.env.ZCODE_USAGE_DB;
    let db;
    try { db = new DatabaseSync(dbPath, {readOnly: true}); } catch (e) { db = new DatabaseSync(dbPath); }
    db.exec('PRAGMA busy_timeout = 5000');
    const since = Number(process.env.ZCODE_USAGE_SINCE || '0');
    const until = Number(process.env.ZCODE_USAGE_UNTIL || '9223372036854775807');
    const cols = (t) => db.prepare('PRAGMA table_info(' + t + ')').all().map((c) => c.name);
    const usageCols = cols('model_usage');
    const sessionCols = cols('session');
    const required = ['session_id', 'started_at', 'computed_total_tokens', 'input_tokens', 'output_tokens'];
    const pathCol = sessionCols.includes('path') ? 'path' : sessionCols.includes('directory') ? 'directory' : null;
    if (!required.every((c) => usageCols.includes(c)) || !pathCol) { console.error('schema mismatch'); process.exit(2); }
    const cacheExpr = usageCols.includes('cache_read_input_tokens') ? 'COALESCE(SUM(m.cache_read_input_tokens), 0)' : '0';
    const win = process.platform === 'win32';
    const norm = (p) => {
      let k = String(p || '').split('\\').join('/');
      while (k.length > 1 && k.endsWith('/')) k = k.slice(0, -1);
      return win ? k.toLowerCase() : k;
    };
    const rows = db.prepare(
      'SELECT s.' + pathCol + ' AS path, COUNT(*) AS requests, COUNT(DISTINCT m.session_id) AS sessions, ' +
      'COALESCE(SUM(m.computed_total_tokens), 0) AS totalTokens, COALESCE(SUM(m.input_tokens), 0) AS inputTokens, ' +
      'COALESCE(SUM(m.output_tokens), 0) AS outputTokens, ' + cacheExpr + ' AS cacheReadTokens ' +
      'FROM model_usage m JOIN session s ON s.id = m.session_id ' +
      'WHERE m.started_at >= ? AND m.started_at <= ? GROUP BY s.' + pathCol
    ).all(since, until);
    const map = new Map();
    for (const r of rows) {
      const k = norm(r.path);
      let w = map.get(k);
      if (!w) {
        w = {path: r.path, pathRequests: 0, requests: 0, sessions: 0, totalTokens: 0, inputTokens: 0,
             outputTokens: 0, cacheReadTokens: 0};
        map.set(k, w);
      }
      if (r.requests > w.pathRequests) { w.path = r.path; w.pathRequests = r.requests; }
      w.requests += r.requests; w.sessions += r.sessions; w.totalTokens += r.totalTokens;
      w.inputTokens += r.inputTokens; w.outputTokens += r.outputTokens; w.cacheReadTokens += r.cacheReadTokens;
    }
    const grand = db.prepare(
      'SELECT COUNT(*) AS requests, COALESCE(SUM(computed_total_tokens), 0) AS totalTokens ' +
      'FROM model_usage WHERE started_at >= ? AND started_at <= ?'
    ).get(since, until);
    const workspaces = Array.from(map.values())
      .sort((a, b) => b.totalTokens - a.totalTokens || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((w) => ({path: w.path, requests: w.requests, sessions: w.sessions, totalTokens: w.totalTokens,
                    inputTokens: w.inputTokens, outputTokens: w.outputTokens, cacheReadTokens: w.cacheReadTokens}));
    console.log(JSON.stringify({totalTokens: grand.totalTokens, requests: grand.requests, workspaces: workspaces}));
""".trimIndent()
