// 自動測試共用的工具：測試用的 Key、操作畫面的 tools()、檢查視窗畫面、事件的判斷
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, desktopCapturer, screen, type NativeImage, type Rectangle, type Tray } from 'electron';
import { PRODUCT, type AgentStatus, type ChatEvent } from '@projecta/shared';
import type { AgentHost } from '../agent-host.js';
import type { TaskScheduler } from '../scheduler.js';
import type { Notifier } from '../notes.js';
import type { TaskStore } from '../store/tasks.js';
import type { Ball } from '../ball.js';
import { createRequire } from 'node:module';

/**
 * 視窗真的畫在螢幕上嗎：把 sel 的元素塗成洋紅色，用 Electron 的螢幕擷取（GDI 抓不到透明視窗）數視窗範圍裡的洋紅色像素
 * （2026-12-01：球藏起再顯示後視窗在、收得到滑鼠，畫面卻是空的；只看「視窗開著」量不到；09 §20 決定 ⑥）。
 * 不到 min 就在測試資料夾留下當時的證據（paintMiss）：分得出是被別的視窗蓋住、頁面沒畫，還是頁面畫了、螢幕上沒有
 */
export async function paintedPixels(win: BrowserWindow, sel: string, min: number): Promise<number> {
  const q = JSON.stringify(sel);
  await win.webContents.executeJavaScript(
    `document.querySelectorAll(${q}).forEach((e) => e.style.setProperty('background', '#ff00ff', 'important'))`,
  );
  await new Promise((r) => setTimeout(r, 300));
  const b = win.getBounds();
  const d = screen.getDisplayMatching(b);
  const sf = d.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) },
  });
  const src = sources.find((x) => x.display_id === String(d.id)) ?? sources[0];
  if (!src) return -1;
  const img = src.thumbnail;
  const n = magentaIn(img, {
    x: Math.round((b.x - d.bounds.x) * sf),
    y: Math.round((b.y - d.bounds.y) * sf),
    width: Math.round(b.width * sf),
    height: Math.round(b.height * sf),
  });
  if (n < min) {
    // 視窗這時收起的話 capturePage 不會回來（2026-12-23 量到），最多等 3 秒
    const page = await Promise.race([win.webContents.capturePage(), wait(3_000).then(() => null)]);
    paintMiss(win, img, {
      螢幕上: n,
      頁面自己: page ? magentaIn(page) : '（拿不到）',
      擷取的螢幕: src.display_id,
      視窗在: d.id,
    });
  }
  await win.webContents.executeJavaScript(
    `document.querySelectorAll(${q}).forEach((e) => e.style.removeProperty('background'))`,
  );
  return n;
}

/** 圖裡（area 範圍內）有幾個洋紅色像素 */
function magentaIn(img: NativeImage, area?: Rectangle): number {
  const { width, height } = img.getSize();
  const r = area ?? { x: 0, y: 0, width, height };
  const bmp = img.toBitmap(); // BGRA
  let n = 0;
  for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.height); y++)
    for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.width); x++) {
      const i = (y * width + x) * 4;
      if (bmp[i]! > 200 && bmp[i + 1]! < 60 && bmp[i + 2]! > 200) n++;
    }
  return n;
}

let misses = 0;
/** 沒畫出來的那次：整個螢幕的截圖和視窗的狀態存在測試資料夾（只在這台電腦） */
function paintMiss(win: BrowserWindow, shot: NativeImage, info: Record<string, unknown>): void {
  const base = path.join(app.getPath('userData'), `paint-miss-${++misses}`);
  fs.writeFileSync(`${base}.png`, shot.toPNG());
  const state = {
    時間: new Date().toISOString(),
    ...info,
    顯示: win.isVisible(),
    最上層: win.isAlwaysOnTop(),
    不透明度: win.getOpacity(),
    位置: win.getBounds(),
    焦點視窗: BrowserWindow.getFocusedWindow()?.getTitle() ?? '（不是這個 App 的視窗）',
    蓋在上面的視窗: windowsOver(win),
  };
  fs.writeFileSync(`${base}.json`, JSON.stringify(state, null, 2));
}

