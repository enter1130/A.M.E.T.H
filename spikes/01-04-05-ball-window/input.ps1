# 用 Windows 系統層級的滑鼠和鍵盤模擬操作（跟真人操作一樣會經過系統）
# 參數：一串動作，用分號分開，例如 "move 100 200; down; move 300 200; up; keys abc; sleep 200"
param([string]$actions)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class U {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  // 用真正的「滑鼠移動輸入」（會經過系統的滑鼠監聽，跟真人移動滑鼠一樣），座標換算成整個虛擬桌面的 0～65535
  public static void MoveInput(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    uint ax = (uint)((x - vx) * 65535.0 / (vw - 1)), ay = (uint)((y - vy) * 65535.0 / (vh - 1));
    mouse_event(0x0001 | 0x8000 | 0x4000, ax, ay, 0, UIntPtr.Zero);
  }
}
"@
Add-Type -AssemblyName System.Windows.Forms
[U]::SetProcessDPIAware() | Out-Null
foreach ($a in $actions.Split(';')) {
  $p = $a.Trim().Split(' ')
  switch ($p[0]) {
    'move'  { [U]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null; [U]::MoveInput([int]$p[1], [int]$p[2]) }
    'glide' { # glide x1 y1 x2 y2 steps：一小步一小步移動（拖曳時需要）
      $x1=[int]$p[1];$y1=[int]$p[2];$x2=[int]$p[3];$y2=[int]$p[4];$n=[int]$p[5]
      for ($i=1; $i -le $n; $i++) { [U]::MoveInput([int]($x1+($x2-$x1)*$i/$n), [int]($y1+($y2-$y1)*$i/$n)); Start-Sleep -Milliseconds 25 }
    }
    'down'  { [U]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) }
    'up'    { [U]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }
    'click' { [U]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [U]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }
    'keys'  { [System.Windows.Forms.SendKeys]::SendWait($p[1]) }
    'sleep' { Start-Sleep -Milliseconds ([int]$p[1]) }
  }
}
