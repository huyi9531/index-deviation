using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace IndexFloat
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            // 单实例：两个浮窗叠在一起没有意义，第二个直接退。
            // Global\ 前缀让它跨会话也唯一（同一台机器只该有一个）。
            bool created;
            using (var mutex = new Mutex(true, @"Global\IndexDeviationFloat", out created))
            {
                if (!created) return;

                Dpi.Enable();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new FloatForm());
            }
        }
    }

    /// <summary>
    /// 高 DPI 感知。必须在创建任何窗口之前调用。
    ///
    /// WinForms 的自动缩放对**自绘**窗口没有意义 —— 我们自己按 scale 算每一个坐标，
    /// 所以这里只需要让系统别做 DPI 虚拟化（否则 125% 下整块会被位图拉伸，文字发糊）。
    /// PER_MONITOR_AWARE_V2 = -4，Win10 1703+ 才有；调不到就退回系统默认。
    /// </summary>
    static class Dpi
    {
        [DllImport("user32.dll", SetLastError = true)]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        public static void Enable()
        {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch (Exception)
            {
                // 老系统没有这个导出；用默认 DPI 虚拟化即可，不是致命问题。
            }
        }
    }
}
