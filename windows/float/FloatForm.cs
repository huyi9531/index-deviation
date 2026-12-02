using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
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
    /// </summary>
    class FloatForm : Form
    {
        // 设计尺寸，全部是 96 DPI 下的逻辑像素；实际像素 = 逻辑 * scale
        const int BaseWidth = 252;
        const int CollapsedHeight = 40;
        const float CornerRadius = 10f;
        const int HeaderHeight = 38;   // 展开后头部高度
        const int RowHeight = 26;
        const int FooterHeight = 25;
        const int MaxRows = 10;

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
        float scale = 1f;
        bool rounded;
        bool expanded;

        // 折叠态轮播：只轮「已触发」的几行。
        // 3 秒一条 + 200ms 交叉淡化；悬停暂停；0/1 条不轮播。
        const float TickDwellMs = 3000f;
        const float TickFadeMs = 200f;
        Timer tickTimer;
        List<IndexRow> triggeredCache;
        int tickIndex;
        int tickPrev = -1;
        float tickElapsedMs;
        bool hovering;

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

            state = new AppState(baseUrl);
            state.Changed += delegate
            {
                if (IsDisposed) return;
                try
                {
                    BeginInvoke(new MethodInvoker(delegate
                    {
                        // 数据变了：轮播列表重建，从头开始，避免索引越界
                        triggeredCache = null;
                        tickIndex = 0;
                        tickPrev = -1;
                        tickElapsedMs = 0;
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

            menu.Items.Add("立即刷新", null, delegate { state.RefreshNow(); });
            menu.Items.Add("复位到右下角", null, delegate
            {
                MoveToCorner();
                SavePosition();
            });
            menu.Items.Add("在浏览器打开", null, delegate
            {
                try { System.Diagnostics.Process.Start("https://index.aiconductor.top/"); }
                catch (Exception ex) { Log("open site failed: " + ex.Message); }
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { Close(); });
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

            ApplySize();
            MoveToCorner();
            LoadPosition();
            Log("load size=" + Width + "x" + Height + " loc=" + Location + " scale=" + scale);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            rounded = TryEnableDwmRound();
            Log("shown visible=" + Visible + " rounded=" + rounded + " hwnd=" + Handle + " rect=" + Bounds);
            state.Start();

            fsTimer = new Timer();
            fsTimer.Interval = 5000;
            fsTimer.Tick += delegate { CheckFullScreen(); };
            fsTimer.Start();

            tickTimer = new Timer();
            tickTimer.Interval = 50;
            tickTimer.Tick += delegate { OnTickTimer(); };
            tickTimer.Start();
        }

        int Px(float logical) { return (int)Math.Round(logical * scale); }

        int LogicalHeight()
        {
            return expanded ? HeaderHeight + RowHeight * MaxRows + FooterHeight : CollapsedHeight;
        }

        void ApplySize()
        {
            ClientSize = new Size(Px(BaseWidth), Px(LogicalHeight()));
            // Region 裁剪圆角先不开：GraphicsPath 一旦算出空区域，整个窗体就不可见且无报错。
            // Win11 用 DWM 圆角，Win10 直角（四角是背景色，肉眼无差）。
        }

        void MoveToCorner()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Location = new Point(wa.Right - Width - Px(16), wa.Bottom - Height - Px(16));
        }

        void ToggleExpanded()
        {
            // 向上展开：底边不动，高度往上长。
            // 但向上可能顶出屏幕顶部（窗口贴在屏幕上方时头部会跑到屏幕外），
            // 所以最后压回工作区内；贴底时同理。正常位置下就是纯粹的向上长。
            int bottom = Top + Height;
            expanded = !expanded;
            detailIndex = -1;
            ClientSize = new Size(Px(BaseWidth), Px(LogicalHeight()));
            Top = bottom - Height;

            Rectangle wa = Screen.FromPoint(new Point(Left + Width / 2, Top + Height / 2)).WorkingArea;
            if (Top < wa.Top) Top = wa.Top;
            if (Bottom > wa.Bottom) Top = wa.Bottom - Height;

            Log("toggle expanded=" + expanded + " rect=" + Bounds + " wantedBottom=" + bottom);
            Invalidate();
        }

        // ── 鼠标：点击 / 拖动 ──────────────────────────────────────────────

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            hovering = true;
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            hovering = false;
        }

        void OnTickTimer()
        {
            // 展开时显示的是完整列表，折叠态的轮播没有意义；悬停时停住当前条
            if (expanded || hovering) return;
            List<IndexRow> hits = TriggeredRows();
            if (hits.Count < 2) return;

            tickElapsedMs += tickTimer.Interval;
            // 停留 + 淡出 200ms + 淡入 200ms
            float span = TickDwellMs + TickFadeMs * 2f;
            if (tickElapsedMs >= span)
            {
                tickElapsedMs -= span;
                tickPrev = tickIndex;
                tickIndex = (tickIndex + 1) % hits.Count;
            }
            if (tickIndex >= hits.Count) tickIndex = 0;
            Invalidate();
        }

        List<IndexRow> TriggeredRows()
        {
            if (triggeredCache != null) return triggeredCache;
            triggeredCache = new List<IndexRow>();
            if (state.Last != null && state.Last.Rows != null)
            {
                foreach (IndexRow r in state.Last.Rows)
                    if (r.Actionable) triggeredCache.Add(r);
            }
            return triggeredCache;
        }

        /// <summary>
        /// 双击底部脚注收起 —— 展开后鼠标停在底部，不用再移回头部点一下。
        /// 单击底部不响应，避免误触；展开态的单击已经分给「点行看详情」。
        /// </summary>
        protected override void OnDoubleClick(EventArgs e)
        {
            base.OnDoubleClick(e);
            if (!expanded) return;
            Point p = PointToClient(Cursor.Position);
            if (p.Y >= Height - Px(FooterHeight)) ToggleExpanded();
        }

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
            Location = new Point(dragWindowStart.X + dx, dragWindowStart.Y + dy);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left || !dragging) return;
            dragging = false;
            if (dragMoved)
            {
                SavePosition();
                return;
            }
            HandleClick(e.Location);
        }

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

            if (p.Y < Px(HeaderHeight))
            {
                ToggleExpanded();
                return;
            }

            if (!expanded || state.Last == null) return;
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

            using (GraphicsPath path = RoundRect(new Rectangle(0, 0, Width - 1, Height - 1), Px(CornerRadius)))
            using (SolidBrush fill = new SolidBrush(Color.FromArgb(242, 13, 15, 17)))
            using (Pen border = new Pen(Color.FromArgb(19, 255, 255, 255), 1f))
            {
                g.FillPath(fill, path);
                g.DrawPath(border, path);
            }

            PaintHeader(g);
            if (expanded) PaintRows(g);
            PaintDetail(g);
        }

        /// <summary>收起态：圆点 + 白话计数 + 时间 + 数据状态。</summary>
        void PaintHeader(Graphics g)
        {
            // 头部高度固定 38（收起时就是整个窗口），不能写 Height/2 —— 展开后 Height 是 404，
            // 那样头部文字会画到窗口正中间、压在第 5 行上。
            int headerH = expanded ? Px(HeaderHeight) : Height;
            int cy = headerH / 2;
            int left = Px(12);
            int dot = Px(6);
            bool loading = state.IsLoading;
            string badge = state.SourceBadge;
            FloatSnapshot snap = state.Last;

            Color dotColor;
            bool hollow = false;
            if (loading) { dotColor = Blue; hollow = true; }
            else if (badge == "快照") dotColor = Gray;
            else if (badge == "过期") dotColor = Amber;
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

            // 右侧先画（时间 + 状态标签），好算出左侧轮播的可用宽度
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

            // 展开态：列表就在下面，头部只给总数（轮播在这里是重复信息，还会把时间挤掉）
            if (expanded)
            {
                using (SolidBrush b = new SolidBrush(TextMain))
                {
                    g.DrawString(Headline(snap), fName, b, textX, cy - fName.Height / 2f);
                }
                return;
            }

            List<IndexRow> hits = TriggeredRows();
            if (hits.Count == 0)
            {
                string text = snap.Rows.Count + " 个都在均价附近";
                using (SolidBrush b = new SolidBrush(TextDim))
                {
                    g.DrawString(text, fName, b, textX, cy - fName.Height / 2f);
                }
                return;
            }

            if (hits.Count == 1)
            {
                DrawTick(g, hits[0], 1f, textX, textRight, cy, 0f);
                return;
            }

            // 串行切换：先 200ms 旧条淡出上移，再 200ms 新条从下淡入。
            // 不能交叉 —— 两条同时画在同一位置，字会叠成一团糊影。
            int cur = tickIndex < hits.Count ? tickIndex : 0;
            float ep = tickElapsedMs;
            if (ep < TickFadeMs && tickPrev >= 0 && tickPrev < hits.Count)
            {
                float o = 1f - ep / TickFadeMs;
                DrawTick(g, hits[tickPrev], o, textX, textRight, cy, -(1f - o) * Px(5));
            }
            else
            {
                float t = Math.Max(0f, Math.Min(1f, (ep - TickFadeMs) / TickFadeMs));
                DrawTick(g, hits[cur], t, textX, textRight, cy, (1f - t) * Px(5));
            }
        }

        /// <summary>
        /// 画一条轮播：名称（可省略号截断）+ 数值（永不被挤掉）。
        /// 淡化时同时上移 5px，看起来像「旧的往上走、新的从下面来」。
        /// </summary>
        void DrawTick(Graphics g, IndexRow r, float opacity, int x, int right, int cy, float dy)
        {
            if (opacity <= 0.01f) return;
            int alpha = (int)(255 * Math.Min(1f, opacity));

            string val = Fmt.DevPct(r.BindDev);
            SizeF vsz = g.MeasureString(val, fMono);
            float valX = right - vsz.Width;
            float nameWidth = valX - Px(6) - x;
            if (nameWidth <= Px(18)) return;

            using (StringFormat fmt = new StringFormat(StringFormatFlags.NoWrap))
            {
                fmt.Trimming = StringTrimming.EllipsisCharacter;
                using (SolidBrush nb = new SolidBrush(Color.FromArgb(alpha, TextMain)))
                {
                    g.DrawString(
                        r.Name, fName, nb,
                        new RectangleF(x, cy - fName.Height / 2f + dy, nameWidth, fName.Height),
                        fmt);
                }
            }

            Color vc = r.BindDev < 0 ? Down : Up;
            using (SolidBrush vb = new SolidBrush(Color.FromArgb(alpha, vc)))
            {
                g.DrawString(val, fMono, vb, valX, cy - vsz.Height / 2f + dy);
            }
        }

        /// <summary>
        /// 头部的白话计数。涨跌分开数：双向之后只说「跌到低位」会漏掉涨的那一侧。
        /// </summary>
        static string Headline(FloatSnapshot s)
        {
            if (s == null || s.Rows == null) return "";
            int down = 0, up = 0;
            foreach (IndexRow r in s.Rows)
            {
                if (!r.Actionable) continue;
                if (r.TriggeredSide == "up") up++;
                else down++;
            }
            if (down > 0 && up > 0) return down + " 跌 " + up + " 涨";
            if (up > 0) return up + " 个涨到高位";
            if (down > 0) return down + " 个跌到低位";
            return "全在均价附近";
        }

        /// <summary>展开态：十行，按 |bindingDev| 降序（排序已在 ApiClient 里做好）。</summary>
        void PaintRows(Graphics g)
        {
            FloatSnapshot snap = state.Last;
            if (snap == null || snap.Rows == null) return;

            int rowH = Px(RowHeight);
            for (int i = 0; i < snap.Rows.Count && i < MaxRows; i++)
            {
                PaintRow(g, snap.Rows[i], Px(HeaderHeight) + i * rowH, rowH);
            }

            // 左边品牌（过期时换成「可能已过期」），右边「仅供参考」右对齐贴到边
            string left = state.SourceBadge == null ? "指数偏离监控 by AI指挥家" : "数字可能已过期";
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
            int h = Px(200);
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
            y += Px(24);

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

        // ── 位置记忆 ───────────────────────────────────────────────────────

        static string StatePath()
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "index-deviation-float");
            Directory.CreateDirectory(dir);
            return Path.Combine(dir, "state.json");
        }

        void LoadPosition()
        {
            try
            {
                string p = StatePath();
                if (!File.Exists(p)) return;
                Dictionary<string, object> o = Json.AsObj(Json.Parse(File.ReadAllText(p)));
                double x = Json.GetNum(o, "x", double.NaN);
                double y = Json.GetNum(o, "y", double.NaN);
                if (double.IsNaN(x) || double.IsNaN(y)) return;

                // 拔掉副屏后不能飘到看不见的地方：必须与某个屏幕工作区相交
                Rectangle r = new Rectangle((int)x, (int)y, Width, Height);
                if (!IsOnAnyScreen(r))
                {
                    Log("saved position off-screen, using corner");
                    return;
                }
                Location = new Point((int)x, (int)y);
            }
            catch (Exception ex)
            {
                Log("load position failed: " + ex.Message);
            }
        }

        static bool IsOnAnyScreen(Rectangle r)
        {
            foreach (Screen s in Screen.AllScreens)
            {
                if (s.WorkingArea.IntersectsWith(r)) return true;
            }
            return false;
        }

        void SavePosition()
        {
            try
            {
                File.WriteAllText(StatePath(), "{\"x\":" + Location.X + ",\"y\":" + Location.Y + "}");
            }
            catch (Exception ex)
            {
                Log("save position failed: " + ex.Message);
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
                int state;
                if (SHQueryUserNotificationState(out state) != 0) return;
                // 只认 3（D3D 全屏）和 4（演示模式）。
                // 2 = QUNS_BUSY 不能要：窗口最大化、系统「忙」时也会返回 2，
                // 实测会导致浮窗每 5 秒隐藏/显示来回闪。
                bool fullScreen = state == 3 || state == 4;

                if (fullScreen && Visible)
                {
                    Hide();
                    Log("hidden: fullscreen detected (state=" + state + ")");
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
        const int DWMWCP_ROUND = 2;

        bool TryEnableDwmRound()
        {
            try
            {
                int pref = DWMWCP_ROUND;
                return DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int)) == 0;
            }
            catch (Exception)
            {
                return false;
            }
        }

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

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Font[] fonts = new Font[] { fName, fMono, fSmall, fTiny, fTitle, fLink };
                foreach (Font f in fonts) if (f != null) f.Dispose();
                if (fsTimer != null) fsTimer.Dispose();
                if (menu != null) menu.Dispose();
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
