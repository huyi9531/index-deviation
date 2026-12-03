"""把温度计图形渲染成多尺寸 .ico 与浮窗暗态用的 Logo.png。

为什么是温度计：产品自己的分档词表就是 cold / cool / neutral / warm / hot，
温度计是这张词表的实物版；而且它不是「炒股 App 都用仪表盘」那个平均值。
（四个物象做过实机对比：仪表在 50px 太挤、牛头只代表涨、天平细线糊成一团，
 详见 .agents/ledger.md 与 git log。）

关键做法：
- 先按 8 倍画再降采样。Pillow 的圆角矩形/椭圆直接画 16px 会有硬毛边，
  16px 这一档尤其明显（管子的两条边能不能立住全靠这一步）。
- 几何按 256 单位网格写死，改比例只改下面那组常量。
- .ico 那一版**带**圆角底（资源管理器/任务栏里就是一个成形的小方块）；
  Logo.png 那一版**不带**圆角 —— 浮窗暗态由 Window Region 裁「三圆角 + 右下直角」，
  底图的圆角比 Region 小的话，角上会漏出桌面。

用法：python make-logo.py   （或从仓库根目录 python windows/float/make-logo.py）
"""
import os
from PIL import Image, ImageDraw

OUT = os.path.dirname(os.path.abspath(__file__))
S = 8                          # 超采样倍率

BG = (18, 21, 26, 255)         # #12151a
GLASS = (239, 236, 228, 255)   # 玻璃/外壳
MERCURY = (208, 138, 46, 255)  # 琥珀，与站点的 --color-amber 同族

# 256 单位网格上的关键尺寸
TUBE_W, TUBE_TOP, TUBE_R = 52, 40, 26
BULB_BOTTOM = 246          # 球泡下沿
BULB_R = 46
CORE_W, CORE_TOP, CORE_R = 26, 116, 30

# 整体缩放：标记在画布里先按这个比例缩，再垂直居中。
# 用户反馈「温度计大了一点点」，调小只动这一个数（0.92 ≈ 四周各留出 4% 的余量）。
MARK_SCALE = 0.92


def draw(size: int, rounded: bool) -> Image.Image:
    n = size * S
    k = n / 256.0
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if rounded:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=int(56 * k), fill=BG)
    else:
        d.rectangle([0, 0, n, n], fill=BG)

    cx = n / 2.0
    m = k * MARK_SCALE

    # 标记（管顶 → 球泡下沿）缩完之后在画布里垂直居中，四周余量因此是对称的
    span = (BULB_BOTTOM - TUBE_TOP) * m
    top = (n - span) / 2.0
    bulb_cy = top + span - BULB_R * m
    br = BULB_R * m
    tw, tr = TUBE_W * m, TUBE_R * m

    # 玻璃：先管后球，球盖住接缝
    d.rounded_rectangle([cx - tw / 2, top, cx + tw / 2, bulb_cy], radius=tr, fill=GLASS)
    d.ellipse([cx - br, bulb_cy - br, cx + br, bulb_cy + br], fill=GLASS)

    # 水银：管芯 + 球芯（管芯顶端按它与球心的距离等比缩放，不另设绝对值）
    cw, cr = CORE_W * m, CORE_R * m
    ctop = bulb_cy - (BULB_BOTTOM - BULB_R - CORE_TOP) * m
    d.rounded_rectangle([cx - cw / 2, ctop, cx + cw / 2, bulb_cy], radius=cr / 2, fill=MERCURY)
    d.ellipse([cx - cr, bulb_cy - cr, cx + cr, bulb_cy + cr], fill=MERCURY)

    return img.resize((size, size), Image.LANCZOS)


SIZES = [16, 24, 32, 48, 64, 128, 256]

frames = [draw(s, True) for s in SIZES]
frames[-1].save(os.path.join(OUT, "IndexFloat.ico"), sizes=[(s, s) for s in SIZES])

draw(512, False).save(os.path.join(OUT, "Logo.png"))

# 检视图：各档真实尺寸 + 16px 放大 8 倍（改完几何先看这张）
ladder = Image.new("RGB", (760, 330), (10, 12, 14))
x = 20
for s in SIZES[:-1]:
    im = draw(s, True)
    ladder.paste(im, (x, 40 + (128 - s)), im)
    x += s + 24
big = draw(128, True)
ladder.paste(big, (620, 40), big)
zoom = draw(16, True).resize((128, 128), Image.NEAREST)
ladder.paste(zoom, (20, 190), zoom)
# 检视图只是给自己看的产物：写不出去就跳过，不能因为它把正式产物弄失败
try:
    ladder.save(os.path.join(OUT, "logo", "ladder.png"))
    print("IndexFloat.ico / Logo.png / logo/ladder.png")
except Exception as exc:
    print("IndexFloat.ico / Logo.png（检视图跳过：%s）" % exc)
