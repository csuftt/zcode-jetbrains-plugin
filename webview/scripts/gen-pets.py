"""Generate original built-in pixel pet atlases in the Codex pet V2 format.

Format: 1536x2288, 8 columns x 11 rows, cell 192x208.
Rows: idle, run-right, run-left, waving, jumping, failed, waiting, running,
review, gaze(8 dirs), gaze(next 8 dirs).

Art is original character-grid pixel art drawn straight into the 192x208 cell.
One art pixel = 4 source pixels (the pack's pixelSize), i.e. 1.5 CSS px at 100%
(k = 6): half the grain of the upstream native species (ZU_MASCOT_PX = 3). The
engine snaps one art pixel to a whole number of device pixels, so the grain
stays even at any display scale. Feet stand on row 45 of the 48x52 cell, which
contains the Codex foot anchor (100, 182).

Run:  python -I webview/scripts/gen-pets.py     (output goes to OUT_DIR)
"""
from __future__ import annotations

import math
import os

from PIL import Image

CELL_W, CELL_H = 192, 208
COLS, ROWS = 8, 11
GPX = 4
GW, GH = CELL_W // GPX, CELL_H // GPX  # 48 x 52 art pixels
CX = 100 // GPX      # center line = left edge of column 25 (= foot anchor x)
GROUND = 182 // GPX  # row 45 (y 180..184) = sole row, holds foot anchor y
OUT_DIR = r"G:\tmp\petgen\out"

NONSOLID = (".", "h")  # transparent + shadow: never outlined, never trigger outline


# ---------------------------------------------------------------- grid helpers


def new_grid(w=GW, h=GH):
    return [["."] * w for _ in range(h)]


def W(cv):
    return len(cv[0])


def H(cv):
    return len(cv)


def put(cv, x, y, ch):
    if 0 <= y < H(cv) and 0 <= x < W(cv):
        cv[y][x] = ch


def blit(cv, rows, x, y):
    for j, row in enumerate(rows):
        for i, ch in enumerate(row):
            if ch != ".":
                put(cv, x + i, y + j, ch)


def rect(cv, x, y, w, h, ch):
    for yy in range(y, y + h):
        for xx in range(x, x + w):
            put(cv, xx, yy, ch)


def rrect(cv, x, y, w, h, r, ch, top=True, bottom=True):
    """Rounded rect: corner rows are inset along a circle of radius r."""
    for yy in range(h):
        d = min(yy, h - 1 - yy)
        inset = 0
        if d < r and (top if yy < h / 2 else bottom):
            inset = r - round(math.sqrt(r * r - (r - d) ** 2))
        for xx in range(x + inset, x + w - inset):
            put(cv, xx, y + yy, ch)


def thick_line(cv, x0, y0, x1, y1, r, ch):
    """Cells whose center lies within r of the segment (x0,y0)-(x1,y1)."""
    ax, ay, bx, by = x0 + 0.5, y0 + 0.5, x1 + 0.5, y1 + 0.5
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    for y in range(H(cv)):
        for x in range(W(cv)):
            px, py = x + 0.5, y + 0.5
            t = 0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
            if math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= r:
                cv[y][x] = ch


def outline(cv, ch="o"):
    """1-pixel outline around every solid cell (8-neighbourhood, corners included)."""
    h, w = H(cv), W(cv)
    add = []
    for y in range(h):
        for x in range(w):
            if cv[y][x] != ".":
                continue
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    nx, ny = x + dx, y + dy
                    if (dx or dy) and 0 <= nx < w and 0 <= ny < h and cv[ny][nx] not in NONSOLID:
                        add.append((x, y))
                        break
                else:
                    continue
                break
    for x, y in add:
        cv[y][x] = ch


def bevel(cv, base, light, dark):
    """Lighten the top/left rim and darken the right/bottom rim of every `base` cell."""
    h, w = H(cv), W(cv)
    edits = []
    for y in range(h):
        for x in range(w):
            if cv[y][x] != base:
                continue

            def nb(dx, dy, x=x, y=y):
                nx, ny = x + dx, y + dy
                return cv[ny][nx] if 0 <= nx < w and 0 <= ny < h else "."

            if nb(0, -1) != base:
                edits.append((x, y, light))
            elif nb(-1, 0) != base:
                edits.append((x, y, light))
            elif nb(1, 0) != base:
                edits.append((x, y, dark))
            elif nb(0, 1) != base:
                edits.append((x, y, dark))
    for x, y, ch in edits:
        cv[y][x] = ch


