// 其他 App 全螢幕時懸浮球自動隱藏（提案-懸浮球 §4、§6 #3；09 §10 6c）
// 照 spikes/03-fullscreen/fsdetect.js（驗證過）原樣搬過來：判斷「最前面的視窗是不是蓋滿它所在的螢幕」，
// 排除桌面、工作列、Alt+Tab / Win+Tab 的切換畫面。只有 Windows；macOS 沒驗證，不做
import { createRequire } from 'node:module';
import { screen } from 'electron';

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface FullscreenState {
  full: boolean;
  /** 前景視窗所在的螢幕（實際像素） */
  monitor?: Rect;
  cls?: string;
}

// 桌面、工作列、Alt+Tab / Win+Tab 的切換畫面本身就蓋滿螢幕，不能當成「有 App 全螢幕」
// （XamlExplorerHostIslandWindow：技術驗證時按 Alt+Tab 被誤判、球閃了一下）
const SHELL_CLASSES = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'XamlExplorerHostIslandWindow',
]);

/**
 * 蓋滿螢幕但不算「有程式全螢幕」的程式：截圖（Win+Shift+S）的畫面。類別是很多內建程式都會用的 XamlWindow，所以看程式名稱
 * （2026-11-30 實測：SnippingTool.exe；舊版 Windows 是 ScreenClippingHost.exe）。不排除的話截圖時球會藏起來，截不到球
 */
const OVERLAY_APPS = new Set(['snippingtool.exe', 'screenclippinghost.exe']);

/** 載入 Windows API（koffi）；不是 Windows 或載入失敗回傳 null（球就不自動隱藏） */
export async function createDetector(): Promise<(() => FullscreenState) | null> {
  if (process.platform !== 'win32') return null;
  // 用 Node 自己載入（不經過打包工具）：dev 模式打包時會把 koffi 包成另一段程式，裡面的 require 被宣告兩次，載入失敗（2026-11-27 使用者回報全螢幕沒有藏）
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void* h, _Out_ uint32* pid)');
  const OpenProcess = kernel32.func('void* __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)');
  const QueryFullProcessImageNameW = kernel32.func(
    'bool __stdcall QueryFullProcessImageNameW(void* h, uint32 flags, _Out_ uint8_t* buf, _Inout_ uint32* size)',
  );
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* h)');
  /** 視窗的程式名稱（小寫，例如 snippingtool.exe）；只在蓋滿螢幕時才查 */
  const exeOf = (h: unknown): string => {
    const pid = [0];
    GetWindowThreadProcessId(h, pid);
    const hp = OpenProcess(0x1000, false, pid[0] as number); // PROCESS_QUERY_LIMITED_INFORMATION
    if (!hp) return '';
    try {
      const b = Buffer.alloc(1024);
      const size = [512];
      if (!QueryFullProcessImageNameW(hp, 0, b, size)) return '';
      return (
        b
          .toString('utf16le', 0, (size[0] as number) * 2)
          .split('\\')
          .pop() ?? ''
      ).toLowerCase();
    } finally {
      CloseHandle(hp);
    }
  };
  const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
  const MONITORINFO = koffi.struct('MONITORINFO', {
    cbSize: 'uint32',
    rcMonitor: RECT,
    rcWork: RECT,
    dwFlags: 'uint32',
  });
  const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void* hWnd, _Out_ RECT* r)');
  const IsIconic = user32.func('bool __stdcall IsIconic(void* hWnd)');
  const MonitorFromWindow = user32.func('void* __stdcall MonitorFromWindow(void* hWnd, uint32 flags)');
  const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(void* hMon, _Inout_ MONITORINFO* mi)');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(void* hWnd, _Out_ uint8_t* buf, int n)');
  const DwmGetWindowAttribute = dwmapi.func(
    'long __stdcall DwmGetWindowAttribute(void* hwnd, uint32 attr, _Out_ RECT* r, uint32 size)',
  );
  const className = (h: unknown) => {
    const b = Buffer.alloc(512);
    const n = GetClassNameW(h, b, 256) as number;
    return b.toString('utf16le', 0, n * 2);
  };

  return () => {
    const hwnd = GetForegroundWindow();
    if (!hwnd) return { full: false };
    const cls = className(hwnd);
    if (SHELL_CLASSES.has(cls) || IsIconic(hwnd)) return { full: false, cls };
    const r = {} as Rect;
    // DWM 的外框（不含陰影）比 GetWindowRect 準；失敗再退回 GetWindowRect
    if (DwmGetWindowAttribute(hwnd, 9, r, koffi.sizeof(RECT)) !== 0) GetWindowRect(hwnd, r);
    const mi = { cbSize: koffi.sizeof(MONITORINFO) } as { cbSize: number; rcMonitor: Rect };
    GetMonitorInfoW(MonitorFromWindow(hwnd, 2), mi);
    const m = mi.rcMonitor;
    const full = r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
    if (full && OVERLAY_APPS.has(exeOf(hwnd))) return { full: false, monitor: m, cls };
    return { full, monitor: m, cls };
  };
}

/** 全螢幕的螢幕是不是球所在的螢幕（別的螢幕全螢幕時不隱藏，spikes/03 發現 4） */
export function onBallScreen(s: FullscreenState, ballCenter: { x: number; y: number }): boolean {
  if (!s.full || !s.monitor) return false;
  const d = screen.getDisplayNearestPoint(ballCenter);
  const r = screen.dipToScreenRect(null, d.bounds);
  return Math.abs(s.monitor.left - r.x) <= 2 && Math.abs(s.monitor.top - r.y) <= 2;
}
