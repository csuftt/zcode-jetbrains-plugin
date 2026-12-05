"""Generate the built-in ZCode pet atlases (Pane cat, Zippy duck, Pelican on a bicycle).

Codex pet atlas V2: 1536x2288, 8 columns x 11 rows, cell 192x208.
Rows: idle, run-right, run-left, waving, jumping, failed, waiting, running,
review, gaze(8 dirs), gaze(next 8 dirs).
Pane: 48x52 grid, one art pixel = ART_PX(3) source pixels -- 0.75x of the
first large draft, so it sits at the same size as the native mascots.
Zippy / Pelican: finer grain, 96x104 grid at 2 source pixels per art pixel
(fills the cell).

Run:  python -I webview/scripts/gen-pets.py     (output goes to OUT_DIR)
"""
from __future__ import annotations

import math
import os

from PIL import Image

CELL_W, CELL_H = 192, 208
COLS, ROWS = 8, 11
GPX = 4  # 包上声明的 pixelSize：引擎按 4 源像素的粒度把一格对齐到设备像素
ART_PX = 3  # 一粒画成几个源像素：大稿的 0.75 倍（用户 12-04：用原稿，只整体缩小）
GW, GH = CELL_W // GPX, CELL_H // GPX
GROUND = 182 // GPX
# 48x52 网格按 ART_PX 铺进 192x208 的格；平移量让脚底锚点 (100,182) 与 4 倍稿对齐
OFF_X = 25  # 100 - 25 * 3
OFF_Y = 46  # 184 - 46 * 3：脚底行 46 的底边仍落在源像素 184
OUT_DIR = r"G:\tmp\petgen\out"

ATLAS_ROWS = ["idle", "run-right", "run-left", "waving", "jumping",
              "failed", "waiting", "running", "review", "gaze"]
GAZE_ROW2 = 10

GAZE_DIRS = []
for n in range(16):
    ang = n * (2 * math.pi / 16)
    GAZE_DIRS.append((round(math.sin(ang)), round(-math.cos(ang))))


# ------------------------------------------------------------------ helpers
def new_grid(w=GW, h=GH):
    return [["."] * w for _ in range(h)]


# 网格函数的边界一律取自画格本身：Pane / Zippy 是 48x52，鹈鹕是 96x104
def put(cv, x, y, ch):
    if 0 <= y < len(cv) and 0 <= x < len(cv[y]):
        cv[y][x] = ch


def rect(cv, x, y, w, h, ch):
    for yy in range(y, y + h):
        for xx in range(x, x + w):
            put(cv, xx, yy, ch)


def blit(cv, rows, x, y):
    for j, row in enumerate(rows):
        for i, ch in enumerate(row):
            if ch != ".":
                put(cv, x + i, y + j, ch)


def ell(cv, cx, cy, rx, ry, ch):
    for y in range(len(cv)):
        for x in range(len(cv[0])):
            dx = (x + 0.5 - cx) / rx
            dy = (y + 0.5 - cy) / ry
            if dx * dx + dy * dy <= 1.0001:
                cv[y][x] = ch


def rrect(cv, x, y, w, h, r, ch):
    for yy in range(h):
        d = min(yy, h - 1 - yy)
        inset = 0
        if d < r:
            inset = r - round(math.sqrt(max(0.0, r * r - (r - d) ** 2)))
        for xx in range(x + inset, x + w - inset):
            put(cv, xx, y + yy, ch)


def outline(cv, ch, solid):
    h, w = len(cv), len(cv[0])
    add = []
    for y in range(h):
        for x in range(w):
            if cv[y][x] != ".":
                continue
            near = False
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    nx, ny = x + dx, y + dy
                    if (dx or dy) and 0 <= nx < w and 0 <= ny < h and cv[ny][nx] in solid:
                        near = True
                        break
                if near:
                    break
            if near:
                add.append((x, y))
    for x, y in add:
        cv[y][x] = ch


def shade(cv, light, dark, solid):
    edits = []
    for y in range(len(cv)):
        for x in range(len(cv[0])):
            c = cv[y][x]
            if c not in solid:
                continue
            above = cv[y - 1][x] if y > 0 else "."
            below = cv[y + 1][x] if y < len(cv) - 1 else "."
            if c in light and above not in solid:
                edits.append((x, y, light[c]))
            elif c in dark and below not in solid:
                edits.append((x, y, dark[c]))
    for x, y, c in edits:
        cv[y][x] = c


def shadow_row(cv, x0, x1, ch="h", row=GROUND):
    for x in range(x0, x1 + 1):
        if cv[row][x] == ".":
            cv[row][x] = ch


def smile4(cv, x, y, ch):
    put(cv, x, y, ch)
    put(cv, x + 3, y, ch)
    put(cv, x + 1, y + 1, ch)
    put(cv, x + 2, y + 1, ch)


ZC_Z = ["ZZZZ", "...Z", "..Z.", ".Z..", "ZZZZ"]
ZC_C = [".CCC", "CC..", "CC..", "CC..", ".CCC"]


def draw_zc(cv, x, y, ch):
    for j, row in enumerate(ZC_Z):
        for i, c in enumerate(row):
            if c == "Z":
                put(cv, x + i, y + j, ch)
    for j, row in enumerate(ZC_C):
        for i, c in enumerate(row):
            if c == "C":
                put(cv, x + 6 + i, y + j, ch)


def thick_line(cv, x0, y0, x1, y1, r, ch):
    ax, ay = x0 + 0.5, y0 + 0.5
    bx, by = x1 + 0.5, y1 + 0.5
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    for y in range(len(cv)):
        for x in range(len(cv[0])):
            px, py = x + 0.5, y + 0.5
            t = 0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
            if math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= r:
                cv[y][x] = ch


def seg(cv, x0, y0, x1, y1, ch):
    """1px line between float points (13.5 = column 13)."""
    x0, y0, x1, y1 = int(x0), int(y0), int(x1), int(y1)
    dx, dy = abs(x1 - x0), -abs(y1 - y0)
    sx, sy = (1 if x0 < x1 else -1), (1 if y0 < y1 else -1)
    err = dx + dy
    while True:
        put(cv, x0, y0, ch)
        if x0 == x1 and y0 == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x0 += sx
        if e2 <= dx:
            err += dx
            y0 += sy


def ftube(cv, x0, y0, x1, y1, r, ch):
    """round-capped thick segment between float points."""
    dx, dy = x1 - x0, y1 - y0
    l2 = dx * dx + dy * dy
    for y in range(max(0, int(min(y0, y1) - r - 1)), min(len(cv), int(max(y0, y1) + r + 2))):
        for x in range(max(0, int(min(x0, x1) - r - 1)), min(len(cv[0]), int(max(x0, x1) + r + 2))):
            px, py = x + 0.5, y + 0.5
            t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - x0) * dx + (py - y0) * dy) / l2))
            if math.hypot(px - (x0 + t * dx), py - (y0 + t * dy)) <= r:
                cv[y][x] = ch


def hline(cv, x0, x1, y, ch):
    for x in range(x0, x1 + 1):
        put(cv, x, y, ch)


def shift_grid(cv, dy):
    if not dy:
        return cv
    out = new_grid(len(cv[0]), len(cv))
    for y, row in enumerate(cv):
        if 0 <= y + dy < len(cv):
            out[y + dy] = row
    return out


def draw_print(cv, x, y, kind, ch, phase=0):
    """Chest/belly print: 10x5 area at (x, y)."""
    if kind == "zc":
        draw_zc(cv, x, y, ch)
    elif kind == "check":
        for i, j in ((2, 2), (3, 3), (4, 2), (5, 1), (6, 0)):
            put(cv, x + i, y + j, ch)
    elif kind == "x":
        for i in range(5):
            put(cv, x + 3 + i, y + i, ch)
            put(cv, x + 7 - i, y + i, ch)
    elif kind == "dots":
        n = 1 + phase % 3
        for i in range(n):
            rect(cv, x + 3 + i * 3, y + 2, 2, 2, ch)
    elif kind == "code":
        lines = [(0, 5), (2, 6), (1, 4), (3, 5)]
        for slot in range(3):
            ind, ln = lines[(slot + phase) % len(lines)]
            rect(cv, x + ind, y + 1 + slot * 2, ln, 1, ch)
    else:
        draw_zc(cv, x, y, ch)


def render(cv, pal, off_y=OFF_Y, off_x=OFF_X, apx=ART_PX):
    h, w = len(cv), len(cv[0])
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    for y in range(h):
        for x in range(w):
            c = pal.get(cv[y][x])
            if c:
                img.putpixel((x, y), c)
    cell = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
    cell.alpha_composite(
        img.resize((w * apx, h * apx), Image.NEAREST), (off_x, off_y)
    )
    return cell


