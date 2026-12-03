# 在浮窗上点一下（验交互用）。坐标是**屏幕物理坐标**，内部转成客户区坐标。
#   powershell -ExecutionPolicy Bypass -File click.ps1 -X 1875 -Y 1105
#
# 为什么用 PostMessage 而不是 SetCursorPos + mouse_event：
# 自动化环境里真实鼠标事件会被前台窗口/沙箱吞掉，测出来「点没反应」却分不清是
# 我们的代码还是注入失败。PostMessage 直接投递 WM_LBUTTONDOWN/UP，只验我们自己的
# 点击处理。真实鼠标路径另外靠人手点一次确认（README 的验证步骤）。

param([int]$X, [int]$Y, [string]$Proc = "IndexFloat")

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FloatClick {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    public struct POINT { public int X, Y; }
    public struct RECT { public int Left, Top, Right, Bottom; }

    public static IntPtr Find(uint pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            uint p; GetWindowThreadProcessId(h, out p);
            if (p == pid && IsWindowVisible(h)) {
                RECT r; GetWindowRect(h, out r);
                if (r.Right - r.Left > 10 && r.Bottom - r.Top > 10) { found = h; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void Tap(IntPtr h, int sx, int sy) {
        POINT p; p.X = sx; p.Y = sy;
        ScreenToClient(h, ref p);
        IntPtr lp = (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
        PostMessage(h, 0x0201, (IntPtr)0x0001, lp);   // WM_LBUTTONDOWN
        System.Threading.Thread.Sleep(40);
        PostMessage(h, 0x0202, IntPtr.Zero, lp);      // WM_LBUTTONUP
    }
}
"@

[FloatClick]::SetProcessDPIAware() | Out-Null

$target = Get-Process $Proc -ErrorAction Stop | Select-Object -First 1
$h = [FloatClick]::Find([uint32]$target.Id)
if ($h -eq [IntPtr]::Zero) { throw "no visible window for pid " + $target.Id }

[FloatClick]::Tap($h, $X, $Y)
Write-Output "tap $X,$Y (hwnd=$h)"
