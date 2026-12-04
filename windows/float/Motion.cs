using System;
using System.Collections.Generic;

namespace IndexFloat
{
    /// <summary>外壳几何（物理像素）。膨胀时只改这三个数。</summary>
    struct Geom
    {
        public float W;
        public float H;
        public float R;

        public Geom(float w, float h, float r) { W = w; H = h; R = r; }
    }

    /// <summary>
    /// 弹簧按「响应周期 T（秒）+ 阻尼比 ζ」给，不写死 k/c ——
    /// 换 DPI、换幅度时手感不变，这两个数也能直接写进文档。
    /// </summary>
    struct SpringSpec
    {
        public float Z;   // 阻尼比：1 = 临界（不过冲），0.78 ≈ 1.3% 过冲
        public float T;   // 响应周期（秒）

        public SpringSpec(float z, float t) { Z = z; T = t; }
    }

    /// <summary>
    /// 过渡动效的纯逻辑：弹簧积分、进度、命中。
    ///
    /// 全部不碰 GDI+ / 窗口句柄 —— `--selftest` 能直接验，改参数时先跑它。
    /// 数值口径与 docs/proto/float-motion.html（原型）一致：
    /// 半隐式 Euler + 4 次子步，60fps 下与解析解误差 < 0.3%。
    /// </summary>
    static class Motion
    {
        public const float FrameDt = 1f / 60f;

        /// <summary>灵动档：实测过冲约 1.3%、稳定约 333ms（原型里定下来的）。</summary>
        public static SpringSpec Lively() { return new SpringSpec(0.78f, 0.28f); }

        /// <summary>
        /// 推进一步。dt 用真实经过时间（不是固定 1/60）——
        /// 定时器抖动时动画仍然按墙钟走，不会忽快忽慢。
        /// </summary>
        public static void Step(ref Geom x, ref Geom v, Geom target, SpringSpec s, float dt)
        {
            if (dt <= 0f) return;
            float w0 = (float)(2 * Math.PI / s.T);
            float k = w0 * w0;
            float c = 2f * s.Z * w0;

            // 子步数跟着 dt 走：一帧掉到 50ms 时 4 个子步会发散，这里自动加密
            int n = (int)Math.Ceiling(dt / 0.004f);
            if (n < 4) n = 4;
            if (n > 40) n = 40;
            float h = dt / n;

            for (int i = 0; i < n; i++)
            {
                v.W += (-k * (x.W - target.W) - c * v.W) * h;
                v.H += (-k * (x.H - target.H) - c * v.H) * h;
                v.R += (-k * (x.R - target.R) - c * v.R) * h;
                x.W += v.W * h;
                x.H += v.H * h;
                x.R += v.R * h;
            }
        }

        /// <summary>落定判据：位置进入 ±0.5px 且速度已经很小。太快收会留下肉眼可见的“最后一跳”。</summary>
        public static bool Settled(ref Geom x, ref Geom v, Geom to)
        {
            return Math.Abs(x.W - to.W) < 0.5f
                && Math.Abs(x.H - to.H) < 0.5f
                && Math.Abs(v.W) < 8f
                && Math.Abs(v.H) < 8f;
        }

        /// <summary>从 from 积分到 to，按 60fps 采样 —— 只给自检与读数用，界面走 Step。</summary>
        public static List<Geom> Record(Geom from, Geom to, SpringSpec s, int maxFrames)
        {
            List<Geom> list = new List<Geom>();
            Geom x = from;
            Geom v = new Geom(0, 0, 0);
            list.Add(x);
            for (int i = 1; i < maxFrames; i++)
            {
                Step(ref x, ref v, to, s, FrameDt);
                list.Add(x);
                if (i > 6 && Settled(ref x, ref v, to)) break;
            }
            return list;
        }

        /// <summary>
        /// 生长进度 0..1：位移大的那个轴说了算。
        /// 亮 → 展开 时宽度不变，只看 W 会永远返回 1（展开过程中内容直接全亮），
        /// 所以必须按主轴取。
        /// </summary>
        public static float Progress(Geom from, Geom to, Geom cur)
        {
            float dw = Math.Abs(to.W - from.W);
            float dh = Math.Abs(to.H - from.H);
            float p;
            if (dw >= dh && dw > 0.5f) p = (from.W - cur.W) / (from.W - to.W);
            else if (dh > 0.5f) p = (from.H - cur.H) / (from.H - to.H);
            else p = 1f;
            return Clamp01(p);
        }

        /// <summary>
        /// 点在“三圆角 + 右下直角”的外壳里吗？
        /// 逐像素透明的窗口不做命中测试就会在桌面上留一块透明死区 ——
        /// 看不见，但点桌面图标和任务栏会被它吞掉。
        /// </summary>
        public static bool Hit(float px, float py, float w, float h, float r)
        {
            if (px < 0f || py < 0f || px > w || py > h) return false;
            if (r > 0f)
            {
                if (OutsideCorner(px, py, r, r, r)) return false;             // 左上
                if (OutsideCorner(px, py, w - r, r, r)) return false;         // 右上
                if (OutsideCorner(px, py, r, h - r, r)) return false;         // 左下
            }
            return true;   // 右下是直角
        }

        /// <summary>点落在圆角所在的方形里、且在圆外 —— 只有这种情况算“出去了”。</summary>
        static bool OutsideCorner(float px, float py, float cx, float cy, float r)
        {
            float dx = px - cx;
            float dy = py - cy;
            // 必须在角的方形内（dx/dy 都在 [-r,0]）：上边中点离右上角很远，
            // 它的 dist>r 但并不是“在角外”——漏了这两个下界会把整条上边判成外面。
            if (dx >= 0f || dy >= 0f) return false;
            if (dx < -r || dy < -r) return false;
            return dx * dx + dy * dy > r * r;
        }

        /// <summary>
        /// 过冲比例（相对整段位移）。按行进方向取正负，所以收起方向也算得对。
        /// </summary>
        public static float Overshoot(Geom from, Geom to, List<Geom> frames)
        {
            float over = 0f;
            float sw = to.W - from.W;
            float sh = to.H - from.H;
            for (int i = 0; i < frames.Count; i++)
            {
                if (Math.Abs(sw) > 1f)
                {
                    float o = (frames[i].W - to.W) * Math.Sign(sw) / Math.Abs(sw);
                    if (o > over) over = o;
                }
                if (Math.Abs(sh) > 1f)
                {
                    float o = (frames[i].H - to.H) * Math.Sign(sh) / Math.Abs(sh);
                    if (o > over) over = o;
                }
            }
            return over;
        }

        /// <summary>最后一次离开 ±0.5px 带的时刻（取首帧会被过冲提前触发）。</summary>
        public static float SettleSeconds(Geom to, List<Geom> frames)
        {
            int last = 0;
            for (int i = 0; i < frames.Count; i++)
            {
                if (Math.Abs(frames[i].W - to.W) > 0.5f || Math.Abs(frames[i].H - to.H) > 0.5f)
                    last = i;
            }
            return last * FrameDt;
        }

        static float Clamp01(float t)
        {
            if (t < 0f) return 0f;
            if (t > 1f) return 1f;
            return t;
        }
    }
}