# ==================================================================== Pane
PAL_PANE = {
    "o": (15, 23, 42, 255),
    "F": (248, 250, 252, 255),
    "G": (255, 255, 255, 255),
    "f": (203, 213, 225, 255),
    "W": (255, 255, 255, 255),
    "T": (99, 102, 241, 255),
    "t": (129, 140, 248, 255),
    "l": (165, 180, 252, 255),
    "U": (79, 70, 229, 255),
    "I": (129, 140, 248, 255),
    "E": (249, 168, 212, 255),
    "V": (16, 185, 129, 255),
    "v": (6, 78, 59, 255),
    "K": (30, 27, 75, 255),
    "N": (251, 113, 133, 255),
    "P": (253, 164, 175, 255),
    "g": (148, 163, 184, 255),
    "Y": (250, 204, 21, 255),
    "B": (125, 211, 252, 255),
    "R": (248, 113, 113, 255),
    "J": (74, 222, 128, 255),
    "h": (15, 23, 42, 46),
}

PANE_HEAD = [
    (21, [(18, 20), (31, 32)]),
    (22, [(17, 21), (30, 32)]),
    (23, [(16, 22), (28, 33)]),
    (24, [(16, 22), (21, 28), (27, 33)]),
    (25, [(16, 33)]),
    (26, [(16, 33)]),
    (27, [(16, 33)]),
    (28, [(16, 33)]),
    (29, [(16, 33)]),
    (30, [(16, 33)]),
    (31, [(16, 33)]),
    (32, [(17, 32)]),
    (33, [(17, 32)]),
    (34, [(18, 31)]),
    (35, [(19, 30)]),
    (36, [(21, 28)]),
]

def pane_eye(cv, x, y, gaze=(0, 0)):
    gx, gy = gaze
    blit(cv, [".VVV.", "VWvVV", "VVvVV", "VVvVV", ".VVV."], x + gx, y + gy)


def pane_face(cv, pose, hx, hy):
    kind = pose.get("eyes", "open")
    gaze = pose.get("gaze", (0, 0))
    ex, ey = 18 + hx, 27 + hy
    if kind in ("open", "wide"):
        pane_eye(cv, ex, ey, gaze)
        pane_eye(cv, ex + 9, ey, gaze)
        if kind == "wide":
            # 惊讶眼：瞳孔缩成一点、眼白露出来
            blit(cv, [".VVV.", "VWWVV", "VWvVV", "VVvVV", ".VVV."], ex + gaze[0], ey + gaze[1])
            blit(cv, [".VVV.", "VWWVV", "VWvVV", "VVvVV", ".VVV."], ex + 9 + gaze[0], ey + gaze[1])
    elif kind == "half":
        # 睡眼惺忪：眼睛只剩下面两行，上头一道眼皮
        for x in (ex, ex + 9):
            blit(cv, ["KKKK", "KvvK"], x + 1, ey + 3)
    elif kind == "blink":
        rect(cv, ex + 1, ey + 2, 3, 1, "K")
        rect(cv, ex + 10, ey + 2, 3, 1, "K")
    elif kind == "happy":
        rect(cv, ex + 1, ey + 1, 3, 1, "K")
        put(cv, ex, ey + 2, "K")
        put(cv, ex + 4, ey + 2, "K")
        rect(cv, ex + 10, ey + 1, 3, 1, "K")
        put(cv, ex + 9, ey + 2, "K")
        put(cv, ex + 13, ey + 2, "K")
    elif kind == "squint":
        blit(cv, ["K..", ".K.", "K.."], ex + 1, ey + 1)
        blit(cv, ["..K", ".K.", "..K"], ex + 11, ey + 1)
    put(cv, 24 + hx, 33 + hy, "N")
    put(cv, 25 + hx, 33 + hy, "N")
    mouth = pose.get("mouth", "smile")
    if mouth == "smile":
        smile4(cv, 23 + hx, 34 + hy, "K")
    elif mouth == "line":
        rect(cv, 24 + hx, 35 + hy, 2, 1, "K")
    elif mouth == "open":
        blit(cv, [".KK.", "K..K", ".KK."], 23 + hx, 34 + hy)
    rect(cv, 17 + hx, 32 + hy, 2, 1, "P")
    rect(cv, 31 + hx, 32 + hy, 2, 1, "P")
    rect(cv, 13 + hx, 30 + hy, 3, 1, "g")
    rect(cv, 34 + hx, 30 + hy, 3, 1, "g")
    rect(cv, 13 + hx, 32 + hy, 3, 1, "g")
    rect(cv, 34 + hx, 32 + hy, 3, 1, "g")


def fx_pane(cv, kind, phase, dy):
    if kind == "confetti":
        pts = [(10, 17), (24, 14), (34, 18), (6, 23), (30, 22), (16, 13), (27, 12),
               (39, 16)]
        cols = ["Y", "P", "B", "R", "J"]
        for i, (x, y) in enumerate(pts):
            if (i + phase) % 3 != 2:
                rect(cv, x, y + dy + (phase % 2), 2, 2, cols[i % len(cols)])


# 走路姿态（头朝左，身体和尾巴在右）：定稿的头部整体挪到左边，身子换成四脚侧身。
# 脚底仍在第 44 行（源像素 184），和站立版同一落点。
PANE_HX, PANE_HY = -9, -2  # PANE_HEAD 的 21..36 行落到位图 19..34 行
LEG_TOP = 38  # 腿从身体底下长出来的行
GROUND = 44  # 脚底 / 阴影行
PRINT_AT = (28, 34)  # 毛衣印花左上角，10x4

PANE_BODY = [  # (row, c0, c1)：拱背圆臀，前胸收在下巴后面；顶边压在右胡须下一行
    (32, 22, 35), (33, 20, 37), (34, 19, 38), (35, 19, 39), (36, 19, 39),
    (37, 19, 38), (38, 18, 37), (39, 19, 35),
]

TAIL_UP = [  # 竖尾：从臀部竖起，顶上打个小弯
    (22, 36, 38, "I"), (23, 38, 39, "I"), (24, 39, 40, "I"), (25, 39, 40, "I"),
    (26, 39, 40, "F"), (27, 39, 40, "F"), (28, 39, 40, "F"), (29, 39, 40, "F"),
    (30, 38, 40, "F"), (31, 37, 39, "F"), (32, 36, 39, "F"),
]
TAIL_DROOP = [  # 失败：尾巴垂在屁股后面
    (31, 36, 39, "F"), (32, 37, 39, "F"), (33, 38, 40, "F"), (34, 38, 40, "F"),
    (35, 38, 40, "F"), (36, 38, 40, "I"), (37, 38, 40, "I"), (38, 38, 40, "I"),
    (39, 38, 40, "I"),
]

LEGS = {"nf": 22, "ff": 26, "fh": 31, "nh": 34}  # 近前 / 远前 / 远后 / 近后腿的列
STAND = {"nf": (0, 0), "ff": (0, 0), "fh": (0, 0), "nh": (0, 0)}
TUCK = {"nf": (0, -2), "ff": (0, -2), "fh": (0, -2), "nh": (0, -2)}
WALK = [  # 对角腿成组迈步：近前爪 + 远后腿在前，再换另一组
    {"nf": (-1, -1), "ff": (1, 0), "fh": (-1, 0), "nh": (1, 0)},
    STAND,
    {"nf": (1, 0), "ff": (-1, -1), "fh": (1, 0), "nh": (-1, -1)},
    STAND,
]

ZC4_Z = ["ZZZZ", "...Z", "..Z.", "ZZZZ"]
ZC4_C = [".CCC", "CC..", "CC..", ".CCC"]


def draw_print4(cv, x, y, kind, ch, phase=0):
    """毛衣印花，10x4 区域（侧身的身子只有 4 行可用）。"""
    if kind == "check":
        for i, j in ((1, 1), (2, 2), (3, 1), (4, 0), (5, 0), (6, 0)):
            put(cv, x + i, y + j, ch)
    elif kind == "x":
        for i, j in ((0, 0), (3, 0), (1, 1), (2, 1), (0, 3), (3, 3)):
            put(cv, x + 3 + i, y + j, ch)
    elif kind == "dots":
        for i in range(1 + phase % 3):
            rect(cv, x + 2 + i * 3, y + 1, 2, 2, ch)
    elif kind == "code":
        lines = [(0, 5), (2, 6), (1, 4), (3, 5)]
        for slot in range(2):
            ind, ln = lines[(slot + phase) % len(lines)]
            rect(cv, x + ind, y + slot * 2, ln, 1, ch)
    else:
        for j, row in enumerate(ZC4_Z):
            for i, c in enumerate(row):
                if c == "Z":
                    put(cv, x + i, y + j, ch)
        for j, row in enumerate(ZC4_C):
            for i, c in enumerate(row):
                if c == "C":
                    put(cv, x + 5 + i, y + j, ch)


def pane_leg(cv, leg, dx, lift, ch, sleeve, dy, kink=0):
    """2 格宽的腿 + 3 格宽 2 行的爪子。dy<0 整条腿跟着身子离地，dy>0 身子下蹲、
    爪子留在地上；kink 让下半截往后错 1 格当飞节；lift<0 = 这只爪子抬着。"""
    x = LEGS[leg] + dx
    top = LEG_TOP + dy
    for r in range(top, GROUND - 1 + min(dy, 0) + lift):
        k = kink if r >= top + 2 else 0
        c = sleeve if (sleeve and r < top + 2) else ch
        put(cv, x + k, r, c)
        put(cv, x + k + 1, r, c)
    for r in (GROUND - 1 + min(dy, 0) + lift, GROUND + min(dy, 0) + lift):
        for px in range(x - 1 + kink, x + 2 + kink):
            put(cv, px, r, ch)


