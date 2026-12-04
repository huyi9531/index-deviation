# Hover tint regression probe for the floating panel (needs stub.mjs on 4180).
#
#   node stub.mjs                                   # one terminal
#   powershell -ExecutionPolicy Bypass -File probe-hover.ps1 -Exe .\IndexFloat.exe
#
# Two assertions, both pixel-measured (a screenshot is the only way to see this class of bug):
#   A) Expanding from the dark handle must NOT leave the header tinted at rest.
#      Old build: header 32.97 vs 23.97 once the cursor left  -> a +9 band that only
#      goes away when the mouse moves (hover state baked into the cached layer).
#   B) Hover still works and each zone lights only itself (header / row 5 / footer).
#
# Pixel math: sample the darkest pixel across a strip, so text never skews the reading.
param(
    [Parameter(Mandatory=$true)][string]$Exe,
    [string]$Base = "http://localhost:4180"
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FloatProbe {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    public struct RECT { public int Left, Top, Right, Bottom; }
    public struct POINT { public int X, Y; }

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
}
"@
[FloatProbe]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName System.Drawing

$p = Start-Process -FilePath $Exe -ArgumentList "--base=$Base", "--interval=3" -PassThru
Start-Sleep -Milliseconds 2500
$h = [FloatProbe]::Find([uint32]$p.Id)
if ($h -eq [IntPtr]::Zero) { throw "no window for $Exe" }
$r = New-Object FloatProbe+RECT
[FloatProbe]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
$scale = $w / 274.0                       # 252 body + 22 shadow pad
$pad = [int][math]::Round(22 * $scale)
$headerH = [int][math]::Round(38 * $scale)
$rowH = [int][math]::Round(26 * $scale)
$footerH = [int][math]::Round(38 * $scale)
$bodyH = [int][math]::Round(336 * $scale)
Write-Host ("window {0}x{1} at {2},{3} scale={4:N2}" -f $w, $hh, $r.Left, $r.Top, $scale)

$bmp = New-Object System.Drawing.Bitmap($w, $hh)
$g = [System.Drawing.Graphics]::FromImage($bmp)

function Grab {
    $g.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size($w, $hh)))
    return $bmp.Clone()
}

function StripMin($img, $y0, $y1) {
    $min = 999.0
    for ($y = $y0; $y -le $y1; $y += 2) {
        for ($x = $pad + 10; $x -lt $w - 10; $x += 10) {
            $c = $img.GetPixel($x, $y)
            $v = ($c.R + $c.G + $c.B) / 3.0
            if ($v -lt $min) { $min = $v }
        }
    }
    return [math]::Round($min, 2)
}

function Zone($name) {
    if ($name -eq "head") { return StripMin (Grab) ($pad + 6) ($pad + $headerH - 6) }
    if ($name -eq "row5") {
        # keep inside the band: the row's last few px fall outside the tint
        $y0 = $pad + $headerH + 5 * $rowH + 8
        return StripMin (Grab) $y0 ($y0 + $rowH - 18)
    }
    $y0 = $pad + $bodyH - $footerH + 4
    return StripMin (Grab) $y0 ($y0 + $footerH - 12)
}

function RectMin($img, $x0, $x1, $y0, $y1) {
    $min = 999.0
    for ($y = $y0; $y -le $y1; $y += 2) {
        for ($x = $x0; $x -le $x1; $x += 2) {
            $c = $img.GetPixel($x, $y)
            $v = ($c.R + $c.G + $c.B) / 3.0
            if ($v -lt $min) { $min = $v }
        }
    }
    return [math]::Round($min, 2)
}

function MoveTo($x, $y) {
    [FloatProbe]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 400
}

$midX = $r.Left + [int]($w / 2)
$headX = $midX; $headY = $r.Top + $pad + [int]($headerH / 2)
$rowX = $midX; $rowY = $r.Top + $pad + $headerH + 5 * $rowH + [int]($rowH / 2)
$footX = $midX; $footY = $r.Top + $pad + $bodyH - [int]($footerH / 2)
$offX = $r.Left - 300; $offY = $r.Top - 200

