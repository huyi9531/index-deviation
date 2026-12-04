using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace IndexFloat
{
    /// <summary>
    /// 常驻浮窗。一个窗口、一个 UI 线程、全部自绘。
    ///
    /// v3「会长的牌子」：窗口固定成最大尺寸（252×323 + 阴影留白），真正的浮窗是画在
    /// 位图里的一个圆角矩形外壳，按弹簧长大/缩回；内容按**最终尺寸**排好、贴住正在生长的
    /// 左/上边缘，只被外壳裁剪露出 —— 中途不重排。
    ///
    /// 为什么必须逐像素透明（WS_EX_LAYERED + UpdateLayeredWindow）：
    /// ① 圆角用 Region 裁是二值掩码，实测角点 alpha 只有 0/255 两档跳变，40px 的 logo 上
    ///    能看出台阶；② 没有逐像素 alpha 就没有软阴影，牌子读起来像壁纸的一部分；
    /// ③ 每帧改窗口尺寸+重建 Region 会闪（微软文档自己写 layered window 才
    ///    "without the flickering typical of complex window regions"）。
    /// 代价是命中测试要自己做（WM_NCHITTEST），否则桌面右下角会多出一块看不见的点击死区。
    /// </summary>
    class FloatForm : Form
    {
        // 设计尺寸，全部是 96 DPI 下的逻辑像素；实际像素 = 逻辑 * scale
        const int BaseWidth = 252;
        const int BaseHeight = 323;    // 38 + 26×10 + 25，展开态的最大高度
        const int CollapsedHeight = 40;
        // 暗态是 1:1 —— 整块就是 logo 本身，不再是一条药丸里塞个 16px 记号
        const int DarkWidth = 40;
        const int DarkHeight = 40;
        const int HeaderHeight = 38;   // 展开后头部高度
        const int RowHeight = 26;
        const int FooterHeight = 25;
        const int MaxRows = 10;
        const int DetailHeight = 230;
        const int ShadowPad = 22;      // 左/上留给投影的留白（右/下贴着屏幕边，用不上）

        enum Mode
        {
            /// <summary>没有新事、数据可信：只有一个记号，屏幕上没有可读的字。</summary>
            Dark,
            /// <summary>有未确认事件，或数据不可信（故障灯）。</summary>
            Lit,
            /// <summary>用户点开的十行。</summary>
            Expanded,
        }

        // 三色三语义，永不重叠（见 float-spec.md 第 3 节）
        static readonly Color Blue = Color.FromArgb(0x4A, 0x90, 0xD9);   // 系统在工作
        static readonly Color Amber = Color.FromArgb(0xD8, 0xA0, 0x3E);  // 数据旧了
        static readonly Color Gray = Color.FromArgb(0x6E, 0x6A, 0x62);   // 无事
        static readonly Color Down = Color.FromArgb(0x3E, 0xB0, 0x7C);   // 低于均价
        static readonly Color Up = Color.FromArgb(0xDE, 0x6A, 0x5C);     // 高于均价
        static readonly Color TextMain = Color.FromArgb(0xE6, 0xE2, 0xDA);
        static readonly Color TextDim = Color.FromArgb(0x8E, 0x8A, 0x82);

        readonly AppState state;
        ContextMenuStrip menu;
        ToolStripMenuItem miMarkRead;
        ToolStripMenuItem miRelight;
        ToolStripMenuItem miAlwaysOn;

        float scale = 1f;
        Mode mode = Mode.Dark;
        Mode paintMode = Mode.Dark;   // 画某一层时临时切换（同一套绘制代码画两个副本）

        // 图层：内容按最终尺寸画好，动画时只做 alpha 与裁剪
        Bitmap layerLit;
        Bitmap layerExp;
        Bitmap markBmp;               // 已缩到 Px(40) 的 logo
        int expPaintH;                // 展开层里脚注的基准高度（= 当前行数决定的高度）

        // 逐像素透明画布
        Bitmap canvas;
        Graphics cg;
        IntPtr hdcMem;
        int winW, winH;               // 窗口物理尺寸（= 最大体外框 + 阴影留白）
        int padPx;

        // 动画状态（全是物理像素）
        Geom cur;                     // 当前外壳
        Geom vel;                     // 速度
        Geom target;
        Geom fromGeom;                // 本次过渡的起点（算进度用）
        Mode fromMode = Mode.Dark;
        SpringSpec spring = Motion.Lively();
        System.Threading.Timer animTimer;
        Stopwatch clock = Stopwatch.StartNew();
        float lastTick;
        int tickQueued;
        int animFrames;
        float animStart;

        // 详情卡：点了哪一行（-1 = 不显示）
        int detailIndex = -1;

        // 全屏检测：每 5 秒问一次系统「现在有没有全屏程序」
        System.Windows.Forms.Timer fsTimer;

        // 字体缓存：OnPaint 里每次 new Font 会让 GC 每秒产生几十个对象，
        // 常驻程序跑一天就是几万次分配。字体大小不随窗口尺寸变，建一次就够。
        Font fName;    // 9pt 中文正文
        Font fMono;    // 9pt 等宽数字
        Font fSmall;   // 8pt
        Font fTiny;    // 7.5pt
        Font fTitle;   // 10.5pt
        Font fLink;    // 8.5pt

        // 拖动：区分「点一下」和「按住拖」，阈值 3 逻辑像素
        bool dragging;
        bool dragMoved;
        Point dragCursorStart;
        Point dragWindowStart;

        public FloatForm(string baseUrl)
            : this(baseUrl, 0)
        {
        }

        public FloatForm(string baseUrl, int pollSeconds)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            // 自绘 + 不擦背景：画面全部走 UpdateLayeredWindow，WM_PAINT 不该再画任何东西
            SetStyle(
                ControlStyles.UserPaint |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.Opaque,
                true);

            state = new AppState(baseUrl, pollSeconds);
            state.Changed += delegate
            {
                if (IsDisposed) return;
                try
                {
                    BeginInvoke(new MethodInvoker(delegate
                    {
                        RebuildLayers();     // 数据变了，先重画两个图层
                        RecomputeMode();     // 高度可能变（行数），会起一段过渡
                        RefreshMenuState();
                        Render();
                    }));
                }
                catch (Exception) { }
            };

            BuildMenu();
        }

        // 不抢焦点：浮窗一弹就激活，会在打字时把光标夺走。
        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE —— 点击不激活
                cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW —— 不出现在 Alt+Tab
                cp.ExStyle |= 0x00080000; // WS_EX_LAYERED   —— 逐像素 alpha（UpdateLayeredWindow 必需）
                return cp;
            }
        }

        void BuildMenu()
        {
            menu = new ContextMenuStrip();

            ToolStripMenuItem auto = new ToolStripMenuItem("开机自启");
            auto.Checked = AutoStart.IsEnabled();
            auto.Click += delegate
            {
                bool target = !auto.Checked;
                // 写失败就别把勾选改过去，否则界面对用户撒谎
                if (AutoStart.SetEnabled(target)) auto.Checked = target;
            };
            menu.Items.Add(auto);
            menu.Items.Add(new ToolStripSeparator());

            miMarkRead = new ToolStripMenuItem("标记全部已读");
            miMarkRead.Click += delegate
            {
                state.Acknowledge();
                Collapse();
            };
            menu.Items.Add(miMarkRead);

            miRelight = new ToolStripMenuItem("重新显示当前触发");
            miRelight.Click += delegate
            {
                state.Relight();
                Expand();
            };
            menu.Items.Add(miRelight);
            menu.Items.Add(new ToolStripSeparator());

            miAlwaysOn = new ToolStripMenuItem("常亮模式");
            miAlwaysOn.Click += delegate { state.AlwaysOn = !state.AlwaysOn; };
            menu.Items.Add(miAlwaysOn);

            menu.Items.Add("立即刷新", null, delegate { state.RefreshNow(); });
            menu.Items.Add("复位到右下角", null, delegate { PlaceAtCorner(); });
            menu.Items.Add("在浏览器打开", null, delegate
            {
                try { System.Diagnostics.Process.Start("https://index.aiconductor.top/"); }
                catch (Exception ex) { Log("open site failed: " + ex.Message); }
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { Close(); });

            menu.Opening += delegate { RefreshMenuState(); };
        }

        void RefreshMenuState()
        {
            bool hasPending = state.Pending.Count > 0;
            miMarkRead.Enabled = hasPending && !state.IsUntrusted && !state.IsLoading;
            miRelight.Enabled = !state.IsUntrusted && !state.IsLoading;
            miAlwaysOn.Checked = state.AlwaysOn;
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            using (Graphics g = Graphics.FromHwnd(Handle))
            {
                scale = g.DpiX / 96f;
            }
            fName = new Font("Microsoft YaHei UI", 9f);
            fMono = new Font("Consolas", 9f);
            fSmall = new Font("Microsoft YaHei UI", 8f);
            fTiny = new Font("Microsoft YaHei UI", 7.5f);
            fTitle = new Font("Microsoft YaHei UI", 10.5f);
            fLink = new Font("Microsoft YaHei UI", 8.5f);

            LoadMark();
            CreateSurface();
            RebuildLayers();

            // 起点就是暗态，不要从 (0,0) 长出来
            mode = Derived();
            cur = Home(mode);
            fromGeom = cur;
            target = cur;
            vel = new Geom(0, 0, 0);

            PlaceAtCorner();
            Render();
            Log("load mode=" + mode + " win=" + winW + "x" + winH + " loc=" + Location + " scale=" + scale);
        }

        /// <summary>
        /// 暗态的记号：从嵌入资源取 Logo.png（/resource:Logo.png），不走 ico 的帧：
        /// ico 里 256 那一帧是 PNG 压缩存储，.NET Framework 的 Icon 读得了却画不出来
        /// （DrawIcon 报「参数 picture 必须可用作 Icon 的图片」，实测踩过）。
        /// </summary>
        void LoadMark()
        {
            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Logo.png"))
                {
                    if (s == null) { Log("logo resource missing"); return; }
                    using (Image img = Image.FromStream(s))
                    {
                        // 预缩到暗态实际尺寸：动画里还要从 40 缩到 6，
                        // 每帧从 512 直接缩会又慢又糊
                        int d = Px(DarkWidth);
                        markBmp = new Bitmap(d, d, PixelFormat.Format32bppArgb);
                        using (Graphics g = Graphics.FromImage(markBmp))
                        {
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            g.Clear(Color.Transparent);
                            g.DrawImage(img, new Rectangle(0, 0, d, d));
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("load mark failed: " + ex.Message);
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Log("shown visible=" + Visible + " hwnd=" + Handle + " rect=" + Bounds);
            state.Start();

            fsTimer = new System.Windows.Forms.Timer();
            fsTimer.Interval = 5000;
            fsTimer.Tick += delegate { CheckFullScreen(); };
            fsTimer.Start();
        }

        int Px(float logical) { return (int)Math.Round(logical * scale); }

        int LogicalWidth()
        {
            return mode == Mode.Dark ? DarkWidth : BaseWidth;
        }

        // ── 画布与图层 ─────────────────────────────────────────────────────

        /// <summary>
        /// 固定尺寸的逐像素透明画布。窗口永远这么大 —— 动画只改画在位图里的外壳，
        /// 不再改窗口尺寸（那是闪烁与重排的来源）。
        /// </summary>
        void CreateSurface()
        {
            padPx = Px(ShadowPad);
            winW = Px(BaseWidth) + padPx;
            winH = Px(BaseHeight) + padPx;

            canvas = new Bitmap(winW, winH, PixelFormat.Format32bppArgb);
            cg = Graphics.FromImage(canvas);

            IntPtr screen = GetDC(IntPtr.Zero);
            hdcMem = CreateCompatibleDC(screen);
            ReleaseDC(IntPtr.Zero, screen);

            ClientSize = new Size(winW, winH);
        }

        /// <summary>
        /// 把两个态的内容各画进一张位图。
        /// 为什么不在每帧重画：文字排版比几何贵得多，而内容只在轮询/点开详情时才变。
        /// 图层按最终尺寸画好，动画只做 alpha 与裁剪 —— 这就是「中途不重排」的实现。
        /// </summary>
        void RebuildLayers()
        {
            int lw = Px(BaseWidth);
            int lh = Px(CollapsedHeight);
            layerLit = Reuse(layerLit, lw, lh);
            using (Graphics g = Graphics.FromImage(layerLit))
            {
                Prep(g, lw, lh);
                paintMode = Mode.Lit;
                PaintHeader(g, lw, lh);
            }

            int ew = Px(BaseWidth);
            expPaintH = Px(ExpandedLogicalHeight());
            layerExp = Reuse(layerExp, ew, Px(BaseHeight));
            using (Graphics g = Graphics.FromImage(layerExp))
            {
                Prep(g, ew, Px(BaseHeight));
                paintMode = Mode.Expanded;
                PaintHeader(g, ew, expPaintH);
                PaintRows(g, ew, expPaintH);
                PaintDetail(g, ew, expPaintH);
            }
        }

        /// <summary>展开态的高度按当前行数算（数据没到时只有一条头部）。</summary>
        int ExpandedLogicalHeight()
        {
            int rows = 0;
            if (state.Last != null && state.Last.Rows != null)
                rows = Math.Min(state.Last.Rows.Count, MaxRows);
            if (rows == 0) return CollapsedHeight;
            return HeaderHeight + rows * RowHeight + FooterHeight;
        }

        /// <summary>
        /// 复用图层位图，并**按屏幕 DPI 设分辨率**。
        /// new Bitmap 的默认分辨率是 96，而 Graphics.FromImage 用它来把 pt 折算成 px ——
        /// 125% 屏上字号会被算成 12px 而不是 15px，又小又糊（实测踩过）。
        /// 分辨率与屏幕一致后，DrawImage 才是 1:1 直通，不再有重采样。
        /// </summary>
        Bitmap Reuse(Bitmap bmp, int w, int h)
        {
            if (bmp == null || bmp.Width != w || bmp.Height != h)
            {
                if (bmp != null) bmp.Dispose();
                bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                bmp.SetResolution(96f * scale, 96f * scale);
            }
            return bmp;
        }

        /// <summary>
        /// 图层底色：与外壳同一条竖向渐变。
        ///
        /// 为什么图层要画成**不透明**：ClearType（子像素抗锯齿）要求不透明背景，
        /// 画在透明位图上 GDI+ 会静默退回灰度抗锯齿 —— 那正是「文字比老版本发虚」的原因。
        /// 图层不透明之后还有两个好处：1:1 贴上去就是最终像素，不再经过 alpha 合成。
        /// </summary>
        static void Prep(Graphics g, int w, int h)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            // PixelOffsetMode 不要设 HighQuality：它会让字形落在半像素上，整段文字发虚
            g.PixelOffsetMode = PixelOffsetMode.None;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.Clear(Color.FromArgb(0x10, 0x13, 0x16));
            using (LinearGradientBrush bg = new LinearGradientBrush(
                new Rectangle(0, 0, w, Math.Max(2, h)),
                Color.FromArgb(0x15, 0x19, 0x1C),
                Color.FromArgb(0x0C, 0x0E, 0x10),
                90f))
            {
                g.FillRectangle(bg, 0, 0, w, h);
            }
        }

        // ── 状态机 ─────────────────────────────────────────────────────────

        /// <summary>没展开时应有的态：有未确认事件、数据不可信、或常亮模式 → 亮。</summary>
        Mode Derived()
        {
            bool fault = state.IsUntrusted || (state.IsLoading && state.FailStreak > 0);
            return (state.AlwaysOn || fault || state.Pending.Count > 0) ? Mode.Lit : Mode.Dark;
        }

        Geom Home(Mode m)
        {
            float w = Px(m == Mode.Dark ? DarkWidth : BaseWidth);
            float h = Px(m == Mode.Dark ? DarkHeight : (m == Mode.Expanded ? ExpandedLogicalHeight() : CollapsedHeight));
            float r = Px(m == Mode.Dark ? 6f : 10f);
            return new Geom(w, h, r);
        }

        void RecomputeMode()
        {
            if (mode == Mode.Expanded)
            {
                // 展开态的尺寸取决于行数：数据从无到有时要长高。
                // 只在高度真的变了时才重排，否则每轮轮询都会把拖到边上的窗口夹回来一次。
                if (Math.Abs(homeTarget().H - target.H) > 0.5f) Animate();
                return;
            }
            Mode want = Derived();
            if (want == mode) return;
            SetMode(want);
        }

        Geom homeTarget()
        {
            return Home(mode);
        }

        /// <summary>换态：记下起点（算进度用），起一段过渡。</summary>
        void SetMode(Mode m)
        {
            if (m == mode) return;
            fromMode = mode;
            mode = m;
            Log("mode=" + mode + " pending=" + state.Pending.Count);
            Animate();
        }

        void Animate()
        {
            fromGeom = cur;
            target = Home(mode);

            if (!AnimationsEnabled() || !Visible)
            {
                cur = target;
                vel = new Geom(0, 0, 0);
                Render();
                return;
            }
            if (animTimer == null)
                animTimer = new System.Threading.Timer(OnAnimTick, null, Timeout.Infinite, Timeout.Infinite);
            lastTick = (float)clock.Elapsed.TotalSeconds;
            animFrames = 0;
            animStart = lastTick;
            animTimer.Change(0, 5);
            TimeBeginPeriod(1);
        }

        void Expand()
        {
            bool wasUntrusted = state.IsUntrusted;
            state.Acknowledge();   // 不可信或没数据时是空操作，窗口照样展开
            fromMode = mode;
            mode = Mode.Expanded;
            detailIndex = -1;
            Log("expand acked=" + (wasUntrusted ? "no(不可信)" : "yes") + " pending=" + state.Pending.Count);
            RebuildLayers();
            Animate();
            RefreshMenuState();
        }

        void Collapse()
        {
            Mode want = Derived();
            detailIndex = -1;
            Log("collapse -> " + want);
            fromMode = mode;
            mode = want;
            RebuildLayers();
            Animate();
        }

        // ── 动画循环 ───────────────────────────────────────────────────────

        [DllImport("winmm.dll", EntryPoint = "timeBeginPeriod")] static extern uint TimeBeginPeriod(uint ms);
        [DllImport("winmm.dll", EntryPoint = "timeEndPeriod")] static extern uint TimeEndPeriod(uint ms);

        void OnAnimTick(object ignored)
        {
            // 上一帧还没画完就跳过：堆帧只会让动画看起来更顿
            if (Interlocked.Exchange(ref tickQueued, 1) == 1) return;
            try
            {
                BeginInvoke(new MethodInvoker(AnimFrame));
            }
            catch (Exception)
            {
                Interlocked.Exchange(ref tickQueued, 0);
            }
        }

        void AnimFrame()
        {
            Interlocked.Exchange(ref tickQueued, 0);
            if (IsDisposed) return;

            float now = (float)clock.Elapsed.TotalSeconds;
            float dt = now - lastTick;
            lastTick = now;
            if (dt > 0.05f) dt = 0.05f;   // 系统卡了一下也不能一步跳完

            Geom x = cur;
            Geom v = vel;
            Motion.Step(ref x, ref v, target, spring, dt);

            animFrames++;
            if (Motion.Settled(ref x, ref v, target))
            {
                cur = target;
                vel = new Geom(0, 0, 0);
                if (animTimer != null) animTimer.Change(Timeout.Infinite, Timeout.Infinite);
                TimeEndPeriod(1);
                // 留一条运行记录：以后「动效是不是真的跑满了 60fps」不用靠猜
                Log("motion " + animFrames + " frames / "
                    + (int)Math.Round((clock.Elapsed.TotalSeconds - animStart) * 1000) + "ms");
            }
            else
            {
                cur = x;
                vel = v;
            }
            Render();
        }

        [DllImport("user32.dll")]
        static extern bool SystemParametersInfo(int action, int param, out bool value, int winIni);
        const int SPI_GETCLIENTAREAANIMATION = 0x1042;

        /// <summary>
        /// 系统设置里的「动画效果」关掉时，过渡直接瞬切。
        /// 这不是可选礼貌：动画对前庭功能敏感的人是实打实的伤害。
        /// </summary>
        static bool AnimationsEnabled()
        {
            try
            {
                bool on;
                if (SystemParametersInfo(SPI_GETCLIENTAREAANIMATION, 0, out on, 0)) return on;
            }
            catch (Exception) { }
            return true;
        }

        // ── 绘制 ───────────────────────────────────────────────────────────

        /// <summary>
        /// 画一帧：阴影 → 外壳 → 内容（被外壳裁剪）→ 描边，然后提交给 DWM。
        /// 内容层的顺序是「展开 → 亮 → 暗」：暗态 logo 压在最上面，
        /// 它收缩成圆点的过程才不会被底下的文字盖住。
        /// </summary>
        void Render()
        {
            if (cg == null) return;
            cg.ResetTransform();
            cg.ResetClip();
            cg.Clear(Color.Transparent);

            int w = (int)Math.Round(cur.W);
            int h = (int)Math.Round(cur.H);
            if (w < 1) w = 1;
            if (h < 1) h = 1;
            if (w > winW) w = winW;
            if (h > winH) h = winH;
            int bl = winW - w;
            int bt = winH - h;
            float r = Math.Min(cur.R, Math.Min(w, h) / 2f);
            Rectangle body = new Rectangle(bl, bt, w, h);

            float p = Motion.Progress(fromGeom, target, cur);
            float aDark, aLit, aExp;
            Alphas(p, out aDark, out aLit, out aExp);

            DrawShadow(body, r);

            using (GraphicsPath path = BuildPath(body, r))
            {
                using (LinearGradientBrush fill = new LinearGradientBrush(
                    new Rectangle(body.X, body.Y, body.Width, Math.Max(2, body.Height)),
                    Color.FromArgb(247, 0x15, 0x19, 0x1C),
                    Color.FromArgb(247, 0x0C, 0x0E, 0x10),
                    90f))
                {
                    cg.FillPath(fill, path);
                }

                GraphicsState st = cg.Save();
                cg.SetClip(path, CombineMode.Replace);
                cg.TranslateTransform(bl, bt);

                if (aExp > 0f) DrawAlpha(layerExp, new Rectangle(0, 0, layerExp.Width, layerExp.Height), aExp);
                if (aLit > 0f) DrawAlpha(layerLit, new Rectangle(0, 0, layerLit.Width, layerLit.Height), aLit);
                if (aDark > 0f) DrawDark(p, aDark);

                cg.Restore(st);

                // 1px 描边 + 内侧顶部高光：有这两笔，深色底上才看得出“一块东西浮着”
                using (Pen border = new Pen(Color.FromArgb(26, 255, 255, 255), 1f))
                {
                    cg.DrawPath(border, path);
                }
                GraphicsState st2 = cg.Save();
                cg.SetClip(path, CombineMode.Replace);
                using (Pen hi = new Pen(Color.FromArgb(16, 255, 255, 255), 1f))
                {
                    cg.DrawLine(hi, body.X + r, body.Y + 0.5f, body.Right - r, body.Y + 0.5f);
                }
                cg.Restore(st2);
            }

            Premultiply(canvas);
            Present();
        }

        /// <summary>
        /// 各层的透明度。这套曲线与原型一致：
        /// 暗→亮：logo 在前 40% 让位，亮层从第一帧就是实的（贴边滑出，不淡入）；
        /// 亮→展开：亮层淡出、展开层从 12% 开始淡入，两段错开才不会同时占满头部。
        /// </summary>
        void Alphas(float p, out float aDark, out float aLit, out float aExp)
        {
            bool fromExp = fromMode == Mode.Expanded;
            if (mode == Mode.Dark)
            {
                aDark = Smooth(0.45f, 0.95f, p);
                aLit = 0f;
                aExp = fromExp ? 1f - Smooth(0f, 0.30f, p) : 0f;
            }
            else if (mode == Mode.Lit)
            {
                aDark = 1f - Smooth(0.10f, 0.40f, p);
                aLit = fromExp ? Smooth(0.25f, 0.65f, p) : 1f;
                aExp = fromExp ? 1f - Smooth(0f, 0.25f, p) : 0f;
            }
            else
            {
                aDark = 1f - Smooth(0.10f, 0.40f, p);
                aLit = 1f - Smooth(0f, 0.28f, p);
                aExp = Smooth(0.12f, 0.50f, p);
            }
        }

        /// <summary>
        /// 暗态 logo → 亮态圆点：绕 (15,20) 收缩（正是 led 的圆心），
        /// 所以看起来是「logo 溶成了一颗圆点」，而不是换了个东西。
        /// </summary>
        void DrawDark(float p, float alpha)
        {
            if (markBmp == null) return;
            float s;
            if (mode == Mode.Dark) s = 0.15f + 0.85f * Smooth(0f, 1f, p);
            else s = 1f - 0.85f * Smooth(0f, 0.32f, p);

            // 满尺寸时中心必须在 (20,20)，否则 40×40 的图会整体左偏 5px；
            // 收小后中心要挪到 led 的圆心 (15,20)，两者之间线性过渡 ——
            // 看起来才是「logo 溶进圆点」，而不是「凭空换了个东西」。
            float travel = (s - 0.15f) / 0.85f;
            if (travel < 0f) travel = 0f;
            if (travel > 1f) travel = 1f;
            float cx = Px(15f + 5f * travel);
            float cy = Px(20);
            float side = Px(DarkWidth) * s;
            Rectangle dst = new Rectangle(
                (int)Math.Round(cx - side / 2f),
                (int)Math.Round(cy - side / 2f),
                Math.Max(1, (int)Math.Round(side)),
                Math.Max(1, (int)Math.Round(side)));
            DrawAlpha(markBmp, dst, alpha);
        }

        /// <summary>整层按 alpha 合成（逐像素乘 alpha，文字与图标一起淡）</summary>
        void DrawAlpha(Bitmap src, Rectangle dst, float alpha)
        {
            if (src == null) return;
            // 源/目标同尺寸时用 NearestNeighbor：双三次在 1:1 下也会走重采样，
            // 放大看就是一层薄雾（正文发虚的元凶之一）。
            bool same = dst.Width == src.Width && dst.Height == src.Height;
            cg.InterpolationMode = same ? InterpolationMode.NearestNeighbor : InterpolationMode.HighQualityBicubic;

            // 一律用 GraphicsUnit.Pixel 重载：它按像素映射，不受位图 DPI 元数据影响，
            // 否则 120 DPI 的图层画到 96 DPI 的画布上会被悄悄缩放一次。
            if (alpha >= 0.997f)
            {
                cg.DrawImage(src, dst, 0, 0, src.Width, src.Height, GraphicsUnit.Pixel);
                return;
            }
            ColorMatrix cm = new ColorMatrix();
            cm.Matrix33 = alpha;
            using (ImageAttributes ia = new ImageAttributes())
            {
                ia.SetColorMatrix(cm, ColorMatrixFlag.Default, ColorAdjustType.Bitmap);
                cg.DrawImage(src, dst, 0, 0, src.Width, src.Height, GraphicsUnit.Pixel, ia);
            }
        }

        /// <summary>
        /// 软阴影：用若干层递减的圆角矩形叠出来。
        /// GDI+ 没有高斯模糊，这是最省的等价物；层次够多就看不出一圈圈的边。
        /// </summary>
        void DrawShadow(Rectangle body, float r)
        {
            int blur = Px(14);
            int layers = 7;
            for (int i = layers; i >= 1; i--)
            {
                int e = blur * i / layers;
                Rectangle rr = new Rectangle(
                    body.X - e, body.Y - e, body.Width + e * 2, body.Height + e * 2);
                int a = 3 + (layers - i) * 2;
                using (GraphicsPath p = BuildPath(rr, r + e))
                using (SolidBrush b = new SolidBrush(Color.FromArgb(a, 0, 0, 0)))
                {
                    cg.FillPath(b, p);
                }
            }
        }

        // ── 提交给 DWM ─────────────────────────────────────────────────────

        [StructLayout(LayoutKind.Sequential)]
        struct POINT { public int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        struct SIZE { public int CX, CY; }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        struct BLENDFUNCTION
        {
            public byte BlendOp;
            public byte BlendFlags;
            public byte SourceConstantAlpha;
            public byte AlphaFormat;
        }

        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")]
        static extern bool UpdateLayeredWindow(
            IntPtr hwnd, IntPtr dst, ref POINT dstPos, ref SIZE size,
            IntPtr src, ref POINT srcPos, int colorKey, ref BLENDFUNCTION blend, int flags);

        void Present()
        {
            if (hdcMem == IntPtr.Zero || !IsHandleCreated) return;
            IntPtr hbmp = IntPtr.Zero;
            IntPtr old = IntPtr.Zero;
            try
            {
                hbmp = canvas.GetHbitmap(Color.FromArgb(0));
                old = SelectObject(hdcMem, hbmp);

                POINT src = new POINT();
                SIZE size = new SIZE();
                size.CX = winW;
                size.CY = winH;
                POINT dst = new POINT();
                dst.X = Location.X;
                dst.Y = Location.Y;

                BLENDFUNCTION blend = new BLENDFUNCTION();
                blend.BlendOp = 0;          // AC_SRC_OVER
                blend.SourceConstantAlpha = 255;
                blend.AlphaFormat = 1;      // AC_SRC_ALPHA

                UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size,
                    hdcMem, ref src, 0, ref blend, 2);   // ULW_ALPHA
            }
            catch (Exception ex)
            {
                Log("present failed: " + ex.Message);
            }
            finally
            {
                if (old != IntPtr.Zero) SelectObject(hdcMem, old);
                if (hbmp != IntPtr.Zero) DeleteObject(hbmp);
            }
        }

        /// <summary>
        /// UpdateLayeredWindow 要的是**预乘 alpha** 的位图；GDI+ 画出来是直通 alpha。
        /// 不乘的话，半透明的阴影边与抗锯齿边会亮一圈（像描了条白边）。
        /// </summary>
        unsafe void Premultiply(Bitmap bmp)
        {
            BitmapData d = null;
            try
            {
                d = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height),
                    ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
                byte* p = (byte*)d.Scan0;
                int total = d.Height * d.Stride;
                for (int i = 0; i < total; i += 4)
                {
                    byte a = p[i + 3];
                    if (a == 255) continue;
                    if (a == 0) { p[i] = 0; p[i + 1] = 0; p[i + 2] = 0; continue; }
                    p[i] = (byte)(p[i] * a / 255);
                    p[i + 1] = (byte)(p[i + 1] * a / 255);
                    p[i + 2] = (byte)(p[i + 2] * a / 255);
                }
            }
            finally
            {
                if (d != null) bmp.UnlockBits(d);
            }
        }

        // ── 定位与命中 ─────────────────────────────────────────────────────

        void PlaceAt(int right, int bottom)
        {
            Rectangle wa = Screen.FromPoint(new Point(right - 1, bottom - 1)).WorkingArea;
            int x = right - Width;
            int y = bottom - Height;
            // 贴边/拔副屏都可能让锚点落在工作区外，压回去
            if (x < wa.Left) x = wa.Left;
            if (y < wa.Top) y = wa.Top;
            if (x + Width > wa.Right) x = wa.Right - Width;
            if (y + Height > wa.Bottom) y = wa.Bottom - Height;
            Location = new Point(x, y);
        }

        /// <summary>
        /// 启动即贴住工作区右下角，不留边距 —— 不需要用户再拖一次。
        /// 位置不做持久化：每次启动都回到角落（拖拽仍可用，只在本次运行内有效）。
        /// </summary>
        void PlaceAtCorner()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            PlaceAt(wa.Right, wa.Bottom);
        }

        /// <summary>外壳（不是窗口）在客户区里的矩形。右下角锚定，长宽只往左上长。</summary>
        Rectangle BodyBox()
        {
            int w = (int)Math.Round(cur.W);
            int h = (int)Math.Round(cur.H);
            return new Rectangle(winW - w, winH - h, w, h);
        }

        /// <summary>
        /// 逐像素透明的窗口不做这个，桌面上就会有一块看不见却吃点击的死区
        /// —— 窗口的包围盒是 252×323 + 留白，而看得见的可能只有 40×40。
        /// </summary>
        protected override void WndProc(ref Message m)
        {
            const int WM_NCHITTEST = 0x84;
            const int HTTRANSPARENT = -1;
            if (m.Msg == WM_NCHITTEST)
            {
                int lp = (int)m.LParam;
                Point screen = new Point((short)(lp & 0xFFFF), (short)((lp >> 16) & 0xFFFF));
                Point client = PointToClient(screen);
                Rectangle b = BodyBox();
                float r = Math.Min(cur.R, Math.Min(b.Width, b.Height) / 2f);
                if (!Motion.Hit(client.X - b.X, client.Y - b.Y, b.Width, b.Height, r))
                {
                    m.Result = (IntPtr)HTTRANSPARENT;
                    return;
                }
            }
            base.WndProc(ref m);
        }

        // ── 鼠标：点击 / 拖动 ──────────────────────────────────────────────

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button == MouseButtons.Right) menu.Show(this, e.Location);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            dragging = true;
            dragMoved = false;
            dragCursorStart = Cursor.Position;
            dragWindowStart = Location;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (!dragging) return;
            Point now = Cursor.Position;
            int dx = now.X - dragCursorStart.X;
            int dy = now.Y - dragCursorStart.Y;
            // 手抖也算点击：位移不到 3 逻辑像素不当作拖动
            if (!dragMoved && Math.Abs(dx) + Math.Abs(dy) < Px(3)) return;
            dragMoved = true;

            // 夹在当前屏幕的工作区内：可以一路拖到右下角贴着边停住，但拖不出去。
            // 用光标所在屏幕（而不是窗口起始屏幕），跨屏拖拽时才会跟到目标屏上。
            Rectangle wa = Screen.FromPoint(now).WorkingArea;
            int x = Math.Max(wa.Left, Math.Min(dragWindowStart.X + dx, wa.Right - Width));
            int y = Math.Max(wa.Top, Math.Min(dragWindowStart.Y + dy, wa.Bottom - Height));
            Location = new Point(x, y);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left || !dragging) return;
            dragging = false;
            if (dragMoved) return;   // 位置不落盘，下次启动回到右下角
            HandleClick(e.Location);
        }

        /// <summary>
        /// 全部交互只用单击，没有双击。
        /// 双击才会触发的入口等于没有入口 —— 发现不了，触控板上还容易失败；
        /// 而脚注是整条 25px 的宽目标，单击没有误触风险。
        /// </summary>
        void HandleClick(Point p)
        {
            // 鼠标坐标是窗口坐标，内容坐标从外壳左上角起算
            Rectangle b = BodyBox();
            Point q = new Point(p.X - b.X, p.Y - b.Y);

            // 详情卡开着时，点击先归它处理：点链接打开浏览器，点别处关掉
            if (detailIndex >= 0)
            {
                if (DetailLinkRect().Contains(q)) OpenDetailPage();
                detailIndex = -1;
                RebuildLayers();
                Render();
                return;
            }

            // 暗态与亮态：点任意一处都展开（同时确认）
            if (mode != Mode.Expanded)
            {
                Expand();
                return;
            }

            if (q.Y < Px(HeaderHeight)) { Collapse(); return; }
            if (q.Y >= expPaintH - Px(FooterHeight)) { Collapse(); return; }

            if (state.Last == null || state.Last.Rows == null) return;
            int idx = (q.Y - Px(HeaderHeight)) / Px(RowHeight);
            if (idx >= 0 && idx < state.Last.Rows.Count && idx < MaxRows)
            {
                detailIndex = idx;
                RebuildLayers();
                Render();
            }
        }

        // ── 内容：头部 / 行 / 详情卡 ───────────────────────────────────────

        /// <summary>
        /// 头部：圆点 + 文案 + 右侧（+N / 时间 / 数据状态）。
        /// 亮态写的是**事件**（谁变了），展开态写的是**状态**（几个跌几个涨）——
        /// 展开是用户主动拉的，那时他要知道全貌。
        /// </summary>
        void PaintHeader(Graphics g, int boxW, int boxH)
        {
            // 头部高度固定 38（收起时就是整个图层），不能写 boxH/2 ——
            // 展开层里那样头部文字会画到正中间、压在第 5 行上。
            int headerH = paintMode == Mode.Expanded ? Px(HeaderHeight) : boxH;
            int cy = headerH / 2;
            int left = Px(12);
            int dot = Px(6);
            bool loading = state.IsLoading;
            string badge = state.Badge;
            FloatSnapshot snap = state.Last;

            Color dotColor;
            bool hollow = false;
            if (loading) { dotColor = state.FailStreak > 0 ? Amber : Blue; hollow = state.FailStreak == 0; }
            else if (badge == "快照") dotColor = Gray;
            else if (badge == "过期" || badge == "断开") dotColor = Amber;
            else dotColor = Blue;

            Rectangle dotRect = new Rectangle(left, cy - dot / 2, dot, dot);
            using (SolidBrush b = new SolidBrush(dotColor))
            using (Pen p = new Pen(dotColor, Math.Max(1f, Px(1f))))
            {
                if (hollow) g.DrawEllipse(p, dotRect);
                else g.FillEllipse(b, dotRect);
            }

            int textX = left + dot + Px(8);
            int textRight = boxW - Px(12);

            // 未确认事件的条数：亮态右侧画 +N，其余都要给正文让位
            int extra = state.Pending.Count > 0 ? state.Pending.Count - 1 : 0;

            // 右侧先画（时间 / 标签 / +N），好算出左侧正文的可用宽度。
            // 展开态不画时间 —— 它挪到脚注右下角（与原型一致：一屏里时间只出现一次）
            if (!loading && snap != null)
            {
                int right = textRight;
                if (paintMode != Mode.Expanded)
                {
                    string time = badge == "快照" ? Fmt.MonthDay(snap.FetchedAtUtc) : Fmt.Hhmm(snap.FetchedAtUtc);
                    SizeF tsz = g.MeasureString(time, fMono);
                    float tx = right - tsz.Width;
                    using (SolidBrush tb = new SolidBrush(TextDim))
                    {
                        g.DrawString(time, fMono, tb, tx, cy - tsz.Height / 2f);
                    }
                    right = (int)(tx - Px(8));
                }

                if (badge != null)
                {
                    SizeF bsz = g.MeasureString(badge, fSmall);
                    float bx = right - bsz.Width;
                    using (SolidBrush bb = new SolidBrush(badge == "快照" ? Gray : Amber))
                    {
                        g.DrawString(badge, fSmall, bb, bx, cy - bsz.Height / 2f);
                    }
                    right = (int)(bx - Px(8));
                }
                textRight = right;

                if (extra > 0 && paintMode != Mode.Expanded)
                {
                    string more = "+" + extra;
                    SizeF msz = g.MeasureString(more, fSmall);
                    float mx = textRight - msz.Width;
                    using (SolidBrush mb = new SolidBrush(Amber))
                    {
                        g.DrawString(more, fSmall, mb, mx, cy - msz.Height / 2f);
                    }
                    textRight = (int)(mx - Px(8));
                }
            }

            if (loading)
            {
                string text = state.FailStreak > 0 ? "暂时连不上" : "正在获取…";
                using (SolidBrush b = new SolidBrush(TextDim))
                {
                    g.DrawString(text, fName, b, textX, cy - fName.Height / 2f);
                }
                return;
            }

            if (snap == null || snap.Rows == null) return;

            // 展开态：列表就在下面，头部只给状态总数
            if (paintMode == Mode.Expanded)
            {
                using (SolidBrush b = new SolidBrush(TextMain))
                {
                    g.DrawString(Headline(snap), fName, b, textX, cy - fName.Height / 2f);
                }
                return;
            }

            // 亮态：有事件写事件（谁变了），没有就是故障灯，写状态汇总
            FloatEvent pick = null;
            if (state.Pending.Count > 0)
            {
                foreach (FloatEvent ev in state.Pending)
                {
                    if (ev.Kind == "add") { pick = ev; break; }
                }
                if (pick == null) pick = state.Pending[0];
            }

            if (pick != null)
            {
                DrawEvent(g, pick, textX, textRight, cy);
            }
            else
            {
                using (SolidBrush b = new SolidBrush(TextDim))
                {
                    g.DrawString(Headline(snap), fName, b, textX, cy - fName.Height / 2f);
                }
            }
        }

        /// <summary>
        /// 一条事件：名称 + 数值（数值永不被挤掉，名称可省略号截断）。
        /// 解除事件写成整句「沪深300 回到均价」—— 它没有数值可显示。
        /// </summary>
        void DrawEvent(Graphics g, FloatEvent ev, int x, int right, int cy)
        {
            if (ev.Kind == "clear")
            {
                using (SolidBrush b = new SolidBrush(TextMain))
                {
                    g.DrawString(ev.Name + " 回到均价", fName, b, x, cy - fName.Height / 2f);
                }
                return;
            }

            string val = Fmt.Dev(ev.Dev);
            SizeF vsz = g.MeasureString(val, fMono);
            float valX = right - vsz.Width;
            float nameWidth = valX - Px(6) - x;
            if (nameWidth <= Px(18)) return;

            using (StringFormat fmt = new StringFormat(StringFormatFlags.NoWrap))
            {
                fmt.Trimming = StringTrimming.EllipsisCharacter;
                using (SolidBrush nb = new SolidBrush(TextMain))
                {
                    g.DrawString(
                        ev.Name, fName, nb,
                        new RectangleF(x, cy - fName.Height / 2f, nameWidth, fName.Height),
                        fmt);
                }
            }

            Color vc = ev.Dev < 0 ? Down : Up;
            using (SolidBrush vb = new SolidBrush(vc))
            {
                g.DrawString(val, fMono, vb, valX, cy - vsz.Height / 2f);
            }
        }

        /// <summary>
        /// 展开态头部的白话计数。
        /// 长期（本机记录 ≥10 个交易日）的不计进涨跌数 —— 它们已经不算「新事」，
        /// 单列一个「N 长期」，但行照旧显示、照旧上色，只是不再抢头部的容量。
        /// </summary>
        string Headline(FloatSnapshot s)
        {
            if (s == null || s.Rows == null) return "";

            int down = 0, up = 0, longRun = 0;
            foreach (IndexRow r in s.Rows)
            {
                if (!r.Actionable) continue;
                if (state.IsLong(r.Id)) { longRun++; continue; }
                if (r.TriggeredSide == "up") up++;
                else down++;
            }

            if (down == 0 && up == 0 && longRun == 0)
                return s.Rows.Count + " 个都在均价附近";

            // 措辞用规格里的白话（跌到低位 / 涨到高位），不写「N 跌」——
            // 缩写读起来像个评分，容易被当成「有 N 个信号」。这里报的是**阈值口径**：
            // 跌破水位 ≠ 值得关注，证据级别只有网页上才有（浮窗不持有那张表）。
            string text = "";
            if (down > 0 && up > 0)
            {
                // 两侧同时有时必须缩写，否则「N 个跌到低位 · M 个涨到高位」会挤掉右侧时间
                text = down + " 跌 " + up + " 涨";
            }
            else if (down > 0)
            {
                text = down + " 个跌到低位";
            }
            else if (up > 0)
            {
                text = up + " 个涨到高位";
            }
            if (longRun > 0) text += (text.Length > 0 ? " · " : "") + longRun + " 长期";
            return text;
        }

        /// <summary>展开态：十行，按 |bindingDev| 降序（排序已在 ApiClient 里做好）。</summary>
        void PaintRows(Graphics g, int boxW, int boxH)
        {
            FloatSnapshot snap = state.Last;
            // 没有行就不画脚注：展开态在数据未到时只有 40px 高，
            // 这时画脚注会和头部的「暂时连不上」叠成两行（实测踩到）。
            if (snap == null || snap.Rows == null || snap.Rows.Count == 0) return;

            int rowH = Px(RowHeight);
            for (int i = 0; i < snap.Rows.Count && i < MaxRows; i++)
            {
                PaintRow(g, snap.Rows[i], Px(HeaderHeight) + i * rowH, rowH, boxW);
            }

            // 脚注：上边一条分隔线（展开态与列表的分界），
            // 左边品牌（过期时换成「可能已过期」），右下角时间
            int footTop = boxH - Px(FooterHeight);
            using (Pen sep = new Pen(Color.FromArgb(19, 255, 255, 255), 1f))
            {
                g.DrawLine(sep, 0, footTop, boxW, footTop);
            }

            string left = state.Badge == null ? "指数偏离监控 by AI指挥家" : "数字可能已过期";
            Font f = fTiny;
            float ty = boxH - Px(18);
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                g.DrawString(left, f, b, Px(12), ty);
            }

            if (state.Last != null)
            {
                string time = state.Badge == "快照"
                    ? Fmt.MonthDay(state.Last.FetchedAtUtc)
                    : Fmt.Hhmm(state.Last.FetchedAtUtc);
                SizeF tsz = g.MeasureString(time, fMono);
                float tx = boxW - Px(12) - tsz.Width;
                using (SolidBrush b = new SolidBrush(TextDim))
                {
                    g.DrawString(time, fMono, b, tx, ty);
                }
            }
        }

        void PaintRow(Graphics g, IndexRow r, int y, int rowH, int boxW)
        {
            int cy = y + rowH / 2;

            // 竖条只在触发时出现 —— 「有点偏」不画，否则每条都有色条，等于没有信号
            if (r.Actionable)
            {
                int barX = Px(4);
                int barTop = y + Px(5);
                int barH = rowH - Px(10);
                using (SolidBrush b = new SolidBrush(DevColor(r)))
                {
                    g.FillRectangle(b, barX, barTop, Math.Max(1, Px(2)), barH);
                }
            }

            Font f = fName;
            using (SolidBrush b = new SolidBrush(TextMain))
            {
                g.DrawString(r.Name, f, b, Px(12), cy - f.Height / 2f);
            }

            string label = Fmt.DevLabel(r.Binding);
            Font fLabel = fTiny;
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                SizeF sz = g.MeasureString(label, fLabel);
                g.DrawString(label, fLabel, b, boxW - Px(76) - sz.Width, cy - sz.Height / 2f);
            }

            string val = Fmt.Dev(r.BindDev);
            Font fVal = fMono;
            using (SolidBrush b = new SolidBrush(DevColor(r)))
            {
                SizeF sz = g.MeasureString(val, fVal);
                g.DrawString(val, fVal, b, boxW - Px(12) - sz.Width, cy - sz.Height / 2f);
            }
        }

        /// <summary>
        /// 行颜色：触发时用亮色（绿=低、红=高），未触发用灰。
        /// 「高于均价一律红」会让整张表全是红绿两色，颜色就失去信息价值了。
        /// </summary>
        static Color DevColor(IndexRow r)
        {
            if (!r.Actionable) return TextDim;
            return r.BindDev < 0 ? Down : Up;
        }

        // ── 详情卡 ─────────────────────────────────────────────────────────

        Rectangle DetailCardRect()
        {
            int h = Px(DetailHeight);
            int w = Px(BaseWidth);
            return new Rectangle(Px(8), expPaintH - h - Px(8), w - Px(16), h);
        }

        Rectangle DetailLinkRect()
        {
            Rectangle c = DetailCardRect();
            return new Rectangle(c.X, c.Bottom - Px(28), c.Width, Px(26));
        }

        void PaintDetail(Graphics g, int boxW, int boxH)
        {
            if (detailIndex < 0 || state.Last == null) return;
            if (detailIndex >= state.Last.Rows.Count) return;
            IndexRow r = state.Last.Rows[detailIndex];
            Rectangle c = DetailCardRect();

            using (GraphicsPath path = RoundRect(c, Px(8)))
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(252, 24, 27, 31)))
            using (Pen border = new Pen(Color.FromArgb(45, 255, 255, 255), 1f))
            {
                g.FillPath(bg, path);
                g.DrawPath(border, path);
            }

            int x = c.X + Px(14);
            int y = c.Y + Px(12);

            Font f = fTitle;
            using (SolidBrush b = new SolidBrush(TextMain))
            {
                g.DrawString(r.Name, f, b, x, y);
            }
            y += Px(28);

            DrawKV(g, x, y, "偏离", Fmt.Dev(r.BindDev), r.BindDev < 0 ? Down : Up);
            y += Px(21);
            DrawKV(g, x, y, "口径", Fmt.DevLabel(r.Binding), TextMain);
            y += Px(21);
            string st = r.Actionable
                ? (r.TriggeredSide == "up" ? "涨到高位" : "跌到低位")
                : "没到极端位置";
            DrawKV(g, x, y, "状态", st, r.Actionable ? (r.TriggeredSide == "up" ? Up : Down) : TextDim);
            y += Px(26);

            DrawKV(g, x, y, "60 日", Fmt.Dev(r.Dev60), r.Dev60 < 0 ? Down : Up);
            y += Px(20);
            DrawKV(g, x, y, "200 日", Fmt.Dev(r.Dev200), r.Dev200 < 0 ? Down : Up);
            y += Px(22);

            // 「本机记录」而不是「已持续」：本机开始记之前的时长不可知，不冒充
            int days = state.DaysOf(r.Id);
            if (days > 0)
            {
                DrawKV(g, x, y, "本机记录", days + " 个交易日", TextDim);
                y += Px(20);
            }

            Font fNote = fTiny;
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                string note = "这条按 " + Fmt.DevLabel(r.Binding) + " 算。";
                g.DrawString(note, fNote, b, x, y);
            }

            Rectangle link = DetailLinkRect();
            Font fLinkTxt = fLink;
            using (SolidBrush b = new SolidBrush(Blue))
            {
                g.DrawString("在浏览器打开详情", fLinkTxt, b, link.X + Px(14), link.Y + Px(6));
            }
        }

        void DrawKV(Graphics g, int x, int y, string key, string val, Color valColor)
        {
            Font fk = fSmall;
            using (SolidBrush bk = new SolidBrush(TextDim))
            {
                g.DrawString(key, fk, bk, x, y);
            }
            Font fv = fName;
            using (SolidBrush bv = new SolidBrush(valColor))
            {
                g.DrawString(val, fv, bv, x + Px(84), y);
            }
        }

        void OpenDetailPage()
        {
            if (state.Last == null || detailIndex < 0) return;
            if (detailIndex >= state.Last.Rows.Count) return;
            try
            {
                IndexRow r = state.Last.Rows[detailIndex];
                System.Diagnostics.Process.Start("https://index.aiconductor.top/i/" + r.Id);
            }
            catch (Exception ex)
            {
                Log("open detail failed: " + ex.Message);
            }
        }

        // ── 全屏检测 ───────────────────────────────────────────────────────

        [DllImport("shell32.dll")]
        static extern int SHQueryUserNotificationState(out int state);

        /// <summary>
        /// 全屏视频 / 游戏 / 演示时自动让开，退出全屏 5 秒内回来。
        ///
        /// 用 SHQueryUserNotificationState 而不是 hook 窗口事件：它一行调用就能覆盖
        /// 「D3D 全屏」和「无边框全屏」两种，后者靠窗口尺寸判断根本判不出来。
        /// 返回值：2 = 全屏应用占用，3 = D3D 全屏，4 = 演示模式。
        /// </summary>
        void CheckFullScreen()
        {
            try
            {
                int st;
                if (SHQueryUserNotificationState(out st) != 0) return;
                // 只认 3（D3D 全屏）和 4（演示模式）。
                // 2 = QUNS_BUSY 不能要：窗口最大化、系统「忙」时也会返回 2，
                // 实测会导致浮窗每 5 秒隐藏/显示来回闪。
                bool fullScreen = st == 3 || st == 4;

                if (fullScreen && Visible)
                {
                    Hide();
                    Log("hidden: fullscreen detected (state=" + st + ")");
                }
                else if (!fullScreen && !Visible)
                {
                    Show();
                    Log("shown again: fullscreen ended");
                }
            }
            catch (Exception ex)
            {
                Log("fullscreen check failed: " + ex.Message);
            }
        }

        // ── 圆角 ───────────────────────────────────────────────────────────

        /// <summary>四角都圆 —— 详情卡用，它不贴屏幕边。</summary>
        static GraphicsPath RoundRect(Rectangle r, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = radius * 2f;
            if (d <= 0f || r.Width <= d || r.Height <= d)
            {
                path.AddRectangle(r);
                return path;
            }
            path.AddArc(r.X, r.Y, d, d, 180f, 90f);
            path.AddArc(r.Right - d, r.Y, d, d, 270f, 90f);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0f, 90f);
            path.AddArc(r.X, r.Bottom - d, d, d, 90f, 90f);
            path.CloseFigure();
            return path;
        }

        /// <summary>
        /// 左上 / 右上 / 左下 圆角，右下直角。半径按逻辑像素给，内部乘 scale。
        /// 贴屏幕角时右下角不留缺口，其余三个角维持原来的观感。
        /// </summary>
        static GraphicsPath BuildPath(Rectangle r, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = radius * 2f;
            if (d <= 0f || r.Width <= d * 1.5f || r.Height <= d * 1.5f)
            {
                path.AddRectangle(r);
                return path;
            }
            path.AddArc(r.X, r.Y, d, d, 180f, 90f);                    // 左上：左中 → 上中
            path.AddArc(r.Right - d, r.Y, d, d, 270f, 90f);            // 右上：上中 → 右中
            path.AddLine(r.Right, r.Y + d / 2f, r.Right, r.Bottom);    // 右边到底（直角）
            path.AddLine(r.Right, r.Bottom, r.X + d / 2f, r.Bottom);   // 底边向左
            path.AddArc(r.X, r.Bottom - d, d, d, 90f, 90f);            // 左下：底中 → 左中
            path.CloseFigure();
            return path;
        }

        static float Smooth(float a, float b, float t)
        {
            t = (t - a) / (b - a);
            if (t < 0f) t = 0f;
            if (t > 1f) t = 1f;
            return t * t * (3f - 2f * t);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Font[] fonts = new Font[] { fName, fMono, fSmall, fTiny, fTitle, fLink };
                foreach (Font f in fonts) if (f != null) f.Dispose();
                if (fsTimer != null) fsTimer.Dispose();
                if (menu != null) menu.Dispose();
                if (markBmp != null) markBmp.Dispose();
                if (layerLit != null) layerLit.Dispose();
                if (layerExp != null) layerExp.Dispose();
                if (animTimer != null) animTimer.Dispose();
                if (cg != null) cg.Dispose();
                if (canvas != null) canvas.Dispose();
                if (hdcMem != IntPtr.Zero) DeleteDC(hdcMem);
            }
            base.Dispose(disposing);
        }

        // ── 日志 ───────────────────────────────────────────────────────────

        internal static void Log(string msg)
        {
            try
            {
                File.AppendAllText(
                    Path.Combine(Path.GetTempPath(), "indexfloat.log"),
                    DateTime.Now.ToString("HH:mm:ss.fff ") + msg + Environment.NewLine);
            }
            catch (Exception) { }
        }
    }
}