def pane_leg_long(cv, x, top, ch, kink=0):
    """从更高的身子底下长到地面的腿（伸懒腰时后腿绷直）。"""
    for r in range(top, GROUND - 1):
        k = kink if r >= LEG_TOP else 0
        put(cv, x + k, r, ch)
        put(cv, x + k + 1, r, ch)
    for r in (GROUND - 1, GROUND):
        for px in range(x - 1 + kink, x + 2 + kink):
            put(cv, px, r, ch)


def pane_bow_offset(x, bow):
    """伸懒腰：前身压低、后身抬高的斜度（列 x 相对身子的行偏移）。"""
    return round(bow * (1 - 2 * (x - 18) / 21.0))


def pane_head(cv, hx, hy, ears):
    rows = PANE_HEAD if ears != "airplane" else \
        [(23, [(13, 22), (27, 36)]), (24, [(15, 33)])] + PANE_HEAD[4:]
    for y, spans in rows:
        for x0, x1 in spans:
            for x in range(x0, x1 + 1):
                put(cv, x + hx, y + hy, "F")
    if ears == "airplane":
        return
    for x in (15, 34):
        put(cv, x + hx, 30 + hy, "F")
        put(cv, x + hx, 31 + hy, "F")
    for x, y in ((19, 21), (18, 22), (19, 22), (18, 23), (19, 23), (20, 23), (17, 23)):
        put(cv, x + hx, y + hy, "E")
    for x, y in ((30, 22), (31, 22), (29, 23), (30, 23), (31, 23)):
        put(cv, x + hx, y + hy, "E")


def mirror_grid(cv):
    """绕脚底锚点列（第 25 列）左右翻转整张网格（朝右跑用）：x -> 49 - x。"""
    out = new_grid()
    for y in range(GH):
        for x in range(GW):
            v = cv[y][x]
            if v != "." and 0 <= 49 - x < GW:
                out[y][49 - x] = v
    return out


def draw_pane(pose) -> Image.Image:
    dy = pose.get("dy", 0)
    hx = pose.get("hx", 0) + PANE_HX
    hy = dy + PANE_HY
    cv = new_grid()

    tail = TAIL_UP if pose.get("tail_shape", "up") == "up" else TAIL_DROOP
    wag = pose.get("tail", 0)
    bow = pose.get("bow", 0)  # 伸懒腰：>0 时前身压低、后身抬高
    tdy = dy + pose.get("tail_dy", 0) - bow
    for i, (y, x0, x1, ch) in enumerate(tail):
        off = wag if i <= 5 else 0
        for x in range(x0 + off, x1 + off + 1):
            put(cv, x, y + tdy, ch)

    legs = pose.get("legs", STAND)
    if bow:
        # 前腿跟着压低的前身、往前伸；后腿从抬高的屁股底下绷到地面
        pane_leg(cv, "ff", legs["ff"][0], 0, "f", "U",
                 pane_bow_offset(LEGS["ff"] + 1, bow))
        pane_leg_long(cv, LEGS["fh"] + legs["fh"][0],
                      LEG_TOP + pane_bow_offset(LEGS["fh"] + 1, bow), "f", kink=1)
        pane_leg_long(cv, LEGS["nh"] + legs["nh"][0],
                      LEG_TOP + pane_bow_offset(LEGS["nh"] + 1, bow), "F", kink=1)
        pane_leg(cv, "nf", legs["nf"][0], 0, "F", "T",
                 pane_bow_offset(LEGS["nf"] + 1, bow))
    else:
        pane_leg(cv, "ff", *legs["ff"], "f", "U", dy)
        pane_leg(cv, "fh", *legs["fh"], "f", None, dy, kink=1)
        pane_leg(cv, "nh", *legs["nh"], "F", None, dy, kink=1)
        if pose.get("front", "down") != "wave":
            pane_leg(cv, "nf", *legs["nf"], "F", "T", dy)

    for y, x0, x1 in PANE_BODY:
        for x in range(x0, x1 + 1):
            put(cv, x, y + dy + (pane_bow_offset(x, bow) if bow else 0), "T")
    if bow:
        # 印花整体跟着身子的中段挪，不逐列错开（逐列错会把 ZC 剪碎）
        draw_print4(cv, PRINT_AT[0],
                    PRINT_AT[1] + dy + pane_bow_offset(PRINT_AT[0] + 5, bow),
                    pose.get("print", "zc"), "W", pose.get("print_phase", 0))
    else:
        draw_print4(cv, PRINT_AT[0], PRINT_AT[1] + dy, pose.get("print", "zc"), "W",
                    pose.get("print_phase", 0))
    if not bow and pose.get("front", "down") == "wave":  # 抬起近侧前爪打招呼
        for r in range(33 + dy, 38 + dy):
            put(cv, 22, r, "F")
            put(cv, 23, r, "F")
        for r in (33 + dy, 34 + dy):
            for x in range(21, 24):
                put(cv, x, r, "F")

    pane_head(cv, hx + (bow and -1), hy + bow, pose.get("ears", "stand"))

    solid = {"F", "T", "t", "l", "I", "W", "G", "U", "f", "E", "V", "v"}
    shade(cv, {"F": "G", "T": "l", "t": "l"}, {"F": "f", "T": "U", "t": "U"}, solid)
    outline(cv, "o", solid)
    pane_face(cv, pose, hx, hy)

    if pose.get("fx"):
        fx_pane(cv, pose["fx"][0], pose["fx"][1], dy)
    if pose.get("shadow", True):
        shadow_row(cv, 12, 42, row=GROUND)
    if pose.get("mirror"):
        # 毛衣上的字不能跟着反：擦掉镜像过去的印花，在镜像后的位置正着再画一遍
        cv = mirror_grid(cv)
        mx = 49 - PRINT_AT[0] - 9
        rect(cv, mx, PRINT_AT[1] + dy, 10, 4, "T")
        draw_print4(cv, mx, PRINT_AT[1] + dy, pose.get("print", "zc"), "W",
                    pose.get("print_phase", 0))
    return render(cv, PAL_PANE, off_y=OFF_Y + ART_PX)


def pf(**kw):
    d = dict(print="zc", print_phase=0)
    d.update(kw)
    return d


# ==================================================================== Zippy
# Zippy 是只小黄鸭（小黄鸭调试法里那只）。粒度同鹈鹕：2 源像素一粒，96x104 画格铺满一格。
# 侧身朝左：大头 + 橙色的嘴、靛蓝三角巾印 ZC、头顶一撮呆毛、三趾脚蹼、右上翘尾。
PAL_ZIPPY = {
    "o": (15, 23, 42, 255),
    "Y": (252, 211, 77, 255), "H": (254, 240, 170, 255), "y": (245, 158, 11, 255),
    "O": (251, 146, 60, 255), "Q": (253, 186, 116, 255), "r": (234, 88, 12, 255),
    "T": (99, 102, 241, 255), "t": (129, 140, 248, 255), "U": (79, 70, 229, 255),
    "W": (255, 255, 255, 255), "K": (30, 27, 75, 255), "P": (253, 164, 175, 255),
    "h": (15, 23, 42, 46),
    "B": (125, 211, 252, 255), "J": (74, 222, 128, 255), "R": (248, 113, 113, 255),
}
ZI_SOLID = {"Y", "H", "y", "O", "Q", "r", "T", "t", "U", "W", "K", "P"}
ZI_LIGHT = {"Y": "H", "T": "t", "O": "Q"}
ZI_DARK = {"Y": "y", "T": "U", "O": "r"}

ZI_GW, ZI_GH, ZI_APX = 96, 104, 2
ZI_GROUND = 91  # 脚底边 / 阴影行：底边落在源像素 184，和引擎的脚底线同一条
ZI_OX, ZI_OY = 27, 50  # 鸭子的局部原点：局部脚底行 41 落在画格第 91 行

# 局部坐标，朝左。(y, x0, x1) 区间
ZI_TAIL = [(15, 41, 41), (16, 40, 41), (17, 39, 41), (18, 38, 40), (19, 37, 39), (20, 36, 38),
           (21, 36, 37), (22, 35, 37), (23, 35, 37), (24, 35, 37), (25, 35, 37)]
ZI_TAIL_UP = [(14, 41, 41), (15, 40, 41), (16, 39, 41), (17, 38, 40), (18, 37, 39), (19, 36, 38),
              (20, 36, 37), (21, 35, 37), (22, 35, 37), (23, 35, 37), (24, 35, 37), (25, 35, 37)]
ZI_TAIL_DROOP = [(25, 38, 40), (26, 39, 41), (27, 39, 41), (28, 40, 42), (29, 40, 42), (30, 40, 42),
                 (31, 41, 43), (32, 41, 42)]  # 失败：尾巴耷到屁股后面
ZI_BAND = [(22, 13, 31), (23, 14, 32)]  # 三角巾绕脖子的一圈
ZI_TRI = [(25, 16, 26), (26, 15, 26), (27, 14, 26), (28, 14, 25), (29, 14, 26), (30, 14, 25),
          (31, 14, 24), (32, 14, 23), (33, 15, 22), (34, 16, 20), (35, 17, 19)]  # 垂在胸前
