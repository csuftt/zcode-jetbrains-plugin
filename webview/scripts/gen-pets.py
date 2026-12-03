"""Generate original built-in pixel pet atlases in the Codex pet V2 format.

Format: 1536x2288, 8 columns x 11 rows, cell 192x208.
Rows: idle, run-right, run-left, waving, jumping, failed, waiting, running,
review, gaze(8 dirs), gaze(next 8 dirs).

Art is original, drawn programmatically at 64x64 and upscaled 3x (nearest).
"""
from __future__ import annotations

import math
import os

from PIL import Image, ImageDraw

CELL_W, CELL_H = 192, 208
COLS, ROWS = 8, 11
LOG = 64
SCALE = 3
PASTE_Y = CELL_H - LOG * SCALE  # 16
OUT_DIR = r"G:\tmp\petgen\out"

DARK = (31, 41, 55, 255)

# ---------------------------------------------------------------- primitives


def rr(d, box, radius, fill, outline=None, width=1):
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def line(d, pts, fill, width=1):
    d.line(pts, fill=fill, width=width, joint="curve")


def dot(d, x, y, fill):
    d.point((x, y), fill=fill)


def star(d, cx, cy, r, fill):
    d.line((cx - r, cy, cx + r, cy), fill=fill, width=1)
    d.line((cx, cy - r, cx, cy + r), fill=fill, width=1)
    d.point((cx - 1, cy - 1), fill=fill)
    d.point((cx + 1, cy - 1), fill=fill)
    d.point((cx - 1, cy + 1), fill=fill)
    d.point((cx + 1, cy + 1), fill=fill)


def eye(d, x, y, kind, gaze=(0, 0), socket=(15, 33, 44, 255), iris=(126, 231, 255, 255)):
    # 5x5 socket with a 2x2 iris that can shift for gaze.
    if kind == "blink":
        d.rectangle((x + 1, y + 2, x + 3, y + 2), fill=iris)
        return
    if kind == "happy":
        line(d, [(x, y + 2), (x + 1, y + 1), (x + 2, y + 1), (x + 3, y + 2)], iris)
        return
    if kind == "x":
        line(d, [(x, y), (x + 4, y + 4)], iris)
        line(d, [(x + 4, y), (x, y + 4)], iris)
        return
    gx, gy = gaze
    gx = max(-1, min(1, gx))
    gy = max(-1, min(1, gy))
    rr(d, (x, y, x + 4, y + 4), 1, socket)
    ix = x + 1 + gx
    iy = y + 1 + gy
    d.rectangle((ix, iy, ix + 2, iy + 2), fill=iris)


# ---------------------------------------------------------------- ZBot