def layer(draw, bevel_spec=None, ch="o"):
    """Draw one part on its own grid, bevel + outline it; stamp() overlays it as a unit."""
    lay = new_grid()
    draw(lay)
    if bevel_spec:
        bevel(lay, *bevel_spec)
    outline(lay, ch)
    return lay


def stamp(cv, lay):
    for y in range(GH):
        for x in range(GW):
            if lay[y][x] != ".":
                cv[y][x] = lay[y][x]


def shadow(cv, x0, x1, row=GROUND):
    """Ground shadow: fills whatever is still empty on the sole row."""
    for x in range(x0, x1 + 1):
        if cv[row][x] == ".":
            cv[row][x] = "h"


def render(cv, pal):
    img = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
    for y in range(GH):
        for x in range(GW):
            c = pal.get(cv[y][x])
            if c:
                img.paste(c, (x * GPX, y * GPX, (x + 1) * GPX, (y + 1) * GPX))
    return img


def draw_grid(body, symbols, pal, pose):
    cv = new_grid()
    body(cv, pose)
    for sym in pose.get("fx", ()):
        symbols[sym](cv, pose)
    return render(cv, pal)


GAZE_DIRS = []
for n in range(16):
    ang = n * (2 * math.pi / 16)
    # direction n=0 is up; clockwise. dx=sin, dy=-cos
    GAZE_DIRS.append((round(math.sin(ang)), round(-math.cos(ang))))

ATLAS_ROWS = [
    "idle", "run-right", "run-left", "waving", "jumping",
    "failed", "waiting", "running", "review", "gaze",
]
ATLAS_GAZE_ROW2 = 10  # last 8 gaze frames take a row of their own

# ---------------------------------------------------------------- Gooey (ZC-GUI window sprite)
#
# 形象取自插件图标「ZC GUI 窗口版」：白窗框 + 靛蓝标题栏当脸 + 屏幕正中一个白色 Z。
# 小一号版本（用户口径「基础尺寸调小点」）：窗口 20x13（原 26x18），脸 3 行、眼 4x3，
# 连腿站高 19 格（原 24）；宽度仍比初版略窄，长宽比贴近用户点名的 28/18。

G_W, G_H = 20, 13                # window size without outline
G_X0 = CX - G_W // 2             # 15
G_Y0 = GROUND - 16               # window top (rows 29..41): outline row + leg row + 2 shoe rows follow

GPAL = {
    "o": (30, 41, 59, 255),      # outline slate-800
    "t": (99, 102, 241, 255),    # title bar top rim indigo-500
    "T": (79, 70, 229, 255),     # title bar indigo-600
    "U": (67, 56, 202, 255),     # title bar lower rows indigo-700
    "F": (238, 242, 255, 255),   # window frame indigo-50
    "f": (199, 210, 254, 255),   # frame shade indigo-200
    "S": (30, 41, 59, 255),      # screen slate-800
    "M": (51, 65, 85, 255),      # screen top reflection slate-700
    "s": (49, 46, 129, 255),     # screen bottom gradient indigo-900
    "W": (255, 255, 255, 255),
    "K": (15, 23, 42, 255),
    "j": (100, 116, 139, 255),   # legs slate-500 (visible on dark and light)
    "A": (129, 140, 248, 255),   # accent indigo-400
    "G": (74, 222, 128, 255),
    "R": (248, 113, 113, 255),
    "Y": (253, 224, 71, 255),
    "P": (251, 113, 133, 255),   # blush / heart
    "B": (125, 211, 252, 255),   # sweat drop
    "h": (15, 23, 42, 46),       # shadow
}

G_STAND = ((G_X0 + 4, 0), (G_X0 + 12, 0))   # shoe left column (4 wide) + rows above ground
G_TUCK = ((G_X0 + 4, -3), (G_X0 + 12, -3))  # feet pulled up against the window bottom
# rows: rim, 3 title-bar (face) rows, frame, 6 screen rows, shaded screen row, frame
G_ROW_COLORS = ["t", "T", "U", "U", "F"] + ["S"] * 6 + ["s", "F"]
ARC4 = [".WW.", "W..W"]  # happy closed eye "^" (4 wide)


