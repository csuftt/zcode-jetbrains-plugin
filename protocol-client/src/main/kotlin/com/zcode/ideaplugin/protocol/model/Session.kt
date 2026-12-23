package com.zcode.ideaplugin.protocol.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Session 相关模型
 *
 * 对应 ZCode Protocol 的 session 方法族。
 * 字段定义参考 0.16.1 实测 + zcode-open-bridge 规格书。
 */

@Serializable
data class Workspace(
    val workspacePath: String,
    val workspaceKey: String = workspacePath  // 本地场景 key = path
)

@Serializable
data class SessionInfo(
    val sessionId: String,
    val title: String = "",
    val status: String = "idle",  // idle / running / busy
    val mode: String = "build",   // build / edit / plan / yolo
    val sessionKind: String = "interactive",
    val workspace: Workspace? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
    val traceId: String? = null,
    val titleSource: String? = null,
    /** 归档标记时间戳（毫秒，ZCode 客户端任务索引 tasks.updated_at）；null = 未归档 */
    val archivedAt: Long? = null,
    /** 目标模式会话标识（sqlite session_target 有行即算，active/complete 都标；
     *  历史列表 goal 徽标用，与 sessionKind 正交——可同时为 fork） */
    val goalTarget: Boolean = false
)

/** session/create 的响应 */
@Serializable
data class CreateSessionResult(
    val session: SessionInfo,
    val protocol: ProtocolVersion? = null
)

/**
 * session/create、session/resume 的顶层 mcpServers 数组条目。
 * 源码 zcodeProtocolMcpServerSchema strict union 两形态：
 * - stdio（[type] 与 [url] 皆无）：name、command、args、env 必填；cwd/isolation/
 *   protocolVersion/timeoutMs/scope/alwaysLoad 可选；env 是 {name,value} 数组。
 * - http/sse（[type] 非空或 [url] 非空）：name、type（"http"|"sse"）、url、headers
 *   （{name,value} 数组，必填可为空）必填；oauth/isolation/protocolVersion/timeoutMs/
 *   scope/alwaysLoad 可选；不允许 command/args/env/cwd。
 *
 * scope 对应源码 runtime config 的 source.kind：磁盘用户配置（~/.zcode/cli/config.json
 * 等）→"user"，项目配置（zcode.json/.zcode/config.json 等）→"workspace"（走工作区可信
 * 门控，不得伪装成 user 绕过）；插件自带注入（CUA/KB）恒 "user"。
 *
 * wire 面新键按 [ZCodeProtocolClient] 的 mcpServerKeysAllowed 门控（旧代 strict schema
 * 拒未知键），磁盘档案保全量不裁剪。
 */
data class McpServerSpec(
    val name: String,
    /** stdio 启动命令；http/sse 形态为 null */
    val command: String? = null,
    val args: List<String> = emptyList(),
    /** 环境变量键值对，序列化为 [{name,value}] 数组 */
    val env: Map<String, String> = emptyMap(),
    /** "session" = 每会话独立进程（CUA 状态隔离首选）；"workspace" = 每工作区共享。
     *  磁盘配置条目未写 isolation 时显式传 null（省略键，沿用 CLI 默认，不改语义） */
    val isolation: String? = "session",
    val timeoutMs: Long? = null,
    /**
     * 3.17.x 新增 optional "user"|"workspace"（源码 zcode-protocol/index.ts:776）。
     * 不带时名字与项目配置声明的 MCP server 撞名 → 被 workspace-mcp-trust 门控打成
     * untrusted 拒连（callTool 抛 workspace_mcp_pending_trust）；带 "user" 完全绕开门控。
     * 插件注入恒 "user"（工具面由插件自己管理，不属工作区声明域）；磁盘配置按来源映射
     * （user→"user"，project→"workspace"）。
     * wire 下发门控见 mcpServersJson（缺陷HH+HO）：OLD 代 strict schema 拒未知键，
     * NEW 代 3.12.3~3.15 区间同样拒（两键 ≈3.16 线才进 schema）——按 cjs 内容探测，
     * 探测漏网由 -32602 裁键自愈兜底。
     */
    val scope: String? = null,
    /**
     * 3.17.x 新增 optional（源码 zcode-protocol/index.ts:783）。ToolSearch 延迟加载
     * （toolSearchMode 非 off）下所有 MCP 工具注册默认 shouldDefer=true，注入 server
     * 不带 alwaysLoad=true 会被延迟出上下文、模型要先调 ToolSearch 才见到工具。
     * wire 下发门控同 scope（缺陷HH+HO）。
     */
    val alwaysLoad: Boolean? = null,
    /** http/sse 形态："http"|"sse"；null 且无 url = stdio */
    val type: String? = null,
    /** http/sse 形态端点；stdio 为 null */
    val url: String? = null,
    /** http/sse 请求头（序列化为 [{name,value}] 数组） */
    val headers: Map<String, String> = emptyMap(),
    /** stdio 进程工作目录（3.17.1+，wire 下发门控同 scope/alwaysLoad） */
    val cwd: String? = null,
    /** "auto"|"legacy"|"2026-07-28"（各代 schema 均支持，不随新键门控裁剪） */
    val protocolVersion: String? = null,
    /** http/sse 的 OAuth 配置原样透传（zcodeProtocolMcpOAuthSchema） */
    val oauth: JsonObject? = null,
)

@Serializable
data class ProtocolVersion(
    val name: String = "ZCode Protocol",
    val version: Int = 1
)