def draw_zbot(pose) -> Image.Image:
    img = Image.new("RGBA", (LOG, LOG), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    teal = (78, 201, 176, 255)
    teal_d = (46, 158, 138, 255)
    teal_l = (163, 240, 224, 255)
    belly = (207, 249, 242, 255)
    metal = (154, 167, 180, 255)
    accent = (242, 184, 75, 255)
    y = pose.get("y", 0)
    lean = pose.get("lean", 0)
    feet_dy = pose.get("feet", 0)
    eyes = pose.get("eyes", "open")
    gaze = pose.get("gaze", (0, 0))
    arm_l = pose.get("arm_l", "down")
    arm_r = pose.get("arm_r", "down")
    legs = pose.get("legs", 0)
    laptop = pose.get("laptop", False)
    fx = pose.get("fx")

    def X(x):
        return x + lean

    # feet (grounded unless jumping)
    fy = feet_dy
    for fx0, phase in ((20, 1 if legs in (0, 1) else 0), (36, 1 if legs in (2, 3) else 0)):
        off = 2 if phase else 0
        rr(d, (X(fx0 + off), 50 + fy, X(fx0 + 8 + off), 55 + fy), 2, teal_d, DARK)
        d.rectangle((X(fx0 + 2 + off), 52 + fy, X(fx0 + 2 + off), 54 + fy), fill=DARK)

    # arms behind body
    def arm(side):
        sx = 17 if side == "l" else 47
        sy = 36 + y
        pose_name = arm_l if side == "l" else arm_r
        if pose_name == "up":
            ex = -8 if side == "l" else 8
            line(d, [(X(sx), sy), (X(sx + ex), sy - 10)], teal, 3)
            d.ellipse((X(sx + ex) - 2, sy - 13, X(sx + ex) + 2, sy - 9), fill=teal_l, outline=DARK)
        elif pose_name == "type":
            line(d, [(X(sx), sy), (X(sx + (4 if side == "l" else -4)), sy + 8)], teal, 3)
        else:
            line(d, [(X(sx), sy), (X(sx + (-4 if side == "l" else 4)), sy + 8)], teal, 3)

    arm("l")
    arm("r")

    # body
    rr(d, (X(18), 32 + y, X(46), 52 + y), 7, teal, DARK)
    if not laptop:
        rr(d, (X(24), 37 + y, X(40), 50 + y), 3, belly, teal_d)
        # Z logo
        line(d, [(X(28), 41 + y), (X(36), 41 + y)], teal_d, 2)
        line(d, [(X(36), 41 + y), (X(28), 47 + y)], teal_d, 2)
        line(d, [(X(28), 47 + y), (X(36), 47 + y)], teal_d, 2)

    # head
    rr(d, (X(13), 12 + y, X(51), 35 + y), 9, teal, DARK)
    # head highlight
    line(d, [(X(18), 14 + y), (X(30), 14 + y)], teal_l)

    # antenna
    line(d, [(X(32), 12 + y), (X(32), 7 + y)], metal, 2)
    d.ellipse((X(29), 3 + y, X(35), 9 + y), fill=accent, outline=DARK)

    # side bolts
    d.ellipse((X(10), 21 + y, X(16), 27 + y), fill=metal, outline=DARK)
    d.ellipse((X(48), 21 + y, X(54), 27 + y), fill=metal, outline=DARK)

    # face screen
    rr(d, (X(18), 17 + y, X(46), 31 + y), 4, (16, 36, 46, 255), DARK)
    eye(d, X(22), 21 + y, eyes, gaze)
    eye(d, X(37), 21 + y, eyes, gaze)
    # mouth
    if eyes == "happy":
        line(d, [(X(30), 27 + y), (X(32), 29 + y), (X(34), 27 + y)], teal_l)
    elif eyes == "x":
        line(d, [(X(30), 28 + y), (X(34), 28 + y)], teal_l)
    else:
        line(d, [(X(30), 28 + y), (X(34), 28 + y)], teal_l)

    if laptop:
        rr(d, (X(18), 39 + y, X(46), 51 + y), 3, (28, 36, 48, 255), DARK)
        d.rectangle((X(21), 41 + y, X(43), 48 + y), fill=(10, 22, 30, 255))
        line(d, [(X(23), 43 + y), (X(26), 45 + y), (X(23), 47 + y)], iris_cyan, 1)
        line(d, [(X(41), 43 + y), (X(38), 45 + y), (X(41), 47 + y)], iris_cyan, 1)

    if fx == "confetti":
        star(d, X(10), 10 + y, 2, accent)
        star(d, X(54), 8 + y, 2, (255, 138, 174, 255))
        star(d, X(8), 26 + y, 2, iris_cyan)
        star(d, X(56), 24 + y, 2, accent)
    if fx == "question":
        d.rectangle((X(51), 10 + y, X(55), 11 + y), fill=accent)
        d.point((X(55), 12 + y), fill=accent)
        d.point((X(55), 13 + y), fill=accent)
        d.rectangle((X(52), 14 + y, X(55), 15 + y), fill=accent)
        d.point((X(53), 17 + y), fill=accent)
    if fx == "sweat":
        d.rectangle((X(50), 14 + y, X(51), 17 + y), fill=(120, 190, 255, 255))

    return img


iris_cyan = (126, 231, 255, 255)


# ---------------------------------------------------------------- Momo cat


def draw_momo(pose) -> Image.Image:
    img = Image.new("RGBA", (LOG, LOG), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cream = (246, 216, 168, 255)
    cream_d = (222, 183, 126, 255)
    orange = (233, 164, 91, 255)
    pink = (255, 158, 170, 255)
    brown = (74, 55, 40, 255)
    y = pose.get("y", 0)
    lean = pose.get("lean", 0)
    feet_dy = pose.get("feet", 0)
    eyes = pose.get("eyes", "open")
    gaze = pose.get("gaze", (0, 0))
    arm_l = pose.get("arm_l", "down")
    arm_r = pose.get("arm_r", "down")
    legs = pose.get("legs", 0)
    laptop = pose.get("laptop", False)
    fx = pose.get("fx")
    tail_sway = pose.get("tail", 0)

    def X(x):
        return x + lean

    # tail
    tx = 47 + tail_sway
    line(d, [(X(45), 46 + y), (X(tx + 4), 43 + y), (X(tx + 7), 37 + y), (X(tx + 6), 33 + y)], orange, 3)
    line(d, [(X(45), 46 + y), (X(tx + 4), 43 + y), (X(tx + 7), 37 + y), (X(tx + 6), 33 + y)], brown, 1)
    d.ellipse((X(tx + 4), 31 + y, X(tx + 8), 35 + y), fill=pink, outline=brown)

    # feet
    fy = feet_dy
    for fx0, phase in ((20, 1 if legs in (0, 1) else 0), (36, 1 if legs in (2, 3) else 0)):
        off = 2 if phase else 0
        rr(d, (X(fx0 + off), 50 + fy, X(fx0 + 9 + off), 55 + fy), 3, cream_d, brown)
        d.rectangle((X(fx0 + 3 + off), 53 + fy, X(fx0 + 3 + off), 54 + fy), fill=brown)

    # arms
    def arm(side):
        sx = 17 if side == "l" else 47
        sy = 37 + y
        pose_name = arm_l if side == "l" else arm_r
        if pose_name == "up":
            ex = -9 if side == "l" else 9
            line(d, [(X(sx), sy), (X(sx + ex), sy - 11)], cream_d, 3)
            d.ellipse((X(sx + ex) - 2, sy - 14, X(sx + ex) + 2, sy - 10), fill=cream, outline=brown)
        elif pose_name == "type":
            line(d, [(X(sx), sy), (X(sx + (5 if side == "l" else -5)), sy + 9)], cream_d, 3)
        else:
            line(d, [(X(sx), sy), (X(sx + (-4 if side == "l" else 4)), sy + 9)], cream_d, 3)

    arm("l")
    arm("r")

    # body
    rr(d, (X(17), 33 + y, X(47), 52 + y), 8, cream, brown)
    if not laptop:
        rr(d, (X(24), 39 + y, X(40), 51 + y), 4, (255, 238, 210, 255))

    # ears (behind head)
    d.polygon([(X(14), 18 + y), (X(20), 6 + y), (X(27), 16 + y)], fill=orange, outline=brown)
    d.polygon([(X(37), 16 + y), (X(44), 6 + y), (X(50), 18 + y)], fill=orange, outline=brown)
    d.polygon([(X(17), 16 + y), (X(20), 10 + y), (X(24), 15 + y)], fill=pink)
    d.polygon([(X(40), 15 + y), (X(44), 10 + y), (X(47), 16 + y)], fill=pink)

    # head
    rr(d, (X(12), 13 + y, X(52), 38 + y), 11, cream, brown)
    # forehead stripes
    line(d, [(X(29), 15 + y), (X(29), 18 + y)], orange, 1)
    line(d, [(X(32), 14 + y), (X(32), 18 + y)], orange, 1)
    line(d, [(X(35), 15 + y), (X(35), 18 + y)], orange, 1)

    # eyes
    eye(d, X(21), 22 + y, eyes, gaze, socket=(255, 255, 255, 255), iris=DARK)
    eye(d, X(38), 22 + y, eyes, gaze, socket=(255, 255, 255, 255), iris=DARK)
    # blush
    d.rectangle((X(16), 28 + y, X(18), 29 + y), fill=pink)
    d.rectangle((X(45), 28 + y, X(47), 29 + y), fill=pink)
    # nose + mouth
    d.polygon([(X(31), 28 + y), (X(33), 28 + y), (X(32), 30 + y)], fill=pink, outline=brown)
    if eyes == "happy":
        line(d, [(X(29), 31 + y), (X(31), 33 + y)], brown)
        line(d, [(X(35), 31 + y), (X(33), 33 + y)], brown)
    else:
        line(d, [(X(29), 32 + y), (X(32), 32 + y)], brown)
        line(d, [(X(32), 32 + y), (X(35), 32 + y)], brown)
    # whiskers
    line(d, [(X(14), 26 + y), (X(19), 27 + y)], brown)
    line(d, [(X(14), 30 + y), (X(19), 29 + y)], brown)
    line(d, [(X(45), 27 + y), (X(50), 26 + y)], brown)
    line(d, [(X(45), 29 + y), (X(50), 30 + y)], brown)

    if laptop:
        rr(d, (X(18), 39 + y, X(46), 51 + y), 3, (28, 36, 48, 255), brown)
        d.rectangle((X(21), 41 + y, X(43), 48 + y), fill=(10, 22, 30, 255))
        line(d, [(X(23), 43 + y), (X(26), 45 + y), (X(23), 47 + y)], iris_cyan, 1)
        line(d, [(X(41), 43 + y), (X(38), 45 + y), (X(41), 47 + y)], iris_cyan, 1)

    if fx == "confetti":
        star(d, X(10), 9 + y, 2, pink)
        star(d, X(54), 8 + y, 2, iris_cyan)
        star(d, X(7), 25 + y, 2, (242, 184, 75, 255))
        star(d, X(57), 24 + y, 2, pink)
    if fx == "question":
        d.rectangle((X(51), 9 + y, X(55), 10 + y), fill=(242, 184, 75, 255))
        d.point((X(55), 11 + y), fill=(242, 184, 75, 255))
        d.point((X(55), 12 + y), fill=(242, 184, 75, 255))
        d.rectangle((X(52), 13 + y, X(55), 14 + y), fill=(242, 184, 75, 255))
        d.point((X(53), 16 + y), fill=(242, 184, 75, 255))
    if fx == "sweat":
        d.rectangle((X(51), 13 + y, X(52), 16 + y), fill=(120, 190, 255, 255))

    return img


# ---------------------------------------------------------------- frame tables

GAZE_DIRS = []
for n in range(16):
    ang = n * (2 * math.pi / 16)
    # direction n=0 is up; clockwise. dx=sin, dy=-cos
    GAZE_DIRS.append((round(math.sin(ang)), round(-math.cos(ang))))

IDLE_POSES = [
    dict(y=0, eyes="open"),
    dict(y=0, eyes="open"),
    dict(y=1, eyes="open"),
    dict(y=1, eyes="blink"),
    dict(y=1, eyes="open"),
    dict(y=0, eyes="open"),
]


def row_frames(name):
    if name == "idle":
        return [dict(p, tail=s) for p, s in zip(IDLE_POSES, (1, 2, 2, 1, 0, 0))]
    if name == "run-right":
        out = []
        for i in range(8):
            leg = i % 4
            out.append(dict(y=0 if leg % 2 else 1, legs=leg, lean=1, eyes="open",
                            arm_l="side" if leg % 2 else "down", arm_r="side" if leg % 2 else "down",
                            tail=2 if leg % 2 else 0))
        return out
    if name == "run-left":
        return [dict(f, lean=-1) for f in row_frames("run-right")]
    if name == "waving":
        return [
            dict(y=0, arm_r="up", eyes="happy"),
            dict(y=0, arm_r="up", eyes="happy"),
            dict(y=1, arm_r="up", eyes="open"),
            dict(y=0, arm_r="up", eyes="open"),
        ]
    if name == "jumping":
        return [
            dict(y=-2, feet=-6, arm_l="up", arm_r="up", eyes="happy"),
            dict(y=-4, feet=-12, arm_l="up", arm_r="up", eyes="happy"),
            dict(y=-5, feet=-14, arm_l="up", arm_r="up", eyes="open"),
            dict(y=-3, feet=-8, arm_l="up", arm_r="up", eyes="open"),
            dict(y=0, feet=0, eyes="open"),
        ]
    if name == "failed":
        return [
            dict(y=2, eyes="x", lean=[0, -1, 0, 1][i % 4], arm_l="down", arm_r="down",
                 fx="sweat", tail=0)
            for i in range(8)
        ]
    if name == "waiting":
        return [
            dict(y=0, eyes="open", fx="question", arm_l="down", arm_r="down", tail=1),
            dict(y=1, eyes="open", fx="question", arm_l="down", arm_r="down", tail=2),
            dict(y=1, eyes="blink", fx="question", arm_l="down", arm_r="down", tail=2),
            dict(y=1, eyes="open", fx="question", arm_l="down", arm_r="down", tail=2),
            dict(y=0, eyes="open", fx="question", arm_l="down", arm_r="down", tail=1),
            dict(y=0, eyes="open", fx="question", arm_l="down", arm_r="down", tail=1),
        ]
    if name == "running":
        return [
            dict(y=0, eyes="open", gaze=(0, 1), laptop=True, arm_l="type", arm_r="type", tail=0),
            dict(y=1, eyes="open", gaze=(1, 1), laptop=True, arm_l="type", arm_r="type", tail=1),
            dict(y=1, eyes="open", gaze=(0, 1), laptop=True, arm_l="type", arm_r="type", tail=1),
            dict(y=0, eyes="open", gaze=(-1, 1), laptop=True, arm_l="type", arm_r="type", tail=0),
            dict(y=0, eyes="open", gaze=(0, 1), laptop=True, arm_l="type", arm_r="type", tail=0),
            dict(y=1, eyes="open", gaze=(1, 1), laptop=True, arm_l="type", arm_r="type", tail=1),
        ]
    if name == "review":
        return [
            dict(y=0, eyes="happy", arm_l="up", arm_r="up", fx="confetti"),
            dict(y=-2, feet=-3, eyes="happy", arm_l="up", arm_r="up", fx="confetti"),
            dict(y=-4, feet=-6, eyes="happy", arm_l="up", arm_r="up", fx="confetti"),
            dict(y=-2, feet=-3, eyes="happy", arm_l="up", arm_r="up", fx="confetti"),
            dict(y=0, eyes="happy", arm_l="up", arm_r="up", fx="confetti"),
            dict(y=0, eyes="open", arm_l="up", arm_r="up", fx="confetti"),
        ]
    if name == "gaze":
        return [dict(y=0, eyes="open", gaze=GAZE_DIRS[n]) for n in range(16)]
    raise ValueError(name)


def build_atlas(draw_fn, path):
    atlas = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))
    row_names = [
        "idle", "run-right", "run-left", "waving", "jumping",
        "failed", "waiting", "running", "review", "gaze",
    ]
    preview_rows = []
    for row, name in enumerate(row_names):
        frames = row_frames(name)
        if name == "gaze":
            row_frames_list = frames[:8]
        else:
            row_frames_list = frames
        for col, pose in enumerate(row_frames_list):
            cell = draw_fn(pose)
            if name == "gaze":
                pass
            elif name == "run-left":
                pass
            big = cell.resize((LOG * SCALE, LOG * SCALE), Image.NEAREST)
            atlas.alpha_composite(big, (col * CELL_W, row * CELL_H + PASTE_Y))
        preview_rows.append((name, row))
    if True:
        frames = row_frames("gaze")[8:]
        for col, pose in enumerate(frames):
            cell = draw_fn(pose)
            big = cell.resize((LOG * SCALE, LOG * SCALE), Image.NEAREST)
            atlas.alpha_composite(big, (col * CELL_W, 10 * CELL_H + PASTE_Y))
    atlas.save(path)
    return atlas


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    zbot = build_atlas(draw_zbot, os.path.join(OUT_DIR, "zbot.webp"))
    momo = build_atlas(draw_momo, os.path.join(OUT_DIR, "momo.webp"))
    for atlas, name in ((zbot, "zbot"), (momo, "momo")):
        bg = Image.new("RGBA", atlas.size, (246, 247, 249, 255))
        bg.alpha_composite(atlas)
        bg.resize((atlas.width // 2, atlas.height // 2), Image.LANCZOS).save(
            os.path.join(OUT_DIR, name + "-preview.png"))
        # row contact sheets
        for row in (0, 1, 7, 8, 9):
            crop = atlas.crop((0, row * CELL_H, CELL_W * COLS, (row + 1) * CELL_H))
            sheet = Image.new("RGBA", crop.size, (246, 247, 249, 255))
            sheet.alpha_composite(crop)
            sheet.save(os.path.join(OUT_DIR, f"{name}-row{row}.png"))
    print("written to", OUT_DIR)


if __name__ == "__main__":
    main()