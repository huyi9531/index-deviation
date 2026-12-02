using System;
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
                try { BeginInvoke(new MethodInvoker(Invalidate)); }
                catch (Exception) { }
            };

            BuildMenu();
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
            menu.Items.Add("在浏览器打开", null, delegate
            {
                try { System.Diagnostics.Process.Start("https://index.aiconductor.top/"); }
                catch (Exception ex) { Log("open site failed: " + ex.Message); }
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { Close(); });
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

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            using (Graphics g = Graphics.FromHwnd(Handle))
            {
                scale = g.DpiX / 96f;
            }
            ApplySize();
            MoveToCorner();
            Log("load size=" + Width + "x" + Height + " loc=" + Location + " scale=" + scale);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            rounded = TryEnableDwmRound();
            Log("shown visible=" + Visible + " rounded=" + rounded + " hwnd=" + Handle + " rect=" + Bounds);
            state.Start();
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

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button == MouseButtons.Right)
            {
                menu.Show(this, e.Location);
                return;
            }
            if (e.Y < Px(HeaderHeight)) ToggleExpanded();
        }

        void ToggleExpanded()
        {
            // 展开时保持底边不动，否则右下角的窗口会向下溢出屏幕。
            int bottom = Top + Height;
            expanded = !expanded;
            ClientSize = new Size(Px(BaseWidth), Px(LogicalHeight()));
            Top = bottom - Height;
            Log("toggle expanded=" + expanded + " rect=" + Bounds + " bottom=" + bottom);
            Invalidate();
        }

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

            // 脚注：过期时说明为什么数字可能不准
            string note = state.SourceBadge == null ? "仅供参考" : "数字可能已过期　仅供参考";
            using (Font f = new Font("Microsoft YaHei UI", 7.5f))
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                g.DrawString(note, f, b, Px(12), Height - Px(18));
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

            using (Font f = new Font("Microsoft YaHei UI", 9f))
            using (SolidBrush b = new SolidBrush(TextMain))
            {
                g.DrawString(r.Name, f, b, Px(12), cy - f.Height / 2f);
            }

            // 均线口径（右对齐到数值左侧固定位置）
            string label = Fmt.MaLabel(r.Binding);
            using (Font f = new Font("Microsoft YaHei UI", 7.5f))
            using (SolidBrush b = new SolidBrush(TextDim))
            {
                SizeF sz = g.MeasureString(label, f);
                g.DrawString(label, f, b, Width - Px(76) - sz.Width, cy - sz.Height / 2f);
            }

            // 数值（等宽右对齐）
            string val = Fmt.DevPct(r.BindDev);
            using (Font f = new Font("Consolas", 9f))
            using (SolidBrush b = new SolidBrush(DevColor(r)))
            {
                SizeF sz = g.MeasureString(val, f);
                g.DrawString(val, f, b, Width - Px(12) - sz.Width, cy - sz.Height / 2f);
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

            string text = loading ? "正在获取…" : Headline(snap);
            using (Font f = new Font("Microsoft YaHei UI", 9f))
            using (SolidBrush b = new SolidBrush(loading ? TextDim : TextMain))
            {
                g.DrawString(text, f, b, left + dot + Px(8), cy - f.Height / 2f);
            }

            if (loading || snap == null) return;

            // 右侧：时间（等宽）+ 状态标签。快照态显示日期，因为它可能差好几天。
            string time = badge == "快照" ? Fmt.MonthDay(snap.FetchedAtUtc) : Fmt.Hhmm(snap.FetchedAtUtc);
            using (Font tf = new Font("Consolas", 9f))
            using (SolidBrush tb = new SolidBrush(TextDim))
            {
                SizeF tsz = g.MeasureString(time, tf);
                float tx = Width - Px(12) - tsz.Width;
                g.DrawString(time, tf, tb, tx, cy - tsz.Height / 2f);

                if (badge != null)
                {
                    using (Font bf = new Font("Microsoft YaHei UI", 8f))
                    using (SolidBrush bb = new SolidBrush(badge == "快照" ? Gray : Amber))
                    {
                        SizeF bsz = g.MeasureString(badge, bf);
                        g.DrawString(badge, bf, bb, tx - Px(6) - bsz.Width, cy - bsz.Height / 2f);
                    }
                }
            }
        }

        /// <summary>
        /// 头部的白话计数。涨跌分开数：双向之后只说「跌到低位」会漏掉涨的那一侧。
        /// 两种同时存在时用「3 跌 2 涨」，252px 放得下。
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
