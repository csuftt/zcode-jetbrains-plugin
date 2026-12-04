# 像素宠物

输入框上沿的像素伙伴：程序化绘制 + 物理引擎，随回合状态思考/打字/庆祝/打盹，
支持水平漫步、拖拽抛掷、5 层叠塔、昼夜摆件，以及本地 Codex 图集 ZIP 导入。

## 引擎与许可

`mascot/engine.ts` 移植自 **ByteRax/zcode-token-usage-statusbar**
（https://github.com/ByteRax/zcode-token-usage-statusbar，MIT License，
Copyright (c) 2026 xhwx），保留上游的物种绘制、动作状态机、漫步/抛掷物理、
叠塔、摆件与 sprite 适配器实现，仅替换宿主/配置/存储缝：

- `setupMascotEngine(ctx)` 注入宿主元素、配置 state、宠物库客户端、右键菜单回调
- `state` = `{ mascotRoster, mascotEnabled, mascotHabitat, mascotHabIdx, lang }`
- `zuPetClient` = `mascot/petClient.ts`（把 IndexedDB 宠物库 + persist 配置投影成上游形状）
- 右键菜单交回 `PetStage` 的 React 菜单（宠物：宠物设置/隐藏这一只/全员休息；摆件：宠物设置/隐藏摆件）
- 函数体内的移植缝（均带「移植缝」注释）：舞台指纹 `zuMascotStageKey` 纳入原生阵容
  （有图集宠物在场时上游的 mode 恒为 custom，否则改阵容不重建）；预览舞台用同一指纹，
  摆件跟设置页选的款式；`zuMascotDockLift` 把底部停靠的审批弹窗当上游排队卡抬舞台；
  声明了 `pixelSize` 的内置图集按设备像素对齐渲染（`zuPetSpriteGeometry` 的 `align`）；
  原生物种跟随「大小」滑块（`zuMascotNativeGeometry`，上游只有图集宠物吃 `scalePercent`）：
  同一档位 `k/6` 缩放、100% 档取上游基准的 0.8（`ZU_MASCOT_BASE`），一格取整到整数个物理像素且偏差不超过 25%
  就按 DPR 出图（与内置同一口径）；偏差更大的档位（如 125% 缩放下的 50% 档 1.5 物理像素/格）、以及取整后
  会与相邻档位撞成同一大小的档位（如 125% 缩放下的 75% 档，偏差大的那档让位）保持上游 1× 画布
  交给 CSS 缩放，尺寸精确——各档大小严格递增，滑块没有「拖了没反应」的死区；
  `zuMascotApplyOcclusion` 把盖在宠物上面的大弹窗当遮挡区（见下「状态与交互」）

内置阵容（上游原创像素画）：GLM 小智 / Claude 蟹 / Gemini 猫 / GPT 白龙 /
DeepSeek 蓝鲸 / 迷你小蟹角（牛仔·墨镜·巫师三变体）；快捷预设：双宠经典 /
四宠同台 / 四宠+三蟹 / 五宠+三蟹。摆件 11 款（台灯、灯笼、烛火、篝火、水晶、
星光罐、仙人掌、沙漏、热咖啡、书堆、黑胶唱片），单击可切换，右键可隐藏（关掉设置里的
「昼夜像素摆件」开关），`-1` 档随昼夜自动。

## 状态与交互

- 相位：`thinking`（等待/审批）、`typing`（流式）、`building`（后台任务/工具）、
  `compacting`、`success`（按 `sid:turnId` 幂等庆祝一次）、`error`
- 水平漫步（随机步数、边界折返、回_home）、抛掷惯性 + 重力下落、落到同伴头上叠塔
- 轻戳/4 连击挠痒、6 连击生气、60s 打盹、悬停打招呼、16 向环视（V2 图集）
- 右键菜单：宠物设置 / 隐藏这一只 / 全员休息（导入入口只留在设置页）；摆件：宠物设置 / 隐藏摆件
- 「大小」滑块（50%~150%）对所有宠物生效：档位 `k = clamp(round(pct*6/100), 3, 9)`，相对 100% 缩放 `k/6`；
  原生伙伴的 100% 档是上游基准（`ZU_MASCOT_PX = 3`）的 0.8（`ZU_MASCOT_BASE`），125% 缩放下每格正好 3 物理像素
- 宠物停靠在输入卡上沿时，输入区在状态卡（进程/任务/文件）与输入卡之间给宠物让出站位（`pet/dock.ts` 算高度，
  InputBox 写 `--pet-dock-clearance`，随滑块档位变），宠物不挡卡片
- 大弹窗盖住宠物：`#root` 带字号缩放 transform、是独立层叠上下文，页面内渲染的弹窗 z-index 再高也压不过
  挂在 body 的宠物层，所以反过来做——`zuMascotApplyOcclusion` 每拍把 `ZU_MASCOT_OCCLUDER_SEL` 的矩形当遮挡区
  （子代理详情/报告、计划全文预览、文件变更、调用轨迹、确认框、大图、Mermaid 放大、版本更新、配对、询问回顾，
  以及模型/智能体/权限模式/思考深度下拉、@引用、/斜杠、定时任务面板、上下文用量气泡），相交的宠物和摆件加
  `is-occluded`（不画、不吃指针），范围外照常；两向交错不到 6px 只算擦边。停靠在输入框上沿的询问 / 权限审批 /
  计划审批不在其列（走抬舞台）。以后有新的弹窗要盖宠物，往选择器里加一项；纯函数 `mascotOccluderRects` /
  `mascotRectHits` 的单测在 `test/pet-occlusion.spec.ts`