ZI_PRINT_AT = (16, 25)  # 印花左上角，11x6
ZI_TUFT = {-1: [(2, 18, 20), (1, 19, 21), (0, 20, 21)],
           0: [(2, 19, 21), (1, 20, 22), (0, 22, 23)],
           1: [(2, 20, 22), (1, 21, 23), (0, 23, 24)]}  # 呆毛随风 / 点头甩
ZI_BILL = {-1: [(11, 4, 7), (12, 2, 13), (13, 1, 13)],
           0: [(12, 4, 12), (13, 2, 13), (14, 1, 13)],
           1: [(12, 4, 12), (13, 2, 13), (14, 1, 13), (15, 1, 13)]}  # 上喙，tilt = 喙尖抬起(-1) / 压低(1)
ZI_BILL_LOW = {(-1, False): [(14, 1, 12), (15, 3, 11)],
               (0, False): [(15, 1, 12), (16, 3, 11)],
               (1, False): [(16, 2, 11), (17, 4, 8)],
               (-1, True): [(14, 2, 12), (15, 2, 11), (16, 4, 9)],
               (0, True): [(15, 2, 12), (16, 2, 11), (17, 4, 9)],
               (1, True): [(16, 2, 11), (17, 2, 11), (18, 4, 8)]}  # 下喙：(tilt, 张嘴) -> (y, x0, x1)
# 翅膀举起来的两个姿势：从背上立起来，在头和尾巴之间
ZI_WING = {
    "up": [(13, 34, 36), (14, 33, 36), (15, 33, 36), (16, 32, 35), (17, 32, 35), (18, 32, 35),
           (19, 31, 33), (20, 31, 33), (21, 31, 33), (22, 31, 33), (23, 31, 33)],
    "mid": [(16, 35, 37), (17, 34, 37), (18, 34, 36), (19, 33, 35), (20, 32, 34), (21, 31, 33),
            (22, 31, 33), (23, 31, 33)],
    "reach": [(28, 29, 32), (29, 28, 31), (30, 27, 31), (31, 26, 30), (32, 25, 29), (33, 23, 28),
              (34, 22, 27), (35, 21, 26), (36, 21, 25)],  # 朝工位伸下去写字
}
ZI_WALK_DX = [2, 1, 0, -1, -2, -1, 0, 1]  # 一步 8 帧：x 负方向（朝左）是前进
ZI_WALK_LIFT = [0, 0, 0, 1, 1, 1, 0, 0]   # 往前摆的那三拍脚离地


def zi_put(cv, x, y, ch):
    put(cv, ZI_OX + x, ZI_OY + y, ch)


def zi_spans(cv, rows, ch, ox=0, oy=0):
    for y, a, b in rows:
        for x in range(a, b + 1):
            zi_put(cv, ox + x, oy + y, ch)


def zi_ell(cv, cx, cy, rx, ry, ch):
    ell(cv, ZI_OX + cx, ZI_OY + cy, rx, ry, ch)


def zi_foot(cv, x, lift, ch="O"):
    """三趾脚蹼，宽 5：上面一行脚背、中间一整行、下面三个趾；lift = 离地几行。"""
    zi_spans(cv, [(38, x + 1, x + 3), (39, x, x + 4), (40, x, x), (40, x + 2, x + 2), (40, x + 4, x + 4)],
             ch, 0, -lift)


def zi_feet(cv, feet):
    kind = feet[0] if isinstance(feet, tuple) else feet
    if kind == "walk":
        i = feet[1]
        for base, ph in ((27, i + 4), (16, i)):  # 后脚先画，前脚压在上面
            zi_foot(cv, base + ZI_WALK_DX[ph % 8], ZI_WALK_LIFT[ph % 8])
    elif kind == "tap":                          # 等得不耐烦：前脚点地
        zi_foot(cv, 27, 0)
        zi_foot(cv, 16, feet[1])
    elif kind == "tuck":                         # 腾空：脚收起来
        zi_foot(cv, 27, 1)
        zi_foot(cv, 16, 1)
    elif kind == "hang":                         # 被拎起来：两只脚垂着乱蹬
        k = feet[1]
        zi_foot(cv, 28 + k, 0)
        zi_foot(cv, 15 - k, 1 if k == 0 else 0)
    elif kind == "spread":                       # 蹲下：脚往外撇
        zi_foot(cv, 28, 0)
        zi_foot(cv, 15, 0)
    else:
        zi_foot(cv, 27, 0)
        zi_foot(cv, 16, 0)


def zi_eye(cv, kind, gaze, hx, hy):
    """侧脸只有一只眼，表情都在这只眼上；gaze 挪高光。"""
    gx, gy = gaze
    ox, oy = ZI_OX + hx, ZI_OY + hy
    if kind == "open":
        blit(cv, [".KKK.", "KKKKK", "KKKKK", "KKKKK", ".KKK."], ox + 13, oy + 6)
        # 高光（2x2）默认在左上 (1,1)，跟着视线挪；眼眶四角是空的，不挪出去
        hxp, hyp = 1 + gx, 1 + gy
        if hyp == 0 and hxp == 3:
            hxp = 2
        if hxp == 0 and hyp == 0:
            hyp = 1
        rect(cv, ox + 13 + hxp, oy + 6 + hyp, 2, 2, "W")
    elif kind == "wide":
        blit(cv, [".KKKK.", "KWWKKK", "KWWKKK", "KKKKKK", "KKKKKK", ".KKKK."], ox + 12, oy + 5)
    elif kind == "blink":
        rect(cv, ox + 14, oy + 8, 3, 1, "K")
    elif kind == "happy":
        blit(cv, [".K.K.", "..K.."], ox + 13, oy + 8)
    elif kind == "squint":
        blit(cv, ["..KK", ".KK.", "KK..", ".KK.", "..KK"], ox + 13, oy + 6)
    elif kind == "half":
        blit(cv, ["KKKKK", ".KKK."], ox + 13, oy + 8)


def fx_zippy(cv, kind, phase):
    if kind == "confetti":
        pts = [(12, 14), (30, 12), (38, 18), (8, 22), (36, 26), (18, 10)]
        cols = ["Y", "P", "B", "R", "J"]
        for i, (x, y) in enumerate(pts):
            if (i + phase) % 3 != 2:
                rect(cv, ZI_OX + x, ZI_OY + y + (phase % 2), 2, 2, cols[i % len(cols)])


def draw_zippy(pose) -> Image.Image:
    o = pose
    cv = new_grid(ZI_GW, ZI_GH)
    bob = o.get("bob", 0)  # -1 舒展 / +1 蹲矮：脚不动，身子的上沿和头一起动
    hx = o.get("hx", 0)
    hy = o.get("hy", 0) + bob
    sq = o.get("squash")
    tall = o.get("tall")
    # 1 尾巴（身体后面）
    tail = o.get("tail", 0)
    zi_spans(cv, ZI_TAIL_DROOP if tail == "droop" else (ZI_TAIL_UP if tail == 1 else ZI_TAIL), "Y")
    # 2 身子：蹲矮摊宽 / 拔高收窄 / 呼吸
    if sq:
        zi_ell(cv, 26, 33, 14, 6, "Y")
    elif tall:
        zi_ell(cv, 26, 29.5, 12.5, 9.5, "Y")
    else:
        zi_ell(cv, 26, 30.5 + bob * 0.5, 12.5, 8.5 - bob * 0.5, "Y")
    # 3 脖子：头抬高时把头和身子接上
    if hy < 0:
        rect(cv, ZI_OX + 15, ZI_OY + 22 + hy, 10, -hy + 1, "Y")
    # 4 三角巾 + 印花
    dy_tri = 2 if sq else 0
    zi_spans(cv, ZI_BAND, "T")
    zi_spans(cv, ZI_TRI, "T", 0, dy_tri)
    px, py = ZI_PRINT_AT
    pel_print(cv, ZI_OX + px, ZI_OY + py + dy_tri, o.get("print", "zc"), "W", o.get("print_phase", 0),
                lambda x, y, c: put(cv, x, y, c) if cv[y][x] == "T" else None)
    # 5 翅膀：举着的两个姿势从背上立起来；写字时朝工位伸下去；平时贴在身侧
    wing = o.get("wing", "side")
    if wing in ZI_WING:
        zi_spans(cv, ZI_WING[wing], "y")
    else:
        zi_ell(cv, 33, 30 + bob, 4.6, 3.4, "y")
    # 6 头：呆毛 + 嘴 + 眼 + 腮红
    zi_ell(cv, 19.5 + hx, 14 + hy, 10.5, 10.5, "Y")
    zi_spans(cv, ZI_TUFT[o.get("tuft", 0)], "Y", hx, hy)
    tilt = o.get("tilt", 0)
    open_ = o.get("mouth", "smile") == "open"
    zi_spans(cv, ZI_BILL[tilt], "O", hx, hy)
    zi_spans(cv, ZI_BILL_LOW[(tilt, open_)][1:], "r", hx, hy)
    if open_:
        y0, a0, b0 = ZI_BILL_LOW[(tilt, open_)][0]
        zi_spans(cv, [(y0, a0, b0)], "K", hx, hy)  # 张嘴：上下喙之间露出口腔
    zi_eye(cv, o.get("eyes", "open"), o.get("gaze", (0, 0)), hx, hy)
    if o.get("blush", True):
        rect(cv, ZI_OX + 15 + hx, ZI_OY + 16 + hy, 2, 2, "P")
    # 7 脚
    zi_feet(cv, o.get("feet", "stand"))
    cv = shift_grid(cv, o.get("dy", 0))  # dy：整只离地
    if o.get("mirror"):
        # 朝右：整格翻过来；三角巾上的字不能反，擦掉镜像过去的印花正着再画一遍
        out = new_grid(ZI_GW, ZI_GH)
        for y in range(ZI_GH):
            for x in range(ZI_GW):
                v = cv[y][x]
                if v != ".":
                    out[y][ZI_GW - 1 - x] = v
        cv = out
        mx = ZI_GW - 1 - (ZI_OX + px + 10)
        for yy in range(ZI_OY + py + dy_tri, ZI_OY + py + dy_tri + 6):
            for xx in range(mx, mx + 11):
                if cv[yy][xx] == "W":
                    cv[yy][xx] = "T"
        pel_print(cv, mx, ZI_OY + py + dy_tri, o.get("print", "zc"), "W", o.get("print_phase", 0))
    outline(cv, "o", ZI_SOLID)
    shade(cv, ZI_LIGHT, ZI_DARK, ZI_SOLID)
    if o.get("fx"):
        fx_zippy(cv, o["fx"][0], o["fx"][1])
    if o.get("shadow", True):
        shadow_row(cv, ZI_OX + 12, ZI_OX + 32, row=ZI_GROUND)
    return render(cv, PAL_ZIPPY, off_y=0, off_x=0, apx=ZI_APX)


