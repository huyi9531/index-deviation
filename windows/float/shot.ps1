# 截一张浮窗的图（含 8px 边距，能看出圆角与位置）。
#   powershell -ExecutionPolicy Bypass -File shot.ps1 -Out shot-dark.png
#
# 两个坑：
# 1) 必须自己 SetProcessDPIAware —— PowerShell 默认拿逻辑坐标，窗口在物理坐标上，
#    125% 缩放下截出来会偏、尺寸也不对（踩过一次，以为窗口没显示）。
# 2) 不能用 Process.MainWindowHandle —— 浮窗是 WS_EX_TOOLWINDOW + ShowInTaskbar=false，
#    那个属性对它返回 0。这里按进程 id 枚举顶层窗口自己找。

param(
    [string]$Out = "shot.png",
    [string]$Proc = "IndexFloat",
    [int]$Pad = 8
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FloatShot {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    public struct RECT { public int Left, Top, Right, Bottom; }

    public static IntPtr Find(uint pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            uint p;
            GetWindowThreadProcessId(h, out p);
            if (p == pid && IsWindowVisible(h)) {
                RECT r;
                GetWindowRect(h, out r);
                if (r.Right - r.Left > 10 && r.Bottom - r.Top > 10) { found = h; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
"@

[FloatShot]::SetProcessDPIAware() | Out-Null

$p = Get-Process $Proc -ErrorAction Stop | Select-Object -First 1
$h = [FloatShot]::Find([uint32]$p.Id)
if ($h -eq [IntPtr]::Zero) { throw "no visible window for $Proc (hidden by fullscreen detection?)" }

$r = New-Object FloatShot+RECT
[FloatShot]::GetWindowRect($h, [ref]$r) | Out-Null

$x = $r.Left - $Pad
$y = $r.Top - $Pad
$w = ($r.Right - $r.Left) + $Pad * 2
$hgt = ($r.Bottom - $r.Top) + $Pad * 2

Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap($w, $hgt)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()

Write-Output "$Out ${w}x${hgt} rect=$($r.Left),$($r.Top)-$($r.Right),$($r.Bottom)"