/** 排在這個視窗前面、看得見、範圍有重疊的視窗（類別名稱和範圍；只有 Windows） */
function windowsOver(win: BrowserWindow): string[] {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t h, uint32 cmd)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t h)');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t h, void *s, int n)');
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t h, void *r)');
  const rectOf = (h: number) => {
    const r = Buffer.alloc(16);
    GetWindowRect(h, r);
    return [0, 4, 8, 12].map((i) => r.readInt32LE(i)) as [number, number, number, number];
  };
  const own = Number(win.getNativeWindowHandle().readBigUInt64LE(0));
  const [l, t, r, b] = rectOf(own);
  const out: string[] = [];
  let h = own;
  for (let i = 0; i < 2_000 && (h = GetWindow(h, 3) as number); i++) {
    const [l2, t2, r2, b2] = rectOf(h);
    if (!IsWindowVisible(h) || l2 >= r || r2 <= l || t2 >= b || b2 <= t) continue;
    const name = Buffer.alloc(512);
    const len = GetClassNameW(h, name, 256) as number;
    out.push(`${name.toString('utf16le', 0, len * 2)} ${l2},${t2} ${r2 - l2}×${b2 - t2}`);
  }
  return out;
}

/** 現在最前面的視窗（類別名稱）；是這個 App 的回 null（只有 Windows） */
export function otherAppInFront(): string | null {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const h = user32.func('intptr_t __stdcall GetForegroundWindow()')() as number;
  const pid = Buffer.alloc(4);
  user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, void *pid)')(h, pid);
  if (pid.readUInt32LE(0) === process.pid) return null;
  const name = Buffer.alloc(512);
  const len = user32.func('int __stdcall GetClassNameW(intptr_t h, void *s, int n)')(h, name, 256) as number;
  return name.toString('utf16le', 0, len * 2);
}

/** 拿掉視窗的「最上層」，跟 App 以外的動作拿掉一樣，不經過 Electron（只有 Windows；技術驗證 114） */
export function dropTopmost(win: BrowserWindow): void {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const SetWindowPos = koffi
    .load('user32.dll')
    .func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32 flags)');
  // HWND_NOTOPMOST；不移動、不改大小、不啟用
  SetWindowPos(Number(win.getNativeWindowHandle().readBigUInt64LE(0)), -2, 0, 0, 0, 0, 0x13);
}

/** 視窗 a 在視窗 b 前面嗎（Windows 的前後順序：從 b 往前找，找得到 a 就是在前面；只有 Windows） */
export function windowAbove(a: BrowserWindow, b: BrowserWindow): boolean {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const GetWindow = koffi.load('user32.dll').func('intptr_t __stdcall GetWindow(intptr_t h, uint32 cmd)');
  const ha = Number(a.getNativeWindowHandle().readBigUInt64LE(0));
  let h = Number(b.getNativeWindowHandle().readBigUInt64LE(0));
  for (let i = 0; i < 2_000 && h; i++) {
    h = GetWindow(h, 3) as number; // GW_HWNDPREV：前面一個
    if (h === ha) return true;
  }
  return false;
}

/** 視窗裡 Chromium 接滑鼠的子視窗（Chrome_RenderWidgetHostHWND）顯示著嗎（只有 Windows；技術驗證 22） */
export function inputChildVisible(win: BrowserWindow): boolean | 'no-child' {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const FindWindowExW = user32.func(
    'intptr_t __stdcall FindWindowExW(intptr_t p, intptr_t after, str16 cls, str16 title)',
  );
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t h)');
  const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0));
  const child = FindWindowExW(hwnd, 0, 'Chrome_RenderWidgetHostHWND', null) as number;
  if (!child) return 'no-child';
  return IsWindowVisible(child) as boolean;
}

