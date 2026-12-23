// 由 scripts/extract-changelog.mjs 从根 CHANGELOG.md 生成（npm prebuild 自动执行）——请勿手改；
// 修改变更内容请编辑 CHANGELOG.md 后重新构建。

export interface ChangelogSection {
  title: string
  /** 条目；嵌套子项以 '\n- ' 追加在父项文本内（如适配块的问题清单），渲染层展开二级列表 */
  items: string[]
}

/** 一个语言段的正文（intro 引言 + 分节列表） */
export interface ChangelogContent {
  /** 语言段内、首个节之间的引言段（如 0.2.0 首版说明；多行，> 开头为引用行） */
  intro?: string
  sections: ChangelogSection[]
}

/** 一个版本块：中文段在前英文段后（渲染顺序固定，不随 UI 语言） */
export interface ChangelogEntry {
  version: string
  date: string
  zh?: ChangelogContent
  en?: ChangelogContent
}

export const CHANGELOG_DATA: ChangelogEntry[] = [
  {
    "version": "0.4.10",
    "date": "2026-12-23",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**手机远程 relay 切换官方 V2 协议**：官方随 ZCode 4.2.0 下线旧 relay 端点，插件迁移到 V2 协议（HTTP 设备注册与设备 token 两步握手、`/api/v1/remote/ws2` 端点、新版二维码参数），状态机对齐官方策略（心跳与看门狗、指数退避重连、被踢与认证失败自愈），修复连接异常与配对失效。",
            "**手机端 4.2.x 新调用面**：补齐 H5 4.2.0 / 4.2.1 新依赖的宿主通道与 window-controller 任务操作（归档、恢复、置顶、重命名、软删、已读 / 未读），并补上 `system.info` 的 `homedir` / `platform` 等字段与终端 shell 列表应答；修复首页 Error 条与发送失败（issue #62）、手机端设置页崩溃、任务操作失败，以及模型档位被写成非法值导致发送失败。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**Chrome/Edge 浏览器扩展桥**：设置页「智能操作 → 浏览器」新增扩展桥管理卡片，可准备并加载随附的 MV3 扩展（自动解包到 `~/.zcgui/browser-extension`）；扩展连接本机桥后可列出并认领自己的浏览器标签页（复用现有登录态），支持多标签认领、占用冲突处理与随时交还，会话顶部横幅逐条展示已认领标签，历史会话显示「浏览器调试」徽标、浏览器按钮呈激活态；认领后自动在输入框前置 `browser-use:control-browser` 技能与调试指引（多标签自动更新数量，全部交还且未改动时移除）。",
            "**智能操作入口**：输入框快捷弹层可一键插入电脑操作技能（`zcgui-computer-use`），或按浏览器分组认领已连接的 Chrome / Edge 标签页；原「电脑操作」输入框按钮同步更名为「智能操作」。",
            "**本地 HTML 渲染预览与划选引用**：`.html` / `.htm` 文件默认启用 JCEF 渲染预览编辑器（源码 / 预览 / 双栏三种布局），支持文本 / CSS / XPath 搜索并黄色高亮、Ctrl+F 查找栏、刷新、字体缩放与离页防护；预览中划选文字可右键发送为 `@文件行号` 引用到输入框（动态渲染文本退化为仅文件引用）；行为设置新增总开关与原 HTML Render 重复入口提示。",
            "**知识库支持 PPTX**：可收录 `.pptx` 并提取逐页幻灯片正文（页序按数字归位、段内断行，纯图片页仅按标题检索）；知识库树新增 PPT 徽标，`kb_add` 同步支持 PowerPoint。",
            "**内置与账号渠道启停**：模型管理页的内置 / 账号渠道卡新增渠道级启停开关；停用渠道从模型清单、选择下拉与轻任务模型中过滤，管理页保留停用卡片可随时重新启用。",
            "**悬浮窗始终显示 GLM 用量**：行为设置新增「始终显示 GLM 用量」开关（默认关闭），开启后不限于 bigmodel 渠道，路由网关等实际走 GLM 的第三方渠道也显示套餐用量；额度区仅在查到数据时渲染，查询失败 / 加载中不占位。",
            "**上下文压缩实时强制模式**：自动压缩的「触发时机」新增「实时强制（中断并续跑）」——回合进行中达到阈值立即中断当前回合、压缩后自动续跑，行为设置与悬浮窗上下文弹层均可选择。",
            "**回复语言**：行为设置新增回复语言输入与保存，与 ZCode 客户端共用同一份 `setting.json`；留空时跟随对话语言，保存后下一轮对话生效。",
            "**ultra 思考档**：思考档新增 `ultra`（极致）档标签与闪电图标。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复第三方模型思考档被内置目录兜底规则替换成 `enabled` 导致回合失败与模型切换失败：思考档裁决改为以个人模型规则值集为准、兜底规则不参与，仅兜底命中时原样透传请求档；延迟切换遇到参数级永久错误立即报错，不再空转重试。",
            "修复轻任务思考档只认内置目录、不认个人模型规则，导致「重新生成标题」报生成通道不可用：标题、润色、AI 提交信息与解释四处轻任务统一按有效值集解析并补传 `providerId`。",
            "修复断网 / 流中断重试后工具参数流横幅常驻不消失：重试时丢弃失败尝试的尾部残留（流式文本、思考行与未完成工具行及时收口），横幅随工具结束消失。",
            "修复通知唤醒后的补充回复把原回合结论折进执行过程：按通知唤醒边界保留各回合结论，折叠态下标注来源（子代理 / 后台命令 / 后台任务）。",
            "修复引导或中断封口后无结论的执行过程被自动整段折叠：无结论段默认展开（仅最新轮自动折叠、旧轮自动收起），引导后的续步合并为同一执行过程；用户主动停止的回合底部标注「用户已中断本轮」并在重开会话后保留。",
            "修复从运行控制台、预览等入口发送内容到输入框在冷启动或工具窗隐藏时丢失：先排队，面板就绪 / 可见后再追加，保留已有草稿顺序且不抢焦点。",
            "修复插件会话丢失用户与项目级 MCP 服务器：创建会话时将磁盘上的 user / project 级 MCP 合并进会话配置（支持 http / sse 与 stdio、项目级 `cwd` 归一、保留工作区信任门控），不再被显式清单整替；会话档案完整保存与恢复 http 形态及新增字段。",
            "修复后台子代理仍在运行时标签提前熄灭：子代理运行期间标签保持运行态，主回合结束不提前打勾，子代理收尾且标签未选中时才补勾。",
            "修复关闭标签确认弹窗锚点跟随鼠标导致「关闭其他标签页」链式确认逐个向右下漂移：改为固定锚定标签行右下，整条链停在同一位置。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Adapted",
          "items": [
            "**Mobile remote relay migrated to the official V2 protocol**: ZCode 4.2.0 retired the old relay endpoint, so the plugin moves to V2 (two-step HTTP device registration and device-token handshake, the `/api/v1/remote/ws2` endpoint, new QR-code parameters); the state machine follows the official policy (heartbeat and watchdog, exponential backoff reconnect, self-healing on kick and auth failure), fixing connection errors and pairing failures.",
            "**New call surface of mobile 4.2.x**: added the host channels newly required by H5 4.2.0 / 4.2.1 and window-controller task operations (archive, restore, pin, rename, soft delete, mark read / unread), filled in `system.info` fields such as `homedir` / `platform` plus the terminal shell list response; fixed the home-page error bar and send failures (issue #62), the mobile settings page crash, task operation failures, and send failures caused by invalid model reasoning levels."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Chrome/Edge browser extension bridge**: a new extension-bridge card under Settings → Smart Operations → Browser prepares and loads the bundled MV3 extension (auto-unpacked to `~/.zcgui/browser-extension`); once connected to the local bridge, it lists and claims your own browser tabs (reusing existing logins), with multi-tab claims, occupancy conflict handling and release at any time, a session-top banner listing each claimed tab, a \"browser debugging\" badge in history and an active state on the browser button; after claiming, the input box automatically gets the `browser-use:control-browser` skill chip and a debug prompt up front (the count updates for multiple tabs and is removed once all are released without edits).",
            "**Smart Operations entry**: a quick popover in the input box inserts the computer-control skill (`zcgui-computer-use`) in one click, or claims connected Chrome / Edge tabs grouped by browser; the former \"Computer Control\" input button is renamed to \"Smart Operations\".",
            "**Local HTML rendered preview and selection references**: `.html` / `.htm` files get a JCEF rendered preview editor by default (source / preview / split layouts), with text / CSS / XPath search and yellow highlighting, a Ctrl+F find bar, refresh, font scaling and navigate-away protection; selected text in the preview can be sent via right-click as an `@file:line` reference to the input box (dynamically rendered text degrades to a file-only reference); behavior settings add a master switch and a duplicate-entry hint when the old HTML Render plugin is enabled.",
            "**PPTX in the knowledge base**: `.pptx` files can be collected and their slide text extracted per page (numeric page ordering, paragraph line breaks; image-only pages are title-searchable only); the knowledge tree gets a PPT badge and `kb_add` supports PowerPoint.",
            "**Enable/disable built-in and account channels**: built-in / account channel cards in model management get a channel-level toggle; disabled channels are filtered out of the model list, pickers and light-task models, while the management page keeps the disabled card so it can be re-enabled at any time.",
            "**Always show GLM usage in the context popup**: behavior settings add an \"Always show GLM usage\" toggle (off by default); when on, third-party channels that actually route through GLM such as gateway routers show plan usage too, without being limited to the bigmodel channel; the quota section renders only when data is available, showing no error or blank box while loading or on failure.",
            "**Immediate forced mode for context compaction**: the compaction trigger gains \"Immediate forced (interrupt and resume)\" — reaching the threshold mid-turn interrupts the current turn, compacts and resumes automatically; selectable in behavior settings and the context popup.",
            "**Reply language**: behavior settings add a reply-language field and save action, sharing the same `setting.json` with the ZCode client; blank follows the conversation language, and a save takes effect on the next turn.",
            "**Ultra thought level**: the thought-level selector adds the `ultra` label and a lightning icon."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed third-party model thought levels being replaced by `enabled` from the built-in catalog's fallback rule, causing failed turns and failed model switches: thought-level resolution now uses personal model rule value sets, ignores the fallback rule, and passes the requested level through unchanged when only the fallback matches; deferred switches now fail immediately on permanent parameter errors instead of retrying in vain.",
            "Fixed light tasks only reading the built-in catalog and ignoring personal model rules, which made \"Regenerate title\" report that the generation channel was unavailable: title, polish, AI commit message and explain now share the effective value-set resolution and pass `providerId`.",
            "Fixed the tool-parameter stream banner sticking after a network drop / stream retry: retries now discard the failed attempt's tail (streaming text, reasoning lines and unfinished tool rows settle immediately), and the banner disappears when the tool finishes.",
            "Fixed notification-woken follow-up replies folding the original turn's conclusion into the process section: conclusions are now preserved per wake boundary, and the folded view labels their source (subagent / background command / background task).",
            "Fixed conclusion-less process sections being folded whole after a steer or interruption: conclusion-less sections expand by default (only the latest turn auto-folds, older turns auto-collapse), steered follow-up steps merge into the same process section; turns stopped by the user show a \"User interrupted this turn\" note at the bottom that survives reopening the session.",
            "Fixed external text sent from the run console, previews and similar entries being lost on cold start or while the tool window is hidden: text queues first and appends once the panel is ready / visible, keeping the existing draft order without stealing focus.",
            "Fixed plugin sessions losing user- and project-level MCP servers: session creation now merges on-disk user / project MCP servers into the session config (supporting http / sse and stdio, normalizing project-level `cwd`, preserving the workspace trust gate) instead of being replaced by the explicit list; the session profile fully persists and restores the http shape and new fields.",
            "Fixed tabs turning off early while background subagents are still running: tabs stay in the running state during subagent work, the main turn ending no longer adds a checkmark early, and the checkmark lands when the subagent finishes and the tab is not selected.",
            "Fixed the close-tab confirmation dialog following the mouse and drifting down-right across chained confirmations (\"Close other tabs\"): it now anchors to the bottom-right of the tab row, so the whole chain stays in place."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.9",
    "date": "2026-12-11",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**ZCode CLI 4.2 的模型切换记录**：4.2.0 起切换模型不再落 model_change 标记，现在按消息模型变化重建切换记录卡，重开会话不再丢失切换历史、卡片不再漂在对话末尾。",
            "**新版 CLI 的消息模型字段**：冷恢复消息的模型字段由扁平改为嵌套对象，重开会话后消息上的模型标签不再消失。",
            "**服务端命令端点新版校验**：zcode-site 部署等命令端点请求此前被服务端版本与身份校验拒绝（3609 / 2007），现按官方口径注入版本与身份头，部署恢复可用。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**像素宠物**：输入框上方新增像素宠物舞台，内置 Pane 白猫 / Zippy 小黄鸭 / Pelly 鹈鹕三只，随会话状态演出、可互动把玩；设置页新增「像素宠物」页签，可调大小与阵容、导入自制宠物 ZIP。",
            "**会话洞察**：上下文明细扩为完整会话洞察——概览、上下文组成细类、压缩记录、逐轮用量、活动明细与模型调用轨迹多页；上下文圆环弹层支持点击固定与手动压缩。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复工具参数流停滞提示误报与不消失：写入类工具改按增长停滞判定，阈值放宽到 120 秒，工具完成后横幅即消失。",
            "修复自动压缩锁死与记录重复：清算窗口入队的压缩不再锁死会话（残留锁以黄色提示条标示），压缩进行中实时显示状态、记录去重合并。",
            "修复额度限流堵死轻任务专用进程：429 长重试占住队列导致润色 / 标题 / AI 提交信息等全部超时，现在请求超时自动重建进程自愈。",
            "修复模型连通性检测卡住会话（issue #61）：检测挪到轻任务专用进程排队执行，不再拖住会话列表与发消息。",
            "修复编辑重发后状态条无限等待（issue #60）：90 秒无新回合即收敛并重拉快照对账，不误判失败。",
            "修复目录切换后分叉落成空会话标签：分叉落位改按会话所在目录。",
            "修复切换视图 / 弹窗开合后画面残留上一帧：切换后强制整帧重画。",
            "修复权益解析前恢复会话导致思考深度选择消失且不自愈：现在自动补发绑定。",
            "修复多个大会话流式时用量轮询拖垮 app-server：轮询改轻读并按会话退避。",
            "修复多会话并行时上下文圆环读数来回跳：总量改按会话实际模型解析。",
            "修复内嵌浏览器点击超链接弹出原生窗口：http(s) 链接收进面板内新标签页打开。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Adapted",
          "items": [
            "**Model-switch records under ZCode CLI 4.2**: since 4.2.0 switching models no longer persists a model_change marker; switch cards are now rebuilt from model changes along the messages, so reopening a session no longer loses switch history and cards no longer drift to the end of the conversation.",
            "**Message model field in newer CLIs**: the model field of cold-restored messages changed from flat fields to a nested object; model labels on messages no longer disappear after reopening a session.",
            "**New server-side checks on the command endpoint**: requests to the command endpoint (zcode-site deployment etc.) were previously rejected by the server's version and identity checks (3609 / 2007); the version and identity headers now follow the official shape, so deployment works again."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Pixel pets**: a pixel-pet stage above the input box with three built-ins — Pane the white cat / Zippy the duck / Pelly the pelican, acting out session states and playable; a new \"Pixel Pets\" settings tab for size, roster and importing your own pet ZIPs.",
            "**Session insights**: the context details expand into full session insights — overview, context-composition categories, compaction records, per-turn usage, activity details and the model call trace; the context-ring popup supports click-to-pin and manual compaction."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed the tool parameter-stream stall hint misfiring and never clearing: write-type tools judge by growth stall, the threshold is relaxed to 120 s, and the banner disappears once the tool finishes.",
            "Fixed auto-compaction deadlock and duplicated records: compact tasks enqueued during the settlement window no longer deadlock the session (a leftover stale lock shows a yellow notice bar); a live state shows during compaction and records are deduplicated.",
            "Fixed quota throttling deadlocking the light-task process: long 429 retries holding the queue timed out polishing / titles / AI commit messages etc.; on request timeout the process is now recycled automatically.",
            "Fixed model connectivity checks stalling the session (issue #61): checks now queue on the light-task process instead of blocking the session list and message sending.",
            "Fixed the status bar waiting forever after edit-and-resend (issue #60): it settles after 90 seconds without a new turn and re-pulls the snapshot to reconcile, never misjudged as failure.",
            "Fixed forking after switching directories landing an empty session tab: fork placement now follows the session's own directory.",
            "Fixed stale frames after switching views or toggling dialogs: a forced full repaint runs after switches.",
            "Fixed the thought-depth selection disappearing without self-healing when a session is restored before entitlement resolution: the binding is now re-sent automatically.",
            "Fixed usage polling on multiple large streaming sessions overwhelming the app-server: polling now uses a light read with per-session backoff.",
            "Fixed the context ring bouncing between readings with parallel sessions: the total is now resolved against the session's actual model.",
            "Fixed hyperlinks in the embedded browser popping out into native windows: http(s) links now open as new tabs inside the panel."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.8",
    "date": "2026-12-03",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**CLI 4.1 的文件更改事件口径**：4.1 起更改事件按检查点增量投影，回合进行中每写一次文件就刷新一次，导致「更改」条提前出条、展开明细读取失败；现已恢复稳定口径——回合中不出条，回合结束统一落地累计值。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**插件市场**：设置页新增「插件」分区——市场总览、搜索与分类、安装、启停、卸载、更新、恢复内置一应俱全；插件卡片进入详情页（图标、描述、组件分区、信息与高级信息）；安装与启停等长操作可取消；旧版 CLI 自动降级为只读清单。",
            "**插件 MCP 自动发现**：插件清单声明的 MCP 服务器自动进入 MCP 列表（地址占位符按插件根展开），MCP 与技能卡片改用插件头像与本地化名称，MCP 卡片上直接启停。",
            "**模型渠道一键拉取模型**：编辑弹窗新增「拉取模型」（OpenAI 兼容 /models 与 Anthropic /v1/models），按接口预填上下文长度与最大输出，失败回退手填；拉取失败的提示按错误种类本地化显示。",
            "**上下文自动压缩**：行为设置新增「上下文压缩」开关与阈值（窗口百分比，默认关闭，开启默认 60%）；回合结束达到阈值先压缩再发送排队消息，不打断进行中的回合，后台任务、子代理等在途场景自动让位到下一回合；压后仍超阈值只提示一次，不再反复压缩。",
            "**按工作区用量统计**：用量页新增「按工作区」表——目录名与全路径两行展示、占比条、限高滚动，统计口径与官方 usage/stats 一致；上下文悬浮框的「已用」行尾弱化显示当前压缩阈值。",
            "**会话用量标注**：助手消息底部显示本轮输入 / 输出 token（行为设置开关，默认开启）；上下文环弹层新增本会话累计用量（悬停懒加载）。",
            "**额度趋势当日档**：区间档位扩展为当日 / 近 7 天 / 近 30 天（当日从本地零点起算），档位顺序与用量明细一致。",
            "**发送超时可配置**：行为设置新增发送确认超时时长（10~120 秒，默认 30 秒），慢环境可调大减少误报。",
            "**回合折叠区分结论与过程插播**：结论之后成片的过程输出整段折叠，不再把进度说明当结论外露。",
            "**环境页显示客户端版本**：环境设置的 CLI 版本旁新增 ZCode 客户端版本标识（读不到不展示）；移除「供应商注册表体系」判代徽章。",
            "**设置页布局**：左栏图标下常显文字标签、宽度自适应，条目按使用频率重排；主题卡片、字体 / 语言下拉与色板行随主界面宽度自适应；内置子代理卡片的模型与思考深度下拉改两列定宽，长模型名不再顶歪。",
            "**术语统一**：中文界面与报错统一为「子代理」。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复冷启动载入窗口期卡死（issue #57）：服务端载入耗时超过插件固定超时的会话，此前聊天区空白、模型选择器停在未选择，只能手动切走切回；现在失败后自动多档重试补拉设置与历史，就绪即恢复；读设置不再下载整条会话转录（大会话 14.9MB 降到 5KB），载入与轮询开销大幅下降。",
            "修复发送超时被误判为失败导致重复发送（issue #58）：超时改按「受理未知」处理，保留原消息气泡并延期探测落位，已落位则忽略迟到回执，不再重发同一条；默认超时 10 秒放宽到 30 秒。",
            "修复工具输出中的 URL 形态路径被当作 UNC 网络路径探测：Windows 上单次阻塞十余秒，且该逻辑跑在协议读线程上，连带堵死 app-server 事件循环、进程被判死重建；现在字面白名单先行判定，URL 与越界路径不触盘直接跳过。",
            "修复知识库 MCP 删除不存在的条目虚报成功：现在返回条目不存在，与更新、移动的报错口径一致。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Adapted",
          "items": [
            "**File-change event semantics of CLI 4.1**: since 4.1 change events are projected incrementally per checkpoint, refreshing every time a file is written mid-turn, which made the \"Changes\" row appear prematurely and its detail view fail to load; the stable semantics are restored — no row during a turn, the accumulated value lands when the turn ends."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Plugin marketplace**: a new \"Plugins\" section in settings — marketplace overview, search and categories, install, enable/disable, uninstall, update, and restoring built-ins; plugin cards open a detail page (icon, description, component sections, info and advanced info); long operations like install and enable/disable can be cancelled; older CLIs degrade to a read-only list.",
            "**Plugin-declared MCP auto-discovery**: MCP servers declared in plugin manifests appear in the MCP list automatically (address placeholders expand against the plugin root); MCP and skill cards use the plugin avatar and localized names, with an enable/disable toggle right on the MCP card.",
            "**One-click model fetching for channels**: the edit dialog gains \"Fetch models\" (OpenAI-compatible /models and Anthropic /v1/models), prefilling context length and max output per the API, falling back to manual entry on failure; fetch errors are localized by kind.",
            "**Context auto-compaction**: a \"Context compaction\" toggle with threshold in behavior settings (window percentage, off by default, 60% when enabled); when a turn ends above the threshold, compaction runs before queued messages are sent, never interrupting an in-flight turn — background tasks, subagents and other in-flight work yield to the next turn; if still above the threshold after compacting it only hints once instead of compacting repeatedly.",
            "**Usage by workspace**: a \"By workspace\" table on the usage page — directory name plus full path on two lines, share bars, capped scrolling; figures match the official usage/stats. The context hover's \"used\" row shows the current compaction threshold in a subdued style.",
            "**Per-session usage**: assistant messages show this turn's input / output tokens (a behavior-settings toggle, on by default); the context-ring popup shows the session's cumulative usage (lazy-loaded on hover).",
            "**Today range for the quota trend**: range options extend to Today / 7 days / 30 days (today starts at local midnight), matching the usage-detail ordering.",
            "**Configurable send timeout**: behavior settings gain the send-confirmation timeout (10–120 s, default 30 s) so slower environments can raise it and avoid false alarms.",
            "**Turn folding separates conclusions from interludes**: procedural output after a conclusion folds as a whole, no longer leaking progress notes as conclusions.",
            "**Client version in the environment page**: next to the CLI version, the environment settings show the ZCode client version (hidden when unreadable); the \"provider registry generation\" badge is removed.",
            "**Settings layout**: the left rail shows text labels under icons with adaptive width, entries reordered by frequency of use; theme cards, font / language dropdowns and the palette row adapt to the main width; built-in subagent cards lay out model and thought-depth dropdowns in a fixed two-column grid so long model names no longer skew the card.",
            "**Terminology**: the Chinese UI and errors consistently say 子代理 (subagent)."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed cold-start sessions getting stuck in the loading window (issue #57): sessions whose server-side load exceeded the plugin's fixed timeouts previously left the chat blank and the model selector stuck on \"not selected\" until manually switching away and back; they now retry in escalating tiers, re-pull settings and history, and recover once ready; reading settings no longer downloads the whole session transcript (14.9 MB down to 5 KB for large sessions), slashing load and polling overhead.",
            "Fixed send timeouts being misjudged as failures and causing duplicate sends (issue #58): a timeout is now treated as \"delivery unknown\" — the original message bubble is kept and settlement is probed later; once settled, late receipts are ignored and the same message is never resent; the default timeout was relaxed from 10 s to 30 s.",
            "Fixed URL-shaped paths in tool output being probed as UNC network paths: on Windows a single probe blocked for over ten seconds on the protocol reader thread, which stalled the app-server event loop until the process was declared dead and rebuilt; a literal whitelist check now runs first and URL / out-of-bounds paths are skipped without touching the disk.",
            "Fixed knowledge-base MCP deletions of nonexistent entries falsely reporting success: they now return \"entry not found\", consistent with update and move."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.7",
    "date": "2026-11-25",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**未捆绑 JCEF 的 IDE（Android Studio 2026.2 起等）**（issue #55）：2026.2 起 JCEF 拆成独立捆绑插件、Android Studio 不再自带，此前这类 IDE 里聊天面板会直接报错；现在显示引导页并提供「打开插件市场搜索安装」按钮，装好 JCEF 插件重启即可正常使用。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**知识库**（issue #54）：工具窗新增「知识库」——把项目文件与文档收录进库（项目视图 / 编辑器 / 变更视图右键、直接拖入、选择器三种入口，支持 md / 文本 / Word / PDF / Excel / HTML 等），自建多级目录整理，标签体系（8 色调色板、按标签过滤、批量管理），条目与目录可拖拽排序，按标题 / 标签 / 正文检索并高亮命中；条目可右键发送到 ZC GUI 输入框（带来源尾注），也可在资源管理器中定位源文件。库目录被外部（AI 或另一个 IDE）改动秒级同步到面板。",
            "**知识库文档快照与多机同步**（issue #56）：收录时同时保存文档快照，源文件被移动、删除后条目仍能打开、检索与发送（标记为快照来源）；库目录即 git 仓库，工具条「同步」一键暂存 → 提交 → 变基拉取 → 推送，两台电脑指向同一远端即可互相同步，换电脑填同一地址点同步即取回整个库；库位置与快照存储位置可在设置页修改或恢复默认。",
            "**AI 直接使用知识库**：随开关同步安装 zcgui-knowledge 技能并提供 8 个 MCP 工具，AI 可检索、浏览目录、读全文、收录、移动、改标签与整理；聊天里的知识库工具卡按中文字段展示参数与结果（命中列表、目录树、正文预览），批量调用的组卡可逐行展开，也可切换原始数据。",
            "**子智能体配置实时生效，内置子代理可选模型与思考深度**：设置页修改子代理定义、或给内置子代理（general-purpose / Explore）指定模型和思考深度后，从下一回合开始生效，无需重开会话；内置覆盖与 ZCode 客户端共用 agents-state.json，模型按供应商分组、「继承默认」固定在末尾，思考深度候选随所选模型；子代理详情与最终报告弹窗显示实际执行的模型。设置页会按当前 CLI 能力标明生效时机（旧版退回新会话生效）。",
            "**工具参数流停滞提示**：模型生成某个工具调用的参数连续 60 秒仍未结束时，输入框上方出现提示条（含工具名与已持续秒数）和「停止本轮」按钮，参数流结束或回合停止即消失；只提示不自动停，停不停由你判断。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复账号渠道的模型顺序与客户端不一致：新内置模型（如 GLM-5.4）被排到列表末尾，现按官方三段语义对齐（未排序内置成员前置 + 用户序 + 未排序个人成员）。",
            "修复工具执行失败时卡片只显示失败标记、看不到失败原因：现在展示服务端返回的错误信息，入参不合 schema 的工具调用也会带上参数。",
            "修复后台任务「取消」按钮紧邻展开箭头容易误点：代理任务与后台任务列表的取消都改为两段式确认（先点出「确认停止？」，再点才停，鼠标移开即还原）。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Adapted",
          "items": [
            "**IDEs without bundled JCEF (Android Studio 2026.2 and later)**: starting with 2026.2 JCEF ships as a separately bundled plugin and Android Studio no longer includes it; previously the chat panel failed with an error in such IDEs. It now shows a guidance page with an \"open the plugin marketplace\" button — install the JCEF plugin, restart, and everything works."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Knowledge base** (issue #54): a new \"Knowledge Base\" tool window — collect project files and documents into the library (right-click in the project view / editor / changes view, drag them in, or use the picker; md / text / Word / PDF / Excel / HTML and more), organize with self-built multi-level folders, a tag system (8-color palette, filter by tag, bulk management), drag entries and folders to reorder, and search by title / tag / body with highlighted hits; send entries to the ZC GUI input box with a source footnote, or reveal the source file in the file manager. External changes to the library folder (by the AI or another IDE) appear in the panel within seconds.",
            "**Knowledge base document snapshots and multi-machine sync** (issue #56): ingesting also stores a snapshot of the source document, so entries can still be opened, searched and sent after the source file is moved or deleted (badged as snapshot); the library directory is a git repository — the toolbar \"Sync\" button stages, commits, rebases, pulls and pushes in one go; two machines pointing at the same remote sync with each other, and on a new machine entering the same remote and hitting sync brings back the whole library; the library and snapshot locations are configurable (and resettable) in settings.",
            "**AI uses the knowledge base directly**: the zcgui-knowledge skill is installed and removed together with the toggle, and 8 MCP tools are provided, so the AI can search, browse folders, read full text, ingest, move, retag and tidy up; knowledge-base tool cards in chat render parameters and results with friendly fields (hit list, folder tree, text preview), grouped batch calls expand row by row, and a raw-data view is one click away.",
            "**Subagent configuration takes effect immediately; built-in subagents get model and thought depth**: changes to subagent definitions, or assigning a model / thought depth to the built-in subagents (general-purpose / Explore), take effect from the next turn without reopening the session; built-in overrides share agents-state.json with the ZCode client, models are grouped by provider with \"inherit default\" pinned last, and thought-depth options follow the selected model; the subagent detail and final report dialogs show the model actually used. The settings page states the effective timing according to the current CLI capability (older CLIs fall back to new-session-only).",
            "**Tool parameter stream stall hint**: if the model has been generating a tool call's arguments for 60 seconds without finishing, a hint bar appears above the input box (tool name and elapsed seconds) with a \"stop this turn\" button; it disappears when the stream finishes or the turn stops. It only hints and never stops automatically — writing a large file can legitimately take a long stream, so the decision is yours."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed account-channel model ordering not matching the client: newly added built-in models (e.g. GLM-5.4) were pushed to the end of the list; now aligned with the official three-segment semantics (unranked built-in members first, then user order, then unranked personal members).",
            "Fixed tool cards showing only a failure marker without the reason: the error message returned by the server is now displayed, and calls whose arguments fail the schema also carry their arguments.",
            "Fixed the \"cancel\" button for background tasks sitting too close to the expand arrow and being easy to mis-click: cancellation in the agent-task and background-task lists now uses a two-step confirmation (the first click shows \"Confirm stop?\", a second click stops; moving the mouse away resets)."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.6",
    "date": "2026-11-20",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**Worktree 副本隔离**（issue #52）：待命页一键开启 Worktree，AI 会话在独立的 git worktree 副本中干活——游离副本不占分支、不带入未提交改动，原目录零改动，多个任务随时并行；项目树新增「ZCGUIWorktrees」节点统一管理全部副本：节点行汇总「基于起点 · N 提交 · M 未提交」，展开可看提交与文件明细、双击看 diff、右键打开原文件；右键副本一站式操作——新建会话、打开既有会话、把副本摘要发送到输入框、新窗口 / 资源管理器打开、删除（运行中拒绝、未提交确认、未合并提醒三重守卫）、清理失效记录；合并回原分支后提交行显示绿勾「已合并」；会话的 ⎇ 徽标显示归属与起点，单击在项目树中定位副本，删除副本后会话记录保留（徽标置灰）。需 ZCode CLI 0.17.1 及以上（ZCode 桌面端 3.18 起提供的副本能力），旧版本自动隐藏入口。",
            "**官方 MCP 插件鉴权支持（视频生成、图片搜索等）**：ZCode 官方插件市场里需要登录态的 MCP 插件现在可以直接使用——插件侧自动代为完成官方鉴权（携带当前账号身份与套餐凭证），无需任何手动配置；设置页插件条目按运行时实际加载过滤，官方 HTTP MCP 的地址占位符自动展开，不再误报「Invalid URL」，工具列表与实际调用全部可用。",
            "**Markdown 预览划词发送行引用**：在 Markdown 预览中划选文本后右键，即可把「文件 + 行号范围」的引用发送到 ZC GUI 输入框，让 AI 精确定位文档片段。需 IDE 2024.3 及以上（依赖预览右键菜单组），旧版本右键菜单中不出现该项。",
            "**额度趋势跨 IDE 共享**：额度历史趋势的本地采样在多个 IDE 之间共享一份，并自动整合已记录的历史数据，多 IDE 并开时曲线不再各记各的。",
            "**技能徽标显示短名**：输入框的技能引用徽标剥去插件命名空间前缀，直接显示技能短名。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复回复正文中音视频文件路径不生成链接、产物卡点击无反应的问题：音视频路径现在同样链接化，点击改用系统默认程序打开，本机没有关联应用时自动回退为在资源管理器中定位并提示。",
            "修复更换项目后关联同一目录时，Worktree 副本中的会话不出现在历史列表的问题。",
            "修复根项目目录徽标双击定位偶发静默空转的问题。",
            "修复会话生成期间输入框「润色」按钮被误置灰的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Worktree isolation** (issue #52): flip the Worktree toggle on the standby page and the AI session runs inside an isolated git worktree copy — a detached copy that occupies no branch, carries no uncommitted changes, and leaves the original directory untouched, so multiple tasks can proceed in parallel; a new \"ZCGUIWorktrees\" node in the project tree manages all copies: the node summarizes \"based on <start> · N commits · M uncommitted\", expands to commit and file details, double-click opens the diff, right-click opens the original file; the right-click menu on a copy covers everything — new session, open existing session, send a copy summary to the input box, open in a new window / file manager, delete (three guards: reject while running, confirm uncommitted changes, warn on unmerged commits), clean up stale records; commits merged back to the original branch get a green \"merged\" check; the session's ⎇ badge shows the source workspace and start point, click it to locate the copy in the project tree, and deleting a copy keeps the session history (badge goes gray). Requires ZCode CLI 0.17.1+ (the copy capability shipped with ZCode Desktop 3.18); the entry is hidden automatically on older versions.",
            "**Official MCP plugin authentication (video generation, image search, etc.)**: MCP plugins from the official ZCode plugin marketplace that require a signed-in identity now work out of the box — the plugin completes the official authentication handshake automatically (carrying your current account identity and plan credentials) with no manual configuration; the settings page lists only plugins actually loaded at runtime, address placeholders of official HTTP MCP servers are expanded automatically, and the bogus \"Invalid URL\" error is gone — tool listing and actual calls all work.",
            "**Send line references from Markdown preview selection**: select text in a Markdown preview, right-click, and send a \"file + line range\" reference to the ZC GUI input box so the AI can pinpoint the exact fragment. Requires IDE 2024.3+ (relies on the preview context-menu group); on older IDEs the item does not appear in that menu.",
            "**Quota trend shared across IDEs**: the local sampling behind the quota history trend is now shared across IDEs and automatically integrates previously recorded data, so curves are no longer tracked separately per IDE.",
            "**Skill chips show short names**: skill reference chips in the input box strip the plugin namespace prefix and show the short skill name."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed audio/video file paths in replies not becoming links and their artifact cards not responding to clicks: media paths are now linkified too, clicks open them with the system default program, and when no associated app exists the plugin falls back to locating the file in the file manager with a hint.",
            "Fixed Worktree copy sessions missing from the history list after a different project attached the same directory.",
            "Fixed double-click locate on the root project directory badge intermittently doing nothing.",
            "Fixed the input box \"polish\" button being wrongly disabled while a session is generating."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.5.1",
    "date": "2026-11-13",
    "zh": {
      "sections": [
        {
          "title": "修复",
          "items": [
            "修复部分 ZCode 客户端版本上「电脑控制」开启后发消息必报「处理失败 [-32602]」的问题（issue #51）：插件为 MCP 注入附加的 scope/alwaysLoad 参数，在中间版本区间的客户端上会被严格校验整条拒收；现按客户端实际支持的参数动态下发，对端不认时自动降级重试，不再报错。",
            "刚重启 IDE 后首次打开会话、服务端冷启动载入期间（会话多时约一两分钟）的报错不再误报「会话槽位满，请重启 IDE」——改为「冷启动载入中」提示，载入就绪后自动恢复。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "Fixed \"processing failed [-32602]\" when sending messages with Computer Control enabled on some ZCode client versions (issue #51): the scope/alwaysLoad keys attached with MCP injections were rejected wholesale by stricter schemas of intermediate client builds; the plugin now sends them according to what the client actually supports and auto-retries with trimmed keys, so the error no longer occurs.",
            "Errors right after restarting the IDE while the server is cold-loading sessions (up to a minute or two with many sessions) no longer misreport \"session slots full, please restart the IDE\" — the hint now says the server is cold-starting, and settings/content resume automatically once it is ready."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.5",
    "date": "2026-11-13",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**适配 ZCode 桌面端 3.18.x**（3.18.0 推送后插件出现的五个问题全部解决）：\n- 会话内容区黑屏打不开；\n- 模型列表内置订阅渠道全部消失、key 换发失效；\n- 一轮回复被拆成多个「已工作」分段，完成轮折叠散开；\n- 上下文压缩摘要整段渲染成用户消息；\n- 历史消息里的图片不显示，编辑带图的历史消息报错；\n- 兼容 Z.ai 渠道登录的凭证形态（PAT 自动换发续期）：内置账号渠道（BigModel 个人/团队套餐）不再从模型列表消失；原 BigModel 直登方式不受影响。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**供应商预设大幅扩充**：对齐 ZCode 客户端最新模板集（34 条模板 31 张预设卡，新增 OpenCode Zen、千问 Token Plan 个人版等），预设卡补齐 Kimi Code / Z.ai API / BigModel API / OpenRouter 的模型目录；模型厂商图标识别补全（混元、Kimi、阿里云百炼等）。",
            "**额度历史趋势**：用量页新增周额度曲线，每日消耗按天摊分展示，可回看近期额度走势；额度卡行内百分比与「已用」上移到卡片标题。",
            "**思考级别新增「超高」档**：qwen 系模型的 xhigh 级别可正常选择与显示。",
            "**权限审批弹窗可折叠**：权限审批弹窗铺满主界面宽度（对齐询问/计划审批弹窗形态），可折叠成横条悬浮在输入框上沿，折叠后审批倒计时照常走。",
            "**提交面板右键发送文件到输入框**：提交工具窗选中文件右键即可发送到 ZC GUI 输入框（已删除文件自动跳过）。",
            "**会话标题目录徽标双击定位**：双击目录徽标在项目树中定位并展开该目录，悬浮气泡显示完整路径；消息内目录链接同样生效。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复桌面端重定向数据目录后，输入框「润色」等轻任务对自定义渠道失效的问题（issue #50）：轻任务子进程现与桌面端读同一份渠道配置。",
            "修复桌面端归档/置顶的会话在插件历史列表不同步的问题：插件任务索引跟随数据目录重定向，两端置顶、归档、未读同源。",
            "修复启用电脑控制等 MCP 插件时，旧版 CLI 下新建会话必报错的问题（新版注入的 scope/alwaysLoad 键被旧 CLI 整条拒收，现按 CLI 代际门控下发）。",
            "弹出独立窗口的会话无法再被右键「发送到其他工作区」选中，已修复；发送目标为独立窗口时显示「当前标签 · 独立窗口」徽标。",
            "「让 ZC GUI 解释这个提交」弹窗改为非模态：生成期间可自由切回 IDE 干其他活，弹窗可最小化；右键菜单项位置提前。",
            "多目录会话（关联目录标签）下产物预览卡不显示、更改明细打不开、定时任务会落错目录。",
            "修复会话标题生成中的圆点标识偶发丢失、后台通知卡片钉在会话中途位置错乱的问题。",
            "修复已禁用插件的技能仍出现在设置页与 / 补全、分类子目录插件的技能整组漏扫的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Adapted",
          "items": [
            "**Adapted to ZCode Desktop 3.18.x** (all five issues the plugin had after the 3.18.0 push are now fixed):\n- Session content area showed a black screen;\n- Built-in subscription channels disappeared from the model list and key renewal failed;\n- A single reply was split into multiple \"worked for\" segments, completed-turn folds scattered;\n- Context compaction summaries were rendered as user messages;\n- Images in history messages were not displayed, and editing history messages with images failed;\n- Compatible with the credential form used by Z.ai channel sign-in (PAT renewed automatically): built-in account channels (BigModel individual/team coding plans) no longer disappear from the model list; direct BigModel sign-ins are unaffected."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Greatly expanded provider presets**: aligned with the latest ZCode client template set (34 templates / 31 preset cards, adding OpenCode Zen, Qwen Token Plan personal edition, etc.); added model catalogs for Kimi Code / Z.ai API / BigModel API / OpenRouter; completed model vendor icon recognition (Hunyuan, Kimi, Aliyun Bailian, etc.).",
            "**Quota usage trend**: the usage page gains a weekly quota curve with daily consumption spread across days, so recent quota movement is visible at a glance; the in-card percentage and \"used\" label moved up into the card title.",
            "**New \"Ultra-high\" thought level**: the xhigh level of qwen-series models can now be selected and displayed correctly.",
            "**Collapsible permission approval dialog**: the permission dialog now spans the main UI width (matching the ask/plan approval dialogs) and can collapse into a floating bar above the input box; the approval countdown keeps running while collapsed.",
            "**Send files from the commit panel to the input box**: right-click selected files in the Commit toolwindow to send them straight to the ZC GUI input box (deleted files are skipped automatically).",
            "**Double-click the directory badge on a session tab to locate it**: double-clicking the badge locates and expands the directory in the project tree, with a hover bubble showing the full path; in-message directory links work the same way."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed prompt polish (and other light tasks) failing for custom channels after the desktop app redirected its data directory (issue #50): light-task child processes now read the same channel configuration as the desktop app.",
            "Fixed archived/pinned sessions not syncing with the plugin's history list: the plugin's task index now follows the redirected data directory, so pins, archives and unread state are shared with the desktop app.",
            "Fixed session creation always failing with MCP plugins such as computer control on older CLIs (the newly injected scope/alwaysLoad keys were rejected as a whole; they are now gated by CLI generation).",
            "Detached (pop-out) sessions could no longer be selected as a right-click \"Send to workspace\" target; fixed, with a \"current tab · detached window\" badge shown when applicable.",
            "The \"Ask ZC GUI to explain this commit\" dialog is now non-modal: you can switch back to the IDE freely while it generates, and the dialog can be minimized; the menu entry is moved earlier in the list.",
            "In multi-directory sessions (attached-directory tabs), artifact preview cards were missing, change details failed to open, and scheduled tasks landed in the wrong directory.",
            "Fixed the running indicator dot on generating session tabs disappearing intermittently and background notification cards getting pinned mid-turn at the wrong position.",
            "Fixed skills from disabled plugins still showing up in the settings page and / completions, and skills of plugins using categorized subdirectories being missed entirely."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.4",
    "date": "2026-11-11",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**会话划词引用**：会话时间线中划选任意文字，一键作为引用块附进输入框继续追问；发送后消息下方保留只读引用条，点击可回看原文。",
            "**会话标签弹出独立窗口**：把当前会话标签整体搬进独立窗口（双屏监督），默认置顶可切换，关闭独立窗口自动搬回主窗（原「重命名」「弹出」按钮已收纳进标题栏 ⋮ 菜单，批量关空仍为独立按钮）。",
            "**AI 解释提交**：VCS Log 右键「让 ZC GUI 解释这个提交」，弹窗直出该提交的改动解读（走轻任务模型，可复制原文）。",
            "**失败一键送诊**：运行控制台右键一键把最近错误段送进输入框；测试失败时右键让 ZC GUI 直接解释失败堆栈。",
            "**diff 选区追问**：diff 视图中选中部分改动后右键「就选中改动问 ZC GUI」，行引用落输入框精准追问。",
            "**状态栏会话 Widget**：状态栏常驻 ZC GUI 图标并显示运行中会话数，点击聚焦会话标签、双击新建会话。",
            "新建会话与新建标签页自动落在当前激活标签的目录（此前固定项目根目录）。",
            "输入框 / 与 $ 补全对齐 @ 文件的分隔符宽松模糊匹配。",
            "AI 生成提交信息时进度文案显示所用模型名。"
          ]
        },
        {
          "title": "优化",
          "items": [
            "询问与计划审批弹窗横条宽度跟随主界面全宽。",
            "关闭标签确认弹窗就近在标签处弹出。",
            "额度查询 PAT 换发链加固：项目定位缓存命中零请求，失败提示带具体原因。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复回复正文中 %TEMP% 等环境变量形式的文件路径点击无反应、对应产物卡片不显示的问题（现自动按真实路径展开）。",
            "修复自动归档误归档活跃会话（判活改对照 CLI 库真实活动时间）。",
            "修复额度查询遇网络异常时弹出 IDE 红色错误（改为额度页内友好提示）。",
            "修复非中文界面下部分提示文案恒显示中文。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Selection quoting in conversation**: select any text in the conversation timeline and attach it to the input box as a quote block in one click; sent messages keep a read-only quote bar below, click to view the original text.",
            "**Pop out session tab into a separate window**: move the current session tab into its own always-on-top window (dual-monitor supervision) and have it move back automatically when the window closes (the \"Rename\" and \"Pop out\" buttons are now tucked into the title bar ⋮ menu; batch-close-empty stays a standalone button).",
            "**AI commit explanation**: right-click a commit in VCS Log → \"Explain this commit with ZC GUI\"; the explanation opens in a dialog generated by the light-task model, with the original markdown copyable.",
            "**One-click failure triage**: right-click in the Run console to send the latest error segment into the input box; right-click a failed test to let ZC GUI explain its stack trace.",
            "**Ask about selected diff changes**: select part of the changes in a diff view and right-click \"Ask ZC GUI about the selected changes\" — a file#line reference lands in the input box.",
            "**Status bar session widget**: an always-on ZC GUI icon in the status bar showing the number of running sessions; click to focus the session tab, double-click to start a new session.",
            "New sessions and new tabs now open in the currently active tab's directory (previously fixed to the project root).",
            "The input box's / and $ completions now match loosely across separators, aligned with @ file matching.",
            "The AI commit-message progress text now shows the model in use."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "The AskUser and plan-approval dialog bars now span the full width of the main UI.",
            "The close-tab confirmation dialog now pops up next to the tab.",
            "Hardened the PAT renewal chain: project lookups hit a cache with zero requests, and failure hints now carry the concrete cause."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed file paths written as environment variables (e.g. %TEMP%) not responding to clicks and their artifact preview cards not showing; they are now expanded to real paths.",
            "Fixed auto-archiving archiving active sessions (liveness is now checked against the CLI database's real activity time).",
            "Fixed quota queries throwing a raw IDE error on network failures (now a friendly in-panel hint).",
            "Fixed some messages always showing Chinese on non-Chinese UI."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.3",
    "date": "2026-11-06",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**设置页 MCP 服务器管理**：可在设置页直接新增、编辑、删除 MCP 服务器（用户级 / 项目级作用域），并查看各服务器的信任状态与工具详情。",
            "**手机远程支持多工作区**：手机端可接入挂载目录工作区，直接打开和操作其他目录的项目与会话。",
            "**编辑器右键发送到其他工作区**：右键菜单可直接把当前文件 / 选中的代码发送到其他工作区标签的输入框（多目标时收进子菜单选择，新标签自动创建）。",
            "**标签页目录色块**：标签页、标题目录徽标、历史会话列表三处统一按目录配色，不同目录的会话一眼可辨；无会话的空标签以空心色块标识，支持在标题栏一键批量关闭。",
            "**历史会话页默认定位当前目录**：打开历史会话页自动选中当前标签所在目录。",
            "**会话列表更快呈现**：打开会话列表先展示会话条目，消息数 / 大小等统计信息随后补充，不再等待全部统计完成。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复手机端打开大会话时反复重连、容易断开的问题。",
            "修复手机端任务列表在同一目录被多个项目关联时出现重复条目的问题。",
            "修复新开标签页发送消息偶尔落错目录的问题。",
            "修复同时运行多个 JetBrains IDE 时，AI 的内嵌浏览器操作（页面快照 / 截图 / 执行脚本）可能作用到错误 IDE 的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**MCP server management in settings**: add, edit and delete MCP servers directly in the settings page (user / project scope), with per-server trust status and tool details viewable.",
            "**Mobile remote for multi-workspace**: the mobile client can access mounted-directory workspaces, opening and operating projects and sessions in other directories.",
            "**Send to other workspaces from the editor context menu**: send the current file / selected code straight to another workspace tab's input box (multiple targets collapse into a submenu; new tabs are created automatically).",
            "**Directory color blocks on tabs**: tabs, the title-bar directory badge and the history session list share a unified per-directory color scheme, so sessions from different directories are told apart at a glance; empty tabs without a session show a hollow color block and can be batch-closed from the title bar.",
            "**History page locates the current directory**: opening the history page auto-selects the directory of the current tab.",
            "**Faster session list**: the list renders immediately while message counts / sizes fill in afterwards, instead of waiting for all statistics to finish."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed the mobile client repeatedly reconnecting or dropping connections when opening large sessions.",
            "Fixed duplicated entries in the mobile task list when one directory is associated with multiple projects.",
            "Fixed messages sent from newly opened tabs occasionally landing in the wrong directory.",
            "Fixed AI browser operations (page snapshots / screenshots / script execution) landing on the wrong IDE when multiple JetBrains IDEs run simultaneously."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.2",
    "date": "2026-10-29",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**内置渠道凭证变更**：官方内置渠道的登录凭证机制调整，插件已做兼容——凭证支持自动换发续期，内置渠道长期使用不再掉线。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**多工作区**：同一窗口内可打开并切换其他目录的项目——关联目录挂载到 IDEA 项目树（Project View 顶级节点可直接浏览）；会话列表、记忆、技能、归档按目录切换，会话与消息按激活目录落位。",
            "**内联可视化卡片**：兼容官方 `::visualize` 指令，AI 生成的可视化内容以卡片内联呈现在消息中，支持复制图片、在浏览器打开。",
            "**浏览器独立窗口置顶**：内嵌浏览器弹出独立窗口后，可设置为窗口置顶。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复 ZCode 后台进程异常挂死导致插件整体无响应（会话不更新、消息发不出）的问题，现可自动检测并恢复。",
            "修复交互弹窗（询问 / 权限审批 / 计划审批）挂起超过约 5 分钟后提交，会导致插件整体无响应的问题。",
            "修复额度信息偶发加载失败后一直卡在加载中的问题。",
            "修复发送 / 回填 / 切换会话后内联文件 chip 的悬浮提示残留在界面上的问题。",
            "修复「新建会话覆盖当前标签页」在加载中点击导致标签页假死的问题。",
            "修复批量命令卡收起某行后整卡下移一截的问题。",
            "若干界面反馈优化（#45）：文件更改条与产物预览卡跟随消息区通栏展示、点击消息区空白聚焦输入框、ask 弹窗占满消息区宽度、收起横条悬浮顶部；ask 弹窗支持忽略单个问题；浏览器通道降级时不再弹横幅（收敛到设置页提示）。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Compatibility",
          "items": [
            "**Adapted to built-in channel credential changes**: the official built-in channel changed its login-credential mechanism; the plugin now stays compatible — credentials renew automatically, so the built-in channel no longer drops after long-term use."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Multi-workspace**: open and switch projects from other directories within the same window — associated directories are mounted into the IDEA Project View (top-level nodes are directly browsable); the session list, memories, skills and archives switch per directory, and sessions and messages are placed under the active directory.",
            "**Inline visualization cards**: compatible with the official `::visualize` directive — AI-generated visualizations now render as inline cards in the conversation, with copy-as-image and open-in-browser support.",
            "**Always-on-top browser window**: the detached browser window can now be set to stay on top."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed the plugin becoming entirely unresponsive (sessions not updating, messages not sending) when the ZCode background process hung; it is now detected automatically and recovered.",
            "Fixed the plugin becoming entirely unresponsive when submitting an interactive dialog (question / permission / plan approval) that had been left open for more than ~5 minutes.",
            "Fixed quota info getting stuck in a loading state forever after an occasional failed poll.",
            "Fixed lingering hover tooltips of inline file chips after sending / refilling / switching sessions.",
            "Fixed the tab freezing when \"new session overwrites the current tab\" was clicked while loading.",
            "Fixed the whole batch-command card shifting down after collapsing a command row.",
            "UI feedback improvements (#45): file-change bars and artifact preview cards now span the full message width, clicking empty message areas focuses the input box, the ask dialog fills the message width, the collapsed bar floats on top; the ask dialog supports ignoring a single question; browser-channel degradation no longer pops a banner (moved to a hint on the settings page)."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.1",
    "date": "2026-10-20",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**适配 ZCode CLI 0.17.0**（#44，@Winminn）：CLI 升级 0.17.0 后会话列表加载失败（服务端删除 `includeArchived` 参数致 -32602 报错），归档列表改走新链路；旧版本 CLI 行为不变。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**浏览器独立窗口**：内嵌浏览器弹窗可弹出为独立窗口（细边框、最小化 / 最大化），弹出后独立呈现，AI 的浏览器操作继续在其中执行。",
            "**MCP 工具图片恢复**：MCP 工具返回的图片恢复为消息卡片缩略图，点击可放大查看。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复排队消息两处丢失：点「立即发送」被服务端队列静默吞掉；app-server 僵死时排队消息无痕丢失（新增发送落位看门狗）。",
            "修复 IDE 切换深浅主题后插件界面与内嵌浏览器不实时跟随的问题。",
            "修复 JCEF 基础设施故障炸穿工具窗、导致插件面板整体不可用的问题。",
            "修复生成速率在渠道停顿恢复期闪没的问题。",
            "修复后台任务弹窗中运行中的条目沉底的问题（现固定置顶）。",
            "修复会话内出现两条同秒「工作中」读秒行的问题。",
            "修复产物预览卡 xlsx / m4v 等扩展名图标缺失、显示灰色兜底的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Compatibility",
          "items": [
            "**Adapted to ZCode CLI 0.17.0** (#44, @Winminn): after upgrading to 0.17.0 the session list failed to load (the server removed the `includeArchived` parameter, causing -32602 errors); the archive list now uses a new path. Older CLI versions are unaffected."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Browser detached window**: the embedded browser popup can be detached into a standalone window (thin border, minimize / maximize); AI browser actions keep running inside it.",
            "**MCP tool images restored**: images returned by MCP tools render again as clickable thumbnails in message cards, with zoom-in preview."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed two queued-message losses: \"Send now\" being silently swallowed by the server queue, and queued messages vanishing without a trace when the app-server hung (a send-settlement watchdog was added).",
            "Fixed the plugin UI and embedded browser not following IDE light/dark theme switches in real time.",
            "Fixed JCEF infrastructure failures crashing the tool window and taking the whole plugin panel down.",
            "Fixed the generation-speed indicator flickering away when a channel paused and resumed.",
            "Fixed running items sinking to the bottom in the background-task popup (they now stay on top).",
            "Fixed duplicate same-second \"working\" timer rows appearing in a conversation.",
            "Fixed preview cards for xlsx / m4v and other extensions missing their icons and falling back to a gray one."
          ]
        }
      ]
    }
  },
  {
    "version": "0.4.0",
    "date": "2026-10-15",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**电脑操作**：AI 可截屏、点击、键入直接操作本机桌面——打开应用、窗口管理、批量操作、区域放大截图等；输入框新增「电脑操作」开关，设置页可随时停用，关闭后已开启会话的工具调用也会被立即拒绝。",
            "**模型调用轨迹**：新增「轨迹」面板，可查看会话内每次模型请求 / 响应的完整明细（读取本地 CLI 落盘记录），支持搜索定位。",
            "**钩子管理**（#37，@Winminn）：设置页新增「钩子」tab，可查看、启停、删除工作区级与用户级钩子；会话遇到未信任钩子时顶部弹准入横幅，一键授予、当前会话即时生效。",
            "**模型停用开关**（#36，@Winminn）：模型管理支持单个模型启用 / 停用，停用后不再出现在模型切换列表。",
            "**悬浮提醒弹窗**（#33，@Winminn）：IDE 不在前台时，任务完成 / 等待输入 / 计划与权限审批弹全局置顶小卡片，点击回 IDE 并定位会话；显示时长与屏幕位置可配，与 IDE 内气泡通知独立开关。",
            "**标签页完成标记**（#31，@Winminn）：回合结束时未选中的标签页名字亮 ✔，点进即清；与生成中 ● 互斥。",
            "**生成速率显示**：AI 回复时状态行实时显示生成速率（token/s）。",
            "**@文件补全模糊匹配**（issue #38）：@ 补全不再要求连续前缀，路径分段也能命中（如输入 `srcuti` 可命中 `src/utils`）。",
            "**新会话免确认开关**（#34，@Winminn）：行为设置新增「直接覆盖当前标签页」，开启后工具栏新会话按钮跳过确认直接开新会话。",
            "**已开会话标记**（#43，@Winminn）：历史列表中已在某个标签打开的会话显示标签名，点击先确认再切换，避免多标签下标题相似误点。",
            "**其他**：额度横幅手动关闭后不再重复弹出；顶栏与额度弹窗视觉对齐官方客户端。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复新建会话后偶发无声跳回旧会话、输入草稿被带走的问题（#39，@Winminn）。",
            "修复上下文圆环两处口径问题：自定义模型上下文窗口被内置 200K 兜底覆盖（漏读个人模型规则）；新版 CLI 下构成明细与缓存命中率不显示（#42，@Winminn）。",
            "修复自定义 idea.system.path 时浏览器工具失效的问题（#35，@Winminn），设置 → 环境现可指定端口文件。",
            "修复消息内带行号的裸文件名（如 `App.kt:1606`）与目录路径不可点击的问题（#32，@Winminn）。",
            "修复粘贴文件路径 / 会话 / 技能引用转 chip 后光标落到 chip 前的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Computer use**: the AI can screenshot, click and type to operate local desktop apps directly — launching apps, window management, batch actions, cropped zoom-in screenshots and more. A new \"Computer use\" toggle sits in the input box; it can also be disabled in settings, and tool calls in already-enabled sessions are rejected immediately once off.",
            "**Model call trajectory**: a new \"Trajectory\" panel shows the full request / response detail of every model call in a session (read from local CLI logs), with search.",
            "**Hooks management** (#37, @Winminn): a new \"Hooks\" tab in settings lists, enables/disables and deletes workspace-level and user-level hooks; when a session meets an untrusted hook, a banner appears at the top for one-click trust grant, effective in the current session immediately.",
            "**Per-model disable toggle** (#36, @Winminn): model management supports enabling/disabling a single model; disabled models no longer show up in the model switcher.",
            "**Floating reminder popup** (#33, @Winminn): when the IDE is not in the foreground, task completion / input requests / plan & permission approvals pop up an always-on-top card; clicking it returns to the IDE and locates the session. Display duration and screen position are configurable, with an independent switch from the in-IDE bubble notification.",
            "**Tab completion marker** (#31, @Winminn): when a turn finishes, unselected tab names show a ✔ mark, cleared on click; mutually exclusive with the ● generating marker.",
            "**Generation speed**: the status line shows the live generation speed (tokens/s) while the AI is replying.",
            "**Fuzzy @file completion** (issue #38): the @ completion no longer requires a contiguous prefix — path segments match too (e.g. typing `srcuti` matches `src/utils`).",
            "**New-session confirmation toggle** (#34, @Winminn): a new \"Overwrite current tab directly\" option in behavior settings makes the toolbar new-session button skip confirmation.",
            "**Opened-session marker** (#43, @Winminn): sessions already open in a tab show the tab name in the history list; clicking asks for confirmation first to avoid accidental switches between similarly-titled tabs.",
            "**Others**: the quota banner stays dismissed after being closed manually; the topbar and quota popup visually align with the official client."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed occasionally jumping back to the previous session right after creating a new one, taking the input draft away (#39, @Winminn).",
            "Fixed two context-ring inaccuracies: custom model context windows being overridden by the built-in 200K fallback (personal model rules ignored); context breakdown and cache-hit rate missing on newer CLI versions (#42, @Winminn).",
            "Fixed browser tools failing when a custom idea.system.path is set (#35, @Winminn); the port file can now be specified in Settings → Environment.",
            "Fixed bare file names with line numbers (e.g. `App.kt:1606`) and directory paths not being clickable in messages (#32, @Winminn).",
            "Fixed the caret landing before the chip after pasting a file path / session / skill reference converted into a chip."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.9",
    "date": "2026-10-09",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**AI 提交信息**：版本控制提交框新增 AI 生成按钮，参照仓库近期提交风格生成本次改动的提交信息；设置页可自定义附加要求。",
            "**会话列表活性同步**：官方桌面端 / 手机端新建或更新的会话实时同步到列表，不再需要重启客户端才能看到。",
            "**逐轮文件更改与一键撤销**：每轮 AI 改动的文件以更改条汇总，可打开双栏 diff 查看，并支持一键撤销本轮全部改动；AI 产出的文档 / 网页等产物自动出预览卡，点击即打开。",
            "**额度展示升级**：上下文弹窗按套餐展示额度三列进度与重置时间；额度偏低时会话顶部显示横幅提醒。",
            "**输入增强**：输入框支持 `$` 唤起技能提及；会话列表新增未读蓝点（其他端有新消息时标记）；输入草稿按会话自动保存、重启后恢复。",
            "**消息内文件路径可点击**（#30，@Winminn）：AI 回复中提到的文件路径渲染为链接，点击在编辑器打开并跳到对应行；压缩包（zip 等）则在系统资源管理器中定位所在目录。",
            "**当前文件上下文 chip**（#28，@Winminn）：输入框顶栏可勾选携带当前编辑器文件（含选中代码）随消息发送，消息气泡只显示手打文字；发送后自动取消勾选，可设置为新建会话时自动启用。",
            "**会话置顶**：会话列表支持置顶常用会话，与官方桌面客户端互通。",
            "**后台工作汇总**：状态面板新增「后台工作」入口，集中查看后台任务与子代理任务。",
            "**浏览器缩放指示器**：Ctrl+滚轮缩放界面时显示百分比胶囊，Ctrl+0 恢复基准档。",
            "**其他**：模型 / 技能 / 命令等配置目录变化后自动刷新，无需重启；输入框顶栏、底栏密度与配色打磨。",
            "**支持 IDEA 2023.3**（issue #29）：兼容范围从 2024.1 下探到 2023.3 ~ 2026.3，老版本 IDEA 可直接安装官方包，无需再本地打包。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复图片预览在窄窗口下放大后模糊的问题。",
            "修复非中文界面下部分错误提示仍显示中文的问题。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**AI commit message**: a new button in the VCS commit box generates a commit message for your changes, following your repository's recent commit style; extra requirements can be customized in settings.",
            "**Live session list**: sessions created or updated by the official desktop / mobile apps now sync to the list in real time, no client restart needed.",
            "**Per-turn file changes & one-click undo**: files changed in each turn are summarized as a change bar with a side-by-side diff viewer, and the whole turn can be undone with one click; documents / web pages produced by the AI automatically get preview cards that open on click.",
            "**Quota display**: the context popup shows plan quota as three progress bars with reset time; a banner appears in-session when quota runs low.",
            "**Input enhancements**: `$` in the input box opens the skill mention picker; the session list shows unread dots (when new messages arrive from other ends); input drafts are saved per session and restored after restart.",
            "**Clickable file paths in messages** (#30, @Winminn): file paths mentioned in AI replies render as links that open in the editor at the referenced line; archives (zip etc.) reveal their containing folder in the system file manager.",
            "**Current-file context chip** (#28, @Winminn): a toggle in the input box topbar attaches the current editor file (including the selection) to your message; message bubbles show only what you typed. The toggle auto-clears after sending and can auto-enable for new sessions.",
            "**Session pinning**: pin frequently used sessions to the top; interops with the official desktop client.",
            "**Background work summary**: the status panel gains a \"Background work\" entry listing background tasks and subagent tasks in one place.",
            "**Browser zoom indicator**: a percentage pill shows while zooming the UI with Ctrl+wheel; Ctrl+0 restores the baseline zoom.",
            "**Others**: model / skill / command config directories now refresh automatically, no restart needed; the input box topbar and bottom bar got density and color polish.",
            "**IDEA 2023.3 support** (issue #29): the compatibility range now extends down to 2023.3 ~ 2026.3 (from 2024.1), so older IDEs can install the official package directly — no more local builds needed."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed image preview becoming blurry when zoomed in a narrow window.",
            "Fixed some error messages still showing in Chinese on non-Chinese UI languages."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.8",
    "date": "2026-09-30",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**手机远程会话**：Z.ai 手机 App 可远程查看与操控桌面 IDE 内的会话，任务列表、模型选择、设备命名全链路打通，支持 HTTP 代理环境接入。",
            "**账号渠道直连**：模型列表新增 Z.ai 账号订阅渠道（内置置顶区），OAuth 登录即可使用、无需手动配置 API Key，额度页同步展示账号套餐用量；模型管理新增常见供应商预设，选预设后只需填 Key。",
            "**Node 进程管理**：设置页新增「进程」页签，常驻 / 子进程 / 疑似孤立三类分栏展示，支持精准查杀。",
            "**会话与标签体验**：新建会话增加确认弹窗（覆盖当前标签 / 新标签页打开 / 取消）；标签页支持重命名；会话列表对等待审批或输入的会话显示红点角标。",
            "**消息操作增强**：AI 回复支持一键重发（不可重发时说明原因）；排队消息支持上移 / 下移排序；粘贴长文本自动折叠为内联 chip。",
            "**其他**：双击上下文圆环一键压缩上下文；模型连通性测试细化到单个模型。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "修复发送消息后会话思考级别被重置的问题（issue #25）。",
            "修复润色功能无响应、长时间等待的问题：改为独立请求通道并支持取消，响应更稳更快。",
            "修复重开会话后卡片状态显示异常（误报运行中、流式残留）的一族问题。",
            "修复重启 IDE 后子代理卡片一直显示「运行中」的问题。",
            "修复切换模型后顶部残留「已切换模型」提示横幅的问题。",
            "修复后台任务通知卡不实时渲染（回合结束才出现）、插入位置错乱的问题。",
            "修复 AI 完成通知误报（子代理仍在收尾就弹通知）与通知缺失会话名的问题（issue #24），并新增 AI 等待审批 / 输入时的系统提醒。",
            "修复文件改动统计与 diff 视图口径不一致的问题（issue #23）。"
          ]
        },
        {
          "title": "移除",
          "items": [
            "设置页不再展示凭证状态：加密凭证无法准确判定状态，纯展示容易误导。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Mobile remote sessions**: view and control desktop IDE sessions from the Z.ai mobile app — task list, model selection and device naming work end to end; HTTP proxy environments are supported.",
            "**Account-based provider channel**: the model list gains a Z.ai subscription account channel (built-in, pinned at top) — OAuth sign-in is enough, no manual API key needed; the quota page now shows account plan usage. Model management also adds common provider presets where you only fill in the key.",
            "**Node process manager**: a new \"Processes\" tab in settings shows resident, child and suspected-orphan processes in three groups, with precise kill support.",
            "**Session & tab UX**: a confirmation dialog when creating a session (replace current tab / open in a new tab / cancel); tabs can be renamed; sessions waiting for approval or input show a red badge in the list.",
            "**Message actions**: one-click resend of AI replies (with a clear reason when resending is not allowed); queued messages can be reordered up/down; long pasted text folds into an inline chip.",
            "**Others**: double-click the context ring to compact the context; model connectivity tests now run per model."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed the session thought level being reset after sending a message (issue #25).",
            "Fixed the enhance (polish) action hanging or waiting forever: it now uses a dedicated request channel with cancellation support, more stable and faster.",
            "Fixed a family of issues where reopening a session showed wrong card states (false \"running\", leftover streaming indicators).",
            "Fixed subagent cards stuck at \"running\" after restarting the IDE.",
            "Fixed the \"model switched\" banner lingering at the top after a model change.",
            "Fixed background-task notification cards not rendering in real time (only appearing after the turn ends) and being inserted at the wrong position.",
            "Fixed false \"task completed\" notifications (fired while subagents were still finishing) and notifications missing the session name (issue #24); added a system reminder when the AI waits for approval or input.",
            "Fixed inconsistent file-change statistics between the summary and the diff view (issue #23)."
          ]
        },
        {
          "title": "Removed",
          "items": [
            "The settings page no longer shows credential status: encrypted credentials could not be judged reliably and the display-only info was misleading."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.7",
    "date": "2026-09-19",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**适配 ZCode 3.14.0 客户端**：修复新版 CLI 推送数组格式通知导致接收线程崩溃、会话全线超时的问题。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**计划与权限审批面板重做**（issue #17）：审批弹窗改为停靠输入框底部，与询问弹窗同形态；计划审批不再超时自动拒绝，会一直等待处理，并展示计划摘要。",
            "**子代理通知卡改弹窗阅读**：通知卡只保留摘要行，点击整行在阅读弹窗中查看成果全文，长文不再原地展开刷屏。",
            "**SendMessage 消息卡友好渲染**：子代理间通信消息以独立卡片展示。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "会话标题生成后不实时更新、或稍后被顶回初始标题的问题：修复订阅建立首帧标题事件被多标签隔离门禁拦截的竞态，并增加列表快照防回退守卫与回合结束后的延迟重拉兜底。",
            "Linux 下客户端更新后「ZCode CLI 未找到」（issue #19）：探测路径覆盖新版客户端运行时布局；模型列表/刷新尊重手动配置的 CLI 路径；CLI 缺少内置渠道配置文件时启动前自动补齐；无法自动补齐时报错直接给出原因与修复方法，不再需要翻日志找第一现场。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Compatibility",
          "items": [
            "**ZCode 3.14.0 client compatibility**: fixed array-format notification frames from the new CLI crashing the reader thread and taking down all sessions."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Redesigned plan & permission approval panels** (issue #17): approval dialogs now dock above the input box, matching the ask-dialog style; plan approval no longer auto-declines on timeout — it waits indefinitely and shows a plan summary.",
            "**Subagent notification cards open in a preview dialog**: cards keep only the summary row; click to read the full result in a markdown preview dialog instead of expanding in place.",
            "**Friendly rendering for SendMessage cards**: inter-agent messages now render as dedicated cards."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "Fixed session titles not updating in real time after generation, or being reverted to the initial title shortly after: fixed a race where the first title frame was blocked by the multi-tab isolation gate, and added a list-snapshot anti-rollback guard plus delayed refreshes after each turn as a fallback.",
            "Fixed \"ZCode CLI not found\" after client updates on Linux (issue #19): detection now covers the new client runtime layout; the model list/refresh respects the manually configured CLI path; a missing built-in provider config is auto-seeded before launch, and when no source is available the error explains the cause and the fix instead of pointing at logs."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.6",
    "date": "2026-09-18",
    "zh": {
      "sections": [
        {
          "title": "适配",
          "items": [
            "**适配新版 ZCode 客户端**：兼容新版 CLI（v2 协议代），新旧客户端自动判代，会话、编辑、模型切换全功能平滑过渡。",
            "**模型渠道全面改为自定义渠道**：升级后插件自动把原有内置渠道迁移为自定义渠道（模型能力随迁，无需手动配置）；设置页「模型管理」支持渠道的新增、编辑、删除。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**定时任务**：AI 可直接创建与管理定时任务，任务执行卡片友好展示。",
            "**上下文增强**（issue #13/#14）：回复支持复制 Markdown；控制台日志一键送入输入框；@ 引入文件支持文件夹、补全内联化。",
            "**记忆搜索**：设置页记忆支持全文搜索，打开时与编辑器查找联动。",
            "**图片预览**：大图支持滚轮缩放与拖拽平移；额度卡改为单行紧凑布局。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "底部文件统计归零与右键菜单缺失（issue #15）。",
            "设置页自动记忆读取不到，并新增记忆目录排查入口。",
            "自动记忆条目摘要失效、冗余路径行，改为跟随 MEMORY 索引标题与顺序。",
            "子会话首批内容偶发丢失（快照/首条内容被静默丢弃）。",
            "「发送选中代码」无选区时右键菜单仍显示、点击无反馈。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Compatibility",
          "items": [
            "**New ZCode client support**: compatible with the new CLI generation (v2 protocol), auto-detecting old/new clients so sessions, message editing and model switching all keep working across versions.",
            "**Model channels moved to custom providers**: after upgrading, the plugin automatically migrates existing built-in channels to custom ones (model capabilities carried over, no manual setup); channels can now be added, edited and deleted in Settings → Model Management."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Scheduled tasks**: the AI can create and manage scheduled tasks directly, with friendly task cards.",
            "**Context enhancements** (issue #13/#14): copy replies as Markdown; send console logs to the input box with one click; @ file references support folders with inline completion.",
            "**Memory search**: full-text search over memories in settings, linked with the editor's find when opened.",
            "**Image preview**: zoom with the mouse wheel and drag to pan; quota card compacted to a single row."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "File stats showing zero and missing editor context menu (issue #15).",
            "Auto-memory entries not loading in settings, plus a new memory-directory troubleshooting entry.",
            "Auto-memory entry summaries broken and redundant path lines; now follows the MEMORY index titles and order.",
            "First batch of a sub-session occasionally lost (snapshot / first content silently dropped).",
            "\"Send selected code\" showed the context menu item with no selection and did nothing on click."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.5",
    "date": "2026-09-15",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**会话引用**：输入框输入 `#` 可引用历史会话（同时支持斜杠命令与技能补全），引用以 chip 形式嵌入消息发送，AI 可直接读取被引用会话的内容继续工作。",
            "**编辑消息全面升级**：AI 回复生成中也能编辑已发送的消息（自动停止当前回合后重新生成）；带图消息支持编辑重发、图片自动回填；编辑交互与弹窗统一。",
            "**多图消息预览**：用户消息带多张图片时，点开大图可左右切换查看。",
            "**网络代理支持**（issue #12）：设置 → 基础设置 → 环境 新增「网络代理」——代理地址、不走代理的地址（可选）、CA 证书路径（可选）三项，保存后一键重启生效。插件与 ZCode 客户端共用同一份代理配置，模型请求与额度查询全部走代理。",
            "**模型切换卡显示供应商**：切换模型的提示卡显示供应商名，多渠道时一眼可辨。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**模型选择按会话隔离**（issue #9）：每个会话独立记忆自己的模型，切换模型不再影响其他会话；排队消息按切换后的模型发送；修复冷启动切模型误报 -32603、切换中乐观转圈丢卡等问题。",
            "**升级后启动报错循环**（issue #11）：修复 0.3.4 在部分环境启动即报错并循环重试的问题——环境未就绪时给人话指引而非崩溃循环，冷启动增加就绪探测。",
            "**思考块与工具组卡内部滚动**：AI 回复生成中，向上滚动查看思考块/工具卡的历史内容不再被自动置底拉回。",
            "**取消引导假成功致消息重复发送**：AI 回复生成中点「取消引导」，消息看似已撤回、实际仍会注入当前回合（删除排队消息同理）；现在撤销以服务端确认为准，注入完成后取消会明确提示，不再出现同一句话发两条。",
            "**其他**：消息气泡内文件 chip 尾部多出一个路径字符；大会话冷启动恢复更顺（打开历史会话不再长时间无响应）；模型请求 UA 版本号对齐官方客户端。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Session references**: type `#` in the input box to reference a previous session (slash commands and skills are also completed), sent as chips embedded in the message so the AI can directly read the referenced session's content.",
            "**Message editing overhaul**: edit a sent message even while the AI is still replying (the current turn is stopped and regenerated automatically); messages with images can be edited and re-sent with the images kept; unified editing entry and dialog.",
            "**Multi-image preview**: when a user message carries multiple images, open one and swipe left/right to browse.",
            "**Network proxy support** (issue #12): a new \"Network Proxy\" section under Settings → Basic → Environment — proxy URL, no-proxy list (optional) and CA certificate path (optional), with one-click restart to apply. The plugin shares the same proxy config with the ZCode desktop client; both model requests and quota queries go through the proxy.",
            "**Provider name on model-switch card**: the model switch card now shows the provider name, easy to tell channels apart."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Model selection isolated per session** (issue #9): each session remembers its own model, switching no longer affects other sessions; queued messages are sent with the switched model; fixed false \"-32603\" on model switch during cold start and cards lost while switching.",
            "**Startup error loop after upgrade** (issue #11): fixed 0.3.4 failing right at startup and retrying in a loop on some setups — a human-readable hint is shown instead of a crash loop, with a readiness probe on cold start.",
            "**Inner scrolling of reasoning blocks and tool group cards**: scrolling up inside them while streaming is no longer dragged back to the bottom.",
            "**False-success on steer cancel caused duplicated messages**: cancelling a steer message while the AI is replying looked successful while the message still got injected into the turn (same for deleting a queued message); the cancel result now follows the server's confirmation, a clear notice is shown when injection has already happened, and the same text is no longer sent twice.",
            "**Miscellaneous**: file chips in message bubbles no longer keep a trailing path character; cold start of large sessions recovers more smoothly (opening history no longer hangs); model request UA version aligned with the official client."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.4",
    "date": "2026-09-09",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**历史会话归档与自动归档**：历史视图新增「已归档」页签——不常用的会话可手动归档收起、随时还原，已归档会话也可删除；开启自动归档后，超过保留天数的已完成会话自动移入归档（开关与保留天数和 ZCode 客户端共享），每次自动归档有记录可查。",
            "**排队消息支持图片**：AI 生成中发送的带图消息正常排队（卡片显示图片徽标），编辑回填不再丢图。",
            "**询问用户弹窗升级**：弹窗停靠面板底部、可折叠最小化，不再遮挡对话；默认一直等待回答（不再 5 分钟超时强制继续），也可在设置中开启「提问自动继续」恢复超时自动继续；回合结束后提问工具卡可回看——点开即见当时的问题与你的回答（多问题翻页展示）。",
            "**任务执行中也可分叉**：会话分叉不再要求等待回合结束，AI 执行任务时可随时从历史回复分叉出新会话。",
            "**状态栏可折叠**：输入框底部状态栏（模型/上下文/额度）可从工具条收起，折叠状态重启后保持。",
            "**内置渠道自定义 API Key**（issue #8）：团队套餐用户可在设置「模型管理」为内置渠道手动指定 API Key（插件自有配置 ~/.zcgui/config.json，渠道地址与模型清单仍自动跟随客户端）；模型卡片显示当前实际计费的 Key（脱敏展示、可点眼睛查看全部）及来源（自定义 / ZCode 配置 / OAuth），套餐用量页的查询凭证同步显示；客户端选中团队套餐但未配置 Key 时，输入框与卡片给出计费提醒，一键直达配置；清空自定义 Key 即恢复客户端原有计费方式。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**团队套餐误显示为个人套餐**（issue #8）：团队套餐用户在模型选择器与设置页的套餐徽章此前错误兜底显示「个人套餐」，现已正确识别为「团队套餐」。",
            "**模型设置栏信息显示不全**：渠道卡片信息过长被截断，现改为头部两行制并允许徽章换行。",
            "**IDE 2026.1 兼容性**：消除插件验证器自 2026.1 起报告的 ReadAction 弃用警告。",
            "**远程开发兼容**（issue #6）：Gateway/WSL 远程开发下不再误报「浏览器调试通道不可用」，浏览器控制卡明示远程环境下浏览器工具不可用。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**History archive & auto-archive**: The history view gains an \"Archived\" tab — archive sessions you rarely use and restore them anytime, or delete archived ones for good. With auto-archive enabled, completed sessions older than the retention window move to the archive automatically (the switch and days are shared with the ZCode client), and every sweep is logged.",
            "**Images in queued messages**: Messages with images sent while the AI is generating now queue properly (the card shows an image badge), and editing no longer loses the attachments.",
            "**Ask-user dialog overhaul**: The dialog docks at the bottom of the panel and can be minimized so it no longer covers the conversation. It now waits for your answer indefinitely by default (no more 5-minute forced timeout); opt into \"auto-continue\" in settings to restore the timeout. After the turn ends, the question tool card becomes a reviewable record — click it to see the questions and your answers, paginated.",
            "**Fork while a task is running**: Session forking no longer requires the turn to finish — fork from any earlier reply even while the AI is working.",
            "**Collapsible status bar**: The status bar below the input box (model / context / quota) can be collapsed from the toolbar; the state survives restarts.",
            "**Custom API Key for built-in providers** (issue #8): Team-plan users can now assign a custom API Key to a built-in provider in Settings → Model Management (stored in the plugin's own ~/.zcgui/config.json; the endpoint and model list still follow the client config). The provider card shows the key actually used for billing — masked by default, reveal via the eye icon — along with its source (custom / ZCode config / OAuth), and the usage page shows the same for its query credential. When a team plan is selected but no team key is configured, the input box and the card warn that requests are billed to the personal key, with a one-click shortcut to configure it. Clearing the custom key restores the client's original billing."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Team plans shown as personal plan** (issue #8): For team-plan users the plan badge in the model selector and settings wrongly fell back to \"Personal plan\"; it is now recognized as \"Team plan\".",
            "**Model settings cards truncated**: Channel cards clipped long info; the header is now two-line and badges can wrap.",
            "**IDE 2026.1 compatibility**: Resolved ReadAction deprecation warnings reported by the plugin verifier since 2026.1.",
            "**Remote development compatibility** (issue #6): No more false \"browser debug channel unavailable\" banner under Gateway/WSL remote development; the browser control card now makes clear that browser tools are unavailable in remote sessions."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.3",
    "date": "2026-09-07",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**会话分叉**：在任意 AI 回复上选择分叉，即可从该轮派生一个平行会话——新会话携带从开头到该轮（含）的完整上下文，之后的内容不带入，可独立继续对话；历史列表以分支徽标标识，重启后仍在。",
            "**引导式插队（steer）**：AI 生成中可把排队消息「引导」进当前回合——不打断生成，AI 在回合中途收到指令并调整方向；被引导的消息带 ⚡ 徽标，会话重开后保留。",
            "**AI 重新生成会话标题**：顶部标题旁新增刷新入口，确认后 AI 根据最近对话内容重新起标题（聊偏了可随时纠正）；标题服务端落库，重启后保持。",
            "**任务列表友好渲染**：任务清单多次更新时，工具卡增量标注变化——进度徽标、新增项与状态迁移标签、已移除区，多轮任务推进一目了然。",
            "**锚点导航压缩标识**：压缩过的会话在锚点轨道以橙色徽章标出压缩点（悬停预览、点击跳转），锚点历史弹窗按消息顺序混排压缩条目；滚动贴底时最后一个锚点点亮，点击跳转后高亮不被滚动抢走。",
            "**定时任务支持 /goal**：定时任务内容为 /goal 命令时到点正常触发目标模式（此前命令会被当普通消息发出而无效）。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**@ 文件补全搜不到深层文件**：文件补全此前会漏掉嵌套较深（如五层以上）或非常见扩展名的文件，现改为遍历全项目（上限 200 条）。",
            "**启动后切模型误报「槽位已满」**：IDE 启动后会话尚未激活时切换模型，可能误报「驻留槽位已满，请重启 IDE」；现已自动恢复会话并重试，仍失败时提示重开会话再切，不再误导。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Session forking**: Pick \"Fork\" on any AI reply to derive a parallel session from that turn — the new session carries the full context from the beginning up to and including that turn, drops everything after it, and can continue on its own. Forked sessions show a branch badge in the history list and survive restarts.",
            "**Steer (guide a queued message in)**: While the AI is generating, a queued message can be \"steered\" into the current turn — generation is not interrupted; the AI receives the instruction mid-turn and adjusts course. Steered messages carry a ⚡ badge that survives reopening the session.",
            "**AI-regenerated session titles**: A refresh entry next to the title regenerates it from recent conversation after confirmation — handy when the topic has drifted. Titles are stored server-side and persist across restarts.",
            "**Friendly task-list rendering**: When the task list is updated multiple times, the tool card annotates each change — a progress badge, added items and status-change tags, and a removed section — so multi-round progress is clear at a glance.",
            "**Compaction markers in anchor navigation**: Compacted sessions show an orange badge at each compaction point on the anchor track (hover to preview, click to jump), and the anchor history popover lists compaction entries in message order. Scrolling to the bottom now lights up the last anchor, and the highlight is not stolen by scrolling right after a jump.",
            "**Scheduled tasks support /goal**: A scheduled task whose prompt is a /goal command now triggers goal mode on time (previously the command was sent as a plain message and did nothing)."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**@ file completion missed deeply nested files**: File completion used to miss deeply nested (5+ levels) or uncommon-extension files; it now walks the whole project (capped at 200 entries).",
            "**False \"slots full\" when switching models right after startup**: Switching models before the session is fully activated at IDE startup could falsely report \"resident slots full, please restart the IDE\". The plugin now resumes the session and retries automatically; if it still fails, the message guides you to reopen the session instead of misleading you."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.2",
    "date": "2026-09-04",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**目标模式（/goal）**：输入 `/goal` 设定长目标，AI 自动分轮推进、逐轮校验进度，无需逐步催促；目标卡实时展示当前轮次、校验结论与累计耗时，支持中途停止。多轮流式断连、校验卡滞后等伴随问题已一并修复。",
            "**会话编辑历史**：最后一轮用户消息支持编辑重发——在消息操作中选择编辑，修改后自动回退到该轮并重新生成；用户消息同时新增复制按钮。",
            "**内置命令专属图标**：斜杠命令下拉中的 init、compact 等内置命令显示专属图标，与自定义命令直观区分。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**加载历史会话失败（Session is not active）**：新版 CLI 会话驻留池上限 16 个，且已打开的会话持续占用不自动释放，占满后打开更多会话必然失败。插件现会在接近上限时提前提醒；失败时错误条给出「重启 IDE 释放槽位」的明确指引，并不再触发 IDE 红色错误弹窗。",
            "**子代理弹窗运行中刷新致实时流中断**：子代理执行过程中点击刷新会导致实时流停更，已修复。",
            "**子代理弹窗切换与标记细节**：执行记录与最终报告改为互斥切换、阅读类预览叠加显示（Esc 逐层关闭）；模型切换的时间线标记在部分场景缺失或错位的问题一并修正。",
            "**模型切换分隔卡**：切换模型后分隔卡被后续消息重拉顶掉、连续多次切换未折叠、置顶注册卡残留、超长模型名顶宽、切换过程无反馈等问题修复。"
          ]
        },
        {
          "title": "变更",
          "items": [
            "**插件显示名更新**：更名 ZC GUI (AI Chat for ZCode)，随本版在 IDE 插件列表与 Marketplace 生效。",
            "**输入框下拉按钮视觉统一**：底部模型 / 思考级别 / 子智能体三个下拉按钮的图标与文字视觉档位统一。",
            "**锚点轨道历史入口改版**：历史入口节点改为立体图层图标，更醒目易识别。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Goal mode (/goal)**: Set a long-term goal with `/goal` and the AI works through it round by round with automatic verification — no need to prompt each step. A goal card shows the current round, verification results and elapsed time in real time, and can be stopped midway. Related multi-round streaming and lagging verification-card issues are fixed in the same release.",
            "**Edit conversation history**: The last user message can now be edited and resent — pick \"Edit\" from the message menu, adjust the text, and the conversation rewinds to that turn and regenerates. A copy button is also added to user messages.",
            "**Dedicated icons for built-in commands**: Built-in slash commands such as init and compact now show their own icons in the command dropdown, clearly distinct from custom commands."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**History session loading failure (Session is not active)**: The new CLI keeps at most 16 resident sessions, and opened sessions hold their slots indefinitely — once full, opening more sessions always fails. The plugin now warns as the limit approaches; on failure the error bar shows clear \"restart the IDE to free slots\" guidance, and the IDE red error dialog is no longer triggered.",
            "**Subagent dialog refresh killed the live stream**: Clicking refresh while a subagent was running interrupted its live updates; fixed.",
            "**Subagent dialog switching and marker details**: Execution log and final report now switch exclusively, reading previews overlay on top (Esc closes layer by layer); model-change timeline markers missing or misplaced in some scenarios are also fixed.",
            "**Model switch separator card**: Fixed the separator card being wiped by later full reloads, consecutive switches not folding, residual top registration card, oversized model names stretching the card, and missing feedback during deferred switches."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "**Plugin display name updated**: Renamed to ZC GUI (AI Chat for ZCode), effective in the IDE plugin list and Marketplace with this release.",
            "**Unified look for input dropdown buttons**: The three dropdown buttons at the bottom (model / thought level / subagent) now share consistent icon and text styling.",
            "**Anchor track history entry revamped**: The history entry node now uses a layered 3D icon, more noticeable and easier to click."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.1",
    "date": "2026-09-02",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**子代理详情页全面改版**：执行记录弹窗 UI 对齐主界面——思考过程、图片、工具组卡同款渲染，头部新增执行时刻与所用模型，工具卡实时显示真实耗时，整体排版更紧凑；数据源切换到与官方客户端一致的 v4 实时订阅通道，执行状态判定准确、实时流全程稳定（订阅失败自动降级快照轮询）。",
            "**网页搜索 / 获取工具卡友好渲染**：WebSearch 与 WebFetch 工具卡不再显示裸 JSON——输入内容友好展示，搜索结果带可点击的来源链接列表，网页全文收进弹窗查看；消息正文中的网页链接改为系统浏览器打开，不再在插件内跳转。",
            "**Mermaid 图表复制与放大增强**：图表上方新增工具栏，可一键复制代码或复制为高清 PNG 图片（自动适配深浅主题底色）；放大弹窗支持拖动平移，滚轮缩放步进加大更跟手。",
            "**用量曲线悬停浮层与图例**：设置 → 用量的每日 Token 曲线新增悬停浮层（各模型数值降序对比）与颜色图例，同图对比模型数从 3 个扩展到 6 个。",
            "**长内容弹窗滚动跳转按钮**：子代理报告、文本预览、消息全文等长弹窗统一新增 ↑ 置顶 / ↓ 置底按钮，停止滚动 1.5 秒后自动淡出。",
            "**设置页 GitHub 入口**：其他设置新增「开源与支持」区块，一键直达仓库页点 Star 或复制地址。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**流式渲染 Mermaid 图表白屏**：流式输出中图表形态切换可能触发页面整体白屏（React 崩溃），已修复。",
            "**弹窗叠开连带关闭**：在子代理详情上打开最终报告 / 阅读弹窗不再连带关闭详情弹窗；Esc 现在只关闭最上层。",
            "**锚点导航出现点击无效的圆点**：压缩摘要消息不再生成锚点圆点。",
            "**IDE 日志噪音收敛**：摘除诊断期遗留的高频埋点日志（此前 10 分钟可写入 3000+ 行 idea.log）。"
          ]
        },
        {
          "title": "变更",
          "items": [
            "**Token 数紧凑显示**：消息统计与子代理通知卡的 token 数改为紧凑可读格式（如 461.6k / 4.3k），精确数值悬停可见。",
            "**设置页视觉统一**：各设置视图字号统一为四档体系，输入栏下拉整体紧凑化，整体视觉更协调。",
            "**阅读类弹窗改版**：粘贴文本预览与消息全文弹窗改为头部行形态（图标 + 标题统计 + 关闭），内容区底色下沉区分层次；压缩摘要全文弹窗补上滚动跳转按钮；版本更新弹窗一屏化、页码恒显。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Subagent detail page overhaul**: The execution log dialog now matches the main chat UI — thinking blocks, images and grouped tool cards rendered the same way, with execution time and model shown in the header, live tool durations, and a tighter layout. Its data source moved to the v4 live subscription channel used by the official client, keeping status accurate and the live stream stable throughout (with automatic fallback to snapshot polling).",
            "**Friendly rendering for web search / fetch tool cards**: WebSearch and WebFetch cards no longer show raw JSON — inputs are displayed readably, search results come with a clickable source list, and full page content opens in a dialog. Web links in message bodies now open in the system browser instead of navigating inside the plugin.",
            "**Mermaid diagram copy & zoom enhancements**: A toolbar above diagrams copies the code or a high-resolution PNG (theme background applied automatically). The zoom dialog supports drag panning, and the wheel zoom step is larger.",
            "**Usage chart hover overlay & legend**: The daily token chart in Settings → Usage gains a hover overlay (per-model values, sorted) and a color legend; the number of comparable models per chart grows from 3 to 6.",
            "**Scroll-to-top/bottom buttons in long dialogs**: Long dialogs (subagent report, text preview, full message text, etc.) now share ↑ top / ↓ bottom jump buttons that fade out 1.5 seconds after scrolling stops.",
            "**GitHub entry in settings**: A new \"Open source & support\" section under Other settings links straight to the repository page for starring or copying the URL."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**White screen when streaming Mermaid diagrams**: A diagram shape change during streaming could crash the page and blank the whole UI; fixed.",
            "**Stacked dialogs closing together**: Opening the final report or a reading dialog above the subagent detail no longer closes the detail dialog; Esc now closes only the topmost layer.",
            "**Dead anchor dots**: Compaction summary messages no longer create anchor dots that did nothing when clicked.",
            "**IDE log noise reduction**: High-frequency diagnostic logging left over from debugging has been removed (it could write 3000+ lines into idea.log in 10 minutes)."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "**Compact token counts**: Token counts in message stats and subagent notification cards now use a compact format (e.g. 461.6k / 4.3k); exact values are visible on hover.",
            "**Unified settings visuals**: Font sizes across the settings views are unified into a four-tier system, and the input bar dropdowns are more compact.",
            "**Reading dialog redesign**: The pasted-text preview and full-message dialogs now use a header-row form (icon + title stats + close) with a sunken content area; the compaction summary dialog gains scroll jump buttons; the version dialog fits on one screen and keeps its page number visible."
          ]
        }
      ]
    }
  },
  {
    "version": "0.3.0",
    "date": "2026-08-31",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**会话内定时发送**：输入框新增定时入口，设定时间与提示词后到点自动执行——支持时间预设、指定执行模型、勾选「在新会话中执行」；任务卡片支持立即执行 / 改时间 / 取消，「全部定时任务」列表可跨会话管理与跳转；到点自动打开对应会话标签，任务跨插件重启保留，已发消息带「定时执行」标记。",
            "**完成轮执行过程自动折叠**：已完成的回合默认只显示最终结论，结论上方折叠栏展示思考次数 / 工具数 / 轮次耗时，点击展开完整过程；行为设置新增开关（默认开启）；会话内搜索时自动展开保证定位。",
            "**内嵌浏览器调试采集**：AI 可读取内嵌浏览器的 console 输出、接口请求与未捕获异常，排查页面问题不再靠截图转述。",
            "**历史会话打开编排**：点击历史会话时，已在其他标签页打开的直接跳转过去；当前标签已有会话时可选择「覆盖当前」或「新标签打开」。",
            "**环境检测显示 CLI 版本号**：环境检测的 ZCode CLI 徽标直接显示检测到的版本号。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**体验套餐渠道切模型后回合必失败**：zcode-plan 网关强制滑块验证（官方客户端专属能力），插件切到该渠道后每次对话都报 \"Model request failed\"；现在全链路过滤该渠道并自动兜底到可用渠道。",
            "**历史列表混入子代理会话**：app-server 会把驻留内存的子代理会话混进历史列表（重启才消失）；现在双层过滤，不再出现。",
            "**点停止后后台任务仍在跑**：停止此前只结束前台回合，后台化的子代理任务照常运行并继续触发回调；现在停止会连带取消运行中的后台任务。",
            "**历史列表时间倒序被破坏**：部分会话因路径双形态并集拼接垫底导致时间顺序错乱；现在统一按更新时间倒序。",
            "**切模型后立即发消息的时序防护**：切模型落定瞬间发送可能撞上服务端回合清算窗口导致首回合无输出；现在发送会等待切换落定，切换后 60 秒零输出时顶栏给出挂死提示。",
            "**稳定性批修复**：删除会话 / 任务归档操作偶发卡死、打开新标签卡 UI 数秒、流式回放跨会话串扰、崩溃日志泄露敏感信息等一批代码审查问题。"
          ]
        },
        {
          "title": "变更",
          "items": [
            "**底部栏子代理点击默认开最终报告**：已完成的子代理点击默认打开最终报告弹窗（无报告时回退执行记录）。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Scheduled messages in a session**: A new timer entry in the input box lets you schedule a prompt to run automatically at a set time — with time presets, a per-task execution model, and an \"execute in a new session\" option. Task cards support run now / reschedule / cancel, and an \"All scheduled tasks\" list manages and jumps across sessions. The corresponding session tab opens automatically when a task fires; tasks survive plugin restarts, and sent messages carry a \"Scheduled\" badge.",
            "**Auto-collapse of finished turns**: A finished turn now shows only the final conclusion by default, with a collapse bar above it showing thought count / tool count / turn duration — click to expand the full execution process. A toggle is added to behavior settings (on by default), and in-session search auto-expands collapsed turns so matches stay reachable.",
            "**Embedded browser debug capture**: The AI can now read console output, network requests and uncaught errors from the embedded browser — no more debugging page issues through screenshots.",
            "**History open orchestration**: Clicking a history session jumps to its tab if it is already open elsewhere; when the current tab already hosts a session, you can choose between \"overwrite current\" and \"open in new tab\".",
            "**CLI version in environment check**: The ZCode CLI badge in environment check now shows the detected version number."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Turns always failing after switching to the trial-plan channel**: The zcode-plan gateway enforces a slider captcha (exclusive to the official client), so every conversation failed with \"Model request failed\" after switching to it. The channel is now filtered out across the stack with automatic fallback to a usable one.",
            "**Subagent sessions leaking into history**: app-server kept in-memory subagent sessions in the history list (until restart). They are now filtered on both ends and no longer appear.",
            "**Background tasks kept running after Stop**: Stop only ended the foreground turn, leaving background subagent tasks running and firing callbacks. Stop now also cancels running background tasks.",
            "**History list ordering broken**: Some sessions sank to the bottom due to dual path-form merging, scrambling the time order. The list is now consistently sorted by update time, newest first.",
            "**Send timing protection after a model switch**: Sending right as a model switch landed could hit the server's turn-settlement window and produce a turn with no output. Sending now waits for the switch to settle, and a banner hint appears if a turn produces no output for 60 seconds right after a switch.",
            "**Batch stability fixes**: A batch of code-review issues — occasional hangs when deleting sessions or archiving tasks, multi-second UI freezes when opening new tabs, streaming replay leaking across sessions, and sensitive data leaking into crash logs."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "**Bottom-bar subagent click opens the final report**: Clicking a completed subagent now opens its final report by default (falling back to the execution log when no report exists)."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.7",
    "date": "2026-08-28",
    "zh": {
      "sections": [
        {
          "title": "修复",
          "items": [
            "**新版 ZCode CLI 下停止按钮失效**：CLI 0.16.5+ 的兼容性问题导致点停止后回合继续跑，只能等它自然结束；现在停止改走官方 V4 协议通道，毫秒级生效、会话立即可复用，旧版 CLI 自动回退原有停止方式。",
            "**回合进行中切换模型会打断回合**：此前回合中切模型会直接杀掉当前回合（或报错不生效）；现在延迟到回合结束后自动补发生效，等待期间重新选回当前模型可取消切换。",
            "**停止会误取消待切换的模型**：模型切换等待期间点停止，切换会被连带取消而一直用旧模型；现在停止只结束当前回合，待切换的模型照常落地。",
            "**启动时弹出「读取设置失败 [-32004]」**：ZCode CLI 升级或重启后打开插件，冷会话读取设置可能报错弹横幅；现在自动恢复会话后重读，横幅不再出现。"
          ]
        },
        {
          "title": "变更",
          "items": [
            "**回合时间显示日期**：主界面回合时间此前只显示「时:分」，翻看跨天的历史会话时难以分辨是哪天的；现在非当天的回合显示「月-日 时:分」，跨年再加上年份。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**Stop button ineffective on the new ZCode CLI**: A regression in CLI 0.16.5+ let the turn keep running after clicking Stop until it finished on its own. Stop now goes through the official V4 protocol channel — it takes effect within milliseconds and the session is immediately reusable; older CLI versions automatically fall back to the previous stop method.",
            "**Switching models mid-turn interrupted the turn**: Previously switching models during a running turn killed the turn outright (or failed to apply). The switch is now deferred and applied automatically when the turn ends; picking the current model again during the wait cancels it.",
            "**Stop accidentally cancelled a pending model switch**: Clicking Stop while a model switch was waiting to apply used to cancel the switch and keep the old model. Stop now only ends the current turn — the pending switch still lands.",
            "**\"Failed to read settings [-32004]\" banner at startup**: After a ZCode CLI upgrade or restart, reading settings for a cold session could fail and show a banner. The session is now auto-resumed and re-read; the banner no longer appears."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "**Round timestamps now include the date**: Round times in the chat previously showed only \"HH:mm\", which was confusing when browsing sessions from earlier days. Rounds not from today now show \"MM-DD HH:mm\" (plus the year when it differs)."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.6",
    "date": "2026-08-28",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**应用用量统计**：设置 → 用量新增「应用用量」页签（默认打开）——基于本地会话数据聚合、不依赖 API Key，覆盖第三方模型（DeepSeek 等）；支持近 7 天 / 30 天 / 全部区间，含总 Token、请求次数、会话数等六项统计、每日 Token 曲线（Top 模型）、模型明细（第三方带徽章）与工具调用表。",
            "**拖拽文件到输入框**：从系统拖文件进输入框自动转为文件 chip（与粘贴路径同款）。",
            "**内置渠道命中方式徽章**：设置 → 模型的内置渠道卡片显示「客户端选中」（客户端当前选择生效）或「兜底生效」（所选渠道凭证不可用时自动回退），一眼看清生效渠道的来源。",
            "**套餐用量查询凭证提示**：GLM 套餐用量页显示实际使用的查询凭证渠道，非订阅渠道时以警示色标注（数据口径可能不符）。"
          ]
        },
        {
          "title": "变更",
          "items": [
            "**内置渠道以 ZCode 客户端配置为准（只读）**：插件不再支持启停/切换内置渠道，同一时间只展示当前生效的一个内置渠道（其余内置渠道不再重复出现）；在客户端切换后回来刷新即可。",
            "**对话凭证跟随客户端激活渠道**：插件注入的模型凭证跟随 ZCode 客户端当前选中渠道（API Key 模式 / 订阅套餐），避免\"按量 key 配套餐模型\"的计费错渠道。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**凭证缺失不再阻断启动（issue #4）**：config.json 中找不到可用凭证时插件直接报错拦死主流程；现在降级为环境提醒条提示补配（登录 ZCode 客户端或添加 API Key 型模型），其余功能不受影响。",
            "**打开损坏会话时全部请求超时**：恢复坏会话触发 app-server 忙窗口后请求全部超时挂死；现在超时自动重试自愈，会话照常打开。",
            "**切换渠道后思考深度消失**：渠道切换后模型名相同但渠道不同时，选中模型未重新兜底导致思考深度档位不渲染；现在自动迁移并重建。",
            "**模型下拉空列表无法刷新**：无可用模型时下拉置灰点不开，只能去设置页刷新；现在可打开下拉并直接点「刷新模型列表」。",
            "**输入历史写入失败（kvSave 单值过大）**：历史输入积累过多后发送消息报错；现在按预算自动从最旧裁剪。",
            "**「重新检测」结果延迟**：环境检测可能吃到 30 秒缓存显示旧状态（如刚禁用渠道仍显示凭证正常）；现在每次点击都读取最新状态。",
            "**套餐用量查询空凭证请求**：订阅 oauth 模式下查询会发出空 Authorization 头导致必然失败；现在跳过空 key 渠道改用有效回退凭证。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**App usage stats**: A new \"App usage\" tab in Settings → Usage (opened by default) — aggregated from local session data with no API Key required, covering third-party models (DeepSeek etc.); supports 7-day / 30-day / all ranges, with six stat cards, a daily token chart (top models), a model table (with third-party badges) and a tool-call table.",
            "**Drag files into the input box**: Files dragged from the OS into the input box automatically become file chips (same as pasted paths).",
            "**Builtin channel resolution badge**: The builtin channel card in Settings → Models shows \"Client selected\" (the channel active in the ZCode client) or \"Fallback\" (auto-fallback when the selected channel has no valid credential), making the effective channel's origin clear at a glance.",
            "**Plan usage credential hint**: The GLM plan usage page shows which provider's key was used for the query; non-subscription channels are highlighted with a warning color (data may not match)."
          ]
        },
        {
          "title": "Changed",
          "items": [
            "**Builtin channels now follow the ZCode client config (read-only)**: The plugin no longer toggles or switches builtin channels, and only the single active builtin channel is shown (no more duplicates); switch in the client, then refresh here.",
            "**Conversation credentials follow the active client channel**: The injected model credential now follows the channel selected in the ZCode client (API Key mode / subscription plan), avoiding cross-channel billing mistakes."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Missing credentials no longer block startup (issue #4)**: The plugin used to fail hard when no usable credential was found in config.json; it now degrades to an environment notice prompting login to the ZCode client or adding an API Key provider, leaving other features intact.",
            "**All requests timing out when opening a corrupted session**: Resuming a bad session triggered an app-server busy window where every request timed out; timeouts now retry automatically and the session opens normally.",
            "**Thinking level lost after switching channels**: When the same model name existed on a different channel, the selected model wasn't re-resolved and the thinking level stopped rendering; it now migrates and rebuilds automatically.",
            "**Model dropdown unusable when the list is empty**: With no available models the dropdown was greyed out and required the settings page to refresh; it now opens with an in-dropdown refresh action.",
            "**Input history write failure (kvSave value too large)**: Sending messages failed after history accumulated beyond the storage limit; history is now pruned from the oldest within a budget.",
            "**Stale \"re-check\" results**: Environment checks could serve a 30-second cache showing outdated state (e.g. credentials shown as fine right after disabling the provider); every explicit re-check now reads fresh state.",
            "**Empty-credential plan usage requests**: In subscription oauth mode the usage query sent an empty Authorization header and always failed; blank-key channels are now skipped in favor of a valid fallback credential."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.5",
    "date": "2026-08-27",
    "zh": {
      "sections": [
        {
          "title": "新增",
          "items": [
            "**提示词润色**：设置 → 基础设置 → 行为开启（默认关闭）后，输入框出现 ✨ 润色按钮——点击让 AI 优化当前输入，对比确认后替换。走常驻通道（响应更快、不产生额外会话记录）；可配置润色专用模型（默认跟随会话模型，所选模型失效时自动回退默认）；润色弹窗显示实际使用的模型；按钮悬浮有功能说明。",
            "**输入框粘贴图片**：剪贴板截图/图片直接 Ctrl+V 粘贴发送（自动压缩：最长边 1280、单图 ≤900KB）；当前套餐模型不支持图像输入时自动追加附图说明，引导 AI 用读图工具查看。",
            "**模型列表增强**：模型下拉底部新增「刷新模型列表」（ZCode 客户端侧改配置后无需再切设置页）；支持视觉输入的模型显示视觉徽章；刷新后当前模型已被删除时自动切换到可用模型。",
            "**模型 provider 启停多标签同步**：设置页启用/停用模型 provider 后，所有打开的插件标签页即时同步生效。",
            "**工具权限审批弹窗**：「变更前询问」权限模式下，工具调用会弹出审批窗口（工具名/理由/输入预览/风险级/倒计时），选择后继续执行；此前该模式会弹协议错误且工具被自动拒绝。"
          ]
        },
        {
          "title": "修复",
          "items": [
            "**快速切换模型时思考档位报错**：模型切换在途的一瞬间旧模型的思考档位会残留下发，触发 `[-32603] Unsupported reasoning effort` 报错。现在切换期间挡住旧档位，新模型档位就绪后再恢复。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Prompt enhancer**: Enable in Settings → Basic → Behavior (off by default) to show the ✨ enhance button in the input box — click to let AI polish your input, then apply after review. Uses the resident channel (faster, no extra session records); a dedicated model can be configured (defaults to the session model, auto-falls back to the default model if unavailable); the dialog shows the model actually used; the button has a hover tooltip.",
            "**Paste images into the input box**: Paste screenshots/images directly with Ctrl+V (auto-compressed: max edge 1280, ≤900KB per image); when the current plan's model doesn't accept image input, an attachment note is appended automatically, guiding AI to view images with its vision tools.",
            "**Model list enhancements**: A \"Refresh model list\" action at the bottom of the model dropdown (no need to open settings after changing providers in the ZCode client); vision-capable models show a vision badge; if the current model was removed after refresh, it auto-switches to an available one.",
            "**Multi-tab sync of model provider enablement**: Enabling/disabling a model provider in settings now syncs to all open plugin tabs instantly.",
            "**Tool permission approval dialog**: Under the \"ask before changes\" permission mode, tool calls now show an approval dialog (tool name/reason/input preview/risk level/countdown) and continue after your choice; previously this mode raised a protocol error and tools were auto-denied."
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Thinking-level error when switching models quickly**: During an in-flight model switch, the old model's thinking level could leak and trigger `[-32603] Unsupported reasoning effort`. Old levels are now blocked during the switch and restored once the new model's levels are ready."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.4",
    "date": "2026-08-26",
    "zh": {
      "sections": [
        {
          "title": "修复",
          "items": [
            "**切换 Qwen 模型频繁触发自动上下文清理**：切到 Qwen 等自定义 provider 后每次请求都被压缩、响应变慢，反复 3 次后报「Autocompact stopped」。根因：模型切换时只传了 `modelId`，服务端用残缺模型定义覆盖完整定义，导致上下文窗口归零。现在切模型时携带完整定义（上下文容量、最大输出、能力位）。",
            "**压缩指示器滞后读数复活卡死**：`/compact` 压缩结束后指示器永久卡住，下一回合用户只看到转圈。根因：回合结束时读到的服务端清算数据带 ~1.3s 滞后，把已结束的压缩回合「复活」，下一回合被守卫吞掉。现在读数按 turnId 校验滞后，复活不再发生。",
            "**看门狗误判后台任务等待为流中断**：Bash 后台化后进度事件被拦截，回合静默超过 60s 即被判死，长任务被提前掐断。现在服务端活跃回合信号豁免判死，并放宽判死阈值到 ~140s（对合法慢响应更宽容）。",
            "**后台任务识别误报致徽标永久残留**：普通命令的输出里若恰好包含 `background with ID: xxx` 字样（如 git diff/diff 到源码注释），会被误认为后台任务，徽标永久残留。识别判据收紧为「官方动作前缀 + 标准 UUID 形态任务 ID」双条件，占位/短 ID 一律拒绝。"
          ]
        },
        {
          "title": "新增",
          "items": [
            "**后台任务指示器**：工具卡片行内显示「后台运行中」徽标 + 真实运行时间（秒级跳动）；任务完成后徽标变为「后台完成」并定格耗时。连续 Bash 聚组卡头部显示「后台运行中 N 个」计数。",
            "**历史消息静态识别「后台完成」徽标**：重装 IDE 或重载会话后，历史消息中的后台任务也能识别并显示「后台完成」徽标（不计时）。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**Qwen model switching repeatedly triggers autocompact**: After switching to Qwen or other custom providers, every request was compressed and slowed down, failing with \"Autocompact stopped\" after 3 consecutive compressions. Root cause: model switching only passed `modelId`, causing the server to overwrite complete model definitions with incomplete ones, zeroing the context window. Now the full definition (context window, max output, capability flags) is carried on switch.",
            "**Compact indicator stuck after turn ends**: `/compact` indicator permanently frozen, next turn showed only a spinner. Root cause: server-side settlement data arrived with ~1.3s lag, \"reviving\" an ended compact turn, whose guard then swallowed the next turn. Readings are now validated against turnId to prevent revival.",
            "**Watchdog falsely flags background task wait as stream interruption**: After `run_in_background` Bash, progress events are intercepted and silence beyond 60s tripped the watchdog, killing long tasks early. Now server-active turn signal exempts the watchdog, and the threshold is relaxed to ~140s (more tolerant of legitimately slow responses).",
            "**Background task false positive leaves permanent badge**: When a command's output happened to contain `background with ID: xxx` (e.g. from grep/diff against source comments), it was treated as a background task and the badge stuck forever. Detection tightened to require both the official action prefix and a standard-UUID task ID; placeholder/short IDs are rejected."
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Background task indicator**: Inline \"Running in background\" badge with live elapsed time (ticks per second) on tool cards; flips to \"Background completed\" with frozen duration when done. Grouped Bash cards show \"N running in background\" count at the header.",
            "**Historical messages static \"Background completed\" badge**: After IDE restart or session reload, past background tasks in message history are also recognized and shown with a static badge (no duration)."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.3.1",
    "date": "2026-08-25",
    "zh": {
      "sections": [
        {
          "title": "修复",
          "items": [
            "**会话列表兼容新版 ZCode CLI（0.16.5+）**：新版 CLI 不再把工作区路径规范化为系统分隔符后落库，导致重启 IDE 后当天新建的会话从会话列表消失（数据未丢，仅查询不命中）。会话列表查询现同时兼容正/反斜杠两种存储形态，并向后兼容旧版 CLI。",
            "**归档列表跨项目混入**：特定时序下（如 IDE 重启初期）归档列表可能显示其他项目的归档会话。归档查询现强制限定当前项目，不再回退全库。",
            "**会话标题刷新后回退会话 id（会话运行中）**：会话处于运行中时刷新会话列表，标题可能被服务端返回的空值覆盖，回退显示为会话 id 前缀（如 `sess_37b3cf8`），且随会话运行状态反复闪变。现在空标题会沿用上一帧的完整标题，不再闪变；服务端权威标题仍由标题更新事件 / 后续刷新正常生效。",
            "**移除弃用 API 调用**：移除回合结束通知中的弃用 `setListener` 调用（纯文本通知下从不触发的死代码），消除 Marketplace 兼容性校验告警。"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**Session list compatibility with new ZCode CLI (0.16.5+)**: the new CLI no longer normalizes workspace path separators when persisting sessions, which made newly created sessions disappear from the session list after restarting the IDE (data was intact, only the query missed). The session list now queries both slash forms and stays backward-compatible with older CLIs.",
            "**Cross-project entries in the archived list**: under certain timing (e.g. right after IDE restart), the archived list could show archived sessions from other projects. Archive queries are now hard-scoped to the current project instead of falling back to the whole database.",
            "**Session title falling back to the session id while the session is running**: when a session is active, refreshing the session list could overwrite its title with an empty value from the server, showing the session-id prefix (e.g. `sess_37b3cf8`) and flickering as the session's running state changed. Empty titles now keep the previously known full title instead of flickering; server-authoritative titles still apply via title-updated events / later refreshes.",
            "**Removed a deprecated API call**: removed the deprecated `setListener` call in the turn-end notification (dead code that never fired for plain-text bodies), clearing the Marketplace verifier warning."
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.3",
    "date": "2026-08-24",
    "zh": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**上下文压缩（/compact）全程可视**：压缩中显示状态提示，完成后生成摘要卡片（书本图标），点击弹窗查看摘要全文",
            "**提示词润色与子智能体引用**：输入框新增「润色」按钮（在独立临时会话中处理，不污染项目会话列表）；`@` 可引用 ZCode 客户端配置的子智能体，子智能体定义与客户端数据互通",
            "**版本更新弹窗（What's New）**：升级后首次启动自动弹窗展示新版本改动，CHANGELOG 随之双语化",
            "**归档与 ZCode 客户端同源**：插件与客户端共用归档索引，支持恢复客户端归档的历史会话",
            "**过程可视化增强**：AI 写入大文件时实时显示流式行数进度；超长用户消息默认折叠、点击查看全文；斜杠下拉按「命令 / 技能」分组",
            "**对话结束通知与浏览器数据管理**：回合完成发送系统通知（可在设置关闭）；内嵌浏览器支持清除浏览数据与查看站点概览"
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**app-server 进程换代后发消息无限转圈**：CLI 自动升级或重启后订阅簿记失效，现按进程实例自动失效并重新订阅",
            "**计划审批意见反馈错位**：拒绝计划时填写的反馈意见曾钉在流式输出尾部，现固定显示于审批卡之后，后续修订内容自然衔接",
            "**关闭项目后 AI 回合变僵尸自主续跑**：关闭项目窗口时强制停止 app-server 遗留回合",
            "**版本更新弹窗每次重启误弹**：已读标记读取竞态修复，仅在升级后首次启动弹出"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Added",
          "items": [
            "**Fully visible context compaction (/compact)**: a status hint shows while compacting, a summary card (book icon) appears when done, and clicking it opens the full summary in a dialog",
            "**Prompt polish & subagent references**: the input box gains a \"Polish\" button (runs in a detached temporary session that never pollutes the project session list); `@` references subagents configured in the ZCode client, with subagent definitions shared with the client",
            "**What's New dialog**: after upgrading, the new version's changes are shown once on first launch; CHANGELOG became bilingual along the way",
            "**Unified archive with the ZCode client**: the plugin and the client share one archive index; sessions archived by the client can be restored inside the plugin",
            "**Richer progress visualization**: streaming line-count progress while the AI writes large files; overlong user messages collapse by default with a full-text dialog; the slash dropdown is grouped into commands / skills",
            "**Turn-finished notifications & browser data management**: a system notification fires when a turn completes (disableable in Settings); the embedded browser supports clearing browsing data and a site overview"
          ]
        },
        {
          "title": "Fixed",
          "items": [
            "**Messages spinning forever after app-server process replacement**: subscription bookkeeping went stale after the CLI auto-upgraded or restarted; it is now invalidated per process instance and re-subscribed automatically",
            "**Plan-review feedback misplaced**: feedback typed when rejecting a plan used to be pinned at the tail of the streaming output; it now sits right after the approval card with subsequent revisions flowing naturally",
            "**Zombie AI turns after closing a project**: closing the project window now forcibly stops leftover app-server turns",
            "**What's New dialog reappearing on every restart**: a read-marker race was fixed; it only shows once after an upgrade"
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.2",
    "date": "2026-08-21",
    "zh": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**子代理完成后状态持续显示「运行中」**：后台子代理完成（或前台子代理返回）后，底部 Agent 标签与聊天区子代理卡片长时间停在转圈状态、直到整个回合结束才刷新——现通过多层完成信号（子会话结束事件 / 权威状态轮询兜底）秒级收口，并修复过期状态快照把「已完成」覆盖回「运行中」的显示回退",
            "**审批/提问弹窗误触导致会话卡死**：弹窗出现期间双击按钮或误触遮罩会触发重复应答，使回合悬挂并接连报错——现弹窗期间按钮防误触、遮罩不再误拒，新增 5 分钟超时倒计时（最后 60 秒红色警示，五语言）；回合终止时自动废弃挂起弹窗，悬挂回合自动停止并恢复重发",
            "**记忆设置文案**：设置页「记忆」条目描述补齐五语言，开关说明去掉 ZCode 客户端菜单路径（插件内无此入口）"
          ]
        },
        {
          "title": "Added",
          "items": [
            "**环境自检增强**：新增内嵌浏览器（browser-use 宿主）健康检测项，异常时顶栏提醒条给出修复入口；macOS 下 Node.js 安装路径免配置自动探测"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**Subagent status stuck on \"running\" after completion**: after a background subagent finished (or a foreground one returned), the bottom Agent tab and the in-chat subagent card kept spinning until the whole turn ended — completion is now finalized within seconds via multiple signals (child-session end events plus authoritative status polling as a fallback), and a display regression where stale snapshots overwrote \"completed\" back to \"running\" is fixed",
            "**Mis-taps on approval/question dialogs hanging the session**: double-clicking buttons or accidentally hitting the overlay while a dialog was up triggered duplicate responses, hanging the turn and causing cascading errors — buttons are now protected against mis-taps while a dialog is open and the overlay no longer rejects accidentally; a 5-minute timeout countdown was added (red warning in the last 60 seconds, five languages); pending dialogs are discarded automatically when the turn terminates, and hung turns auto-stop and restore for resending",
            "**Memory settings copy**: the Settings \"Memory\" entry now has descriptions in all five languages, and the toggle hint no longer references ZCode client menu paths (which don't exist inside the plugin)"
          ]
        },
        {
          "title": "Added",
          "items": [
            "**Environment check improvements**: new health probe for the embedded browser (browser-use host), with a fix entry point in the top banner when abnormal; Node.js install locations are auto-detected on macOS without manual configuration"
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.1",
    "date": "2026-08-19",
    "zh": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**插件会话的自动记忆（MEMORY.md）从未生效**：`requestRuntimePreferences` 应答被硬编码为全 false，ZCode 客户端开启的「工作区记忆」对插件创建的所有会话一律无效——现与客户端共用 `~/.zcode/v2/setting.json` 同一份配置，设置页「记忆」条目新增「工作区记忆」开关（双向同步、新建会话生效），`nativeSearchEnhancements` / `askUserQuestionAutoResolution` 两项偏好一并恢复跟随客户端配置",
            "**CLI 升级/重启后恢复会话无限转圈自动收尾**：ZCode 桌面端自动更新会杀掉插件依赖的 app-server 进程，恢复后的回合在服务端真实执行但事件流零下发，界面只认终止帧导致无限转圈——新增流式静默对账看门狗（60 秒无事件即静默探测服务端快照），回合已完成自动落地收尾、流丢失自动收尾并提示重发",
            "**冷会话发送失败自动恢复**：send 撞 `-32004 Session is not active`（升级/重启后新进程未激活会话）时自动 resume 后重试一次，不再需要手动从历史记录重开；该错误同时追加中文提示与操作引导（五语言）"
          ]
        }
      ]
    },
    "en": {
      "sections": [
        {
          "title": "Fixed",
          "items": [
            "**Automatic memory (MEMORY.md) never took effect for plugin sessions**: the `requestRuntimePreferences` response was hard-coded to all false, so \"workspace memory\" enabled in the ZCode client was ignored by every session the plugin created — the plugin now shares the same `~/.zcode/v2/setting.json` as the client, the Settings \"Memory\" entry gained a \"Workspace memory\" toggle (two-way sync, applied to newly created sessions), and the `nativeSearchEnhancements` / `askUserQuestionAutoResolution` preferences follow the client configuration again",
            "**Restored sessions spinning forever after CLI upgrade/restart now settle automatically**: the ZCode desktop app's auto-update kills the app-server process the plugin depends on; restored turns actually ran on the server but emitted zero events, leaving the UI spinning forever because it only accepted terminal frames — a streaming-silence watchdog was added (silently probes the authoritative server snapshot after 60 seconds without events): completed turns are finalized automatically, and lost streams are closed with a resend hint",
            "**Automatic recovery for cold-session send failures**: when send hits `-32004 Session is not active` (the new process hasn't activated the session after upgrade/restart), the plugin now resumes once and retries automatically instead of requiring a manual reopen from history; the error also gains a localized hint with guidance (five languages)"
          ]
        }
      ]
    }
  },
  {
    "version": "0.2.0",
    "date": "2026-08-18",
    "zh": {
      "sections": [
        {
          "title": "对话",
          "items": [
            "流式输出：思考过程 / 正文 / 工具调用实时渲染，Markdown / Mermaid / 代码高亮",
            "思考耗时统计、消息排队（生成中回车自动排队，排队卡片可立即发送 / 删除）",
            "Ctrl+F 会话内搜索（大小写 / 整词 / 正则）、消息锚点导航（用户消息圆点定位 + hover 预览）"
          ]
        },
        {
          "title": "多任务",
          "items": [
            "多标签页并行会话（每标签独立上下文互不串扰），重启 IDE 自动恢复",
            "会话列表 / 重命名 / 搜索 / 批量多选删除"
          ]
        },
        {
          "title": "过程可视",
          "items": [
            "任务清单（TodoWrite）实时进度",
            "子代理（Agent）面板与执行过程 / 最终报告弹窗",
            "文件改动统计（点击在编辑器打开、行内 diff 前后对比）",
            "AskUserQuestion 交互弹窗、计划模式（ExitPlanMode）审批弹窗"
          ]
        },
        {
          "title": "内嵌浏览器 · browser-use 宿主",
          "items": [
            "Header 一键在聊天区右侧展开浏览器分栏：多 tab（全局共享、跨会话沿用）、后退 / 前进 / 刷新 / 地址栏 / 自由尺寸 / DevTools / 外部打开",
            "插件作为宿主实现 ZCode app-server 的 browser-use 反向协议（`interaction/browserList` / `browserExecute`），AI 的浏览器工具零配置落到内嵌 JCEF 浏览器执行",
            "导航与采集：newTab / navigate / screenshot / evaluate，截图直接回传模型",
            "playwright 定位器透传：getByRole / getByText / label / testid / and / or / nth / css 链等选择器引擎，ARIA 树 DOM 快照供 AI 读取",
            "CUA 鼠标键盘：坐标点击 / 输入 / 拖拽 / 滚动 / 组合按键，JS 对话框自动挂起处理",
            "tab 生命周期：markDeliverable / markHandoff / finalize 标记与回读，tab.close 真关闭",
            "自由尺寸：DevTools 设备工具栏形态——虚拟屏居中信箱、缩放档、尺寸持久化",
            "playwright 能力不可用时优雅降级（title / get_visible_dom / screenshot 组合），链路始终可用"
          ]
        },
        {
          "title": "运行时控制",
          "items": [
            "模型下拉切换、权限模式（build / edit / plan / yolo）与思考级别（随模型动态）调整",
            "待命态（未建会话）可预选模式与思考级别，建会话即生效",
            "上下文容量圆环（含用量构成与缓存命中）、5 小时 / 每周额度查询"
          ]
        },
        {
          "title": "设置中心",
          "items": [
            "七页签：基础（主题 / 字体 / 语言 / 自定义配色 + 环境路径）、模型（provider 分组只读清单，路径跟随数据目录迁移）、用量（额度卡片 + 模型 / 工具用量曲线与明细表）、记忆（AGENTS.md 指令记忆 + 自动记忆）、技能（全局 / 项目 / 插件三来源扫描，行内启用禁用）、MCP（服务器清单 / 工具列表 / 连接日志）、其他（输入历史补全开关与历史记录管理）"
          ]
        },
        {
          "title": "环境检测",
          "items": [
            "启动自检 Node.js（≥18）/ ZCode CLI / 登录凭证三件套，异常时顶栏提醒条逐项给出修复入口与重新检测",
            "路径可手动配置，留空自动探测；Windows 下 CLI 自动探测覆盖单用户安装（`%LOCALAPPDATA%\\Programs\\ZCode`）与全局安装（`%ProgramFiles%\\ZCode`、`%ProgramFiles(x86)%\\ZCode`）三类位置"
          ]
        },
        {
          "title": "IDE 集成",
          "items": [
            "项目视图 / 编辑器标签右键发送文件、编辑器右键发送选中代码到输入框（Ctrl+Alt+K）、复制选区引用（路径 + 行号）",
            "文件、记忆、技能、MCP 配置均可一键在编辑器打开"
          ]
        },
        {
          "title": "输入增强",
          "items": [
            "`@` 引用文件（chip + 补全，粘贴绝对路径自动转 chip）、`/` 调用技能、长文本粘贴折叠",
            "输入历史回溯与前缀幽灵补全（Tab 采纳）；单条历史长度上限 2000 字符，避免超长内容撑爆存储"
          ]
        },
        {
          "title": "多语言",
          "items": [
            "简体中文 / English / 日本語 / 한국어 / 繁體中文，跟随 IDE 界面语言自动切换"
          ]
        },
        {
          "title": "兼容性",
          "items": [
            "IntelliJ Platform 2024.1 ~ 2026.3（sinceBuild 241 / untilBuild 263.*），JDK 17",
            "2026.2 起 JCEF API 剥离为独立捆绑插件，已声明可选依赖 `com.intellij.modules.jcef` 兼容"
          ]
        }
      ],
      "intro": "首个稳定发布版本。把 [ZCode](https://zcode.z.ai/cn) 编码助手带进 JetBrains IDE：不切终端、不离开编辑器，会话、对话、模型与任务管理都在一个工具窗口里完成，AI 的 browser-use 还能直接驱动插件内嵌浏览器干活。\n> 社区第三方插件，与 ZCode / Z.ai 官方无关。使用前需本机安装 ZCode CLI 并完成登录。"
    },
    "en": {
      "sections": [
        {
          "title": "Conversation",
          "items": [
            "Streaming output: reasoning / text / tool calls rendered live, with Markdown / Mermaid / syntax highlighting",
            "Reasoning-time tracking and message queuing (press Enter while generating to queue; queued cards can be sent or deleted immediately)",
            "Ctrl+F in-conversation search (case / whole word / regex) and message anchor navigation (dot markers on user messages with hover preview)"
          ]
        },
        {
          "title": "Multitasking",
          "items": [
            "Multi-tab parallel sessions (each tab has its own isolated context), auto-restored on IDE restart",
            "Session list / rename / search / multi-select bulk delete"
          ]
        },
        {
          "title": "Process visibility",
          "items": [
            "TodoWrite checklist with live progress",
            "Subagent (Agent) panel with execution process and final-report dialog",
            "File-change stats (click to open in editor, inline before/after diff)",
            "AskUserQuestion interactive dialog and plan-mode (ExitPlanMode) approval dialog"
          ]
        },
        {
          "title": "Embedded browser · browser-use host",
          "items": [
            "One click in the header opens a browser pane beside the chat: multiple tabs (globally shared across sessions), back / forward / reload / address bar / free sizing / DevTools / open externally",
            "The plugin acts as the host implementing ZCode app-server's browser-use reverse protocol (`interaction/browserList` / `browserExecute`), so AI browser tools land in the embedded JCEF browser with zero configuration",
            "Navigation & capture: newTab / navigate / screenshot / evaluate; screenshots go straight back to the model",
            "Playwright locator pass-through: getByRole / getByText / label / testid / and / or / nth / css chains and other selector engines; ARIA-tree DOM snapshots for the AI to read",
            "CUA mouse & keyboard: coordinate clicks / typing / drag / scroll / key combos, with JS dialogs auto-suspended and handled",
            "Tab lifecycle: markDeliverable / markHandoff / finalize flags with readback, tab.close really closes",
            "Free sizing: DevTools device-toolbar style — centered letterboxed virtual screen, zoom steps, persisted size",
            "Graceful degradation when Playwright capabilities are unavailable (title / get_visible_dom / screenshot combo), keeping the pipeline usable"
          ]
        },
        {
          "title": "Runtime control",
          "items": [
            "Model dropdown switching, permission mode (build / edit / plan / yolo) and thinking level (model-dependent) adjustment",
            "Standby state (no session yet) can preselect mode and thinking level, applied when the session is created",
            "Context-capacity ring (with usage breakdown and cache hits), 5-hour / weekly quota lookup"
          ]
        },
        {
          "title": "Settings hub",
          "items": [
            "Seven tabs: Basic (theme / font / language / custom colors + env paths), Models (read-only provider-grouped list, path follows the data directory), Usage (quota cards + model / tool usage charts and detail tables), Memory (AGENTS.md instruction memory + automatic memory), Skills (global / project / plugin source scanning with inline enable/disable), MCP (server list / tool list / connection logs), Other (input-history completion toggle and history management)"
          ]
        },
        {
          "title": "Environment check",
          "items": [
            "Startup self-check for Node.js (≥18) / ZCode CLI / login credentials; the top banner lists per-item fix entry points and re-check when abnormal",
            "Paths are manually configurable or auto-detected when left empty; on Windows, CLI auto-detection covers per-user installs (`%LOCALAPPDATA%\\Programs\\ZCode`) and machine-wide installs (`%ProgramFiles%\\ZCode`, `%ProgramFiles(x86)%\\ZCode`)"
          ]
        },
        {
          "title": "IDE integration",
          "items": [
            "Right-click a file in Project View / editor tab to send it, right-click a selection in the editor to send code to the input box (Ctrl+Alt+K), copy a selection reference (path + line numbers)",
            "Files, memory, skills and MCP configs all open in the editor with one click"
          ]
        },
        {
          "title": "Input enhancements",
          "items": [
            "`@` file references (chips + completion, pasted absolute paths auto-convert to chips), `/` to invoke skills, long-paste folding",
            "Input history recall and prefix ghost completion (Tab to accept); per-entry history capped at 2000 characters to keep storage lean"
          ]
        },
        {
          "title": "Localization",
          "items": [
            "简体中文 / English / 日本語 / 한국어 / 繁體中文, following the IDE UI language automatically"
          ]
        },
        {
          "title": "Compatibility",
          "items": [
            "IntelliJ Platform 2024.1 ~ 2026.3 (sinceBuild 241 / untilBuild 263.*), JDK 17",
            "Since 2026.2 the JCEF APIs are split into a standalone bundled plugin; an optional `com.intellij.modules.jcef` dependency keeps compatibility"
          ]
        }
      ],
      "intro": "First stable release. Brings the [ZCode](https://zcode.z.ai/cn) coding assistant into JetBrains IDEs: no terminal switching, no leaving the editor — sessions, conversations, models and task management all live in one tool window, and the AI's browser-use can drive the plugin's embedded browser directly.\n> Community third-party plugin, not affiliated with ZCode / Z.ai. Install the ZCode CLI locally and sign in before use."
    }
  }
]