# ================================================================= Pelican
# 鹈鹕骑自行车：粒度比 Pane / Zippy 细一档——2 源像素一粒，96x104 画格正好铺满一格，
# 整只 55x41 粒、不高于 Pane。鸟逐行手绘在鸟的局部坐标上（喙尖 (0,4)，头顶以上用负行号）
# 再贴进主画格；车架 / 轮子 / 腿是参数化的。动作按「骑车」来做：跑 = 蹬车（曲柄 8 帧
# 转一圈，腿按两段骨骼解出膝盖，轮子换辐条相位），工作 = 原地蹬车低头看，
# 挥手 / 庆祝 / 跳 = 远侧翅膀从背后举起来（近侧还扶着车把），失败 = 前轮打横、
# 晕眼、头巾耷下，环视 = 喙尖仰俯 + 头前后探。
PAL_PELICAN = {
    "o": (15, 23, 42, 255),
    "F": (248, 250, 252, 255), "G": (255, 255, 255, 255), "f": (203, 213, 225, 255),
    "d": (148, 163, 184, 255), "D": (71, 85, 105, 255),
    "K": (30, 27, 75, 255),
    "Y": (252, 211, 77, 255), "y": (245, 158, 11, 255),
    "O": (251, 146, 60, 255), "r": (234, 88, 12, 255),
    "L": (251, 146, 60, 255), "l": (234, 88, 12, 255),
    "R": (226, 52, 62, 255), "Q": (249, 113, 110, 255), "q": (178, 24, 38, 255),
    "T": (99, 102, 241, 255), "t": (129, 140, 248, 255), "U": (79, 70, 229, 255),
    "P": (99, 102, 241, 255), "p": (79, 70, 229, 255),
    "k": (51, 65, 85, 255), "s": (226, 232, 240, 255),
    "m": (148, 163, 184, 255), "n": (100, 116, 139, 255),
    "h": (15, 23, 42, 46), "W": (255, 255, 255, 255),
    "B": (125, 211, 252, 255), "J": (74, 222, 128, 255), "N": (253, 164, 175, 255),
}
# 鸟、衣服和车架参与描边倒角；轮子 / 曲柄 / 腿是深色或细件，不描边
PEL_SOLID = {"F", "G", "f", "d", "D", "K", "W", "Y", "y", "O", "r", "T", "t", "U",
             "R", "Q", "q", "P"}
PEL_LIGHT = {"F": "G", "T": "t", "O": "Y", "P": "t", "R": "Q"}
PEL_DARK = {"F": "f", "T": "U", "O": "r", "P": "p", "R": "q"}

PEL_GW, PEL_GH, PEL_APX = 96, 104, 2
PEL_GROUND = 91  # 轮子底边 / 阴影行：底边落在源像素 184，和引擎的脚底线同一条
PEL_LW, PEL_LH, PEL_OX, PEL_OY = 56, 36, 8, 10  # 鸟的局部画格 + 原点
PEL_HEAD_X = 31  # 头 + 喙 + 喉囊 + 头巾占到的列；右边是背后举起的远侧翅膀


def pel_at(b, x, y):
    x += PEL_OX
    y += PEL_OY
    return b[y][x] if 0 <= x < PEL_LW and 0 <= y < PEL_LH else "."


def pel_put(b, x, y, ch):
    x += PEL_OX
    y += PEL_OY
    if 0 <= x < PEL_LW and 0 <= y < PEL_LH:
        b[y][x] = ch


def pel_spans(b, rows, ch):
    for y, a, c in rows:
        for x in range(a, c + 1):
            pel_put(b, x, y, ch)


# 40 宽 x 19 高，朝左。(x0, x1, char) 区间：F 白羽，Y/y 喙，O 喉囊，d 翅膀边缘，D 翅尖，K/W 眼
PEL_BIRD = [
    [(19, 22, "F")],
    [(18, 18, "F"), (19, 19, "W"), (20, 21, "K"), (22, 23, "F")],
    [(17, 18, "F"), (19, 21, "K"), (22, 24, "F")],
    [(3, 16, "Y"), (17, 18, "F"), (19, 21, "K"), (22, 24, "F")],
    [(0, 16, "Y"), (17, 25, "F")],
    [(0, 0, "y"), (3, 18, "O"), (19, 25, "F")],
    [(2, 19, "O"), (20, 27, "F")],
    [(2, 21, "O"), (22, 29, "F")],
    [(3, 22, "O"), (23, 31, "F")],
    [(5, 17, "O"), (20, 22, "F"), (23, 23, "d"), (24, 33, "F")],
    [(7, 16, "O"), (19, 35, "F")],
    [(18, 21, "F"), (22, 22, "d"), (23, 36, "F")],
    [(17, 20, "F"), (21, 21, "d"), (22, 37, "F")],
    [(16, 19, "F"), (20, 20, "d"), (21, 38, "F")],
    [(15, 18, "F"), (19, 19, "d"), (20, 38, "F")],
    [(14, 17, "F"), (18, 18, "d"), (19, 39, "F")],
    [(13, 16, "F"), (17, 17, "d"), (18, 39, "F")],
    [(11, 16, "D"), (21, 39, "F")],
    [(11, 14, "D"), (25, 37, "F")],
]
PEL_FRONT = {8: 23, 9: 24, 10: 24, 11: 23, 12: 22, 13: 21, 14: 20, 15: 19, 16: 18,
             17: 21, 18: 25}  # 骑行服的前缘：这一行 x >= 前缘的白羽换成布色
PEL_COLLAR = (7, 26, 29)
PEL_SLEEVE = (10, 19, 23)
PEL_HOOP = (9, 20, 33)
PEL_PRINT_AT = (25, 11)  # 印花左上角，11x6

PEL_Z6 = ["ZZZZZ", "....Z", "...Z.", "..Z..", ".Z...", "ZZZZZ"]
PEL_C6 = [".CCC.", "C...C", "C....", "C....", "C...C", ".CCC."]

# 远侧翅膀从背后举起来：画在身体后面，根部被背挡住
PEL_FARWING = {
    "up": [(-1, 37, 38, "D"), (0, 36, 36, "F"), (0, 37, 38, "D"),
           (1, 35, 36, "F"), (1, 37, 37, "d"), (1, 38, 38, "D"),
           (2, 34, 36, "F"), (2, 37, 38, "d"), (3, 33, 36, "F"), (3, 37, 38, "d"),
           (4, 32, 35, "F"), (4, 36, 37, "d"), (5, 31, 34, "F"), (5, 35, 36, "d"),
           (6, 30, 33, "F"), (6, 34, 35, "d"), (7, 29, 32, "F"), (7, 33, 34, "d")],
    "mid": [(3, 39, 40, "D"), (4, 37, 38, "F"), (4, 39, 39, "d"), (4, 40, 40, "D"),
            (5, 35, 37, "F"), (5, 38, 39, "d"), (6, 33, 36, "F"), (6, 37, 38, "d"),
            (7, 31, 34, "F"), (7, 35, 36, "d")],
}

