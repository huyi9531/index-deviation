using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace IndexFloat
{
    /// <summary>
    /// 常驻浮窗。一个窗口、一个 UI 线程、全部自绘。
    ///
    /// 为什么不用控件树（Label/Panel 拼）：十行、每行三段文字，控件版本会产生十几份
    /// 句柄和重绘区域，展开收起时闪烁明显；自绘只有一次 OnPaint，改一个数字就重画。
    ///
    /// v2「暗驾驶舱」：三个态 —— 暗（40×24，只有记号）/ 亮（252×40，一条事件）/
    /// 展开（十行）。默认是暗的，只有「触发集合变了」或者「数据不可信」才点亮，
    /// 点击即确认（点完回暗）。轮播已删除：边缘动效是注意捕获，不是平静。
    /// </summary>
    class FloatForm : Form
    {
        // 设计尺寸，全部是 96 DPI 下的逻辑像素；实际像素 = 逻辑 * scale
        const int BaseWidth = 252;
        const int CollapsedHeight = 40;
        const int DarkWidth = 40;
        const int DarkHeight = 24;
        const int HeaderHeight = 38;   // 展开后头部高度
        const int RowHeight = 26;
        const int FooterHeight = 25;
        const int MaxRows = 10;
        const int DetailHeight = 230;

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
        bool square;
        Mode mode = Mode.Dark;

        // 暗态记号：把 exe 自带的 ico 预渲染成位图，画的时候只做一次 DrawImage
        Bitmap markBmp;
        ImageAttributes markAttr;

        // 详情卡：点了哪一行（-1 = 不显示）
        int detailIndex = -1;

        // 全屏检测：每 5 秒问一次系统「现在有没有全屏程序」
        Timer fsTimer;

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
            BackColor = Color.FromArgb(13, 15, 17);
            DoubleBuffered = true;
            SetStyle(
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.ResizeRedraw,
                true);

            state = new AppState(baseUrl, pollSeconds);
            state.Changed += delegate
            {
                if (IsDisposed) return;
                try
                {
                    BeginInvoke(new MethodInvoker(delegate
                    {
                        RecomputeMode();
                        RefreshMenuState();
                        Invalidate();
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
            menu.Items.Add("复位到右下角", null, delegate { MoveToCorner(); });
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
            ApplyLayout();
            Log("load mode=" + mode + " size=" + Width + "x" + Height + " loc=" + Location + " scale=" + scale);
        }

        /// <summary>
        /// 暗态的记号：直接取 exe 自带的 ico，不另外画素材。
        /// 压到 82% 不透明度 —— 它该在，但不该抢眼；取不到就画个空心圆 + 横线兜底。
        /// </summary>
        void LoadMark()
        {
            try
            {
                Icon ico = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (ico == null) return;
                Bitmap bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb);
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.Clear(Color.Transparent);
                    g.DrawIcon(ico, new Rectangle(0, 0, 32, 32));
                }
                ico.Dispose();
                markBmp = bmp;

                ColorMatrix cm = new ColorMatrix();
                cm.Matrix33 = 0.82f;
                markAttr = new ImageAttributes();
                markAttr.SetColorMatrix(cm);
            }
            catch (Exception ex)
            {
                Log("load mark failed: " + ex.Message);
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            square = DisableDwmRound();
            Log("shown visible=" + Visible + " square=" + square + " hwnd=" + Handle + " rect=" + Bounds);
            state.Start();

            fsTimer = new Timer();
            fsTimer.Interval = 5000;
            fsTimer.Tick += delegate { CheckFullScreen(); };
            fsTimer.Start();
        }

        int Px(float logical) { return (int)Math.Round(logical * scale); }

        int LogicalWidth()
        {
            return mode == Mode.Dark ? DarkWidth : BaseWidth;
        }

        int LogicalHeight()
        {
            if (mode == Mode.Expanded)
            {
                // 行数决定高度：数据还没到时只开一条头部，不摆一个空黑框
                int rows = 0;
                if (state.Last != null && state.Last.Rows != null)
                    rows = Math.Min(state.Last.Rows.Count, MaxRows);
                if (rows == 0) return CollapsedHeight;
                return HeaderHeight + rows * RowHeight + FooterHeight;
            }
            return mode == Mode.Dark ? DarkHeight : CollapsedHeight;
        }

        // ── 布局 ───────────────────────────────────────────────────────────

        /// <summary>
        /// 三态尺寸切换。锚点是**右下角**：暗态 40×24 与亮态 252×40 之间切换时，
        /// 只有左/上边缘在动，右下角纹丝不动 —— 否则整块会往右挤一下。
        /// </summary>
        void ApplyLayout()
        {
            int w = Px(LogicalWidth());
            int h = Px(LogicalHeight());
            ClientSize = new Size(w, h);

            ApplyShape();

            int right, bottom;
            if (!state.TryAnchor(w, h, out right, out bottom))
            {
                MoveToCorner();
                return;
            }
            PlaceAt(right, bottom);
        }

        float RadiusPx()
        {
            return Px(mode == Mode.Dark ? 6f : 10f);
        }

        /// <summary>
        /// 把窗口裁成「三个圆角 + 右下直角」。
        ///
        /// 只把自绘路径改掉是不够的：圆角之外的三角形区域仍会被 BackColor 填成深色，
        /// 看着是方的（v1 就是这样，凑巧没被发现）。要真圆角就得设 Region 裁剪，
        /// 同时关掉 Win11 给无边框窗口自动加的圆角，否则右下那个直角又会被系统磨圆。
        ///
        /// Region 算错的后果是整个窗口不可见且不报错，所以这里先验一下路径尺寸再设。
        /// </summary>
        void ApplyShape()
        {
            Region next = null;
            using (GraphicsPath path = BuildPath(new Rectangle(0, 0, Width, Height), RadiusPx()))
            {
                RectangleF b = path.GetBounds();
                bool sane = path.PointCount > 3
                    && b.Width >= Width * 0.9f
                    && b.Height >= Height * 0.9f;
                if (sane) next = new Region(path);
                else Log("shape skipped: path bounds " + b);
            }
            Region old = Region;
            Region = next;
            if (old != null) old.Dispose();
        }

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

        void MoveToCorner()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            int right = wa.Right - Px(16);
            int bottom = wa.Bottom - Px(16);
            state.SetAnchor(right, bottom);
            PlaceAt(right, bottom);
        }

        /// <summary>没展开时应有的态：有未确认事件、数据不可信、或常亮模式 → 亮。</summary>
        Mode Derived()
        {
            bool fault = state.IsUntrusted || (state.IsLoading && state.FailStreak > 0);
            return (state.AlwaysOn || fault || state.Pending.Count > 0) ? Mode.Lit : Mode.Dark;
        }

        void RecomputeMode()
        {
            if (mode == Mode.Expanded)
            {
                // 展开态的尺寸取决于行数：数据从无到有时要长高。
                // 只在高度真的变了时才重排，否则每轮轮询都会把拖到边上的窗口夹回来一次。
                if (Px(LogicalHeight()) != Height) ApplyLayout();
                return;
            }
            Mode want = Derived();
            if (want == mode) return;
            mode = want;
            Log("mode=" + mode + " pending=" + state.Pending.Count);
            ApplyLayout();
        }

        void Expand()
        {
            bool wasUntrusted = state.IsUntrusted;
            state.Acknowledge();   // 不可信或没数据时是空操作，窗口照样展开
            mode = Mode.Expanded;
            detailIndex = -1;
            Log("expand acked=" + (wasUntrusted ? "no(不可信)" : "yes") + " pending=" + state.Pending.Count);
            ApplyLayout();
            RefreshMenuState();
            Invalidate();
        }

        void Collapse()
        {
            mode = Derived();
            detailIndex = -1;
            Log("collapse -> " + mode);
            ApplyLayout();
            Invalidate();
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
            if (dragMoved)
            {
                state.SetAnchor(Right, Bottom);
                return;
            }
            HandleClick(e.Location);
        }

        /// <summary>
        /// 全部交互只用单击，没有双击。
        /// 双击才会触发的入口等于没有入口 —— 发现不了，触控板上还容易失败；
        /// 而脚注是整条 25px 的宽目标，单击没有误触风险。
        /// </summary>
        void HandleClick(Point p)
        {
            // 详情卡开着时，点击先归它处理：点链接打开浏览器，点别处关掉
            if (detailIndex >= 0)
            {
                if (DetailLinkRect().Contains(p)) OpenDetailPage();
                detailIndex = -1;
                Invalidate();
                return;
            }

            // 暗态与亮态：点任意一处都展开（同时确认）
            if (mode != Mode.Expanded)
            {
                Expand();
                return;
            }

            if (p.Y < Px(HeaderHeight)) { Collapse(); return; }
            if (p.Y >= Height - Px(FooterHeight)) { Collapse(); return; }

            if (state.Last == null || state.Last.Rows == null) return;
            int idx = (p.Y - Px(HeaderHeight)) / Px(RowHeight);
            if (idx >= 0 && idx < state.Last.Rows.Count && idx < MaxRows)
            {
                detailIndex = idx;
                Invalidate();
            }
        }

        // ── 绘制 ───────────────────────────────────────────────────────────

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            // 三个圆角 + 右下直角：贴着屏幕角落时右下角不留缺口，其余三个角维持原来的观感
            using (GraphicsPath path = BuildPath(new Rectangle(0, 0, Width - 1, Height - 1), RadiusPx()))
            using (SolidBrush fill = new SolidBrush(Color.FromArgb(242, 13, 15, 17)))
            using (Pen border = new Pen(Color.FromArgb(19, 255, 255, 255), 1f))
            {
                g.FillPath(fill, path);
                g.DrawPath(border, path);
            }

            if (mode == Mode.Dark)
            {
                PaintMark(g);
                return;
            }

            PaintHeader(g);
            if (mode == Mode.Expanded) PaintRows(g);
            PaintDetail(g);
        }

        void PaintMark(Graphics g)
        {
            if (markBmp != null && markAttr != null)
            {
                int size = Px(16);
                Rectangle dst = new Rectangle((Width - size) / 2, (Height - size) / 2, size, size);
                g.DrawImage(
                    markBmp, dst, 0, 0, markBmp.Width, markBmp.Height,
                    GraphicsUnit.Pixel, markAttr);
                return;
            }

            // 兜底：空心圆 + 一根横线（仪表盘的抽象）
            int d = Px(11);
            Rectangle ring = new Rectangle((Width - d) / 2, (Height - d) / 2, d, d);
            float pw = Math.Max(1f, Px(1f));
            using (Pen p = new Pen(Color.FromArgb(200, Gray), pw))
            {
                g.DrawEllipse(p, ring);
                g.DrawLine(p, Width / 2 - Px(3), Height / 2, Width / 2 + Px(3), Height / 2);
            }
        }

        /// <summary>
        /// 头部：圆点 + 文案 + 右侧（+N / 时间 / 数据状态）。
        /// 亮态写的是**事件**（谁变了），展开态写的是**状态**（几个跌几个涨）——
        /// 展开是用户主动拉的，那时他要知道全貌。
        /// </summary>
        void PaintHeader(Graphics g)
        {
            // 头部高度固定 38（收起时就是整个窗口），不能写 Height/2 —— 展开后 Height 是 323，
            // 那样头部文字会画到窗口正中间、压在第 5 行上。
            int headerH = mode == Mode.Expanded ? Px(HeaderHeight) : Height;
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
            int textRight = Width - Px(12);

            // 未确认事件的条数：亮态右侧画 +N，其余都要给正文让位
            int extra = state.Pending.Count > 0 ? state.Pending.Count - 1 : 0;

            // 右侧先画（+N / 标签 / 时间），好算出左侧正文的可用宽度
            if (!loading && snap != null)
            {
                string time = badge == "快照" ? Fmt.MonthDay(snap.FetchedAtUtc) : Fmt.Hhmm(snap.FetchedAtUtc);
                SizeF tsz = g.MeasureString(time, fMono);
                float tx = textRight - tsz.Width;
                using (SolidBrush tb = new SolidBrush(TextDim))
                {
                    g.DrawString(time, fMono, tb, tx, cy - tsz.Height / 2f);
                }
                textRight = (int)(tx - Px(8));

                if (badge != null)
                {
                    SizeF bsz = g.MeasureString(badge, fSmall);
                    float bx = tx - Px(6) - bsz.Width;
                    using (SolidBrush bb = new SolidBrush(badge == "快照" ? Gray : Amber))
                    {
                        g.DrawString(badge, fSmall, bb, bx, cy - bsz.Height / 2f);
                    }
                    textRight = (int)(bx - Px(8));
                }

                if (extra > 0 && mode != Mode.Expanded)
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
            if (mode == Mode.Expanded)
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

            string val = Fmt.DevPct(ev.Dev);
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
        void PaintRows(Graphics g)
        {
            FloatSnapshot snap = state.Last;
            // 没有行就不画脚注：展开态在数据未到时只有 40px 高，
            // 这时画脚注会和头部的「暂时连不上」叠成两行（实测踩到）。
            if (snap == null || snap.Rows == null || snap.Rows.Count == 0) return;

            int rowH = Px(RowHeight);
            for (int i = 0; i < snap.Rows.Count && i < MaxRows; i++)
            {
                PaintRow(g, snap.Rows[i], Px(HeaderHeight) + i * rowH, rowH);
            }

            // 左边品牌（过期时换成「可能已过期」），右边「仅供参考」右对齐贴到边
            string left = state.Badge == null ? "指数偏离监控 by AI指挥家" : "数字可能已过期";
            string right = "仅供参考";
            Font f = fTiny;
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                float y = Height - Px(18);
                g.DrawString(left, f, b, Px(12), y);
                SizeF sz = g.MeasureString(right, f);
                g.DrawString(right, f, b, Width - Px(12) - sz.Width, y);
            }
        }

        void PaintRow(Graphics g, IndexRow r, int y, int rowH)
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

            string label = Fmt.MaLabel(r.Binding);
            Font fLabel = fTiny;
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                SizeF sz = g.MeasureString(label, fLabel);
                g.DrawString(label, fLabel, b, Width - Px(76) - sz.Width, cy - sz.Height / 2f);
            }

            string val = Fmt.DevPct(r.BindDev);
            Font fVal = fMono;
            using (SolidBrush b = new SolidBrush(DevColor(r)))
            {
                SizeF sz = g.MeasureString(val, fVal);
                g.DrawString(val, fVal, b, Width - Px(12) - sz.Width, cy - sz.Height / 2f);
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
            return new Rectangle(Px(8), Height - h - Px(8), Width - Px(16), h);
        }

        Rectangle DetailLinkRect()
        {
            Rectangle c = DetailCardRect();
            return new Rectangle(c.X, c.Bottom - Px(28), c.Width, Px(26));
        }

        void PaintDetail(Graphics g)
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

            DrawKV(g, x, y, "现在比均价", Fmt.DevPct(r.BindDev), r.BindDev < 0 ? Down : Up);
            y += Px(21);
            DrawKV(g, x, y, "对照", Fmt.MaLabel(r.Binding), TextMain);
            y += Px(21);
            string st = r.Actionable
                ? (r.TriggeredSide == "up" ? "涨到高位" : "跌到低位")
                : "没到极端位置";
            DrawKV(g, x, y, "状态", st, r.Actionable ? (r.TriggeredSide == "up" ? Up : Down) : TextDim);
            y += Px(26);

            DrawKV(g, x, y, "3 个月", Fmt.DevPct(r.Dev60), r.Dev60 < 0 ? Down : Up);
            y += Px(20);
            DrawKV(g, x, y, "1 年", Fmt.DevPct(r.Dev200), r.Dev200 < 0 ? Down : Up);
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
                string note = "这条按 " + Fmt.MaLabel(r.Binding) + " 算。";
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

        [DllImport("dwmapi.dll", PreserveSig = true)]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        const int DWMWCP_DONOTROUND = 1;

        /// <summary>
        /// 明确要求直角。Win11 会给无边框窗口自动加圆角，光把自绘的 GraphicsPath 改成矩形
        /// 还不够 —— 系统那一层不关掉，贴边时四角仍会被裁出缺口。
        /// Win10 没有这个属性，调用失败即返回 false，本来就是直角。
        /// </summary>
        bool DisableDwmRound()
        {
            try
            {
                int pref = DWMWCP_DONOTROUND;
                return DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int)) == 0;
            }
            catch (Exception)
            {
                return false;
            }
        }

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

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Font[] fonts = new Font[] { fName, fMono, fSmall, fTiny, fTitle, fLink };
                foreach (Font f in fonts) if (f != null) f.Dispose();
                if (fsTimer != null) fsTimer.Dispose();
                if (menu != null) menu.Dispose();
                if (markBmp != null) markBmp.Dispose();
                if (markAttr != null) markAttr.Dispose();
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
