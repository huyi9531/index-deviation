"""把仪表图形渲染成多尺寸 PNG 与 .ico。

选仪表那个方向：半圆刻度 + 一根偏左的指针。指针偏左 = 低位，偏右 = 高位，
不依赖颜色也能看懂方向。

关键做法：
- 4 倍超采样（1024 画完再缩），Pillow 的 arc 没有抗锯齿，直接画 256 会有毛边
- 深色圆角底 + 亮色刻度，这样在浅色和深色桌面上都看得清
- 同时导出透明底版本，方便以后放到标题栏之类的地方
"""
import os
import sys
from PIL import Image, ImageDraw

OUT = os.path.dirname(os.path.abspath(__file__))
S = 1024  # 超采样画布

INK = (230, 226, 218, 255)     # #E6E2DA
GREEN = (62, 176, 124, 255)    # #3EB07C
RED = (222, 106, 92, 255)      # #DE6A5C
TRACK = (58, 66, 78, 255)      # 未占用的刻度
BG = (22, 25, 29, 255)         # #16191D
BORDER = (44, 50, 58, 255)


def draw(with_background: bool) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    k = S / 48.0

    if with_background:
        r = int(S * 0.2)
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=BG, outline=BORDER, width=max(1, int(1.2 * k)))

    cx, cy, rad = 24 * k, 34 * k, 17 * k
    w = max(2, int(2.5 * k))
    box = [cx - rad, cy - rad, cx + rad, cy + rad]

    # 上半圆分三段：左绿（低位）— 中灰（常态）— 右红（高位）
    # Pillow 的角度以 3 点钟为 0、顺时针增加，所以上半圆是 180→360
    d.arc(box, start=180, end=232, fill=GREEN, width=w)
    d.arc(box, start=232, end=308, fill=TRACK, width=w)
    d.arc(box, start=308, end=360, fill=RED, width=w)

    # 指针：偏左 45°，指向绿区
    tipx, tipy = 15.2 * k, 22.4 * k
    d.line([(cx, cy), (tipx, tipy)], fill=INK, width=max(2, int(2.2 * k)))
    # 两端补圆头（Pillow 的 line 没有 cap）
    for (px, py, pr) in [(tipx, tipy, 1.5), (cx, cy, 2.8)]:
        d.ellipse([px - pr * k, py - pr * k, px + pr * k, py + pr * k], fill=INK)

    return img


def main():
    big_bg = draw(True)
    big_clear = draw(False)

    # 预览用 PNG（256）
    big_bg.resize((256, 256), Image.Resampling.LANCZOS).save(os.path.join(OUT, "logo-gauge-256.png"))
    big_clear.resize((256, 256), Image.Resampling.LANCZOS).save(os.path.join(OUT, "logo-gauge-256-clear.png"))

    # Windows 图标：多尺寸打包，Pillow 会从 256 逐级缩
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    big_bg.save(os.path.join(OUT, "IndexFloat.ico"), sizes=sizes)

    # 顺手给一张 24px 的放大对照，确认小尺寸没糊
    small = big_bg.resize((24, 24), Image.Resampling.LANCZOS)
    small.resize((240, 240), Image.Resampling.NEAREST).save(os.path.join(OUT, "logo-gauge-24-zoom.png"))

    print("ok")
    for name in ["logo-gauge-256.png", "logo-gauge-256-clear.png", "IndexFloat.ico", "logo-gauge-24-zoom.png"]:
        p = os.path.join(OUT, name)
        print(f"  {name:<28} {os.path.getsize(p):>6} bytes")


if __name__ == "__main__":
    sys.exit(main())