PEL_BANDANA_CROWN = [(-1, 19, 22), (0, 18, 23)]  # 盖住头顶
PEL_TAILS = {  # 两条飘带：静 / 轻飘 / 骑车迎风 / 举翅时上扬 / 失败时耷下
    0: [[(26, 0), (27, -1), (28, -1), (29, -2), (30, -2)],
        [(26, 1), (27, 2), (28, 2), (29, 3)]],
    1: [[(26, 0), (27, -1), (28, -1), (29, -1), (30, 0)],
        [(26, 1), (27, 2), (28, 1), (29, 2), (30, 1)]],
    "ride0": [[(26, 0), (27, -1), (28, -1), (29, -2), (30, -2), (31, -2)],
              [(26, 1), (27, 1), (28, 1), (29, 2), (30, 2), (31, 2)]],
    "ride1": [[(26, 0), (27, -1), (28, -2), (29, -2), (30, -3), (31, -3)],
              [(26, 1), (27, 1), (28, 2), (29, 2), (30, 2), (31, 3)]],
    "up": [[(26, 0), (27, -1), (28, -2), (29, -3), (30, -3), (31, -4)],
           [(26, 1), (27, 1), (28, 0), (29, -1), (30, -1), (31, -2)]],
    "droop": [[(26, 0), (27, 1), (28, 1), (29, 2), (30, 2), (31, 3)],
              [(26, 1), (27, 2), (28, 3), (29, 3), (30, 4), (31, 5)]],
}


def pel_print(cv, x, y, kind, ch, phase=0, putf=None):
    """骑行服印花，11x6 区域（画格坐标或鸟的局部坐标，由 putf 决定）。"""
    if putf is None:
        putf = lambda xx, yy, c: put(cv, xx, yy, c)  # noqa: E731
    if kind == "zc":
        for j, row in enumerate(PEL_Z6):
            for i, c in enumerate(row):
                if c != ".":
                    putf(x + i, y + j, ch)
        for j, row in enumerate(PEL_C6):
            for i, c in enumerate(row):
                if c != ".":
                    putf(x + 6 + i, y + j, ch)
    elif kind == "check":
        for i, j in ((8, 0), (7, 1), (6, 2), (2, 3), (5, 3), (3, 4), (4, 4)):
            putf(x + i, y + j, ch)
    elif kind == "x":
        for i in range(5):
            putf(x + 3 + i, y + i, ch)
            putf(x + 7 - i, y + i, ch)
    elif kind == "dots":
        for i in range(1 + phase % 3):
            for dy in (0, 1):
                for dx in (0, 1):
                    putf(x + 2 + i * 3 + dx, y + 2 + dy, ch)
    elif kind == "code":
        lines = [(0, 5), (2, 6), (1, 4), (3, 5)]
        for slot in range(3):
            ind, ln = lines[(slot + phase) % 4]
            for i in range(ln):
                putf(x + ind + i, y + slot * 2, ch)


def pel_tilt_beak(b, tilt):
    """抬起（tilt < 0）/ 压低（tilt > 0）喙尖：越靠喙尖的列抬得越多，成阶梯状。"""
    if not tilt:
        return
    for x in range(0, 17):
        v = tilt * (16 - x) / 6.0
        d = int(v + 0.5) if v >= 0 else -int(-v + 0.5)
        col = [pel_at(b, x, y) for y in range(3, 15)]
        if not any(c != "." for c in col):
            continue
        for y in range(3, 15):
            pel_put(b, x, y, ".")
        for i, c in enumerate(col):
            if c != ".":
                pel_put(b, x, 3 + i + d, c)


def pel_eye(b, kind, gaze):
    gx, gy = gaze
    for x in range(18, 23):
        pel_put(b, x, 1, "F")
    for x in range(17, 25):
        pel_put(b, x, 2, "F")
        pel_put(b, x, 3, "F")
    if kind == "happy":  # ^ ^
        for x in (19, 20):
            pel_put(b, x, 1, "K")
        for x in (18, 21):
            pel_put(b, x, 2, "K")
        return
    if kind == "squint":  # > <
        for x, y in ((19, 1), (21, 1), (20, 2), (19, 3), (21, 3)):
            pel_put(b, x, y, "K")
        return
    if kind == "wide":
        for y in (1, 2, 3):
            for x in range(19, 23):
                pel_put(b, x, y, "K")
        pel_put(b, 19, 1, "W")
        pel_put(b, 20, 1, "W")
        return
    if kind == "blink":
        for x in range(19, 22):
            pel_put(b, x, 2, "K")
        return
    if kind == "half":
        for y in (2, 3):
            for x in range(19, 22):
                pel_put(b, x, y, "K")
        return
    # open：瞳仁上下 / 左右挪一格（上下挪时贴着上下眼沿）
    rows = (1, 2) if gy < 0 else (2, 3) if gy > 0 else (1, 2, 3)
    for y in rows:
        for x in range(19 + gx, 22 + gx):
            pel_put(b, x, y, "K")
    pel_put(b, 19 + gx, rows[0], "W")


def pel_in_head(x, y):
    return (y <= 4 and x <= PEL_HEAD_X) or (5 <= y <= 10 and x <= 18)


def pel_move_head(b, hx, up):
    """头（连同喙、喉囊、头巾）往前 (-1) / 往后 (1) 探一格，和 / 或往上抬（脖子拉长）。"""
    if not hx and not up:
        return
    mov = [(x, y, pel_at(b, x, y)) for y in range(-9, 11) for x in range(-8, 48)
           if pel_in_head(x, y) and pel_at(b, x, y) != "."]
    for x, y, c in mov:
        pel_put(b, x, y, ".")
    for x, y, c in mov:
        pel_put(b, x + hx, y - up, c)
    if hx < 0:  # 喉囊离开胸口后补上，别裂开
        for y, s in ((5, 19), (6, 20), (7, 22), (8, 23)):
            pel_put(b, s - 1, y, "O")
    if up:  # 脖子这一段跟着长出来
        for y in range(5 - up, 5):
            for x in range(19, 26):
                if pel_at(b, x, y) == ".":
                    pel_put(b, x, y, "F")


def pel_build(o):
    """鸟 + 衣服，画在鸟的局部画格上。"""
    b = [["."] * PEL_LW for _ in range(PEL_LH)]
    if o.get("far"):
        for y, a, c, ch in PEL_FARWING[o["far"]]:
            for x in range(a, c + 1):
                pel_put(b, x, y, ch)
    for j, row in enumerate(PEL_BIRD):
        for a, c, ch in row:
            for i in range(a, c + 1):
                pel_put(b, i, j, ch)
    if o.get("mouth") == "open":  # 上喙和喉囊之间露一道嘴缝
        for i in range(1, 16):
            if pel_at(b, i, 5) == "O":
                pel_put(b, i, 5, "K")
    pel_tilt_beak(b, o.get("tilt", 0))
    pel_eye(b, o.get("eyes", "open"), o.get("gaze", (0, 0)))
    pel_spans(b, PEL_BANDANA_CROWN, "R")
    pel_put(b, 23, 1, "R")  # 后脑系带处
    pel_spans(b, [(0, 24, 24), (1, 24, 25)], "R")  # 结
    for tail in PEL_TAILS[o.get("tails", 0)]:
        for x, y in tail:
            pel_put(b, x, y, "R")
    pel_move_head(b, o.get("hx", 0), o.get("lift", 0))
    for y, x0 in PEL_FRONT.items():
        for x in range(x0, 40):
            if pel_at(b, x, y) == "F":
                pel_put(b, x, y, "T")
    pel_spans(b, [PEL_COLLAR], "T")
    pel_spans(b, [PEL_SLEEVE], "T")
    pel_spans(b, [PEL_HOOP], "W")
    pel_print(b, PEL_PRINT_AT[0], PEL_PRINT_AT[1], o.get("print", "zc"), "W",
              o.get("phase", 0), lambda x, y, c: pel_put(b, x, y, c))
    return b


# 车架：前 / 后轮轴、中轴、座管顶、头管顶 / 底（浮点是画格上的真实坐标）
PEL_BIKE = dict(F=(37, 85), R=(66, 85), BB=(52.5, 85.0), S=(58.5, 75.5),
                Ht=(41.0, 74.5), Hb=(40.0, 79.0), tube=0.95)
PEL_X0, PEL_Y0 = 24, 54  # 鸟的局部原点在画格上的位置
PEL_CRANK = 4.2  # 曲柄长
PEL_LEG = (8.0, 8.9)  # 大腿、小腿


def pel_wheel_rows(phase=0.0, h=13, squeeze=1.0):
    """13 宽的轮子：胎、圈、四根辐条、轴。h=12 瘪胎，squeeze<1 前轮打横。"""
    out = []
    base = math.radians(phase)
    c = h / 2.0
    for y in range(h):
        row = ""
        for x in range(13):
            dx, dy = (x + 0.5 - 6.5) / squeeze, (y + 0.5 - c) * (13.0 / h)
            d = math.hypot(dx, dy)
            if d >= 6.5:
                ch = "."
            elif d >= 5.5:
                ch = "k"
            elif d >= 4.5:
                ch = "s"
            elif d < 1.6:
                ch = "m"
            else:
                ang = math.atan2(dy, dx)
                gap = min(abs(((ang - base - k * math.pi / 2 + math.pi) % (2 * math.pi)) - math.pi)
                          for k in range(4))
                ch = "s" if d * math.sin(gap) < 0.6 else "."
            row += ch
        out.append(row)
    return out