export interface Ctx {
  host: AgentHost;
  win: BrowserWindow;
  logsDir: string;
  userData: string;
  debug: (fn: string) => Promise<unknown>;
  /** 自動測試時的系統通知：記下來，不真的跳出（click 等於點通知） */
  notes: { title: string; body: string; click: () => void }[];
  scheduler: TaskScheduler;
  notifier: Notifier;
  /** 任務的保存（任務第二版的檢查用） */
  tasks: TaskStore;
  tray: Tray;
  ball: Ball;
  /** 全螢幕偵測載入成功（Windows） */
  fsDetectOk: boolean;
  fsLast: () => unknown;
  fsPause: (on: boolean) => void;
  /** 系統匣圖示讀得到（不是空的圖） */
  trayIconOk: boolean;
  /** 內建造型包的系統匣圖示都讀得到（09 §22；打包時要帶上 skins 資料夾） */
  traySkinsOk: boolean;
}

/** 測試用的 Key：故意不像 sk- 開頭，確認是「依值」遮掉 */
export const KEY = 'corp-SELFTEST-KEY-77';

export const SECRET_TEXT = 'SELFTEST-對話內容-不應該出現在日誌';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 每 0.1 秒看一次，到 ok 成立或超過 ms 為止；回傳最後有沒有成立 */
export async function until(ok: () => boolean | Promise<boolean>, ms = 8_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ok()) return true;
    await wait(100);
  }
  return ok();
}

export const API = `window[${JSON.stringify(PRODUCT.apiName)}]`;

export type Check = (name: string, ok: boolean, detail?: unknown) => void;

/** 重開前寫壞 mcp.json 的內容（寫到一半的 JSON） */
export const BROKEN_CONFIG = '{"servers": [{"id": "x", "na';

export function tools({ host, win }: Ctx) {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const call = <T>(expr: string) => js<T>(`${API}.${expr}`);
  /** 呼叫失敗時回傳錯誤訊息；成功回傳空字串 */
  const callErr = (expr: string) =>
    call(expr).then(
      () => '',
      (e: Error) => e.message,
    );
  const untilStatus = async (s: AgentStatus, ms: number) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (host.status === s) return Date.now() - t0;
      await wait(50);
    }
    return null;
  };
  const eventsOf = (runId: string) => js<ChatEvent[]>(`window.__ev.filter(e => e.runId === ${JSON.stringify(runId)})`);
  const untilFinish = async (runId: string, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const ev = await eventsOf(runId);
      if (ev.some((e) => e.type === 'finish')) return ev;
      await wait(50);
    }
    return eventsOf(runId);
  };
  const send = (text: string, threadId?: string) =>
    call<{ runId: string; threadId: string }>(
      `chat.send(${JSON.stringify({ text, ...(threadId ? { threadId } : {}) })})`,
    );
  const ready = async () => {
    await new Promise<void>((r) =>
      win.webContents.isLoading() ? win.webContents.once('did-finish-load', () => r()) : r(),
    );
    await untilStatus('running', 20_000);
    await js(
      `window.__ev = []; window.__cur = []; window.__mcp = []; ${API}.chat.onEvent(e => window.__ev.push(e)); ${API}.threads.onCurrentChanged(id => window.__cur.push(id)); ${API}.mcp.onStatusChanged(s => window.__mcp.push(s)); window.__tc = 0; window.__nav = []; ${API}.tasks.onChanged(() => window.__tc++); ${API}.app.onNavigate(n => window.__nav.push(n)); true`,
    );
  };
  return { js, call, callErr, untilStatus, eventsOf, untilFinish, send, ready };
}

export type Tools = ReturnType<typeof tools>;

export const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);

export const seqOk = (ev: ChatEvent[]) => ev.every((e, i) => e.seq === i + 1);

export const fin = (ev: ChatEvent[]) => {
  const f = ev.at(-1);
  return f?.type === 'finish' ? f.reason : null;
};

/** 重開後要接回的、還在等確認的回答（第一次跑留下，重開後檢查，09 §21） */
export const PENDING_FILE = 'selftest-pending.json';