def g_eye(kind, gaze, side):
    """One eye, 4x3 rows. side 0 = viewer's left."""
    gx, gy = gaze
    if kind == "open":
        rows = [list(".WW."), list("WWWW"), list(".WW.")]
        px, py = 1 + gx, 1 + gy  # 2x1 pupil（上下两行只有中间两格亮，瞳孔不上浮出界）
        if py != 1:
            px = 1
        for xx in range(px, px + 2):
            rows[py][xx] = "K"
        return ["".join(r) for r in rows]
    if kind == "blink":
        return ["....", ".WW.", "...."]
    if kind == "happy":
        return ["...."] + ARC4
    if kind == "squint":  # >_<  (left eye ">", right eye "<")
        return ["W...", ".W..", "W..."] if side == 0 else ["...W", "..W.", "...W"]
    if kind == "wide":
        rows = [list(".WW."), list("WWWW"), list(".WW.")]
        rows[1][2] = "K"  # small pupil
        return ["".join(r) for r in rows]
    raise ValueError(kind)


def g_screen_rows(name, arg=0):
    """Screen content, (G_W - 4) wide x 7 rows (row 0 sits under the top reflection line)."""
    sw = G_W - 4
    rows = [["."] * sw for _ in range(7)]

    def put_rows(src, x, y):
        for j, row in enumerate(src):
            for i, ch in enumerate(row):
                if ch != ".":
                    rows[y + j][x + i] = ch

    if name == "logo":  # 居中一个白色 Z，铺满屏幕、两侧只留 2 格（第 0 行被反光线盖住，从第 1 行起）
        put_rows(["W" * 12, "." * 7 + "W" * 5, "." * 4 + "W" * 4, "W" * 5, "W" * 12, "W" * 12], 2, 1)
    elif name == "smile":
        for x in (2, 10):
            put_rows(ARC4, x, 2)
        put_rows(["W...W", ".WWW."], 5, 4)
    elif name == "check":
        lay = new_grid(sw, 7)
        thick_line(lay, 2, 4, 5, 6, 0.9, "G")
        thick_line(lay, 5, 6, 13, 0, 0.9, "G")
        rows = lay
    elif name == "x":
        lay = new_grid(sw, 7)
        thick_line(lay, 4, 0, 11, 6, 1.1, "R")
        thick_line(lay, 11, 0, 4, 6, 1.1, "R")
        rows = lay
    elif name == "dots":
        for i in range(arg):
            for yy in range(3, 5):
                for xx in range(3 + i * 4, 5 + i * 4):
                    rows[yy][xx] = "A"
    elif name == "code":
        lines = [  # (indent, length, color)
            (1, 8, "A"), (4, 7, "W"), (1, 12, "P"), (2, 5, "G"),
            (1, 6, "W"), (6, 5, "A"), (1, 9, "G"), (2, 8, "P"),
        ]
        for slot in range(3):
            ind, ln, ch = lines[(slot * 2 + arg) % len(lines)]
            for xx in range(ind + 1, ind + 1 + ln):
                rows[2 + slot * 2][xx] = ch
    else:
        raise ValueError(name)
    return rows


def g_arm(side, kind, x, y):
    """One arm as a layer (2 wide). side 0 = viewer's left; (x, y) = window top-left."""
    lay = new_grid()
    d = -1 if side == 0 else 1            # outward direction
    edge = x - 1 if side == 0 else x + G_W  # window side column (outline)
    ax = edge + d
    if kind == "down":
        rrect(lay, min(ax, ax + d), y + 6, 2, 5, 1, "F")
    elif kind in ("up", "up2"):
        steps = [(1, 3), (2, 2), (2, 1)] if kind == "up" else [(1, 3), (3, 2), (3, 0)]
        for ox, oy in steps:
            xb = min(edge + d * ox, edge + d * ox + d)
            rect(lay, xb, y + oy, 2, 2, "F")
    elif kind == "type":
        rrect(lay, min(ax, ax + d), y + 7, 2, 4, 0, "F")
        rect(lay, x + 1 if side == 0 else x + G_W - 4, y + 10, 3, 2, "F")
    else:
        raise ValueError(kind)
    outline(lay, "o")
    return lay


