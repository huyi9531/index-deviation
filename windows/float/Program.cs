using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace IndexFloat
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            // 拉一次真实数据并打印解析结果（不建窗口），用来确认字段链路。
            if (args.Length > 0 && args[0] == "--dump")
            {
                Environment.ExitCode = Dump(args.Length > 1 ? args[1] : ApiClient.DefaultBase);
                return;
            }

            // 自启开关（调试用，正式路径是右键菜单）。
            if (args.Length > 0 && args[0].StartsWith("--autostart=", StringComparison.Ordinal))
            {
                bool on = args[0].EndsWith("=on", StringComparison.Ordinal);
                Environment.ExitCode = AutoStart.SetEnabled(on) ? 0 : 1;
                return;
            }

            // 自检模式：不建窗口、不建 Mutex，直接跑纯逻辑断言后退出。
            if (args.Length > 0 && args[0] == "--selftest")
            {
                Environment.ExitCode = SelfTest.Run();
                return;
            }

            // 单实例：两个浮窗叠在一起没有意义，第二个直接退。
            // Global\ 前缀让它跨会话也唯一（同一台机器只该有一个）。
            bool created;
            using (var mutex = new Mutex(true, @"Global\IndexDeviationFloat", out created))
            {
                if (!created) return;

                Dpi.Enable();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                // --base= 指向本地 preview 时能在部署前验证新字段。
                // --interval= 把轮询压到几秒，配合 stub.mjs 验三态与事件（不进正常使用路径）。
                string baseUrl = ApiClient.DefaultBase;
                int interval = 0;
                foreach (string a in args)
                {
                    if (a.StartsWith("--base=", StringComparison.Ordinal))
                        baseUrl = a.Substring("--base=".Length);
                    if (a.StartsWith("--interval=", StringComparison.Ordinal))
                        int.TryParse(a.Substring("--interval=".Length), out interval);
                }
                Application.Run(new FloatForm(baseUrl, interval));
            }
        }

        /// <summary>
        /// 拉一次真实数据，把解析结果写到 %TEMP%\indexfloat-dump.log。
    /// 输出里刻意包含 binding / 换算后的百分比 / 触发方向 —— 这三样是浮窗的全部输入。
    /// </summary>
        static int Dump(string baseUrl)
        {
            string path = Path.Combine(Path.GetTempPath(), "indexfloat-dump.log");
            try
            {
                ApiClient client = new ApiClient(baseUrl);
                string json = client.FetchRawAsync().GetAwaiter().GetResult();
                FloatSnapshot snap = client.Parse(json);

                StringBuilder sb = new StringBuilder();
                sb.AppendLine(string.Format(
                    "base={0} bytes={1} source={2} fetched={3} actionable={4} rows={5}",
                    baseUrl, json.Length, snap.WorstSource, Fmt.Hhmm(snap.FetchedAtUtc),
                    snap.ActionableCount, snap.Rows.Count));
                foreach (IndexRow r in snap.Rows)
                {
                    sb.AppendLine(string.Format(
                        "{0,-9} {1,-10} bind={2,-6} dev={3,7:0.00} {4,-8} side={5}",
                        r.Id, r.Name, r.Binding == null ? "-" : r.Binding,
                        r.BindDev, Fmt.DevPct(r.BindDev), r.TriggeredSide == null ? "-" : r.TriggeredSide));
                }
                File.WriteAllText(path, sb.ToString(), Encoding.UTF8);
                return 0;
            }
            catch (Exception ex)
            {
                File.WriteAllText(path, "ERROR " + ex.GetType().Name + ": " + ex.Message + Environment.NewLine, Encoding.UTF8);
                return 1;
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
