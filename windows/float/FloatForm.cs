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

        float scale = 1f;
        bool rounded;   // DWM 圆角是否生效（生效就不再用 Region 裁）

        public FloatForm()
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
        }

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

        int Px(float logical) { return (int)Math.Round(logical * scale); }

        void ApplySize()
        {
            ClientSize = new Size(Px(BaseWidth), Px(CollapsedHeight));
            // Region 裁剪圆角先不开：GraphicsPath 一旦算出空区域，整个窗体就不可见且无报错。
            // Win11 用 DWM 圆角，Win10 直角（四角是背景色，肉眼无差）。
        }

        void MoveToCorner()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Location = new Point(wa.Right - Width - Px(16), wa.Bottom - Height - Px(16));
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

            // 阶段 1 的占位：先确认窗口、圆角、字体都正常，阶段 2 再换成真数据。
            using (Font f = new Font("Microsoft YaHei UI", 9f))
            {
                g.DrawString("正在获取…", f, Brushes.White, Px(24), Px(11));
            }
        }

        // ── 圆角 ───────────────────────────────────────────────────────────

        [DllImport("dwmapi.dll", PreserveSig = true)]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        const int DWMWCP_ROUND = 2;

        /// <summary>
        /// Win11 让 DWM 自己裁圆角（边缘抗锯齿、跟系统主题一致）。
        /// Win10 没有这个属性，返回非 0，调用方退回 Region 裁剪。
        /// </summary>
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
    }
}