def g_body(cv, p):
    x = G_X0
    y = G_Y0 + p.get("y", 0)
    tilt = p.get("tilt", 0)

    # 腿：窗口描边行之下露出 1~2 行；鞋：白鞋带描边
    for fx, dy in p.get("feet", G_STAND) or ():
        fy = GROUND + dy
        if dy > -3:
            for yy in range(fy - 5, fy - 1):
                put(cv, fx + 1, yy, "j")
                put(cv, fx + 2, yy, "j")
        stamp(cv, layer(lambda l, fx=fx, fy=fy: rrect(l, fx, fy - 1, 4, 2, 1, "W")))

    # 窗口：上 7 行随倾角横移，下 6 行不动
    win = new_grid()
    rrect(win, x + tilt, y, G_W, 7, 2, "1", bottom=False)
    rrect(win, x, y + 7, G_W, 6, 2, "2", top=False)
    for yy in range(y, y + G_H):
        for xx in range(GW):
            if win[yy][xx] in ("1", "2"):
                win[yy][xx] = G_ROW_COLORS[yy - y]
    for yy in range(5, 12):  # 屏幕两侧的窗框
        xa = x + (tilt if yy < 7 else 0)
        for xx in (xa, xa + 1, xa + G_W - 2, xa + G_W - 1):
            win[y + yy][xx] = "F"
    content = ["".join(r) for r in g_screen_rows(*p["screen"])]
    blit(win, content[:2], x + 2 + tilt, y + 5)  # 前 2 行在上半截，跟着倾角走
    blit(win, content[2:], x + 2, y + 7)
    rect(win, x + 2 + tilt, y + 5, G_W - 4, 1, "M")  # 屏幕顶部一线反光
    outline(win, "o")
    stamp(cv, win)

    xt = x + tilt
    for side in (0, 1):
        blit(cv, g_eye(p.get("eyes", "open"), p.get("gaze", (0, 0)), side), xt + (4 if side == 0 else 12), y + 1)
    rect(cv, xt + 1, y + 3, 2, 1, "P")
    rect(cv, xt + G_W - 3, y + 3, 2, 1, "P")

    for side, kind in enumerate(p.get("arms", ("down", "down"))):
        stamp(cv, g_arm(side, kind, x, y))
    shadow(cv, x + 3, x + G_W - 4)


# ---- 周围符号（函数签名统一为 (cv, pose)，相位读 pose["phase"]）
DROP = [".B.", "BBB", "BBB", ".B."]

# 相对 (中线, 头顶上一行) 的落点：两侧的离身远一点，免得压在身体上
CONFETTI = [(-12, 6, "Y"), (12, 5, "P"), (-12, 1, "A"), (11, -1, "Y"), (-5, -2, "P"), (12, -3, "A"),
            (-8, -3, "G"), (6, -4, "R"), (0, -4, "G"), (3, -4, "A"), (-12, 3, "R"), (11, 7, "G"),
            (-2, -4, "Y"), (9, -3, "P"), (-10, -4, "B"), (12, 2, "Y")]


def confetti(cv, cx, top, phase):
    for i, (dx, dy, ch) in enumerate(CONFETTI):
        if (i + phase) % 3 != 2:
            rect(cv, cx + dx, top + dy + (phase % 2), 2, 2, ch)


def g_confetti(cv, p):
    confetti(cv, CX, G_Y0 - 1 + p.get("y", 0), p.get("phase", 0))


def g_thought(cv, p):
    phase = p.get("phase", 0)
    x, y = G_X0, G_Y0 + p.get("y", 0)
    stamp(cv, layer(lambda l: rect(l, x + G_W - 2, y - 2, 2, 2, "W")))
    stamp(cv, layer(lambda l: rect(l, x + G_W, y - 4, 1, 1, "W")))
    q = [".K.", "..K", ".K.", "...", ".K."]
    if phase >= 3:  # 问号散成点点
        q = ["...", ".K.", "...", "K..", "..."]
    bub = new_grid()
    rrect(bub, x + G_W - 6, y - 12, 8, 7, 2, "W")
    blit(bub, q, x + G_W - 3, y - 11)
    outline(bub, "o")
    stamp(cv, bub)


def g_sweat(cv, p):
    blit(cv, DROP, G_X0 + G_W + 2, G_Y0 + 2 + p.get("y", 0))


G_SYMBOLS = {"confetti": g_confetti, "thought": g_thought, "sweat": g_sweat}


