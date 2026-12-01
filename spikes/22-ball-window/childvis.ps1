param([string]$hwnd)
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class CV {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, P p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static string Run(IntPtr top) { var o = ""; EnumChildWindows(top, (c, l) => { var s = new StringBuilder(100); GetClassName(c, s, 100);
    if (s.ToString() == "Chrome_RenderWidgetHostHWND") o += (IsWindowVisible(c) ? "visible" : "HIDDEN"); return true; }, IntPtr.Zero); return o == "" ? "no-child" : o; }
}
"@
[CV]::SetCursorPos(380, 370) | Out-Null
Start-Sleep -Milliseconds 300
[CV]::Run([IntPtr][long]$hwnd)
[CV]::SetCursorPos(700, 200) | Out-Null
