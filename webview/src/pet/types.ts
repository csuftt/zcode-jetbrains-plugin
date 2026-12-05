/**
 * 像素宠物的公共类型。
 *
 * 精灵格式对齐 Codex 宠物图集（V1/V2），这样用户可以导入生态里现成的宠物包；
 * 内置宠物也用同一格式（自绘原创素材），渲染与交互只有一条路径。
 */

/** 宠物包来源：内置（随插件分发）或用户本地导入 */
export type PetSource = 'builtin' | 'local'

export type PetAtlasVersion = 1 | 2

/** pet.json 清单（字段名同时兼容 camelCase 与社区常见 snake_case 写法） */
export interface PetManifest {
  id: string
  displayName: string
  description?: string
  spritesheetPath: string
  spriteVersionNumber?: PetAtlasVersion
}

/** 宠物包元数据（库列表 / 配置只引用 key，不依赖图集是否已加载） */
export interface PetPackMeta {
  /** 全局唯一键：`builtin-<id>` / `local-<id>` */
  key: string
  id: string
  displayName: string
  description?: string
  source: PetSource
  version: PetAtlasVersion
  atlasName: string
  addedAt: number
}

/** 运行期宠物包：内置包带 url，本地包带 blob */
export interface PetPack extends PetPackMeta {
  url?: string
  blob?: Blob
  /** 图集里一粒像素的边长（源像素）：有声明的内置包由引擎按设备像素对齐渲染 */
  pixelSize?: number
  /** idle 行里闭眼那一帧的序号：打盹时停在这一帧（没有声明的包打盹只冒 Zzz） */
  blinkCol?: number
  /** 符号层（Zzz / 火花等）的定位基准，源像素：头部中心列、耳尖顶边 */
  symbolHead?: { cx: number; earY: number }
  /** 形变动作的专用帧，[行, 列] 是图集格坐标：dangle = 拎起悬空晃（逐格轮换）、wake = 睡醒伸懒腰、
   *  squash = 落地压扁；没有声明的包这几个形变（另有探头偷看）只靠画布变换 */
  poseFrames?: { dangle?: [number, number][]; wake?: [number, number][]; squash?: [number, number] }
  /** 打字 / 抱本的纸笔、建设的锤子落在身前地面的哪一点（源像素）：x = 纸的中线，y = 地面；
   *  dir = 面朝方向（-1 朝左、1 朝右），鹅毛笔的朝向跟着它；quillLift = 笔尖离地几格
   *  （默认 5，同原生，爪子握着；没有手的四脚宠物写低一点让笔尖落在纸上）。
   *  没声明的包按头部中心正前方、脚底线估 */
  workSpot?: { x: number; y: number; dir: -1 | 1; quillLift?: number }
}

/** 宠物姿态基底（由会话状态映射） */
export type PetBase = 'idle' | 'running' | 'waiting' | 'failed'

/** 动画名 → 图集行（前 9 行是标准九行帧表，V2 追加两行 16 向环视） */
export type PetAnimName =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review'

export interface PetFrame {
  row: number
  col: number
}

export type PetPlacement = 'composer' | 'free'

export interface PetFreePosition {
  /** 舞台左上角归一化坐标（0..1），按画布尺寸与窗口尺寸换算 */
  nx: number
  ny: number
}

/** 原生物种阵容（移植自 zcode-token-usage-statusbar 的像素伙伴）*/
export interface PetRoster {
  /** GLM 小智 */
  glm: boolean
  /** Claude 蟹 */
  clawd: boolean
  /** Gemini 猫 */
  cat: boolean
  /** GPT 白龙 */
  dragon: boolean
  /** DeepSeek 蓝鲸 */
  whale: boolean
  /** 迷你小蟹角（牛仔/墨镜/巫师三变体）*/
  mini: boolean
}

/** 宠物配置（persist kv 通道，key=zcode.pet.config） */
export interface PetConfig {
  /** 总开关；关闭后舞台上什么都不渲染 */
  enabled: boolean
  placement: PetPlacement
  /** 50–150，100 = 参考实现的默认尺寸（画布 72×78） */
  scalePercent: number
  /** 16 向环视（仅 V2 图集生效） */
  lookEnabled: boolean
  /** 悬停 300ms 打招呼 */
  hoverEnabled: boolean
  /** 舞台上可见的宠物包 key（上限 8） */
  enabledPacks: string[]
  /** 自由停放位置，key = 宠物包 key */
  freePositions: Record<string, PetFreePosition>
  /** 原生物种阵容 */
  roster: PetRoster
  /** 昼夜像素摆件 */
  habitat: boolean
  /** 摆件档位（-1 = 跟随上游默认轮换）*/
  habitatIdx: number
  /** 环视半径（px） */
  radius: number
}

/** 最近一次回合终态（PetStage 用于按 turnKey 幂等播放庆祝/失败姿态） */
export interface PetTurnOutcome {
  sessionId: string
  turnId: string | null
  kind: 'success' | 'failed'
  at: number
}