def row_frames_gooey(name):
    def logo(caret=True):
        return ("logo", 0)

    def walk(i, d):
        f = i % 2
        (l, _), (r, _) = G_STAND
        if f == 0:   # d 方向那只脚在前
            feet = ((l, -1), (r + 3 * d, 0)) if d > 0 else ((l - 3 * d, 0), (r, -1))
        else:
            feet = ((l + 2 * d, 0), (r, -1)) if d > 0 else ((l, -1), (r - 2 * d, 0))
        return dict(screen=logo(), tilt=d, y=-1 if f else 0, gaze=(d, 0), feet=feet,
                    arms=("type", "type") if f else ("down", "down"))

    if name == "idle":
        return [
            dict(screen=logo()),
            dict(screen=logo()),
            dict(screen=logo(), y=-1),
            dict(eyes="blink", screen=logo(), y=-1),
            dict(screen=logo(), y=-1),
            dict(screen=logo()),
        ]
    if name == "run-right":
        return [walk(i, 1) for i in range(8)]
    if name == "run-left":
        return [walk(i, -1) for i in range(8)]
    if name == "waving":
        return [dict(eyes="happy", arms=("down", arm), screen=("smile", 0))
                for arm in ("up", "up2", "up", "down")]
    if name == "jumping":
        out = []
        for dy in (0, -4, -6, -4, 0):
            ground = dy == 0
            out.append(dict(eyes="happy", arms=("up", "up"), screen=("smile", 0), y=dy,
                            feet=G_STAND if ground else G_TUCK))
        return out
    if name == "failed":
        return [dict(eyes="squint", screen=("x", 0), tilt=(0, -1, 0, 1)[i % 4], y=1, feet=G_TUCK,
                     fx=("sweat",)) for i in range(8)]
    if name == "waiting":
        return [dict(screen=("dots", i % 3 + 1), arms=("type", "type"), gaze=(-1, -1), fx=("thought",),
                     phase=i) for i in range(6)]
    if name == "running":
        return [dict(screen=("code", i), arms=("type", "type"), gaze=(0, 1)) for i in range(6)]
    if name == "review":
        out = []
        for i, dy in enumerate((0, -2, -4, -2, 0, 0)):
            ground = dy == 0
            out.append(dict(eyes="happy", arms=("up", "up"), screen=("check", 0), y=dy,
                            feet=G_STAND if ground else G_TUCK, fx=("confetti",), phase=i))
        return out
    if name == "gaze":
        return [dict(screen=logo(), gaze=GAZE_DIRS[n], tilt=GAZE_DIRS[n][0]) for n in range(16)]
    raise ValueError(name)


def draw_gooey(pose) -> Image.Image:
    return draw_grid(g_body, G_SYMBOLS, GPAL, pose)


# ---------------------------------------------------------------- ZBot (teal terminal robot)
#
# 小一号版本（用户口径「基础尺寸调小点」）：头 16 宽 x 6 高、躯干 12 宽 x 8 高，连天线站高 21 格
# （原 头 22、躯干 16、26 格）；眼睛回到 3x3，胸屏 8x6（内容 6x4），胳膊 / 小腿 2 宽。

Z_HEAD = (CX - 8, 30, 16, 6)             # x, y, w, h
Z_SCREEN = (CX - 6, 31, 12, 4)
Z_EYE_X = (CX - 5, CX + 2)               # left column of each eye (3 wide, 3 tall)
Z_EYE_Y = 31
Z_EARS = ((CX - 11, 31), (CX + 9, 31))   # ear caps (2 wide, 4 tall)
Z_TORSO = (CX - 6, 35, 12, 8)            # top row sits under the head
Z_PANEL = (CX - 3, 36, 8, 6)
Z_LEG_X = (CX - 4, CX + 2)               # shins (2 wide)
Z_FOOT = ((CX - 5, 0), (CX + 1, 0))      # shoe left column (4 wide, 2 tall) + rows above ground
Z_TUCK = ((CX - 5, -3), (CX + 1, -3))
Z_ARM_X = (CX - 9, CX + 7)               # arms (2 wide)

ZPAL = {
    "o": (13, 52, 54, 255),      # outline teal-950
    "T": (45, 212, 191, 255),    # shell teal-400
    "L": (94, 234, 212, 255),    # shell light teal-300
    "D": (20, 184, 166, 255),    # shell shade teal-500
    "S": (15, 42, 52, 255),      # face screen
    "M": (30, 68, 80, 255),      # face screen reflection
    "C": (103, 232, 249, 255),   # eyes / mouth cyan-300
    "W": (255, 255, 255, 255),
    "E": (203, 213, 225, 255),   # ear caps slate-300
    "e": (148, 163, 184, 255),   # ear cap shade / antenna rod slate-400
    "A": (251, 191, 36, 255),    # antenna lamp amber-400
    "a": (252, 211, 77, 255),    # lamp highlight amber-300
    "n": (146, 64, 14, 255),     # lamp off orange-800
    "F": (240, 253, 250, 255),   # chest screen teal-50
    "Z": (15, 118, 110, 255),    # chest Z teal-700
    "k": (100, 116, 139, 255),   # shins slate-500 (visible on dark and light)
    "t": (15, 118, 110, 255),    # shoes teal-700
    "u": (51, 154, 140, 255),    # shoe light
    "V": (99, 102, 241, 255),    # code colors
    "G": (74, 222, 128, 255),
    "R": (248, 113, 113, 255),
    "Y": (250, 204, 21, 255),
    "P": (244, 114, 182, 255),
    "B": (125, 211, 252, 255),   # sweat drop
    "h": (15, 23, 42, 46),       # shadow
}