def pel_bicycle(cv, o):
    F, R, BB, S, Ht, Hb, r = (PEL_BIKE[k] for k in ("F", "R", "BB", "S", "Ht", "Hb", "tube"))
    ph = o.get("phase", 0)
    h = 12 if o.get("tyres") == "flat" else 13
    if o.get("front") == "turned":
        blit(cv, pel_wheel_rows(ph, 13, 0.45), F[0] - 6, F[1] - 6)
    else:
        blit(cv, pel_wheel_rows(ph, h), F[0] - 6, F[1] - 6 - (13 - h))
    blit(cv, pel_wheel_rows(ph + 45, h), R[0] - 6, R[1] - 6 - (13 - h))
    fh, rh = (F[0] + 0.5, F[1] + 0.5), (R[0] + 0.5, R[1] + 0.5)
    seg(cv, *BB, *rh, "p")              # 后下叉
    seg(cv, S[0], S[1], *rh, "p")       # 后上叉
    ftube(cv, Ht[0], Ht[1] + 0.5, Hb[0], Hb[1] + 0.5, r, "P")  # 头管
    ftube(cv, S[0] - 0.5, S[1] + 0.5, Ht[0], Ht[1] + 1.0, r, "P")  # 上管
    ftube(cv, Hb[0], Hb[1] - 0.5, BB[0] + 0.5, BB[1] - 1.0, r, "P")  # 下管
    ftube(cv, *BB, *S, r, "P")          # 座管
    seg(cv, Hb[0], Hb[1] + 0.5, *fh, "m")  # 前叉
    # 弯把画在翅尖下面一行才看得出来，下勾在翅尖前面
    bt = (Ht[0], Ht[1] - 0.5)
    seg(cv, bt[0], bt[1] + 0.5, bt[0] - 5.5, bt[1] + 0.5, "m")
    seg(cv, bt[0] - 5.5, bt[1] + 0.5, bt[0] - 5.5, bt[1] + 3.5, "m")
    seg(cv, bt[0] - 5.5, bt[1] + 3.5, bt[0] - 3.5, bt[1] + 3.5, "m")


def pel_knee(hip, foot):
    """两段骨骼的腿：膝盖朝车头方向弯。"""
    dx, dy = foot[0] - hip[0], foot[1] - hip[1]
    dist = math.hypot(dx, dy)
    l1, l2 = PEL_LEG
    d = min(dist, l1 + l2 - 0.01)
    ux, uy = dx / dist, dy / dist
    a = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    h = math.sqrt(max(0.0, l1 * l1 - a * a))
    return hip[0] + a * ux - h * uy, hip[1] + a * uy + h * ux


def pel_leg(cv, hip, knee, foot, ch):
    ftube(cv, hip[0], hip[1], knee[0], knee[1], 0.9, ch)
    ftube(cv, knee[0], knee[1], foot[0], foot[1], 0.9, ch)
    hline(cv, int(foot[0]) - 1, int(foot[0]) + 2, int(round(foot[1])), ch)


def fx_pelican(cv, kind, phase, dy):
    if kind == "confetti":
        pts = [(20, 43), (30, 37), (48, 39), (66, 43), (78, 51), (16, 57), (80, 65), (58, 35)]
        cols = ["Y", "N", "B", "R", "J"]
        for i, (x, y) in enumerate(pts):
            if (i + phase) % 3 != 2:
                rect(cv, x, y + dy + (phase % 2), 2, 2, cols[i % len(cols)])


def draw_pelican(pose) -> Image.Image:
    o = dict(print="zc", phase=0)
    o.update(pose)
    cv = new_grid(PEL_GW, PEL_GH)
    BB = PEL_BIKE["BB"]
    crank = math.radians(o.get("crank", 225))  # 近侧踏板的角度；225 = 停车时斜向前上
    c = PEL_CRANK * math.cos(math.pi / 4) if "crank" not in o else PEL_CRANK
    pn = (BB[0] + c * math.cos(crank), BB[1] + c * math.sin(crank))  # 近侧踏板
    pf = (BB[0] - c * math.cos(crank), BB[1] - c * math.sin(crank))  # 远侧踏板
    hip = (PEL_X0 + 26.5, PEL_Y0 + 18.5 + o.get("bob", 0))  # bob：鸟在座上起伏
    legs = o.get("legs", "pedal")
    if legs == "hang":  # 悬空：腿垂着离开踏板
        fk, nk = (hip[0] + 2, hip[1] + 6), (hip[0] - 2, hip[1] + 6)
        ff, nf = (hip[0] + 3, hip[1] + 11), (hip[0] - 1, hip[1] + 11)
    elif legs == "hang2":
        fk, nk = (hip[0] + 1, hip[1] + 5), (hip[0] - 3, hip[1] + 7)
        ff, nf = (hip[0] + 3, hip[1] + 10), (hip[0] - 4, hip[1] + 12)
    else:
        fk, nk = pel_knee(hip, pf), pel_knee(hip, pn)
        ff, nf = pf, pn

    # 1. 远侧腿 + 曲柄（在车架后面）
    pel_leg(cv, hip, fk, ff, "l")
    if legs == "pedal":
        seg(cv, *BB, *pf, "n")
        rect(cv, int(pf[0]) - 1, int(pf[1]) + 1, 4, 1, "n")
    # 2. 自行车
    pel_bicycle(cv, o)
    # 3. 鸟 + 衣服
    b = pel_build(o)
    for yy in range(PEL_LH):
        for xx in range(PEL_LW):
            ch = b[yy][xx]
            if ch != ".":
                put(cv, PEL_X0 + xx - PEL_OX, PEL_Y0 + yy - PEL_OY + o.get("bob", 0), ch)
    # 4. 近侧腿 + 曲柄压在最上面
    pel_leg(cv, hip, nk, nf, "L")
    if legs == "pedal":
        seg(cv, *BB, *pn, "m")
        rect(cv, int(pn[0]) - 1, int(pn[1]) + 1, 4, 1, "m")
    cv = shift_grid(cv, o.get("dy", 0))  # dy：连人带车离地
    if o.get("mirror"):
        # 朝右：绕着车把整格翻过来（前轮轴 37 <-> 后轮轴 66）；
        # 毛衣上的字不能跟着反：擦掉镜像过去的印花，在镜像后的位置正着再画一遍
        out = new_grid(PEL_GW, PEL_GH)
        for y in range(PEL_GH):
            for x in range(PEL_GW):
                v = cv[y][x]
                if v != "." and 0 <= 103 - x < PEL_GW:
                    out[y][103 - x] = v
        cv = out
        mx = 103 - (PEL_X0 + PEL_PRINT_AT[0] + 10)
        for yy in range(PEL_Y0 + PEL_PRINT_AT[1], PEL_Y0 + PEL_PRINT_AT[1] + 6):
            for xx in range(mx, mx + 11):
                if cv[yy][xx] == "W":
                    cv[yy][xx] = "T"
        pel_print(cv, mx, PEL_Y0 + PEL_PRINT_AT[1], o.get("print", "zc"), "W", o.get("phase", 0))
    outline(cv, "o", PEL_SOLID)
    shade(cv, PEL_LIGHT, PEL_DARK, PEL_SOLID)
    if o.get("fx"):
        fx_pelican(cv, o["fx"][0], o["fx"][1], o.get("dy", 0))
    if o.get("shadow", True):
        shadow_row(cv, 22, 76, row=PEL_GROUND)
    return render(cv, PAL_PELICAN, off_y=0, off_x=0, apx=PEL_APX)


def pelican_frames(name):
    if name == "idle":
        return [
            dict(),
            dict(bob=-1),
            dict(bob=-1, tails=1),
            dict(bob=-1, tails=1, eyes="blink"),
            dict(hx=-1, gaze=(-1, 0)),
            dict(),
        ]
    if name in ("run-left", "run-right"):
        return [dict(crank=225 - 45 * i, phase=-22.5 * i, bob=-1 if i % 4 in (1, 2) else 0,
                     tails="ride" + str(i % 2), mirror=name == "run-right") for i in range(8)]
    if name == "waving":
        return [
            dict(far="up", eyes="happy", mouth="open"),
            dict(far="mid", eyes="happy", bob=-1, tails=1),
            dict(far="up", eyes="happy", mouth="open", tails=1),
            dict(far="mid", eyes="happy", bob=-1),
        ]
    if name == "jumping":
        return [dict(dy=d, eyes="happy", mouth="open", far="up", tails="up", shadow=d == 0)
                for d in (0, -4, -6, -4, 0)]
    if name == "failed":
        return [dict(bob=1, eyes="squint", mouth="open", hx=(-1, 0, 1, 0)[i % 4],
                     tails="droop", print="x", front="turned") for i in range(8)]
    if name == "waiting":
        return [dict(bob=0 if i % 2 else -1, gaze=(-1, -1), tilt=-1, print="dots", phase=i)
                for i in range(6)]
    if name == "running":
        return [dict(crank=225 - 60 * i, phase=-30 * i, gaze=(0, 1), tilt=1, print="code",
                     tails="ride" + str(i % 2)) for i in range(6)]
    if name == "review":
        return [dict(dy=d, eyes="happy", mouth="open", far="up", tails="up", print="check",
                     shadow=d == 0, fx=("confetti", i))
                for i, d in enumerate((0, -2, -4, -2, 0, 0))]
    if name == "gaze":
        return [dict(gaze=GAZE_DIRS[n], hx=GAZE_DIRS[n][0], tilt=GAZE_DIRS[n][1])
                for n in range(16)]
    raise ValueError(name)