/** 运行时偏好应答（规格书 §3：必须答这三个 boolean，否则永久卡死） */
@Serializable
data class RuntimePreferences(
    val nativeSearchEnhancementsEnabled: Boolean = false,
    val memoryEnabled: Boolean = false,
    val askUserQuestionAutoResolutionEnabled: Boolean = false
) {
    companion object {
        /** 安全默认值（全 false） */
        val SAFE_DEFAULT = RuntimePreferences()
    }
}

/**
 * session/send 的附件（ZCode Protocol 通道原生形态，2026-08-26 zcode.cjs 源码确认）：
 * 图片 base64 内联直传，服务端负责缩放（最长边 2000px）/压缩/落盘 image-cache，
 * 模型不支持图片时降级为 [Attached media] 文字占位（不报错）。
 * dataBase64 与 localPath 二选一（都填时 localPath 优先）；图片只走 dataBase64。
 * kind='file' 时 textContent 内联全文（ZCode-main 源码：mapProtocolPromptAttachment
 * → 内联文本块 + 伪装 Read 工具结果的 prompt_attachment system-reminder，
 * 模型必收内容、气泡不显示）；localPath 为路径引用（服务端按文本类读全文、
 * 二进制注入路径占位）。
 */
@Serializable
data class AttachmentInput(
    val kind: String = "image",
    val filename: String,
    val mimeType: String,
    val sizeBytes: Long? = null,
    val dataBase64: String? = null,
    val localPath: String? = null,
    /** kind='file' 的内联文本载荷（当前文件上下文通道；与 localPath 二选一）*/
    val textContent: String? = null
)

/**
 * v4 编辑/发送通道的附件 ref 引用形态（diag-edit-v4 实测 + zcode.cjs schema qB：
 * `f.object({ref,fileName,mime,bytes,previewRef?}).strict()`——字段名固定，多字段必拒）。
 * ref 消费规则（mapAttachmentRef）：匹配 URI 形态走 content 通道，否则按磁盘路径读。
 * 与 legacy [AttachmentInput] 的 dataBase64 内联形态相对：编辑重发带图消息必须走
 * ref 形态（服务端 rewrite 消息时不落盘 inline 数据，见 editUserQueryViaV4 注释）。
 */
data class V4AttachmentRef(
    val ref: String,
    val fileName: String,
    val mime: String,
    val bytes: Long
)


/**
 * 事件类型（规格书 §4：type 在 params 顶层）
 *
 * payload 结构按 type 不同：
 * - turn.started:    {turnNumber, input, messageId}
 * - model.streaming: {kind: "text_delta"|"reasoning_delta", delta, assistantMessageId}
 * - tool.updated:    {kind: "scheduled"|"started"|"progress"|"result"|"error"|"batch", ...}
 * - session.updated: {model, modelRef, iteration, type}
 * - turn.completed:  {response, usage:{inputTokens, outputTokens, totalTokens, ...}}
 * - turn.failed:     {error:{type, code, message, detail, stack}, turnPhase}  ← 终止帧，无 resultType
 * - session.titleUpdated: {title, source, previousTitle}
 */
object EventTypes {
    const val TURN_STARTED = "turn.started"
    const val MODEL_STREAMING = "model.streaming"
    const val TOOL_UPDATED = "tool.updated"
    const val SESSION_UPDATED = "session.updated"
    const val TURN_COMPLETED = "turn.completed"
    const val TURN_FAILED = "turn.failed"  // 终止帧
    const val SESSION_TITLE_UPDATED = "session.titleUpdated"
}

/** model.streaming 的 kind 值 */
object StreamingKind {
    const val TEXT_DELTA = "text_delta"
    const val REASONING_DELTA = "reasoning_delta"
}

/** 一个事件通知 */
data class SessionEvent(
    val type: String,
    val seq: Long,
    val sessionId: String,
    val timestamp: Long,
    val traceId: String?,
    val turnId: String?,
    val deliveryKind: String?,
    val payload: JsonObject
) {
    companion object {
        fun fromNotification(params: JsonObject): SessionEvent {
            return SessionEvent(
                type = params["type"]?.let { it.toString().trim('"') } ?: "unknown",
                seq = params["seq"]?.toString()?.toLongOrNull() ?: 0,
                sessionId = params["sessionId"]?.toString()?.trim('"') ?: "",
                timestamp = params["timestamp"]?.toString()?.toLongOrNull() ?: 0,
                traceId = params["traceId"]?.toString()?.trim('"'),
                turnId = params["turnId"]?.toString()?.trim('"'),
                deliveryKind = params["deliveryKind"]?.toString()?.trim('"'),
                payload = params["payload"] as? JsonObject ?: JsonObject(emptyMap())
            )
        }
    }
}

/** Token 用量（turn.completed 里） */
@Serializable
data class TokenUsage(
    val inputTokens: Long = 0,
    val outputTokens: Long = 0,
    val totalTokens: Long = 0,
    val cacheReadTokens: Long = 0,
    val cacheWriteTokens: Long = 0,
    val modelRequestCount: Int = 0
)

/** 权限模式 */
enum class PermissionMode(val value: String) {
    BUILD("build"),
    EDIT("edit"),
    PLAN("plan"),
    YOLO("yolo");  // headless 推荐用 yolo

    companion object {
        fun fromValue(v: String?) = entries.firstOrNull { it.value == v }
    }
}