ARC3 = [".C.", "C.C"]  # happy closed eye "^"
Z_Z = ["ZZZZZZ", "...ZZ.", ".ZZ...", "ZZZZZZ"]


def z_eyes(cv, kind, gaze, y):
    gx, gy = gaze
    for i, ex in enumerate(Z_EYE_X):
        x, yy = ex + gx, Z_EYE_Y + y + gy
        if kind == "open":
            rrect(cv, x, yy, 3, 3, 1, "C")
        elif kind == "blink":
            rect(cv, x, yy + 2, 3, 1, "C")
        elif kind == "happy":
            blit(cv, ARC3, x, yy + 1)
        elif kind == "squint":  # >_<
            blit(cv, ["C..", ".C.", "C.."] if i == 0 else ["..C", ".C.", "..C"], x, yy)
        elif kind == "wide":
            rrect(cv, x, yy, 3, 3, 1, "W")
            rect(cv, x + 1, yy, 1, 2, "S")
        else:
            raise ValueError(kind)


def z_mouth(cv, kind, y):
    # 嘴只占两眼之间的第 23~26 列，不贴眼睛（眼在第 31~33 行）
    if kind == "smile":
        rect(cv, CX - 2, 34 + y, 4, 1, "C")
    elif kind == "happy":
        blit(cv, ["C.C", ".C."], CX - 1, 33 + y)
    elif kind == "o":
        blit(cv, [".C.", "C.C", ".C."], CX - 1, 32 + y)
    else:
        rect(cv, CX - 1, 34 + y, 2, 1, "C")


def z_panel(cv, x, y, name, arg=0):
    """8x6 chest screen: 1-px bezel + 6x4 content area."""
    rrect(cv, x, y, 8, 6, 1, "o")
    rect(cv, x + 1, y + 1, 6, 4, "F")
    cx, cy = x + 1, y + 1
    if name == "z":
        blit(cv, Z_Z, cx, cy)
    elif name == "x":
        lay = new_grid(6, 4)
        thick_line(lay, 1, 0, 4, 3, 0.55, "R")
        thick_line(lay, 4, 0, 1, 3, 0.55, "R")
        blit(cv, ["".join(r) for r in lay], cx, cy)
    elif name == "check":
        lay = new_grid(6, 4)
        thick_line(lay, 0, 2, 2, 3, 0.6, "G")
        thick_line(lay, 2, 3, 5, 0, 0.6, "G")
        blit(cv, ["".join(r) for r in lay], cx, cy)
    elif name == "dots":
        for i in range(arg):
            rect(cv, cx + i * 2, cy + 1, 1, 2, "C")
    elif name == "code":
        lines = [(0, 4, "V"), (2, 3, "G"), (1, 4, "P")]
        for row, (ind, ln, ch) in enumerate(lines[arg % 3:] + lines[:arg % 3]):
            rect(cv, cx + ind, cy + (0, 2, 3)[row], ln, 1, ch)
    else:
        raise ValueError(name)


