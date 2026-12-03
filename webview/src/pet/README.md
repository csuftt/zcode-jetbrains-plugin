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
- 右键菜单交回 `PetStage` 的 React 菜单（导入/设置/全员休息）

内置阵容（上游原创像素画）：GLM 小智 / Claude 蟹 / Gemini 猫 / GPT 白龙 /
DeepSeek 蓝鲸 / 迷你小蟹角（牛仔·墨镜·巫师三变体）；快捷预设：双宠经典 /
四宠同台 / 四宠+三蟹 / 五宠+三蟹。摆件 11 款（台灯、灯笼、烛火、篝火、水晶、
星光罐、仙人掌、沙漏、热咖啡、书堆、黑胶唱片），单击可切换，`-1` 档随昼夜自动。

## 状态与交互

- 相位：`thinking`（等待/审批）、`typing`（流式）、`building`（后台任务/工具）、
  `compacting`、`success`（按 `sid:turnId` 幂等庆祝一次）、`error`
- 水平漫步（随机步数、边界折返、回_home）、抛掷惯性 + 重力下落、落到同伴头上叠塔
- 轻戳/4 连击挠痒、6 连击生气、60s 打盹、悬停打招呼、16 向环视（V2 图集）
- 右键菜单：导入宠物 ZIP / 宠物设置 / 全员休息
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

内置两只原创图集宠物（ZBot / Momo）由 `webview/scripts/gen-pets.py` 程序化生成
（Pillow，64×64 逻辑像素 3x 最近邻放大），图集在 `src/assets/pets/`，作为可选
sprite 条目出现在「我的宠物」里。重画：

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