# =================================================================== frames
def pane_frames(name):
    if name == "idle":
        return [
            pf(dy=0),
            pf(dy=-1),
            pf(dy=-1, tail=1),
            pf(dy=-1, tail=1, eyes="blink"),
            pf(dy=0, hx=1),
            pf(dy=0),
        ]
    if name in ("run-right", "run-left"):
        out = []
        for i in range(8):
            f = i % 4
            out.append(pf(dy=-1 if f % 2 else 0, hx=-1, tail=-1 if f < 2 else 0,
                          legs=WALK[f], mirror=name == "run-right"))
        return out
    if name == "waving":
        return [
            pf(dy=0, eyes="happy", front="wave", mouth="open"),
            pf(dy=-1, eyes="happy", front="wave", tail=1, mouth="open"),
            pf(dy=0, eyes="happy", front="wave", tail=1, mouth="open"),
            pf(dy=-1, eyes="happy", front="wave", mouth="open"),
        ]
    if name == "jumping":
        return [pf(dy=dy, eyes="happy", mouth="open", legs=TUCK, tail=1,
                   shadow=dy == 0) for dy in (0, -4, -6, -4, 0)]
    if name == "failed":
        return [pf(dy=1, eyes="squint", mouth="open", hx=(-1, 0, 1, 0)[i % 4],
                   tail_shape="droop", print="x", ears="airplane") for i in range(8)]
    if name == "waiting":
        return [pf(dy=0 if i % 2 else -1, gaze=(-1, -1), print="dots", print_phase=i)
                for i in range(6)]
    if name == "running":
        return [pf(dy=1, gaze=(0, 1), legs=dict(STAND, nf=(0, -1) if i % 2 else (0, 0)),
                   print="code", print_phase=i) for i in range(6)]
    if name == "review":
        return [pf(dy=dy, eyes="happy", mouth="open", front="wave", tail=1,
                   print="check", shadow=dy == 0, fx=("confetti", i))
                for i, dy in enumerate((0, -2, -4, -2, 0, 0))]
    if name == "gaze":
        return [pf(gaze=GAZE_DIRS[n], hx=GAZE_DIRS[n][0]) for n in range(16)]
    raise ValueError(name)


def zippy_frames(name):
    if name == "idle":
        return [dict(), dict(bob=-1), dict(bob=-1, tail=1), dict(bob=-1, tail=1, eyes="blink"),
                dict(hx=-1, gaze=(-1, 0), tuft=-1), dict()]
    if name in ("run-left", "run-right"):
        return [dict(feet=("walk", i), bob=-1 if i % 4 in (1, 2) else 0, hx=-1 if i % 2 else 0,
                     tail=1 if i % 2 else 0, tuft=1 if i % 2 else -1, mirror=name == "run-right")
                for i in range(8)]
    if name == "waving":
        return [dict(wing="up", eyes="happy", mouth="open", tail=1),
                dict(wing="mid", eyes="happy", bob=-1, tuft=1),
                dict(wing="up", eyes="happy", tail=1, tuft=-1),
                dict(wing="mid", eyes="happy", mouth="open", bob=-1)]
    if name == "jumping":
        return [dict(dy=d, eyes="happy", mouth="open", wing="up" if d < -4 else "mid", tail=1,
                     feet="tuck" if d else "stand", shadow=d == 0) for d in (0, -4, -6, -4, 0)]
    if name == "failed":
        return [dict(bob=1, hy=1, eyes="squint", mouth="open", hx=(-1, 0, 1, 0)[i % 4], tail="droop",
                     print="x", tuft=0) for i in range(8)]
    if name == "waiting":
        return [dict(hy=-1 if i % 2 else 0, tilt=-1 if i % 2 else 0, gaze=(-1, -1), print="dots",
                     print_phase=i, feet=("tap", 1 if i % 2 else 0), tail=1 if i % 4 < 2 else 0,
                     tuft=-1) for i in range(6)]
    if name == "running":
        return [dict(hx=-1, hy=1 + i % 2, gaze=(0, 1), wing="reach", print="code", print_phase=i,
                     bob=-1 if i % 2 else 0, tuft=1) for i in range(6)]
    if name == "review":
        return [dict(dy=d, eyes="happy", mouth="open", wing="up" if i % 2 == 0 else "mid", tail=1,
                     feet="tuck" if d else "stand", print="check", shadow=d == 0,
                     fx=("confetti", i)) for i, d in enumerate((0, -2, -4, -2, 0, 0))]
    if name == "gaze":
        return [dict(gaze=GAZE_DIRS[n], hx=GAZE_DIRS[n][0], hy=GAZE_DIRS[n][1], tilt=GAZE_DIRS[n][1],
                     tuft=GAZE_DIRS[n][0]) for n in range(16)]
    return []


# ===================================================================== build
# 形变动作的专用帧：放在图集各行空着的格里（idle 行只用 6 格、waving 行只用 4 格），
# 不进常规动画；引擎按包声明的 poseFrames 直接取格。
def extra_cells(name):
    if name == "pane":
        hang = dict(STAND, nf=(0, 4), ff=(0, 4), fh=(0, 4), nh=(0, 4))  # 四条腿垂着
        return [
            ((3, 4), pf(dy=3, eyes="half", mouth="line")),  # 落地压扁：蹲下、半闭眼
            ((0, 6), pf(dy=-2, legs=hang, eyes="wide", mouth="open", ears="airplane",
                        shadow=False)),
            ((0, 7), pf(dy=-1, legs={"nf": (-2, 3), "ff": (1, 2), "fh": (2, 4), "nh": (-1, 3)},
                        eyes="wide", mouth="open", ears="airplane", tail=1, hx=1,
                        shadow=False)),
            ((3, 6), pf(bow=2, eyes="happy",
                        legs={"nf": (-3, 0), "ff": (-1, 0), "fh": (0, 0), "nh": (0, 0)})),
            ((3, 7), pf(bow=3, eyes="half", hx=-1,
                        legs={"nf": (-4, 0), "ff": (-2, 0), "fh": (0, 0), "nh": (0, 0)})),
        ]
    if name == "zippy":
        # 形变专用帧：落在常规动作没占的格（idle 行只用 6 格、waving 行只用 4 格）
        return [
    ((3, 4), dict(squash=True, hy=2, eyes="half", feet="spread", tuft=0)),  # 落地压扁：蹲下、半闭眼
    ((0, 6), dict(dy=-2, hy=-1, eyes="wide", mouth="open", wing="up", tail=1, feet=("hang", 0),
                  tuft=1, shadow=False)),
    ((0, 7), dict(dy=-1, hy=-1, eyes="wide", mouth="open", wing="mid", tail=0, feet=("hang", 1),
                  tuft=-1, shadow=False)),
    ((3, 6), dict(tall=True, hy=-2, tilt=-1, eyes="half")),  # 伸懒腰：拔高、抬头
    ((3, 7), dict(tall=True, hy=-3, tilt=-1, eyes="happy", mouth="open", wing="mid", tuft=1)),
        ]
    if name == "pelican":
        return [
            ((3, 4), dict(crank=180, bob=3, eyes="half", tails="droop", tyres="flat")),  # 落地压扁：蹲下、瘪胎
            ((0, 6), dict(bob=-2, eyes="wide", mouth="open", far="up", tails="up", legs="hang",
                          shadow=False)),
            ((0, 7), dict(bob=-1, eyes="wide", mouth="open", far="mid", tails="ride1",
                          legs="hang2", shadow=False)),
            ((3, 6), dict(lift=1, tilt=-1, eyes="half")),  # 伸懒腰：脖子拉长、抬头
            ((3, 7), dict(lift=2, tilt=-1, eyes="happy", mouth="open")),
        ]
    return []


def build_atlas(frames, draw, path, name=""):
    atlas = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))
    for row, name_ in enumerate(ATLAS_ROWS):
        for col, pose in enumerate(frames(name_)[:COLS]):
            atlas.alpha_composite(draw(pose), (col * CELL_W, row * CELL_H))
    for col, pose in enumerate(frames("gaze")[COLS:]):
        atlas.alpha_composite(draw(pose), (col * CELL_W, GAZE_ROW2 * CELL_H))
    for (row, col), pose in extra_cells(name):
        atlas.alpha_composite(draw(pose), (col * CELL_W, row * CELL_H))
    atlas.save(path, lossless=True)
    return atlas


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, frames, draw in (("pane", pane_frames, draw_pane),
                               ("zippy", zippy_frames, draw_zippy),
                               ("pelican", pelican_frames, draw_pelican)):
        path = os.path.join(OUT_DIR, name + ".webp")
        atlas = build_atlas(frames, draw, path, name)
        bbox = atlas.crop((0, 0, CELL_W, CELL_H)).getbbox()
        print(name, os.path.getsize(path), "idle bbox", bbox)
    print("written to", OUT_DIR)


if __name__ == "__main__":
    main()