def z_arm(side, kind, y):
    """One arm as a layer (2 wide). side 0 = viewer's left."""
    lay = new_grid()
    d = -1 if side == 0 else 1           # outward direction
    ax = Z_ARM_X[side] + (-2 * d if kind == "back" else d if kind == "fwd" else 0)
    top = 36 + y
    if kind == "down":
        rrect(lay, ax, top, 2, 7, 1, "T")
    elif kind in ("back", "fwd"):        # 跑步摆臂：后摆的藏在躯干后、前摆的短一截压低
        rrect(lay, ax, top + (1 if kind == "fwd" else 0), 2, 5 if kind == "back" else 6, 1, "T")
    elif kind in ("up", "up2"):          # 向外侧斜举
        steps = [(1, 2), (2, 1), (2, 0)] if kind == "up" else [(1, 2), (3, 1), (3, -1)]
        for ox, oy in steps:
            xb = min(ax + d * ox, ax + d * ox + d)
            rect(lay, xb, top + oy, 2, 2, "T")
        rrect(lay, xb - 2 if side == 0 else xb + 1, top + oy - 2, 3, 2, 1, "T")  # 拳头（接在最后一块外侧）
    elif kind == "type":                 # 上臂下垂 + 小臂收到身前下方
        rrect(lay, ax, top, 2, 5, 1, "T")
        rect(lay, ax + 2 if side == 0 else ax - 3, top + 4, 3, 2, "T")
    elif kind == "think":                # 托着下巴
        rrect(lay, ax, top - 3, 2, 10, 1, "T")
        rrect(lay, ax - 2 if side == 0 else ax, top - 4, 4, 2, 1, "T")
    else:
        raise ValueError(kind)
    bevel(lay, "T", "L", "D")
    outline(lay, "o")
    return lay


def z_body(cv, p):
    y = p.get("y", 0)
    tilt = p.get("tilt", 0)
    arms = p.get("arms", ("down", "down"))

    # 摆到身后的手臂先画（被躯干盖住大半）
    for side, kind in enumerate(arms):
        if kind == "back":
            stamp(cv, z_arm(side, kind, y))

    # 躯干 + 小腿 + 鞋（一整圈描边）
    rrect(cv, Z_TORSO[0], Z_TORSO[1] + y, Z_TORSO[2], Z_TORSO[3], 2, "T")
    for i, (fx, dy) in enumerate(p.get("feet", Z_FOOT) or ()):
        fy = GROUND + dy
        if dy > -3:  # 收脚贴身时不画小腿
            for yy in range(Z_TORSO[1] + Z_TORSO[3] - 2 + y, fy - 1):
                rect(cv, Z_LEG_X[i], yy, 2, 1, "k")
        rrect(cv, fx, fy - 1, 4, 2, 1, "t")
    bevel(cv, "T", "L", "D")
    bevel(cv, "t", "u", "o")
    outline(cv, "o")

    # 胸屏
    z_panel(cv, Z_PANEL[0], Z_PANEL[1] + y, *p.get("panel", "z"))

    # 耳罩 → 头（头描边压出脖颈分界）
    hx, hy, hw, hh = Z_HEAD
    hx, hy = hx + tilt, hy + y
    for ex, ey in Z_EARS:
        stamp(cv, layer(lambda l, ex=ex, ey=ey: rrect(l, ex + tilt, ey + y, 2, 4, 1, "E"),
                        ("E", "W", "e")))

    def head(l):
        rrect(l, hx, hy, hw, hh, 2, "T")

    stamp(cv, layer(head, ("T", "L", "D")))
    put(cv, hx + 1, hy + 1, "W")   # 顶部高光
    sx, sy, sw, sh = Z_SCREEN
    rrect(cv, sx + tilt, sy + y, sw, sh, 1, "S")
    rect(cv, sx + tilt + 1, sy + y, sw - 2, 1, "M")
    z_eyes(cv, p.get("eyes", "open"), p.get("gaze", (0, 0)), y)
    z_mouth(cv, p.get("mouth", "line"), y)

    # 天线：灯 2x2，杆 1 粒（落在灯与头的描边行之间）
    lamp = p.get("bulb", "A")
    stamp(cv, layer(lambda l: rrect(l, CX - 1 + tilt, 27 + y, 2, 2, 0, lamp)))
    if lamp == "A":
        put(cv, CX - 1 + tilt, 27 + y, "a")
    put(cv, CX + tilt, 29 + y, "e")

    for side, kind in enumerate(arms):
        if kind != "back":
            stamp(cv, z_arm(side, kind, y))
    if p.get("shadow", True):
        shadow(cv, 12, 37)


def z_sparks(cv, p):
    x, y = CX, 30 + p.get("y", 0)
    rect(cv, x - 14, y + 1, 2, 2, "Y")
    rect(cv, x - 16, y + 4, 2, 2, "Y")
    rect(cv, x + 13, y - 1, 2, 2, "R")


Z_SYMBOLS = {
    "sweat": lambda cv, p: blit(cv, DROP, 37, 32),
    "sparks": z_sparks,
    "confetti": lambda cv, p: confetti(cv, CX, 29 + p.get("y", 0), p.get("phase", 0)),
}