# ── 1. expand from the dark handle with the cursor parked on it ──────────────
$cx = $r.Right - [int][math]::Round(20 * $scale)
$cy = $r.Bottom - [int][math]::Round(6 * $scale)
MoveTo $cx $cy
$client = New-Object FloatProbe+POINT
$client.X = $cx; $client.Y = $cy
[FloatProbe]::ScreenToClient($h, [ref]$client) | Out-Null
$lp = [IntPtr](($client.Y -shl 16) -bor ($client.X -band 0xFFFF))
[FloatProbe]::PostMessage($h, 0x0201, [IntPtr]1, $lp) | Out-Null
[FloatProbe]::PostMessage($h, 0x0202, [IntPtr]0, $lp) | Out-Null
Start-Sleep -Milliseconds 1300
(Grab).Save("$PWD\probe-expanded-on-handle.png")

$fail = 0
$headOnHandle = Zone "head"
MoveTo $offX $offY
$headAway = Zone "head"
$delta = $headOnHandle - $headAway
Write-Host ("A) header while cursor sits on the handle = {0}, away = {1}, delta = {2}" -f $headOnHandle, $headAway, [math]::Round($delta, 2))
if ($delta -gt 2) { Write-Host "FAIL: header keeps a hover tint after expanding from the handle"; $fail++ }

# ── 2. hover still works, and only the hovered zone lights up ────────────────
$readings = @{}
foreach ($name in "head", "row5", "footer", "away") {
    if ($name -eq "head") { MoveTo $headX $headY }
    elseif ($name -eq "row5") { MoveTo $rowX $rowY }
    elseif ($name -eq "footer") { MoveTo $footX $footY }
    else { MoveTo $offX $offY }
    $readings[$name] = @{ head = (Zone "head"); row5 = (Zone "row5"); footer = (Zone "footer") }
    Write-Host ("[{0,-6}] head={1} row5={2} footer={3}" -f $name, $readings[$name].head, $readings[$name].row5, $readings[$name].footer)
}
foreach ($name in "head", "row5", "footer") {
    if ($readings[$name].$name - $readings["away"].$name -lt 4) {
        Write-Host ("FAIL: hovering {0} does not light it ({1} vs {2})" -f $name, $readings[$name].$name, $readings["away"].$name)
        $fail++
    }
    foreach ($other in "head", "row5", "footer") {
        if ($other -eq $name) { continue }
        if ($readings[$name].$other - $readings["away"].$other -gt 2) {
            Write-Host ("FAIL: hovering {0} also lights {1}" -f $name, $other)
            $fail++
        }
    }
}

# ── 3. collapse back to the dark handle: no stuck hover, and dark hover works ──
MoveTo $headX $headY
$client.X = $headX; $client.Y = $headY
[FloatProbe]::ScreenToClient($h, [ref]$client) | Out-Null
$lp = [IntPtr](($client.Y -shl 16) -bor ($client.X -band 0xFFFF))
[FloatProbe]::PostMessage($h, 0x0201, [IntPtr]1, $lp) | Out-Null
[FloatProbe]::PostMessage($h, 0x0202, [IntPtr]0, $lp) | Out-Null
Start-Sleep -Milliseconds 1200

# the lip: 40x12 at the bottom-right of the window (y 440..444 stays clear of the rounded corners)
function HandleTint {
    return RectMin (Grab) ($w - 44) ($w - 6) ($hh - 8) ($hh - 4)
}
$hx = $r.Right - [int][math]::Round(20 * $scale)
$hy = $r.Bottom - [int][math]::Round(6 * $scale)
(Grab).Save("$PWD\probe-c-collapsed.png")
$collapsed = HandleTint          # cursor is on the (now gone) header position -> not hovering
MoveTo $hx $hy
(Grab).Save("$PWD\probe-c-hovered.png")
$darkHover = HandleTint
MoveTo $offX $offY
(Grab).Save("$PWD\probe-c-away.png")
$darkPlain = HandleTint
Write-Host ("C) lip: collapsed={0} hovered={1} away={2}" -f $collapsed, $darkHover, $darkPlain)
if ($collapsed - $darkPlain -gt 2) { Write-Host "FAIL: dark handle keeps a stale hover tint after collapsing"; $fail++ }
if ($darkHover - $darkPlain -lt 3) { Write-Host "FAIL: dark handle does not light up on hover"; $fail++ }

$p.Kill()
if ($fail -gt 0) { exit 1 }
Write-Host "PASS: no stale hover tint (expand or collapse), zones light only themselves, dark hover works"
exit 0
