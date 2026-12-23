<div align="center">

# ZCode JetBrains 插件

<img src="logo/zcgui-window-soft.svg" width="120" height="120" alt="ZCode GUI" />

**简体中文** · [English](README.en.md)

[![GitHub Stars](https://img.shields.io/github/stars/csuftt/zcode-jetbrains-plugin?style=flat-square)](https://github.com/csuftt/zcode-jetbrains-plugin/stargazers) [![GitHub Forks](https://img.shields.io/github/forks/csuftt/zcode-jetbrains-plugin?style=flat-square)](https://github.com/csuftt/zcode-jetbrains-plugin/forks) [![GitHub Issues](https://img.shields.io/github/issues/csuftt/zcode-jetbrains-plugin?style=flat-square)](https://github.com/csuftt/zcode-jetbrains-plugin/issues) [![License](https://img.shields.io/github/license/csuftt/zcode-jetbrains-plugin?style=flat-square)](LICENSE)

</div>

把 [ZCode](https://zcode.z.ai/cn) 编码助手带进 JetBrains IDE：不切终端、不离开编辑器，会话、对话、模型与任务管理都在一个工具窗口里完成，AI 的 browser-use 还能直接驱动插件内嵌浏览器干活。

> 🙏 特别感谢开源项目 **[CC GUI（jetbrains-cc-gui）](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui)**（MIT）—— 本项目作者是 CC GUI + Claude Code 工作流的长期用户，UI 设计深度参考了它：整体布局、状态面板、输入区交互、主题体系，文件类型图标亦提取自该项目。感谢作者 [zhukunpenglinyutong](https://github.com/zhukunpenglinyutong) 的开源工作。

> 社区第三方插件，与 ZCode / Z.ai 官方无关。使用前需本机安装 ZCode CLI 并完成登录。
>
> 这是一个个人业余项目，我会尽力维护，但无法保证实时响应。欢迎提交 PR（Pull Request）共同改进。

## 为什么做这个项目

我一直用 JetBrains 全家桶（IDEA + PyCharm）写代码，也早已习惯 **CC GUI 插件 + Claude Code** 的组合——在 IDE 侧栏里管理 AI 会话、看流式输出、追工具调用，不用切终端，工作流非常顺手。

后来两件事撞到了一起：Claude Code 被曝出在用户不知情的情况下收集数据的安全问题，公司出于数据安全考虑禁用了它；而替代品 ZCode 虽然好用，却一直没有 JetBrains 插件。JetBrains 的习惯改不掉，ZCode 也舍不得放弃，于是干脆自己动手——把熟悉的 CC GUI 式体验，搬到 ZCode 上。

其实在 IDE 里用 CLI 型 AI 工具的别扭是共通的，无论哪家的 CLI：

- **切终端丢上下文**：ALT+F12 切到终端敲命令，AI 在干活，你却在滚动日志里翻它到底做了什么
- **会话管理割裂**：想翻历史会话、并行推进几个任务，只能去翻 CLI 的本地存储
- **运行时控制缺位**：切模型、调思考深度、看上下文余量和额度，每次都要记命令行参数

这个项目的目标只有一个：**让你在写代码的地方，就能用上 ZCode 的核心能力**。打开工具窗口，多标签各管一个任务，流式对话实时呈现，子代理在干什么、任务清单进展到哪、改了哪些文件，一目了然。

**先看一段完整流程**（对话 → 多工作区 → 设置 → Worktree → 知识库，约 42 秒，3~4 倍速）

![插件完整流程总览：对话、多工作区、设置、Worktree、知识库](docs/screenshots/demo-overview.gif)

## 功能一览

**对话** — 流式输出（思考过程 / 正文 / 工具调用实时渲染）、Markdown / Mermaid / 代码高亮、思考耗时统计、消息排队（生成中回车自动排队，排队卡片可立即发送 / 删除 / 引导插队——不打断生成，AI 在回合中途收到指令调整方向，被引导消息带 ⚡ 徽标，还支持上移 / 下移排序）、最后一轮用户消息可编辑重发（修改后自动回退该轮重新生成）、AI 回复一键重发（不可重发时说明原因）、输入草稿按会话持久化（切会话 / 重启 IDE 不丢）、会话内定时发送（预设时间 + 提示词到点自动执行，支持指定模型 / 新会话执行，任务列表跨会话管理，AI 也可创建定时任务）、Ctrl+F 会话内搜索（大小写 / 整词 / 正则）、消息锚点导航（用户消息圆点定位 + hover 预览）

**多任务** — 多标签页并行会话（每标签独立上下文互不串扰，新建会话可选拦截确认：覆盖当前标签 / 新标签页打开）、重启 IDE 自动恢复、会话列表 / 重命名（支持 AI 根据最近对话重新起标题）/ 搜索 / 批量多选删除、会话置顶（与 ZCode 官方客户端同库互通）、未读标记（离开视线后收到新消息的会话显示未读角标，打开即清）、等待审批 / 输入的会话红点提醒、不常用会话归档收起（支持自动归档）、任意历史回复一键分叉新会话（任务执行中也可）、标签页重命名

**过程可视** — 任务清单（TodoWrite）实时进度、子代理（Agent）面板与执行过程 / 最终报告弹窗、后台工作汇总入口（状态面板分「后台任务 / 代理任务」集中查看）、逐轮文件更改条（本轮动了哪些文件、增删行数，一键撤销本轮全部改动）、回合产物预览卡（轮末汇总新建 / 修改的文件点击即览）、文件改动统计（点击在编辑器打开、行内 diff 前后对比）、AskUserQuestion 交互弹窗（底部停靠可最小化、默认一直等待回答、回合结束可回看当时的问答）、计划模式（ExitPlanMode）审批面板（停靠输入框上方、等待不限时、可输入意见继续完善计划）

**目标模式** — `/goal` 设定长目标后自动多轮推进：每轮工作结束服务端独立校验一次（时间线分隔卡显示通过与否与下一步行动），未通过自动续跑直至目标达成；右上角目标卡实时显示轮次 / 用时 / 校验中状态，支持暂停 / 恢复 / 换目标 / 二次确认清除，目标与轮次进度跨重启恢复

**内嵌浏览器** — Header 一键在聊天区右侧展开浏览器分栏：多 tab（全局共享、跨会话沿用）、后退 / 前进 / 刷新 / 地址栏 / 自由尺寸（DevTools 设备工具栏形态的虚拟屏）/ DevTools / 外部打开，Ctrl+滚轮原生缩放并显示百分比指示器，浏览器控制台（CDP）支持清理站点数据与概览查看；插件作为宿主实现 browser-use 反向协议，AI 无需任何配置即可驱动这方浏览器导航、截图、执行 JS、跑 playwright 定位器与 CUA 鼠标键盘操作

**电脑控制** — 设置页开启后为会话注入内置 Computer Use 工具面：AI 可枚举应用 / 窗口（带应用图标与前台标记）、截屏认屏（支持子区域放大）、坐标点击 / 拖拽 / 滚轮 / 组合按键、窗口管理（移动 / 缩放 / 最小化 / 还原，读回校验）、批量宏一次连发多步；每个动作默认附执行后截图，聊天流以工具卡实时呈现、缩略图点击全屏，输入框「电脑操作」一键插入技能

**运行时控制** — 模型下拉切换（内置渠道跟随 ZCode 客户端当前生效渠道，下拉内可手动刷新；Z.ai 订阅账号渠道直连，OAuth 登录即用、无需 API Key，额度页同步展示套餐用量）、权限模式（build / edit / plan / yolo）与思考级别（随模型动态）调整，待命态（未建会话）可预选、建会话即生效；上下文容量圆环（含用量构成与缓存命中，双击一键压缩上下文）、5 小时 / 每周额度查询、额度余量横幅（5 小时池偏低时提醒并显示重置时间）

**设置中心** — 十页签：基础（外观：主题 / 字体 / 语言 / 自定义配色；环境：路径手动配置或自动探测；行为：输入历史补全等）、模型（内置渠道以 ZCode 客户端配置为准、只展示当前生效渠道并标注命中方式（客户端选中 / 兜底生效），Z.ai 账号渠道 OAuth 直连；内置渠道支持自定义 API Key——团队套餐从 bigmodel 开放平台拿项目 key 填入即走团队额度，卡片显示当前实际计费的 key（默认脱敏、可看全部）与来源，未配置时给出计费提醒；第三方供应商可启停，常见供应商预设卡片选后只填 Key；路径跟随数据目录迁移，新增 / 删除引导前往 Zcode 配置并可一键打开配置文件）、用量（应用用量：本地会话统计，覆盖第三方模型，7 天 / 30 天 / 全部区间；GLM 套餐用量：额度卡片 + 模型 / 工具用量曲线与明细表，标注查询凭证来源渠道与所用 key（脱敏））、记忆（AGENTS.md 指令记忆 + 自动记忆，缺失可创建，支持全文搜索）、技能（全局 / 项目 / 插件三来源扫描，行内启用禁用）、子代理（自定义 Agent 配置）、MCP（服务器清单 / 工具列表 / 连接日志）、浏览器（内嵌浏览器控制与站点数据清理）、进程（常驻 / 子进程 / 疑似孤立三分类，精准查杀）、其他（输入历史补全开关与历史记录管理）

**知识库** — 工具窗新增「知识库」：把项目文档收藏进本地库（项目视图 / 编辑器 / 变更视图右键、直接拖入、选择器三种入口，支持 Markdown / 文本 / Word / PDF / Excel / HTML 等），多级目录 + 标签体系整理，按标题 / 标签 / 正文检索并高亮命中；条目可发送到对话输入框（带来源尾注），也可在资源管理器中定位源文件。收录时保存内容快照，源文件被移动、删除后条目仍能打开、检索与发送；库目录即 git 仓库，配置远端后一键同步多台电脑。AI 随开关安装 zcgui-knowledge 技能并提供 8 个 MCP 工具（检索 / 浏览目录 / 读全文 / 收录 / 移动 / 改标签 / 整理），聊天里以工具卡展示

**多工作区** — 一个工具窗口管多个项目：可将其他项目的目录挂载进当前 IDE 的会话标签（官方 Attach 同款机制，插件自动建模块承载、幂等可重入），跨目录的会话在同一历史列表按目录 chips 分组展示（chips 常驻可拖动排序，目录配色色块一眼可辨，会话标题徽标同步跟随目录配色）；编辑器 / 项目视图右键可直接把文件或选中代码发送到其他工作区标签的输入框（多目标时收进子菜单选择，目标标签不存在则自动新建）；手机端同步支持多工作区，可远程打开和操作挂载目录的项目与会话

**Worktree 副本隔离** — 待命页开启 Worktree 开关，会话落在独立 git worktree 副本里干活（基于当前 HEAD 快照创建 detached 游离副本，不占分支、未提交改动不带入），原目录零改动；项目树新增 **ZCGUIWorktrees** 节点集中管理全部副本：节点行汇总「基于起点 · N 提交 · M 未提交」与最近动态，树内展开提交列表与未提交文件（双击在编辑器看 diff，合并回起点分支后绿勾标识），右键一站式操作——新建会话（懒创建：先开待命标签、首条消息才落库）/ 打开既有会话 / 副本摘要发送到输入框 / 新窗口打开 / 资源管理器打开 / 删除（运行中拒绝、未提交确认、未合并提醒三重守卫）/ 清理失效记录；会话头部 ⎇ chip 标注归属与起点、单击在目录树中定位副本，删除副本后会话记录保留（chip 置灰）；CLI 不支持时自动隐藏

**手机远程会话** — Z.ai 手机 App 可远程查看与操控桌面 IDE 内的会话：任务列表、模型选择、设备命名全链路打通，支持 HTTP 代理环境接入

**IDE 集成** — 项目视图 / 编辑器标签右键发送文件、编辑器右键发送选中代码到输入框（Ctrl+Alt+K）、复制选区引用（路径 + 行号）；文件、记忆、技能、MCP 配置均可一键在编辑器打开

**输入增强** — `@` 引用文件（chip + 补全，粘贴绝对路径或从系统拖入文件自动转 chip，支持文件夹）、`$` 技能提及（与 `/` 斜杠并列的第二种技能入口，同名技能按来源折叠去重）、当前文件上下文 chip（实时跟随编辑器打开的文件与选区，勾选后随消息隐式携带、气泡只显示手打原文）、`/` 调用技能、长文本粘贴折叠、输入历史回溯与前缀幽灵补全（Tab 采纳）

**多语言** — 简体中文 / English / 日本語 / 한국어 / 繁體中文，跟随 IDE 界面语言自动切换

## 界面预览

**内嵌浏览器 · browser-use 宿主（复刻 ZCode 客户端的亮点能力）**

![内嵌浏览器：编辑器 / AI 会话 / 内嵌浏览器三栏同屏，浏览器里是本插件仓库页](docs/screenshots/embedded-browser.png)

Header 地球按钮在聊天区右侧展开浏览器分栏（上图为完整 IDE：编辑器、AI 会话、内嵌浏览器三栏同屏）：工具条带后退 / 前进 / 刷新 / 地址栏 / 自由尺寸 / DevTools / 外部打开，多 tab 全局共享、跨会话沿用，宽度可拖拽调整、收起后页面保留。

它不只是一个内置浏览器——插件实现了 ZCode app-server 的 **browser-use 宿主协议**（`interaction/browserList` / `browserExecute` 反向请求），AI 调用 browser-use 工具时**零配置**落到这方 JCEF 浏览器执行：

- **导航与采集**：newTab / navigate / screenshot / evaluate，截图直接回传模型
- **playwright 定位器透传**：getByRole / getByText / label / testid / and / or / nth / css 链等选择器引擎，ARIA 树 DOM 快照供 AI 读取
- **CUA 鼠标键盘**：坐标点击 / 输入 / 拖拽 / 滚动 / 组合按键，JS 对话框自动挂起处理
- **tab 生命周期**：markDeliverable / markHandoff / finalize 标记与回读，tab.close 真关闭
- **自由尺寸**：DevTools 设备工具栏形态——虚拟屏居中信箱、缩放档、尺寸持久化
- playwright 能力不可用时，AI 可用 title / get_visible_dom / screenshot 组合**优雅降级**，链路始终可用
- **可选 Chrome/Edge 扩展桥**：默认仍使用零配置 JCEF；用户安装本插件随附的 MV3 扩展后，可明确认领自己的浏览器标签，复用现有登录态。认领后 AI 可操作该页面；可随时交还，用户取消 Chrome 调试时插件不会自动重连

> 上图中浏览器分栏打开的是本插件仓库页；截图、DOM 读取、GUI 验收等操作全程可由 AI 通过 browser-use 自驱完成。Chrome/Edge 扩展桥需用户从「智能操作 → 浏览器」设置页解包并手动加载。

**对话与过程可视**（以下截图取自真实 IDE 与真实会话，演示数据）

| 流式生成中：思考块 / 子代理卡实时计数 / 停止按钮 | 完整会话：工具组卡 / 进程列表 / AI 总结 / 逐轮文件更改条一键撤销 |
| :---: | :---: |
| ![流式生成中](docs/screenshots/streaming.png) | ![完整会话](docs/screenshots/chat-main.png) |
| **子代理执行过程弹窗：任务指令 / 工具调用 / 总结** | **子代理最终报告弹窗：Markdown 全文阅读，可与过程弹窗互切** |
| ![子代理执行过程](docs/screenshots/subagent-detail.png) | ![子代理最终报告](docs/screenshots/subagent-report.png) |

| **计划模式审批（ExitPlanMode）：计划全文停靠输入框上方，<br>批准 / 拒绝 / 输入意见继续完善计划，等待不限时** | **AskUserQuestion 交互弹窗：底部停靠、等待不限时、<br>回答后回合内可回看** |
| :---: | :---: |
| ![计划模式审批](docs/screenshots/plan-mode.png) | ![AskUserQuestion 交互弹窗](docs/screenshots/ask-dialog.png) |

**目标模式（/goal 自动多轮推进）**

| 多轮推进中：每轮校验分隔卡（未通过 → 下一步行动）+ 目标卡轮次 / 用时 / 校验中 | 全部轮次完成：最终校验通过，目标卡转完成态 |
| :---: | :---: |
| ![目标模式运行中](docs/screenshots/goal-processing.png) | ![目标模式完成](docs/screenshots/goal-done.png) |

**定时任务 · 手机远程 · 运行时控制 · 电脑控制**

| 定时发送手动创建（预设时间或快捷档，可指定模型 / 新会话执行） | AI 创建定时任务（执行卡片 + 到点前排队预览，可立即 / 编辑 / 取消） |
| :---: | :---: |
| ![定时发送手动创建](docs/screenshots/scheduled-send.png) | ![AI 创建定时任务](docs/screenshots/scheduled-task.png) |
| **手机远程配对：手机 App 扫码即连，远程查看与操控桌面会话（配对凭据已打码）** | **模型切换下拉：渠道分组，标注已选 / 默认，附管理渠道入口** |
| ![手机远程配对](docs/screenshots/remote-pairing.png) | ![模型切换下拉](docs/screenshots/model-switcher.png) |
| **电脑控制：AI 列窗口 → 开始菜单开记事本 → 输入文本，<br>动作卡附执行后截图缩略图，输入框「电脑操作」一键开启** | **点开动作卡缩略图：截图全屏预览（滚轮缩放 / 拖拽平移）** |
| ![电脑控制](docs/screenshots/computer-use.png) | ![电脑控制截图预览](docs/screenshots/computer-use-preview.png) |

**多工作区**

| 多标签并行会话：目录色块标签（实心=有会话 / 空心=空标签），标题徽标同步目录配色 | 历史会话按目录 chips 分组：chips 常驻可拖动排序，配色一眼可辨 |
| :---: | :---: |
| ![多标签工作区](docs/screenshots/multi-workspace-tabs.png) | ![历史目录chips](docs/screenshots/history-directory-chips.png) |

| **会话标签弹出独立窗口：与主窗多标签并存（同时限一个），适合双屏监督；关闭独立窗自动搬回主窗** |
| :---: |
| ![会话标签弹出为独立窗口，与主窗并排使用](docs/screenshots/session-detach-window.png) |

**Worktree 副本隔离（AI 在独立副本干活，合并回原分支）**

待命页开启 Worktree 开关即建副本会话（detached 游离副本，原目录不动）；项目树 **ZCGUIWorktrees** 节点集中管理：变更树内展开、双击看 diff、右键一站式操作。

| **待命页 Worktree 开关：输入框上方一键开启（悬浮有说明），发送首条消息即落到独立副本** | **副本会话干活：AI 新建的文件落在副本里，项目树实时汇总「1 未提交」，双击文件行看 HEAD→工作区 diff** |
| :---: | :---: |
| ![待命页 Worktree 开关](docs/screenshots/worktree-standby-toggle.png) | ![副本会话干活，项目树显示未提交改动与 diff](docs/screenshots/worktree-uncommitted.png) |
| **副本内提交：树内展开提交与文件行，悬浮显示托管根路径与源工作区** | **合并回原分支：会话里一句话委托合并，节点与提交行绿勾标识已合并** |
| ![副本内提交，变更树展开提交与文件行](docs/screenshots/worktree-commit.png) | ![合并回原分支，绿勾标识已合并](docs/screenshots/worktree-merge-back.png) |

| **右键副本节点：新建会话 / 打开既有会话 / 发送到输入框 / 新窗口 / 资源管理器 / 删除 / 清理** |
| :---: |
| ![右键副本节点菜单](docs/screenshots/worktree-context-menu.png) |

**知识库（文档收藏 · 目录与标签 · AI 检索）**

工具窗「ZC GUI 知识库」：多级目录 + 标签整理，按标题 / 标签 / 正文检索，条目可发送到对话输入框，AI 也能通过 kb_* MCP 工具检索、收录与整理。

| 知识库面板：目录树 / 标签 / 全文检索 | AI 操作知识库：检索 → 读全文 → 收录 → 更新元数据，工具卡展示检索词、命中与回执 |
| :---: | :---: |
| ![知识库：目录树、标签与全文检索，条目可发送到对话](docs/screenshots/knowledge-base.png) | ![AI 通过 MCP 工具操作知识库：检索 / 读全文 / 收录 / 更新元数据](docs/screenshots/knowledge-base-mcp.png) |

**输入增强与多任务**

| `@` 引用文件补全 | `$` 技能提及（按来源折叠） | `/` 技能调用 |
| :---: | :---: | :---: |
| ![@ 文件补全](docs/screenshots/input-at.png) | ![$ 技能提及](docs/screenshots/input-dollar.png) | ![技能补全](docs/screenshots/input-slash.png) |

| **会话列表（置顶 / 未读角标 / 搜索 / 多选删除）** | **欢迎页（待命态可预选模式与思考级别）** |
| :---: | :---: |
| ![会话列表](docs/screenshots/history.png) | ![欢迎页](docs/screenshots/welcome.png) |

**设置中心**

| 基础设置（主题 / 字体 / 语言 / 自定义配色） | 模型管理（账号直连 / 供应商预设 / 第三方启停） |
| :---: | :---: |
| ![基础设置](docs/screenshots/settings-basic.png) | ![模型管理](docs/screenshots/settings-models.png) |
| **用量查询（应用用量：本地统计 + 第三方模型明细）** | **记忆（指令 / 自动记忆管理）** |
| ![用量查询](docs/screenshots/settings-usage.png) | ![记忆](docs/screenshots/settings-memory.png) |
| **技能（三来源扫描与启用管理）** | **MCP（服务器清单 / 工具列表 / 连接日志）** |
| ![技能](docs/screenshots/settings-skills.png) | ![MCP](docs/screenshots/settings-mcp.png) |
| **进程（常驻 / 子进程 / 疑似孤立，精准查杀）** | **其他（输入历史补全与管理）** |
| ![进程管理](docs/screenshots/settings-process.png) | ![其他](docs/screenshots/settings-other.png) |

## 快速开始

```bash
# 一键清理 + 重建（推荐）：
#   清 Gradle 构建目录 + webview 缓存 → 双产物构建（多文件+sourcemap / singlefile fallback）→ buildPlugin
#   产物：intellij-plugin/build/distributions/ZC-GUI-<版本>.zip（IDE 内离线安装）
./build.sh               # 完整清理 + 重建
./build.sh --skip-clean  # 跳过清理，仅增量构建

# 或分步执行：
cd webview && npm install && npm run build && npm run build:single && cd ..
./gradlew :intellij-plugin:buildPlugin

# 或启动沙箱 IDE 直接体验
./gradlew :intellij-plugin:runIde
```

前端可脱离 IDE 独立开发（自动切换 mock 数据源）：`cd webview && npm run dev`

生产模式下插件会用内置 HttpServer（127.0.0.1 随机端口）serve 多文件产物——webview 拥有真实 origin 与 sourcemap，DevTools 中可直接看 TS/TSX 源码断点；server 启动失败时自动降级 singlefile 单文件加载。

## 远程开发（JetBrains Gateway / WSL）

支持 JetBrains Gateway 远程开发（SSH 远程主机 / WSL2），插件只装在**后端** IDE：

- 在 JetBrains Client 的 Settings → Plugins 中对 ZC GUI 选「在后端安装」，或从磁盘安装时选择后端；**前端（Client 侧）不要装副本**——双端同时安装会使面板落到前端实例，文件补全与发送功能失效（须卸载前端副本、仅保留后端安装才能恢复），参见 [issue #6](https://github.com/csuftt/zcode-jetbrains-plugin/issues/6)。
- 远程机需要具备运行条件：Node.js ≥ 18、ZCode CLI（按标准路径安装会被自动发现，如 `/opt/ZCode/app/resources/glm/zcode.cjs`；也可在插件设置 → 基础设置 → 环境中手动指定路径）与登录凭证（`~/.zcode/v2/`）。
- 已知限制：AI 浏览器工具（browser-use）依赖的 CEF 调试通道跑在前端本机，远程开发下不可用；插件已做静默降级，不再显示误报横幅。

## 工作原理

插件以子进程方式启动 ZCode 的 app-server（`node zcode.cjs app-server`），通过 stdin/stdout 上的 JSON-RPC 驱动会话；事件流按会话分发、节流批量推入 JCEF，前端 reducer 增量归约为消息树与任务 / 子代理 / 文件改动等派生状态。插件同时充当宿主，实现 app-server 下行的 browser-use 宿主协议（`interaction/browserList` / `browserExecute` 反向请求），把 AI 的浏览器工具落到内嵌 JCEF 浏览器上执行。

```mermaid
graph LR
    UI[webview React UI] <-->|"JCEF 桥（事件 16ms 批量合并）"| Plugin[Intellij 插件<br/>多标签 + JS 桥 + 内嵌浏览器]
    Plugin --> Client[protocol-client<br/>JSON-RPC 客户端]
    Client <-->|"stdio"| CLI[ZCode app-server]
    CLI --> API[Z.ai / GLM API]
    CLI -.->|"browser-use 反向请求"| Plugin
```

对 app-server 协议面（RPC 方法清单、V4 会话协议、反向请求、事件流、错误码）的整理见 [docs/zcode-appserver-protocol.md](docs/zcode-appserver-protocol.md)。


## 致谢

- **[codicon](https://microsoft.github.io/vscode-codicons/)**（MIT）— 界面图标
- **[ZCode](https://zcode.z.ai/cn)** — 本插件对接的 AI 编码服务

## 免责声明

本项目为个人开源项目，非 ZCode / Z.ai 官方产品；"ZCode"、"Zai" 名称与图标版权归其所有者所有。使用产生的费用与额度消耗由你的 ZCode 账号承担，请遵守 ZCode 服务条款。协议实现基于对 CLI app-server 接口的分析，随官方版本升级可能需要适配。

## License

[MIT](LICENSE)