def row_frames_zbot(name):
    def fr(**kw):
        d = dict(panel=("z", 0))
        d.update(kw)
        return d

    def walk(i, d):
        f = i % 2
        (l, _), (r, _) = Z_FOOT
        if f == 0:   # d 方向那只脚在前
            feet = ((l, -1), (r + 2 * d, 0)) if d > 0 else ((l - 2 * d, 0), (r, -1))
        else:
            feet = ((l + 2 * d, 0), (r, -1)) if d > 0 else ((l, -1), (r - 2 * d, 0))
        return fr(y=-1 if f else 0, tilt=d, gaze=(d, 0), feet=feet,
                  arms=("fwd", "back") if f == 0 else ("back", "fwd"))

    if name == "idle":
        return [fr(y=dy, eyes="blink" if i == 3 else "open", bulb="n" if i == 4 else "A")
                for i, dy in enumerate((0, 0, -1, -1, -1, 0))]
    if name == "run-right":
        return [walk(i, 1) for i in range(8)]
    if name == "run-left":
        return [walk(i, -1) for i in range(8)]
    if name == "waving":
        return [fr(eyes="happy", mouth="smile", arms=("down", arm)) for arm in ("up", "up2", "up", "down")]
    if name == "jumping":
        out = []
        for i, dy in enumerate((0, -4, -6, -4, 0)):
            ground = dy == 0
            out.append(fr(eyes="happy", mouth="happy", arms=("up", "up"), y=dy, bulb="Y" if i == 2 else "A",
                          feet=Z_FOOT if ground else Z_TUCK, shadow=ground))
        return out
    if name == "failed":
        return [fr(eyes="squint", mouth="o", panel=("x", 0), tilt=(0, -1, 0, 1)[i % 4], y=1, feet=Z_TUCK,
                     bulb="R", fx=("sweat", "sparks")) for i in range(8)]
    if name == "waiting":
        return [fr(gaze=(-1, -1), arms=("think", "down"), panel=("dots", i % 3 + 1), y=-1 if i in (1, 2) else 0)
                for i in range(6)]
    if name == "running":
        return [fr(gaze=(0, 1), arms=("type", "type"), y=1 if i in (1, 2, 5) else 0, panel=("code", i),
                     eyes="blink" if i == 4 else "open") for i in range(6)]
    if name == "review":
        out = []
        for i, dy in enumerate((0, -2, -4, -2, 0, 0)):
            ground = dy == 0
            out.append(fr(eyes="happy", mouth="happy", arms=("up", "up"), panel=("check", 0), y=dy,
                          bulb="Y" if i % 2 else "P", feet=Z_FOOT if ground else Z_TUCK, shadow=ground,
                          fx=("confetti",), phase=i))
        return out
    if name == "gaze":
        return [fr(gaze=GAZE_DIRS[n], tilt=GAZE_DIRS[n][0]) for n in range(16)]
    raise ValueError(name)


def draw_zbot(pose) -> Image.Image:
    return draw_grid(z_body, Z_SYMBOLS, ZPAL, pose)


# ---------------------------------------------------------------- build


def build_atlas_grid(frames, draw, path):
    """每帧已是 192x208 的格，直接按行列拼，不缩放不偏移。"""
    atlas = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))
    for row, name in enumerate(ATLAS_ROWS):
        for col, pose in enumerate(frames(name)[:COLS]):
            atlas.alpha_composite(draw(pose), (col * CELL_W, row * CELL_H))
    for col, pose in enumerate(frames("gaze")[COLS:]):
        atlas.alpha_composite(draw(pose), (col * CELL_W, ATLAS_GAZE_ROW2 * CELL_H))
    atlas.save(path, lossless=True)  # 像素画不走有损，免得描边出毛边
    return atlas


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, frames, draw in (("gooey", row_frames_gooey, draw_gooey), ("zbot", row_frames_zbot, draw_zbot)):
        atlas = build_atlas_grid(frames, draw, os.path.join(OUT_DIR, name + ".webp"))
        bbox = atlas.crop((0, 0, CELL_W, CELL_H)).getbbox()
        print(name, os.path.getsize(os.path.join(OUT_DIR, name + ".webp")), "idle bbox", bbox,
              "art", ((bbox[2] - bbox[0]) // GPX, (bbox[3] - bbox[1]) // GPX))
    print("written to", OUT_DIR)


if __name__ == "__main__":
    main()
