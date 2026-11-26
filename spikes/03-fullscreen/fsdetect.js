// 偵測「最前面的視窗是不是全螢幕」（Windows 原生 API，透過 koffi 呼叫，不用自己編譯）
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const shell32 = koffi.load('shell32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const MONITORINFO = koffi.struct('MONITORINFO', { cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });
const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void* hWnd, _Out_ RECT* r)');
const IsIconic = user32.func('bool __stdcall IsIconic(void* hWnd)');
const MonitorFromWindow = user32.func('void* __stdcall MonitorFromWindow(void* hWnd, uint32 flags)');
const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(void* hMon, _Inout_ MONITORINFO* mi)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(void* hWnd, _Out_ uint8_t* buf, int n)');
const FindWindowW = user32.func('void* __stdcall FindWindowW(str16 cls, str16 name)');
const SHQueryUserNotificationState = shell32.func('long __stdcall SHQueryUserNotificationState(_Out_ int* state)');
const DwmGetWindowAttribute = dwmapi.func('long __stdcall DwmGetWindowAttribute(void* hwnd, uint32 attr, _Out_ RECT* r, uint32 size)');

// 桌面、工作列、Alt+Tab / Win+Tab 的切換畫面本身就蓋滿螢幕，不能當成「有 App 全螢幕」
// （XamlExplorerHostIslandWindow：2026-11-26 用真的 App 測時，按 Alt+Tab 被誤判、球閃了一下）
const SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'XamlExplorerHostIslandWindow']);
// Windows 內建的「使用者狀態」（通知會不會被擋），當參考
const QUNS = { 1: '沒有人在用', 2: '忙碌（有 App 全螢幕）', 3: 'D3D 全螢幕（遊戲）', 4: '簡報模式', 5: '一般', 6: '安靜時間', 7: 'Windows 市集 App' };

const className = (h) => { const b = Buffer.alloc(512); const n = GetClassNameW(h, b, 256); return b.toString('utf16le', 0, n * 2); };

function check(hwnd) {
  if (!hwnd) return { full: false, reason: '沒有前景視窗' };
  const cls = className(hwnd);
  if (SHELL_CLASSES.has(cls)) return { full: false, cls, reason: '桌面或工作列' };
  if (IsIconic(hwnd)) return { full: false, cls, reason: '最小化' };
  const r = {};
  // DWM 的外框（不含陰影）比 GetWindowRect 準；失敗再退回 GetWindowRect
  if (DwmGetWindowAttribute(hwnd, 9, r, koffi.sizeof(RECT)) !== 0) GetWindowRect(hwnd, r);
  const mi = { cbSize: koffi.sizeof(MONITORINFO) };
  GetMonitorInfoW(MonitorFromWindow(hwnd, 2), mi);
  const m = mi.rcMonitor;
  const full = r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
  return { full, cls, rect: r, monitor: m };
}

function detect() {
  const st = [0];
  SHQueryUserNotificationState(st);
  return { ...check(GetForegroundWindow()), quns: QUNS[st[0]] || st[0] };
}

module.exports = { detect, check, desktopHwnd: () => FindWindowW('Progman', null) };
