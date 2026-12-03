// 讀最前面的視窗：程式名稱、標題、程序（電腦使用習慣，09 §16；技術驗證 16 的做法）
// 用 koffi 呼叫 Windows API，載入方式同 fullscreen.ts（用 Node 自己載入，不經過打包工具）。只有 Windows；其他平台回傳 null
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Foreground } from './activity.js';

export function createForegroundReader(): (() => Foreground | null) | null {
  if (process.platform !== 'win32') return null;
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
    const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void* h, _Out_ uint8_t* buf, int n)');
    const GetWindowThreadProcessId = user32.func(
      'uint32 __stdcall GetWindowThreadProcessId(void* h, _Out_ uint32* pid)',
    );
    const OpenProcess = kernel32.func('void* __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)');
    const QueryFullProcessImageNameW = kernel32.func(
      'bool __stdcall QueryFullProcessImageNameW(void* h, uint32 flags, _Out_ uint8_t* buf, _Inout_ uint32* size)',
    );
    const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* h)');
    // 程式名稱：同一個程序一直問很浪費，記下來（程序結束後編號可能被重用，最多記 200 個）
    const names = new Map<number, string>();
    const appOf = (pid: number): string => {
      const hit = names.get(pid);
      if (hit !== undefined) return hit;
      let name = '';
      const hp = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
      if (hp) {
        try {
          const b = Buffer.alloc(1024);
          const size = [512];
          if (QueryFullProcessImageNameW(hp, 0, b, size))
            name = path.win32.basename(b.toString('utf16le', 0, (size[0] as number) * 2)).replace(/\.exe$/i, '');
        } finally {
          CloseHandle(hp);
        }
      }
      if (names.size > 200) names.clear();
      names.set(pid, name);
      return name;
    };
    return () => {
      const h = GetForegroundWindow();
      if (!h) return null;
      const pid = [0];
      GetWindowThreadProcessId(h, pid);
      const b = Buffer.alloc(1024);
      const n = GetWindowTextW(h, b, 512) as number;
      return { app: appOf(pid[0] as number), title: b.toString('utf16le', 0, n * 2), pid: pid[0] as number };
    };
  } catch {
    return null;
  }
}