- 底部停靠的审批弹窗（询问 / 计划审批 / 权限审批）出现时，舞台抬到弹窗上沿（留 4px，
  收起成横条就跟到横条上方），弹窗关闭后落回输入框上沿；升降带过渡。上沿离窗口顶不足
  一个舞台高（56px）时没有落脚处，沿用上游 `liftHidden` 隐藏
- 设置页「全状态实时预览」挂的是引擎自带的预览舞台（`mascotMountPreview`，与正式舞台同一套
  绘制）：原生阵容 + 已启用图集宠物 + 昼夜摆件，30 个姿态按钮，可轻戳/拖拽叠塔；阵容排不开时
  整舞台等比缩小，保证全部可见
- 系统「减少动态效果」下关闭漫步/抛掷/彩蛋，只保留静态帧

## Codex 图集导入

与社区 Codex 宠物（awesome-codex-pet / Petdex）互通：

- 画布 1536 宽、8 列，格 **192×208**
- V1 = 1536×1872（9 行），V2 = 1536×2288（11 行；多出的两行是 16 向环视）
- 行序：`idle / 右跑 / 左跑 / 挥手 / 跳跃 / 失败 / 等待 / 工作 / 庆祝 / 环视 0-7 / 环视 8-15`
- 脚底锚点 `(100,182)`；缩放 `k/16`，`k = clamp(round(pct*6/100), 3, 9)`

只接受单个宠物包：`pet.json`（或 `petjson.json` / `petjson-v2.json`）+ 图集
（`spritesheet.webp|png` / `sprite.webp` / `sprite-v2.webp`），根目录或单一顶层目录布局。
校验：ZIP 结构/条目数/压缩比/CRC、清单字段与 id、图集尺寸与声明版本、PNG/WebP 头与
动画位、`createImageBitmap` 真实解码。上限：ZIP 16 MiB、包 50 个、素材总量 128 MiB、
同台 16 只。

选择入口在 JCEF 内走 Java 原生文件选择器（`petImportZip`，分块 base64 回推），
webview 不接触路径；dev 浏览器退回 `<input type=file>`。素材存 IndexedDB
（`zcode-pet-assets`），配置存 persist kv（`zcode.pet.config`）。

内置原创图集宠物（ZBot / Gooey）由 `webview/scripts/gen-pets.py` 程序化生成
（Pillow）：48×52 字符画直接铺进 192×208 的格，一粒 = 4 源像素，100% 档 1.5 css px，是原生伙伴
（`ZU_MASCOT_PX = 3`）的一半；部件分层自动描 1 粒边、倒角提亮压暗。包上声明 `pixelSize: 4`，
引擎按设备像素对齐渲染：一粒取整到整数个物理像素、画布按 DPR 出图，系统缩放 125% / 150% 这类
非整数倍下也不会出宽窄不一的碎像素（第三方包不声明，走上游原口径）。图集走无损 WebP
（像素画走有损描边会出毛边，无损反而只有几 KB），在 `src/assets/pets/`，作为可选 sprite 条目
出现在「我的宠物」里。「我的宠物」缩略图按 idle 首帧的不透明包围盒裁切。重画：

```bash
python -I webview/scripts/gen-pets.py
# 产物在 G:/tmp/petgen/out（脚本顶部 OUT_DIR），确认后拷回 src/assets/pets/
```

## 代码落点

| 文件 | 职责 |
|---|---|
| `mascot/engine.ts` | 上游 MIT 引擎（物种绘制/动作/物理/叠塔/摆件/sprite 适配器）+ 宿主缝 |
| `mascot/petClient.ts` | 引擎宠物库客户端：IndexedDB 包 + persist 配置 → 上游形状 |
| `atlas.ts` | 图集格式常量、几何、清单校验、图片头嗅探（导入校验用） |
| `zip.ts` | 零依赖 ZIP 读取（central directory、CRC、deflate-raw） |
| `packs.ts` | 内置包、IndexedDB 素材库、导入/解码缓存 |
| `petConfig.ts` | persist kv 配置（阵容/摆件/行为）+ 变更事件 |
| `PetStage.tsx` | 宿主定位、引擎生命周期、会话相位、右键菜单 |
| `PetSettings.tsx` | 设置 → 宠物页（阵容/预设/摆件/我的宠物） |
| `petZipPicker.ts` | JCEF 原生选择器 ↔ 分块回推组装 |
| `animator.ts` / `render.ts` | 旧图集动画器与绘制（现在只给单测/缩略图用） |

单测：`webview/test/pet.spec.ts`（图集/清单/ZIP/旧动画器）。
