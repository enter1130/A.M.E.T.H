// 自動測試（--selftest）：跑一遍完成條件（docs/09 §5 第 1 階段、§6 第 2a 階段），開發模式和打包後都要通過
// 從畫面這端透過 window.<介面名稱> 操作，驗證「畫面 → preload → Main → Agent → Mastra → LLM → 事件回到畫面」整條路
// LLM 用本機的假伺服器（不連外部）。分兩次啟動：第一次（--selftest）清空測試資料夾後跑全部；
// 最後自己再開一次 App（--selftest-restart），檢查重開後對話、Key、設定都還在
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, desktopCapturer, screen, type Tray } from 'electron';
import {
  PRODUCT,
  RENDERER_FUNCTIONS,
  type AgentStatus,
  type ChatEvent,
  type Profile,
  type ProfileSummary,
  type ThreadSummary,
} from '@projecta/shared';
import { FAKE_REPLY, FAKE_TITLE, startFakeLlm } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';
import { attachmentsDir } from './attachments.js';
import type { TaskScheduler } from './scheduler.js';
import type { TaskStore } from './store/tasks.js';
import type { Ball } from './ball.js';
import { createRequire } from 'node:module';

/**
 * 視窗真的畫在螢幕上嗎：把 sel 的元素塗成洋紅色，用 Electron 的螢幕擷取（GDI 抓不到透明視窗）數視窗範圍裡的洋紅色像素
 * （2026-12-01：球藏起再顯示後視窗在、收得到滑鼠，畫面卻是空的；只看「視窗開著」量不到；09 §20 決定 ⑥）
 */
async function paintedPixels(win: BrowserWindow, sel: string): Promise<number> {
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
  await win.webContents.executeJavaScript(
    `document.querySelectorAll(${q}).forEach((e) => e.style.removeProperty('background'))`,
  );
  if (!src) return -1;
  const img = src.thumbnail;
  const { width, height } = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  let n = 0;
  const x0 = Math.max(0, Math.round((b.x - d.bounds.x) * sf));
  const y0 = Math.max(0, Math.round((b.y - d.bounds.y) * sf));
  const x1 = Math.min(width, Math.round((b.x - d.bounds.x + b.width) * sf));
  const y1 = Math.min(height, Math.round((b.y - d.bounds.y + b.height) * sf));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (bmp[i]! > 200 && bmp[i + 1]! < 60 && bmp[i + 2]! > 200) n++;
    }
  return n;
}

/** 視窗 a 在視窗 b 前面嗎（Windows 的前後順序：從 b 往前找，找得到 a 就是在前面；只有 Windows） */
function windowAbove(a: BrowserWindow, b: BrowserWindow): boolean {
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
function inputChildVisible(win: BrowserWindow): boolean | 'no-child' {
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

interface Ctx {
  host: AgentHost;
  win: BrowserWindow;
  logsDir: string;
  userData: string;
  debug: (fn: string) => Promise<unknown>;
  /** 自動測試時的系統通知：記下來，不真的跳出（click 等於點通知） */
  notes: { title: string; body: string; click: () => void }[];
  scheduler: TaskScheduler;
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
interface Result {
  name: string;
  ok: boolean;
  detail?: unknown;
}

/** 測試用的 Key：故意不像 sk- 開頭，確認是「依值」遮掉 */
const KEY = 'corp-SELFTEST-KEY-77';
const SECRET_TEXT = 'SELFTEST-對話內容-不應該出現在日誌';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = `window[${JSON.stringify(PRODUCT.apiName)}]`;

export async function runSelftest(ctx: Ctx): Promise<boolean> {
  const restart = process.argv.includes('--selftest-restart');
  const R: Result[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => {
    R.push({ name, ok, detail });
    console.log(ok ? '✔' : '✘', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
  };
  const llm = await startFakeLlm({ key: KEY, models: ['fake-model', 'other-model'] });
  try {
    const t = tools(ctx);
    await t.ready();
    if (restart) await phaseRestart(ctx, t, check, llm.url);
    else await phaseMain(ctx, t, check, llm);
  } catch (err) {
    check('測試中斷', false, String((err as Error)?.stack ?? err));
  } finally {
    await llm.close();
  }

  const file = path.join(ctx.userData, restart ? 'selftest-restart.json' : 'selftest.json');
  fs.writeFileSync(
    file,
    JSON.stringify(
      { when: new Date().toISOString(), packaged: app.isPackaged, electron: process.versions.electron, results: R },
      null,
      2,
    ),
  );
  console.log('結果寫到', file);
  let ok = R.every((r) => r.ok);

  // 第一次跑完：停掉 Agent（關掉資料庫）後，自己再開一次 App 檢查「重開後還在」
  if (!restart) {
    ctx.host.stop();
    await wait(1_000);
    const args = [...process.argv.slice(1).filter((a) => a !== '--selftest'), '--selftest-restart'];
    console.log('── 重新開啟 App，檢查重開後還在 ──');
    const code = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, args, { stdio: 'inherit' });
      child.on('exit', (c) => resolve(c ?? 1));
    });
    ok = ok && code === 0;
  }
  return ok;
}

type Check = (name: string, ok: boolean, detail?: unknown) => void;

function tools({ host, win }: Ctx) {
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
type Tools = ReturnType<typeof tools>;

const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);
const seqOk = (ev: ChatEvent[]) => ev.every((e, i) => e.seq === i + 1);
const fin = (ev: ChatEvent[]) => {
  const f = ev.at(-1);
  return f?.type === 'finish' ? f.reason : null;
};

async function phaseMain(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const { host, logsDir, debug } = ctx;

  // ── 第 1 階段：畫面隔離 ──
  const iso = await t.js<{ require: string; process: string; keys: string[] }>(
    `({ require: typeof require, process: typeof process, keys: Object.entries(${API}).flatMap(([g, o]) => Object.keys(o).map(k => g + '.' + k)).sort() })`,
  );
  const expectKeys = [
    ...RENDERER_FUNCTIONS,
    'chat.onEvent',
    'threads.onCurrentChanged',
    'app.onAgentStatus',
    'app.pathForFile',
    'mcp.onStatusChanged',
    'profiles.onChanged',
    'app.onAppearanceChanged',
    'app.onBallSkinsChanged',
    'tasks.onChanged',
    'app.onNavigate',
    'ball.onView',
    'panel.onOpen',
    'panel.onFiles',
    'chat.onSent',
  ].sort();
  check(
    '1-8. 畫面碰不到 Node 和 Electron；介面只有開放的功能',
    iso.require === 'undefined' &&
      iso.process === 'undefined' &&
      JSON.stringify(iso.keys) === JSON.stringify(expectKeys),
    { 多的: iso.keys.filter((k) => !expectKeys.includes(k)), 少的: expectKeys.filter((k) => !iso.keys.includes(k)) },
  );

  // ── 2b：第一次開 App 是設定精靈（10 §6.5） ──
  const wizard = await t.js<boolean>(
    `new Promise(r => { let n = 0; const f = () => document.querySelector('.ob.on h2') ? r(true) : ++n > 100 ? r(false) : setTimeout(f, 100); f(); })`,
  );
  check('2b. 第一次開 App 出現設定精靈', wizard);

  // ── 還沒設定 LLM：送不出去、不建立對話（10 §6.5） ──
  const noLlm = await t.callErr(`chat.send({ text: '你好' })`);
  const listEmpty = await t.call<ThreadSummary[]>('threads.list()');
  check('2a. 還沒設定 LLM：送出被擋下，沒有建立對話', /還沒設定 LLM/.test(noLlm) && listEmpty.length === 0, {
    訊息: noLlm,
  });

  // ── 設定 LLM（設定精靈和設定頁會用的同一組功能） ──
  const catalog = await t.call<{ id: string }[]>('providers.catalog()');
  const pid = await t.call<string>(
    `providers.save(${JSON.stringify({ kind: 'openai-compatible', name: '假伺服器', url: llm.url })})`,
  );
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, ${JSON.stringify(KEY)})`);
  const plist = await t.call<unknown[]>('providers.list()');
  const test = await t.call<{ ok: boolean; models?: string[] }>(`providers.test(${JSON.stringify(pid)})`);
  await t.call(
    `providers.setModel(${JSON.stringify({ providerId: pid, model: 'fake-model', vision: false, reasoning: false })})`,
  );
  const prof = await t.call<{ id: string }>('profiles.getCurrent()');
  await t.call(`profiles.update(${JSON.stringify({ id: prof.id, nickname: '小明' })})`);
  check(
    '2a. 設定 LLM：清單、測試連線（列出伺服器上的模型）、選模型；畫面讀不回 Key',
    catalog[0]?.id === 'openai' &&
      test.ok &&
      JSON.stringify(test.models) === '["fake-model","other-model"]' &&
      !JSON.stringify(plist).includes(KEY) &&
      JSON.stringify(plist).includes('"hasKey":true'),
    { 測試連線: test, 提供者: plist },
  );
  const read = (f: string) =>
    fs.existsSync(path.join(ctx.userData, f)) ? fs.readFileSync(path.join(ctx.userData, f), 'utf8') : '';
  check(
    '2a-6. Key 加密存檔：secrets.bin 和設定檔裡都沒有明文',
    !read('secrets.bin').includes(KEY) &&
      !['providers.json', 'profiles.json', 'settings.json'].map(read).join('').includes(KEY),
  );

  // ── 送出訊息（新對話） ──
  const s1 = await t.send(SECRET_TEXT);
  const ev1 = await t.untilFinish(s1.runId);
  const l1 = ev1.map(label);
  const text1 = ev1.map((e) => (e.type === 'text' ? e.text : '')).join('');
  check(
    '2a-2. 送出訊息：事件依序、流水號連續、回答完整',
    seqOk(ev1) &&
      l1[0] === 'start' &&
      l1[1] === 'state:thinking' &&
      l1.at(-2) === 'state:done' &&
      fin(ev1) === 'complete' &&
      text1 === FAKE_REPLY,
    { 開頭: l1.slice(0, 2), 結尾: l1.slice(-2), 文字: text1 },
  );
  const cur = await t.call<string | null>('threads.getCurrent()');
  const curEvents = await t.js<(string | null)[]>('window.__cur');
  const list1 = await t.call<ThreadSummary[]>('threads.list()');
  const msgs1 = await t.call<{ role: string; text: string }[]>(`threads.get(${JSON.stringify(s1.threadId)})`);
  check(
    '2a-5. 新對話：成為目前的對話並通知畫面；結束時標題已產生；紀錄有提問和回答',
    cur === s1.threadId &&
      curEvents.includes(s1.threadId) &&
      list1[0]?.id === s1.threadId &&
      list1[0]?.title === FAKE_TITLE &&
      list1[0]?.preview === FAKE_REPLY &&
      msgs1.length === 2,
    { 清單: list1[0], 訊息數: msgs1.length },
  );
  const chatReq = llm.requests.filter((r) => r.body.stream).at(-1);
  const sys = JSON.stringify(((chatReq?.body.messages ?? []) as { role: string }[]).filter((m) => m.role === 'system'));
  // 現在時間不在最前面的指示裡，在這次提問前面另一則（伺服器的前綴快取，spikes/23）
  const ctxMsg = JSON.stringify(((chatReq?.body.messages ?? []) as { role: string }[]).at(-2));
  check(
    '2a. Main 附上 Key、稱呼給 LLM；現在時間在提問前面（不在最前面的指示裡）',
    chatReq?.auth === `Bearer ${KEY}` &&
      !sys.includes('現在時間') &&
      ctxMsg.includes('現在時間') &&
      sys.includes('小明'),
  );

  // 2a-8. 助理的名字（UI-10，每個個人檔案一個）：設了就在指示裡說一句；稱呼寫清楚是使用者的（2026-12-02 gemma 拿使用者的稱呼叫自己）。
  // 在另一個對話測，測完刪掉、名字清回空白，不影響後面的檢查
  {
    const cur = await t.call<string | null>('threads.getCurrent()');
    // 助理的名字是每個個人檔案一個（UI-10，2026-12-03 從一般設定搬過來）
    const pid0 = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    await t.call(`profiles.update(${JSON.stringify({ id: pid0, assistantName: '小球' })})`);
    const r = await t.send('你叫什麼名字');
    await t.untilFinish(r.runId);
    const req = llm.requests.filter((x) => x.body.stream).at(-1);
    const sys6 = JSON.stringify(((req?.body.messages ?? []) as { role: string }[]).filter((m) => m.role === 'system'));
    const saved = (await t.call<{ assistantName?: string }>('profiles.getCurrent()')).assistantName;
    await t.call(`profiles.update(${JSON.stringify({ id: pid0, assistantName: '' })})`);
    await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(cur)})`);
    check(
      '2a-8. 助理的名字：設定會存；指示裡有「你的名字是…」，稱呼寫清楚是使用者的',
      saved === '小球' &&
        sys6.includes('你的名字是「小球」') &&
        sys6.includes('請稱呼使用者「小明」（這是使用者，不是你）'),
      { 存的: saved },
    );
  }

  // 2a-9. 角色設定（UI-10）：個人檔案改了，下一則的指示最前面就是改的那段（取代預設那句）；還原預設後換回來
  {
    const cur = await t.call<string | null>('threads.getCurrent()');
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const firstSys = () => {
      const req = llm.requests.filter((x) => x.body.stream).at(-1);
      const sys = ((req?.body.messages ?? []) as { role: string; content: unknown }[]).find((m) => m.role === 'system');
      return String(sys?.content ?? '');
    };
    await t.call(`profiles.update(${JSON.stringify({ id: pid, persona: '你是自動測試用的角色。' })})`);
    const saved = (await t.call<{ persona?: string }>('profiles.getCurrent()')).persona;
    const r = await t.send('你好');
    await t.untilFinish(r.runId);
    const withPersona = firstSys();
    await t.call(`profiles.update(${JSON.stringify({ id: pid, persona: '' })})`);
    const after = (await t.call<{ persona?: string }>('profiles.getCurrent()')).persona;
    const r2 = await t.send('你好', r.threadId);
    await t.untilFinish(r2.runId);
    const back = firstSys();
    await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(cur)})`);
    check(
      '2a-9. 角色設定：存起來、下一則的指示最前面是改的那段（沒有預設那句）；清空後還原預設',
      saved === '你是自動測試用的角色。' &&
        withPersona.startsWith('你是自動測試用的角色。') &&
        !withPersona.includes('你是使用者的個人助理') &&
        after === undefined &&
        back.startsWith('你是使用者的個人助理'),
      { 存的: saved, 指示開頭: withPersona.slice(0, 30), 還原後: after, 還原後的指示開頭: back.slice(0, 30) },
    );
  }

  // ── 排隊、取消排隊、停止（04 §8、05） ──
  const a = await t.send('請慢慢回答', s1.threadId);
  await wait(300);
  const b = await t.send('排隊的訊息', s1.threadId);
  const c = await t.send('也是排隊的訊息', s1.threadId);
  await wait(100);
  await t.call(`chat.stop(${JSON.stringify(c.runId)})`); // 取消排隊中的
  const evC = await t.untilFinish(c.runId);
  await t.call(`chat.stop(${JSON.stringify(a.runId)})`); // 停止回答中的
  const evA = await t.untilFinish(a.runId);
  const evB = await t.untilFinish(b.runId);
  check(
    '2a-3. 排隊：第二則先「排隊中」；取消排隊的那則；停止目前的後，下一則接著回答',
    evC.map(label).join() === 'start,state:queued,state:stopped,finish' &&
      fin(evA) === 'stopped' &&
      evB.map(label)[1] === 'state:queued' &&
      fin(evB) === 'complete',
    { 取消的: evC.map(label), 停止的結尾: evA.slice(-2).map(label), 排隊的: [evB.map(label)[1], fin(evB)] },
  );
  const msgs2 = await t.call<{ role: string; text: string; stopped?: boolean }[]>(
    `threads.get(${JSON.stringify(s1.threadId)})`,
  );
  const stoppedMsg = msgs2.find((m) => m.stopped);
  check('2a-2. 停止：部分回答保留並標記已停止', !!stoppedMsg && stoppedMsg.text.length > 0 && msgs2.length === 6, {
    訊息數: msgs2.length,
    停止的開頭: stoppedMsg?.text.slice(0, 12),
  });

  // ── 步數上限（05）：測試工具一直被呼叫，到上限停下 ──
  const s3 = await t.send('TOOLLOOP');
  const ev3 = await t.untilFinish(s3.runId, 30_000);
  check(
    '2a-4. 步數上限：結束原因「步數上限」，狀態完成',
    fin(ev3) === 'stepLimit' && label(ev3.at(-2)!) === 'state:done',
    {
      工具呼叫: ev3.filter((e) => e.type === 'toolCall').length,
      結尾: ev3.slice(-2).map(label),
    },
  );

  // ── 錯誤（04 §6）：Key 錯誤 → 分類、不能重試；事件裡沒有 Key ──
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, 'wrong-key-XYZ')`);
  const s4 = await t.send('這則會出錯');
  const ev4 = await t.untilFinish(s4.runId);
  const err4 = ev4.find((e) => e.type === 'error');
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, ${JSON.stringify(KEY)})`);
  check(
    '2a-4. 錯誤：Key 錯誤 → 「API Key 無效」、不能重試；事件裡沒有 Key',
    err4?.type === 'error' &&
      err4.category === 'apiKey' &&
      !err4.retryable &&
      fin(ev4) === 'error' &&
      !JSON.stringify(ev4).includes('wrong-key-XYZ'),
    { 錯誤: err4 },
  );

  // 假伺服器的 401 會把收到的 Key 放進錯誤訊息（像真的提供者）：資料庫檔案（含 WAL）裡也不能有（03 §4）
  await wait(500);
  const dataDir = path.join(ctx.userData, 'data');
  const leaked = fs
    .readdirSync(dataDir)
    .filter((f) => fs.readFileSync(path.join(dataDir, f)).includes('wrong-key-XYZ'));
  check('2a-6. 提供者回應裡帶著 Key：資料庫檔案裡找不到 Key', leaked.length === 0, { 有Key的檔案: leaked });

  // ── 對話清單：重新命名、刪除；刪掉目前的對話 → 變成新對話（03 §7） ──
  await t.call(`threads.rename(${JSON.stringify(s4.threadId)}, '改過的名字')`);
  const renamed = (await t.call<ThreadSummary[]>('threads.list()')).find((x) => x.id === s4.threadId)?.title;
  const emptyName = await t.callErr(`threads.rename(${JSON.stringify(s4.threadId)}, '  ')`);
  await t.call(`threads.setCurrent(${JSON.stringify(s4.threadId)})`);
  await t.call(`threads.delete(${JSON.stringify(s4.threadId)})`);
  const curAfter = await t.call<string | null>('threads.getCurrent()');
  const ids = (await t.call<ThreadSummary[]>('threads.list()')).map((x) => x.id);
  await t.call(`threads.delete(${JSON.stringify(s3.threadId)})`);
  await t.call(`threads.setCurrent(${JSON.stringify(s1.threadId)})`);
  check(
    '2a-5. 重新命名、刪除；刪掉目前的對話後變成新對話',
    renamed === '改過的名字' && /空白/.test(emptyName) && curAfter === null && !ids.includes(s4.threadId),
    { 名字: renamed, 刪除後目前的對話: curAfter },
  );

  // ── 第 1 階段：Agent 當掉、卡住、沒回覆、當掉太多次 ──
  const statuses: AgentStatus[] = [];
  const onStatus = (s: AgentStatus) => statuses.push(s);
  host.on('status', onStatus);
  const s5 = await t.send('請慢慢回答，這則進行中 Agent 會當掉', s1.threadId);
  await wait(500);
  const pid0 = host.pid;
  const t5 = Date.now();
  debug('debug.crash').catch(() => {});
  await t.untilStatus('restarting', 3_000);
  const back = await t.untilStatus('running', 10_000);
  const ev5 = await t.untilFinish(s5.runId);
  const err5 = ev5.find((e) => e.type === 'error');
  host.off('status', onStatus);
  check(
    '2a-7. Agent 當掉：重新啟動中 → 運作中；進行中的回答收到「發生內部錯誤」可以重試',
    statuses.includes('restarting') &&
      back !== null &&
      host.pid !== pid0 &&
      err5?.type === 'error' &&
      err5.category === 'internal' &&
      err5.retryable &&
      fin(ev5) === 'error' &&
      seqOk(ev5),
    { 恢復毫秒: Date.now() - t5 },
  );
  const s6 = await t.send('當掉後再問一次', s1.threadId);
  check('2a-7. 恢復後可以繼續對話', fin(await t.untilFinish(s6.runId)) === 'complete');

  const t6 = Date.now();
  let msg6 = '';
  await debug('debug.ignore').catch((e: Error) => (msg6 = e.message));
  const ms6 = Date.now() - t6;
  check('1-6. Agent 沒回覆：約 10 秒後「Agent 沒有回應」', msg6 === 'Agent 沒有回應' && ms6 >= 9_900 && ms6 < 11_500, {
    毫秒: ms6,
  });

  const pid4 = host.pid;
  const t4 = Date.now();
  debug('debug.hang').catch(() => {});
  let t4done: number | null = null;
  while (Date.now() - t4 < 60_000) {
    if (host.pid !== pid4 && host.status === 'running') {
      t4done = Date.now() - t4;
      break;
    }
    await wait(200);
  }
  check('1-4. Agent 卡住：30～40 秒內發現並重啟', t4done !== null && t4done <= 45_000, { 毫秒: t4done });

  host.restart();
  await t.untilStatus('running', 10_000);
  for (let i = 0; i < 3; i++) {
    const p = host.pid;
    debug('debug.crash').catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000 && (host.pid === p || (host.status !== 'running' && host.status !== 'failed')))
      await wait(50);
  }
  const failed = host.status === 'failed';
  const sendErr = await t.callErr(`chat.send({ text: 'x' })`);
  await t.call('app.restartAgent()');
  const rec = await t.untilStatus('running', 10_000);
  check('1-5. 1 分鐘內當掉 3 次：無法啟動；按重新啟動恢復', failed && rec !== null && /無法使用/.test(sendErr), {
    送出: sendErr,
  });

  await phase3a(ctx, t, check);
  await phaseAttach(ctx, t, check, llm);
  await phaseMemory(ctx, t, check, llm);
  await phaseMcp(ctx, t, check, llm);
  await phaseMcpOAuth(ctx, t, check, llm);
  await phaseMcpStepUp(t, check);
  await phaseProfiles(ctx, t, check);
  await phaseTasks(ctx, t, check);
  await phaseBall(ctx, t, check);
  await phaseConfirm(ctx, t, check);

  // ── 日誌：有寫；沒有 Key、沒有對話內容（08 §3） ──
  await wait(1_000);
  const all = ['main.log', 'agent.log'].map((f) => fs.readFileSync(path.join(logsDir, f), 'utf8')).join('');
  check(
    '2a-6. 日誌：沒有 Key、沒有對話內容、沒有回答內容',
    /Agent 啟動/.test(all) &&
      /判定卡住/.test(all) &&
      !all.includes(KEY) &&
      !all.includes('SELFTEST-對話內容') &&
      !all.includes(FAKE_REPLY) &&
      !all.includes('wrong-key-XYZ'),
  );
}

/** 第二次啟動：上一次的資料、Key、設定都還在，而且能繼續聊 */
async function phaseRestart(ctx: Ctx, t: Tools, check: Check, newUrl: string) {
  const plist =
    await t.call<{ id: string; hasKey: boolean; keyNeedsReentry: boolean; kind: string; name: string }[]>(
      'providers.list()',
    );
  const p = plist[0];
  check('2a-6. 重開後 Key 解得開（safeStorage 暖機）', !!p && p.hasKey && !p.keyNeedsReentry, plist);
  // 第一次跑留下的、還在等確認的回答（21-3 檢查），對話清單的檢查不算它
  const pending = JSON.parse(fs.readFileSync(path.join(ctx.userData, PENDING_FILE), 'utf8')) as {
    threadId: string;
    runId: string;
    path: string;
  };
  const list = (await t.call<ThreadSummary[]>('threads.list()')).filter((x) => x.id !== pending.threadId);
  const cur = await t.call<string | null>('threads.getCurrent()');
  const prof = await t.call<{ nickname: string; model: unknown }>('profiles.getCurrent()');
  const settings = await t.call<{ onboarded: boolean; maxSteps: number; appearance: string }>('app.getSettings()');
  const profs = await t.call<unknown[]>('profiles.list()');
  check(
    '2a-5. 重開後對話、標題、目前的對話、稱呼、選的模型、外觀、步數上限都還在',
    list.length === 1 &&
      list[0]?.title === FAKE_TITLE &&
      cur === list[0]?.id &&
      prof.nickname === '小明' &&
      !!prof.model &&
      settings.maxSteps === 25 &&
      settings.appearance === 'dark' &&
      profs.length === 1,
    { 對話數: list.length, 標題: list[0]?.title, 目前: cur === list[0]?.id },
  );
  // 21-3. App 重開後：等確認的回答還在（Main 補上提問和確認卡），允許後接著完成（09 §21 決定 ④）
  {
    const t0 = Date.now();
    let ask: ChatEvent | undefined;
    let sent: { text?: string } | undefined;
    while (Date.now() - t0 < 20_000 && !ask) {
      const live = await t.call<{ sent?: { text?: string; runId: string }; events: ChatEvent[] }[]>('chat.live()');
      const mine = live.find((r) => r.events.some((e) => e.runId === pending.runId));
      ask = mine?.events.filter((e) => e.type === 'approvalRequired').at(-1);
      sent = mine?.sent;
      if (!ask) await wait(200);
    }
    if (ask?.type === 'approvalRequired')
      await t.call(`chat.respondApproval(${JSON.stringify(ask.toolCallId)}, 'allow')`);
    let done = false;
    for (let i = 0; i < 200 && !done; i++) {
      await wait(100);
      done =
        fs.existsSync(pending.path) &&
        !(await t.call<{ events: ChatEvent[] }[]>('chat.live()')).some((r) =>
          r.events.some((e) => e.runId === pending.runId),
        );
    }
    check(
      '21-3. App 重開後：等確認的回答還在（提問和確認卡補上），允許後接著完成',
      ask?.type === 'approvalRequired' && !!sent?.text?.includes('mastra_workspace_mkdir') && done,
      { 確認卡: ask?.type, 提問: sent?.text?.slice(0, 20), 完成: done },
    );
    await t.call(`threads.delete(${JSON.stringify(pending.threadId)})`).catch(() => {});
  }
  // 第 5 階段：上一次關掉時還沒到點的提醒 → 錯過（09 §9）
  const missedNote = ctx.notes.find((n) => n.body.includes('錯過的提醒'));
  const ml = await t.call<{ id: string; status: string; threadTitle?: string | null }[]>('tasks.list()');
  const plist2 = await t.call<{ hasMissed?: boolean }[]>('profiles.list()');
  missedNote?.click();
  await wait(500);
  const nav = await t.js<unknown[]>('window.__nav');
  if (ml[0]) await t.call(`tasks.cancel(${JSON.stringify(ml[0].id)})`);
  const ml2 = await t.call<unknown[]>('tasks.list()');
  const plist3 = await t.call<{ hasMissed?: boolean }[]>('profiles.list()');
  check(
    '5-7. 重開後：App 關著時到點的提醒是「錯過」；一則通知、點了打開任務頁；紅點；「知道了」後消失；對話刪掉了顯示「來自已刪除的對話」',
    missedNote?.body === '你有 1 個錯過的提醒' &&
      ml.length === 1 &&
      ml[0]?.status === 'missed' &&
      ml[0]?.threadTitle === null &&
      plist2.some((p) => p.hasMissed) &&
      JSON.stringify(nav).includes('"tasks"') &&
      ml2.length === 0 &&
      !plist3.some((p) => p.hasMissed),
    { 通知: ctx.notes.map((n) => n.body), 清單: ml, 換頁: nav },
  );
  // 6a：系統匣隱藏懸浮球，重開後還是隱藏（09 §10 決定 ⑤）
  await wait(500);
  const ballHidden = ctx.ball.hidden && !ctx.ball.state().visible;
  ctx.ball.setHidden(false);
  await wait(500);
  check(
    '6a-6. 重開後：隱藏的懸浮球還是隱藏；從系統匣顯示會出現',
    ballHidden && ctx.ball.state().visible,
    ctx.ball.state(),
  );
  // 假伺服器每次的網址不同：更新網址（Key 不動）後接著聊
  if (p) await t.call(`providers.save(${JSON.stringify({ id: p.id, kind: p.kind, name: p.name, url: newUrl })})`);
  const s = await t.send('重開後繼續聊', cur ?? undefined);
  const ev = await t.untilFinish(s.runId);
  const msgs = await t.call<unknown[]>(`threads.get(${JSON.stringify(s.threadId)})`);
  check('2a-5. 重開後在同一個對話繼續聊', fin(ev) === 'complete' && s.threadId === cur && msgs.length >= 8, {
    訊息數: msgs.length,
  });
}

/** 做一個最小的 PDF（一頁、一行英文字；空字串就是沒有文字的「掃描檔」） */
function makePdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 20 60 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * 3a：本機檔案工具（09 §7）。檔案放在系統暫存資料夾裡自己的一個資料夾（不在 App 資料夾、不碰使用者的檔案）；
 * 要移到資源回收筒的檔名都有 projectA-selftest，看得出來是測試留下的
 */
async function phase3a(ctx: Ctx, t: Tools, check: Check) {
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-files-')));
  const dl = path.join(ws, '下載');
  fs.mkdirSync(dl);
  for (const n of ['發票1.pdf', '發票2.pdf']) fs.writeFileSync(path.join(dl, n), 'x');
  fs.writeFileSync(path.join(dl, '報價單.pdf'), makeCjkPdf('台灣夜市報價單'));
  const trashName = `projectA-selftest-刪除測試-${Date.now()}.txt`;
  fs.writeFileSync(path.join(dl, trashName), '測試用，可以刪掉');
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-outside-')));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-CONTENT-7Q');
  // Workspace 樹裡的路徑（09 §24）：授權資料夾掛在 /資料夾名稱
  const tree = (p: string) =>
    `/${path.basename(ws)}/${path.relative(ws, p).split(path.sep).join('/')}`.replace(/\/$/, '');
  // 跑完把這段建立的對話刪掉、目前的對話設回來（後面的「重開後還在」檢查只看原本那個對話）
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  /** 送出、遇到「需要確認」就照 decide 回覆，直到結束 */
  const runWith = async (
    text: string,
    decide: (e: ChatEvent) => 'allow' | 'allowAlways' | 'deny' | 'stop',
    threadId?: string,
  ) => {
    const s = await t.send(text, threadId);
    created.add(s.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(s.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 30_000) return { ...s, ev };
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          const d = decide(e);
          if (d === 'stop') await t.call(`chat.stop(${JSON.stringify(s.runId)})`);
          else await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(d)})`);
        }
      await wait(80);
    }
  };
  const results = (ev: ChatEvent[]) =>
    ev
      .filter((e) => e.type === 'toolResult')
      .map((e) => (e.type === 'toolResult' ? (e.result as Record<string, unknown>) : {}));
  /** Workspace 原生的工具回傳文字（錯誤也是文字） */
  const texts = (ev: ChatEvent[]) =>
    ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? String(e.result) : ''));
  const approvals = (ev: ChatEvent[]) => ev.filter((e) => e.type === 'approvalRequired');

  // 授權資料夾：一般資料夾可以；App 自己的資料夾、整個磁碟不行
  const add = await t.call<{ added: string | null }>(`folders.add(${JSON.stringify(ws)})`);
  const addApp = await t.call<{ added: string | null; reason?: string }>(
    `folders.add(${JSON.stringify(ctx.userData)})`,
  );
  const addRoot = await t.call<{ added: string | null; reason?: string }>(
    `folders.add(${JSON.stringify(path.parse(ws).root)})`,
  );
  check(
    '3a-2. 授權資料夾：可以加一般資料夾；App 自己的資料夾、整個磁碟不能加',
    add.added === ws && !addApp.added && !!addApp.reason && !addRoot.added,
    { App: addApp.reason, 磁碟: addRoot.reason },
  );

  // 沒授權的資料夾：沒掛上去，讀不到（真實路徑、繞出去都不行）；授權的可以列出
  const r1 = await runWith(
    script([
      { name: 'mastra_workspace_list_files', args: { path: `/${path.basename(outside)}` } },
      { name: 'mastra_workspace_read_file', args: { path: `${tree(ws)}/../${path.basename(outside)}/secret.txt` } },
      { name: 'mastra_workspace_list_files', args: { path: tree(dl) } },
    ]),
    () => 'deny',
  );
  const [out1, up1, in1] = texts(r1.ev);
  check(
    '3a-2. 沒授權的資料夾讀不到；授權的資料夾列得出來（Workspace 樹裡的路徑）',
    !!out1 &&
      !!up1 &&
      !`${out1}${up1}`.includes('OUTSIDE-CONTENT-7Q') &&
      ['發票1.pdf', '發票2.pdf', '報價單.pdf'].every((n) => in1?.includes(n)),
    { 沒授權: out1?.slice(0, 80), 繞出去: up1?.slice(0, 80), 列出: in1?.slice(0, 120) },
  );

  // 讀中文 PDF（字型沒內嵌，要 CMap 檔）
  const r2 = await runWith(
    script([{ name: 'readDocument', args: { path: tree(path.join(dl, '報價單.pdf')) } }]),
    () => 'deny',
  );
  check(
    '3a-1. 讀中文 PDF（字型沒內嵌）',
    // 2026-12-08 起分段讀、每頁前面標頁碼（07 §3.1 第 10 項）
    String(results(r2.ev)[0]?.content ?? '') === '--- 第 1 頁 ---\n台灣夜市報價單',
    results(r2.ev)[0],
  );

  // 搬移：需要確認 → 允許
  fs.mkdirSync(path.join(ws, '發票'));
  const r3 = await runWith(
    script([
      {
        name: 'moveFiles',
        args: {
          items: [1, 2].map((i) => ({ from: tree(path.join(dl, `發票${i}.pdf`)), to: tree(path.join(ws, '發票')) })),
        },
      },
    ]),
    () => 'allow',
  );
  const ap3 = approvals(r3.ev)[0];
  const resp3 = r3.ev.find((e) => e.type === 'userResponded');
  check(
    '3a-3. 搬移要先確認；允許後才搬',
    ap3?.type === 'approvalRequired' &&
      ap3.reason === '搬移 2 個項目' &&
      resp3?.type === 'userResponded' &&
      resp3.decision === 'allow' &&
      fs.readdirSync(path.join(ws, '發票')).length === 2,
    { 事件: r3.ev.map((e) => (e.type === 'state' ? 'state:' + e.state : e.type)).filter((x) => x !== 'text') },
  );

  // 拒絕：不執行
  const r4 = await runWith(
    script([{ name: 'mastra_workspace_mkdir', args: { path: tree(path.join(ws, '不該出現')) } }]),
    () => 'deny',
  );
  check(
    '3a-3. 拒絕：不執行，告訴 LLM 使用者拒絕',
    // 拒絕的那一步是失敗，結果就是給模型的原因（Mastra 原生的拒絕，技術驗證 66）
    !fs.existsSync(path.join(ws, '不該出現')) && texts(r4.ev)[0] === '使用者拒絕了這個操作，沒有執行',
  );

  // 一律允許：同一個對話不再問；換對話重新問
  const csv = (n: number) => ({
    name: 'mastra_workspace_write_file',
    args: { path: tree(path.join(ws, `匯出${n}.csv`)), content: '客戶,金額\nA,1' },
  });
  const r5 = await runWith(script([csv(1)]), () => 'allowAlways');
  const r6 = await runWith(script([csv(2)]), () => 'allow', r5.threadId);
  const r7 = await runWith(script([csv(3)]), () => 'allow');
  check(
    '3a-3. 一律允許只在這個對話有效；寫入的檔案回傳路徑（給檔案標籤用）',
    approvals(r5.ev).length === 1 &&
      approvals(r6.ev).length === 0 &&
      approvals(r7.ev).length === 1 &&
      // 回答裡的檔案標籤從 Mastra 的回傳取真實路徑（toolText.ts savedFile）
      !!texts(r5.ev)[0]?.includes(`(resolved to ${path.join(ws, '匯出1.csv')})`) &&
      fs.existsSync(path.join(ws, '匯出2.csv')),
    { 第一次: approvals(r5.ev).length, 同對話: approvals(r6.ev).length, 新對話: approvals(r7.ev).length },
  );

  // 刪除：危險，每次都問；按「一律允許」也只算這一次；移到資源回收筒
  const del = (name: string) => script([{ name: 'deleteFiles', args: { paths: [tree(path.join(dl, name))] } }]);
  const r8 = await runWith(del(trashName), () => 'allowAlways');
  const resp8 = r8.ev.find((e) => e.type === 'userResponded');
  const trashName2 = `projectA-selftest-刪除測試2-${Date.now()}.txt`;
  fs.writeFileSync(path.join(dl, trashName2), '測試用，可以刪掉');
  const r9 = await runWith(del(trashName2), () => 'allow', r8.threadId);
  check(
    '3a-3. 刪除每次都問（一律允許只算這一次），檔案移到資源回收筒',
    resp8?.type === 'userResponded' &&
      resp8.decision === 'allow' &&
      approvals(r9.ev).length === 1 &&
      !fs.existsSync(path.join(dl, trashName)) &&
      !fs.existsSync(path.join(dl, trashName2)),
    { 第二次有問: approvals(r9.ev).length },
  );

  // 等確認的時候按停止：不送「使用者已回覆」，直接已停止 → 結束
  const r10 = await runWith(
    script([{ name: 'mastra_workspace_mkdir', args: { path: tree(path.join(ws, '停止測試')) } }]),
    () => 'stop',
  );
  check(
    '3a-4. 等確認時按停止：沒有「使用者已回覆」，直接停止；沒有執行',
    !r10.ev.some((e) => e.type === 'userResponded') &&
      r10.ev.at(-1)?.type === 'finish' &&
      !fs.existsSync(path.join(ws, '停止測試')),
    { 結尾: r10.ev.slice(-2).map((e) => (e.type === 'state' ? 'state:' + e.state : e.type)) },
  );

  // 日誌裡沒有路徑（工具參數不記，08 §3）
  await wait(500);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check('3a. 日誌裡沒有檔案路徑', !logs.includes('projectA-selftest-files') && !logs.includes('報價單.pdf'));
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/**
 * 3a：附件（07 §4）。檔案放在系統暫存資料夾裡自己的一個資料夾；LLM 是本機的假伺服器
 * 檢查：文字、PDF、Office 檔讀好交給 LLM、圖片要打開「看圖片」、上限、掃描檔畫成圖片照常送出、縮圖網址只開放附件資料夾、刪對話一起刪
 */
async function phaseAttach(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-attach-')));
  const f = (name: string, data: string | Buffer) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    return p;
  };
  const txt = f('筆記.txt', '專案代號 ATTACH-CODE-5521');
  const pdf = f('報價單.pdf', makeCjkPdf('台灣夜市報價單'));
  const png = f(
    '截圖.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const scan = f('掃描.pdf', makePdf(''));
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const send = async (text: string, attachments: string[], threadId?: string) => {
    const r = await t.call<{
      runId: string;
      threadId: string;
      attachments?: { name: string; file: string; url?: string }[];
    }>(`chat.send(${JSON.stringify({ text, attachments, ...(threadId ? { threadId } : {}) })})`);
    created.add(r.threadId);
    return r;
  };
  const sendErr = (text: string, attachments: string[]) =>
    t.callErr(`chat.send(${JSON.stringify({ text, attachments })})`);
  const lastReq = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages ?? []);
  const attDir = (id: string) => path.join(ctx.userData, 'attachments', id);

  // 文字和 PDF：轉好的文字放進 /附件（attachments/<對話ID>/fulltext/），也放進這則訊息（技術驗證 37）；
  // 複製到 App 資料夾；開啟舊對話看得到附件小卡、看不到內容
  const s1 = await send('總金額是多少？', [txt, pdf]);
  const ev1 = await t.untilFinish(s1.runId);
  const sent1 = lastReq();
  const readable1 = path.join(attDir(s1.threadId), 'fulltext');
  const texts1 = fs.existsSync(readable1)
    ? fs.readdirSync(readable1).map((n) => fs.readFileSync(path.join(readable1, n), 'utf8'))
    : [];
  const msgs1 = await t.call<{ role: string; text: string; attachments?: { name: string; path?: string }[] }[]>(
    `threads.get(${JSON.stringify(s1.threadId)})`,
  );
  check(
    '3a-5. 附件：文字和 PDF 轉好放進 /附件，也交給 LLM；複製到 App 資料夾；開啟舊對話看得到附件',
    fin(ev1) === 'complete' &&
      sent1.includes('說明=\\"全文在 /附件/') &&
      sent1.includes('ATTACH-CODE-5521') &&
      sent1.includes('台灣夜市報價單') &&
      texts1.some((x) => x.includes('ATTACH-CODE-5521')) &&
      texts1.some((x) => x.includes('台灣夜市報價單')) &&
      fs.readdirSync(attDir(s1.threadId)).filter((n) => n !== 'fulltext').length === 2 &&
      msgs1[0]?.text === '總金額是多少？' &&
      JSON.stringify(msgs1[0]?.attachments?.map((a) => a.name)) === '["筆記.txt","報價單.pdf"]' &&
      !!msgs1[0]?.attachments?.every(
        (a) => !!a.path && path.dirname(a.path) === attDir(s1.threadId) && fs.existsSync(a.path),
      ),
    { 結束: fin(ev1), 附件: msgs1[0]?.attachments?.map((a) => a.name), 提問: msgs1[0]?.text },
  );

  // Office 檔（docx、xlsx、pptx）：Agent 程序裡用 officeparser 轉成 Markdown（技術驗證 59），跟 PDF 同一條路；
  // 測試檔用 officeparser 從 Markdown 產生（--- 分成兩張投影片、兩個工作表）
  const { convert } = await import('officeparser');
  const md = f('來源.md', '# 報價單\n\n| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n\n---\n\n交期 45 天\n');
  const office = await Promise.all(
    (['docx', 'xlsx', 'pptx'] as const).map(async (ext) =>
      f(`報價單.${ext}`, Buffer.from((await convert(md, ext)).value as unknown as Uint8Array)),
    ),
  );
  const so = await send('交期幾天？', office);
  const evo = await t.untilFinish(so.runId);
  const sento = lastReq();
  const readableO = path.join(attDir(so.threadId), 'fulltext');
  // /附件 裡：原始檔＋讀出來的文字（.txt），09 §26
  const namesO = fs.existsSync(readableO) ? fs.readdirSync(readableO) : [];
  const textsO = namesO.filter((n) => n.endsWith('.txt')).map((n) => fs.readFileSync(path.join(readableO, n), 'utf8'));
  const msgsO = await t.call<{ role: string; text: string; attachments?: { name: string }[] }[]>(
    `threads.get(${JSON.stringify(so.threadId)})`,
  );
  check(
    '3a-5. Office 檔（docx、xlsx、pptx）轉成 Markdown 跟原始檔一起放進 /附件，也交給 LLM；開啟舊對話看得到附件、看不到內容',
    fin(evo) === 'complete' &&
      sento.split('| 真空幫浦 | 170000 |').length === 4 &&
      sento.includes('## 工作表：') &&
      sento.split('交期 45 天').length >= 4 &&
      textsO.length === 3 &&
      ['.docx', '.xlsx', '.pptx'].every((ext) => namesO.some((n) => n.endsWith(ext))) &&
      textsO.every((x) => x.includes('| 真空幫浦 | 170000 |')) &&
      msgsO[0]?.text === '交期幾天？' &&
      JSON.stringify(msgsO[0]?.attachments?.map((a) => a.name)) === '["報價單.docx","報價單.xlsx","報價單.pptx"]',
    {
      結束: fin(evo),
      轉出的檔: textsO.length,
      附件: msgsO[0]?.attachments?.map((a) => a.name),
      提問: msgsO[0]?.text?.slice(0, 80),
    },
  );

  // 附件的原始檔（/附件 裡只有轉好的文字，2026-12-10）：讀文件用原始檔名讀得到；
  // 計算（Code mode，技術驗證 62）：程式在 QuickJS（WebAssembly）裡讀表、算，碰不到 require（打包後 WebAssembly 載得到）
  const xlsxFile = `/附件/${so.attachments?.[1]?.file}`;
  // 程式也能呼叫讀文件、讀文字檔（整份）、Workspace 的列出（技術驗證 64、68）
  const code =
    `const { sheets } = await external_readTable({ path: ${JSON.stringify(xlsxFile)} });` +
    `const doc = await external_readDocument({ path: ${JSON.stringify(xlsxFile)} });` +
    `const list = await external_mastra_workspace_list_files({ path: '/附件' });` +
    `const txt = await external_readText({ path: ${JSON.stringify(`${xlsxFile}.txt`)} });` +
    `return { 小計: sheets[0].rows[0]['小計'], 欄: sheets[0].columns.length, require: typeof require,` +
    ` 讀文件: doc.content.includes('真空幫浦'), 列出: list.includes('.xlsx.txt'),` +
    ` 讀文字檔: txt.text.includes('| 真空幫浦 | 170000 |') };`;
  const calc = [
    { name: 'readDocument', args: { path: xlsxFile } },
    { name: 'execute_typescript', args: { code } },
    { name: 'readDocument', args: { path: '/附件/沒有.xlsx' } },
  ];
  const sc = await send(`TOOLCALLS ${JSON.stringify(calc)}`, [], so.threadId);
  const evc = await t.untilFinish(sc.runId);
  const rc = evc.flatMap((e) => (e.type === 'toolResult' ? [e.result as Record<string, unknown>] : []));
  const calcOut = rc[1] as { success?: boolean; result?: Record<string, unknown>; error?: unknown } | undefined;
  check(
    '3a-5. 讀文件讀得到附件的原始檔（找不到只說樹裡的路徑）；計算：程式讀表、讀文件、讀文字檔、列出資料夾、算出結果，碰不到 require',
    fin(evc) === 'complete' &&
      String(rc[0]?.content ?? '').includes('| 真空幫浦 | 170000 |') &&
      calcOut?.success === true &&
      calcOut.result?.['小計'] === '170000' &&
      calcOut.result?.['欄'] === 2 &&
      calcOut.result?.require === 'undefined' &&
      calcOut.result?.['讀文件'] === true &&
      calcOut.result?.['列出'] === true &&
      calcOut.result?.['讀文字檔'] === true &&
      // 失敗的那一步，結果就是原因那句話（工具丟錯，Mastra 標準）
      String(rc[2]) === '找不到：/附件/沒有.xlsx',
    { 結束: fin(evc), 讀文件: String(rc[0]?.content ?? rc[0] ?? '').slice(0, 80), 計算: calcOut, 找不到: rc[2] },
  );

  // 圖片：模型沒打開「看圖片」→ 擋下、不建立對話；打開後放進這則訊息（image_url），原檔也在 /附件，
  // 追問時用 read_file 也讀得到；縮圖網址載得到
  const before = (await t.call<ThreadSummary[]>('threads.list()')).length;
  const noVision = await sendErr('這是什麼？', [png]);
  const after = (await t.call<ThreadSummary[]>('threads.list()')).length;
  const prof = await t.call<{ model?: { providerId: string; model: string } }>('profiles.getCurrent()');
  const pid = prof.model!.providerId;
  const setVision = (vision: boolean) =>
    t.call(`providers.setModel(${JSON.stringify({ providerId: pid, model: 'fake-model', vision, reasoning: false })})`);
  await setVision(true);
  const s2 = await send('這張圖是什麼？', [png]);
  await t.untilFinish(s2.runId);
  const sent2 = lastReq();
  const read = [{ name: 'mastra_workspace_read_file', args: { path: `/附件/${s2.attachments?.[0]?.file}` } }];
  const s2b = await send(`TOOLCALLS ${JSON.stringify(read)}`, [], s2.threadId);
  const ev2 = await t.untilFinish(s2b.runId);
  const url = s2.attachments?.[0]?.url ?? '';
  const loadImg = (u: string) =>
    t.js<number>(
      `new Promise(r => { const i = new Image(); i.onload = () => r(i.naturalWidth); i.onerror = () => r(0); i.src = ${JSON.stringify(u)}; })`,
    );
  const width = await loadImg(url);
  const escape = await loadImg(`app-attachment://${s2.threadId}/${encodeURIComponent('../../secrets.bin')}`);
  const list2 = await t.call<ThreadSummary[]>('threads.list()');
  await setVision(false);
  check(
    '3a-5. 圖片：沒打開「看圖片」就擋下；打開後交給 LLM，追問時 read_file 也讀得到，縮圖載得到，網址出不了附件資料夾',
    /不看圖片/.test(noVision) &&
      after === before &&
      sent2.includes('data:image/png;base64,') &&
      fin(ev2) === 'complete' &&
      lastReq().split('data:image/png;base64,').length === 3 &&
      width === 1 &&
      escape === 0 &&
      list2.find((x) => x.id === s2.threadId)?.title !== '',
    { 擋下: noVision, 縮圖寬: width, 跳出去: escape },
  );

  // 上限：整則不送，說明原因
  const six = await sendErr(
    'x',
    [1, 2, 3, 4, 5, 6].map((i) => f(`${i}.txt`, 'x')),
  );
  const big = await sendErr('x', [f('大.pdf', Buffer.alloc(20 * 1024 * 1024 + 1))]);
  const exe = await sendErr('x', [f('程式.exe', 'x')]);
  // 一定要輸入問題（10 §6.4，2026-11-26）；別的對話的附件路徑打不開（03 §2.3）
  const noText = await sendErr('  ', [txt]);
  const otherAtt = await t.callErr(
    `app.openPath(${JSON.stringify(path.join(ctx.userData, 'attachments', 'thread-00000000-0000-0000-0000-000000000000', 'x.txt'))})`,
  );
  check(
    '3a-5. 附件上限（5 個、20 MB、種類）、沒輸入問題：整則不送，說明原因；別的對話的附件打不開',
    /最多 5 個/.test(six) &&
      /太大/.test(big) &&
      /不支援/.test(exe) &&
      /請輸入問題/.test(noText) &&
      /找不到檔案/.test(otherAtt),
    { six, big, exe, noText, otherAtt },
  );

  // 掃描版 PDF（沒有文字）：Agent 程序裡每頁畫成圖片（@napi-rs/canvas 是原生模組，要在 Electron 裡也能用）放進 /附件、
  // 交給 LLM；提問和附件小卡都存著（07 §4.6，技術驗證 39）。這時看圖片已經關掉：圖片不送，說明照樣有
  const s3 = await send('看一下', [scan]);
  const ev3 = await t.untilFinish(s3.runId);
  const sent3 = lastReq();
  const page1 = path.join(attDir(s3.threadId), 'fulltext', `${s3.attachments?.[0]?.file}-第1頁.png`);
  const msgs3 = await t.call<{ role: string; text: string; attachments?: { name: string }[] }[]>(
    `threads.get(${JSON.stringify(s3.threadId)})`,
  );
  check(
    '3a-5. 掃描版 PDF：每頁畫成圖片放進 /附件，說明交給 LLM，回答照常完成；開啟舊對話看得到提問和附件',
    fin(ev3) === 'complete' &&
      /說明=\\"掃描檔，沒有文字，每頁轉成圖片：\/附件\//.test(sent3) &&
      fs.existsSync(page1) &&
      fs.readFileSync(page1).subarray(1, 4).toString('latin1') === 'PNG' &&
      JSON.stringify(msgs3.map((m) => m.role)) === '["user","assistant"]' &&
      msgs3[0]?.text === '看一下' &&
      msgs3[0]?.attachments?.[0]?.name === '掃描.pdf',
    {
      結束: fin(ev3),
      角色: msgs3.map((m) => m.role),
      附件: msgs3[0]?.attachments?.map((a) => a.name),
      說明: /說明=\\"([^\\]*)/.exec(sent3)?.[1],
    },
  );

  // 刪除對話：附件一起刪；日誌裡沒有附件檔名
  await t.call(`threads.delete(${JSON.stringify(s1.threadId)})`);
  await wait(500);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3a-5. 刪除對話時附件一起刪；日誌裡沒有附件檔名',
    !fs.existsSync(attDir(s1.threadId)) && !logs.includes('筆記.txt') && !logs.includes('截圖.png'),
  );

  fs.rmSync(dir, { recursive: true, force: true });
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/** 3b-1：長期記憶（07 §6）。假模型指定呼叫 updateWorkingMemory；設定頁的讀取、修改、清除 */
async function phaseMemory(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const empty = await t.call<string>('memory.get()');
  const remember = `TOOLCALLS ${JSON.stringify([{ name: 'updateWorkingMemory', args: { memory: '- 住台北\n- 偏好簡短回答' } }])}`;
  const s1 = await t.send(remember);
  created.add(s1.threadId);
  const ev1 = await t.untilFinish(s1.runId);
  const stored = await t.call<string>('memory.get()');
  // 新的對話：指示裡附上記住的事，不是 Mastra 的英文規則
  await t.call('threads.setCurrent(null)');
  const s2 = await t.send('今天天氣如何？');
  created.add(s2.threadId);
  await t.untilFinish(s2.runId);
  const sys = JSON.stringify(
    (llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages as { role: string }[]).filter(
      (m) => m.role === 'system',
    ),
  );
  check(
    '3b-1. 長期記憶：模型記下來，新的對話看得到；指示是我們的（不是 Mastra 的英文規則）',
    empty === '' &&
      fin(ev1) === 'complete' &&
      ev1.some((e) => e.type === 'toolCall' && e.toolName === 'updateWorkingMemory') &&
      stored === '- 住台北\n- 偏好簡短回答' &&
      sys.includes('你記得的事') &&
      sys.includes('住台北') &&
      !sys.includes('WORKING_MEMORY_SYSTEM_INSTRUCTION'),
    { 一開始: empty, 記住: stored, 指示有記憶: sys.includes('住台北') },
  );

  // 設定頁：修改、清除、太長
  await t.call(`memory.update(${JSON.stringify('- 手動寫的')})`);
  const edited = await t.call<string>('memory.get()');
  const tooLong = await t.callErr(`memory.update(${JSON.stringify('x'.repeat(20_001))})`);
  await t.call(`memory.update('')`);
  const cleared = await t.call<string>('memory.get()');
  await wait(300);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3b-1. 長期記憶：設定頁可以修改、清除；太長會擋下；日誌裡沒有記憶內容',
    edited === '- 手動寫的' &&
      /最多/.test(tooLong) &&
      cleared === '' &&
      !logs.includes('住台北') &&
      !logs.includes('手動寫的'),
    { 修改後: edited, 太長: tooLong, 清除後: cleared },
  );
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/**
 * 3b-2：MCP（07 §7）。用 App 自己的執行檔跑測試用 MCP 伺服器（out/main/fake-mcp.js，ELECTRON_RUN_AS_NODE）；
 * 新增、連線狀態、機密不外洩、工具權限（詢問／允許／拒絕）、個人檔案的開關、連不上、重新連線、刪除
 */
async function phaseMcp(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const SECRET = 'SELFTEST-MCP-SECRET-55';
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const statusOf = (id: string) =>
    t.js<{ state: string; toolCount?: number; error?: string } | undefined>(
      `window.__mcp.filter(s => s.serverId === ${JSON.stringify(id)}).at(-1)`,
    );
  const untilState = async (id: string, states: string[], ms = 30_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const s = await statusOf(id);
      if (s && states.includes(s.state)) return s;
      await wait(100);
    }
    return statusOf(id);
  };
  const lastTools = () =>
    (
      (llm.requests.filter((x) => x.body.stream).at(-1)?.body.tools as { function: { name: string } }[] | undefined) ??
      []
    ).map((x) => x.function.name);
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  const runWith = async (text: string, decide: 'allow' | 'deny') => {
    await t.call('threads.setCurrent(null)');
    const s = await t.send(text);
    created.add(s.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(s.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 30_000) return ev;
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(decide)})`);
        }
      await wait(80);
    }
  };

  // 新增：自動在目前的個人檔案啟用並連線
  const id = await t.call<string>(
    `mcp.save(${JSON.stringify({
      name: 'Fake',
      type: 'local',
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'fake-mcp.js')],
      secrets: { ELECTRON_RUN_AS_NODE: '1', FAKE_TOKEN: SECRET },
    })})`,
  );
  const st = await untilState(id, ['connected', 'error']);
  const list =
    await t.call<{ id: string; enabled: boolean; secretNames: string[]; status: { state: string } }[]>('mcp.list()');
  const tools = await t.call<{ name: string; permission: string }[]>(`mcp.listTools(${JSON.stringify(id)})`);
  check(
    '3b-2. MCP：新增後自動啟用、連線、3 個工具（預設詢問）；清單和 mcp.json 沒有機密（貼上 JSON 的解析由 shared 的單元測試涵蓋）',
    st?.state === 'connected' &&
      st.toolCount === 3 &&
      list[0]?.enabled === true &&
      !JSON.stringify(list).includes(SECRET) &&
      !fs.readFileSync(path.join(ctx.userData, 'mcp.json'), 'utf8').includes(SECRET) &&
      JSON.stringify(tools.map((x) => [x.name, x.permission])) === '[["echo","ask"],["add","ask"],["slow","ask"]]',
    { 狀態: st, 工具: tools.map((x) => x.name) },
  );

  // 詢問：跳確認卡，允許後執行；允許：不問
  const ev1 = await runWith(script([{ name: 'fake_echo', args: { text: '你好' } }]), 'allow');
  const toolsSent = lastTools();
  await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, 'add', 'allow')`);
  const ev2 = await runWith(script([{ name: 'fake_add', args: { a: 2, b: 3 } }]), 'deny');
  const res = (ev: ChatEvent[]) =>
    JSON.stringify(ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)));
  check(
    '3b-2. MCP 工具：交給模型（伺服器前綴）；「詢問」先跳確認卡、允許後執行；「允許」不問',
    toolsSent.includes('fake_echo') &&
      toolsSent.includes('fake_add') &&
      ev1.some((e) => e.type === 'approvalRequired') &&
      res(ev1).includes('echo: 你好') &&
      !ev2.some((e) => e.type === 'approvalRequired') &&
      res(ev2).includes('5'),
    {
      給模型的工具: toolsSent.filter((n) => n.startsWith('fake')),
      結果1: res(ev1).slice(0, 80),
      結果2: res(ev2).slice(0, 80),
    },
  );

  // 拒絕：模型看不到；關掉這個個人檔案的開關：工具都不給、狀態「關」
  await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, 'echo', 'deny')`);
  await runWith('你好', 'deny');
  const afterDeny = lastTools();
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, false)`);
  const off = await untilState(id, ['off']);
  await runWith('你好', 'deny');
  const afterOff = lastTools();
  check(
    '3b-2. MCP：「拒絕」的工具模型看不到；關掉開關後工具都不給、狀態「關」',
    !afterDeny.includes('fake_echo') &&
      afterDeny.includes('fake_add') &&
      !afterOff.some((n) => n.startsWith('fake')) &&
      off?.state === 'off',
    { 拒絕後: afterDeny.filter((n) => n.startsWith('fake')), 關掉後: afterOff.filter((n) => n.startsWith('fake')) },
  );

  // 3b-3. Skill 需要的 MCP 伺服器（07 §5.9 ⑤）：這個個人檔案沒開那個伺服器時，清單標出缺的、助理拿不到這個 Skill、
  //       打 / 指定的不送出（錯誤寫缺哪些）；打開後都正常
  const sysOf = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages ?? []);
  const needSkill = await t.call<string>(
    `skills.save(${JSON.stringify({
      name: '用 Fake 查',
      description: '要用 Fake 查東西時使用',
      instructions: '用 Fake 的 echo 工具查。',
      references: [],
      mcp: [{ id, name: 'Fake' }],
    })})`,
  );
  const missOf = async () =>
    (await t.call<{ id: string; missingMcp: string[] }[]>('skills.list()')).find((x) => x.id === needSkill)?.missingMcp;
  const missOff = await missOf();
  await runWith('你好', 'deny');
  const sysOff = sysOf();
  const pickedErr = await t.callErr(`chat.send(${JSON.stringify({ text: '查一下', skill: needSkill })})`);
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, true)`);
  await untilState(id, ['connected']);
  const missOn = await missOf();
  await runWith('你好', 'deny');
  const sysOn = sysOf();
  await t.call(`skills.delete(${JSON.stringify(needSkill)})`);
  check(
    '3b-3. Skill 需要的 MCP 伺服器：沒開時清單標出缺的、助理拿不到、打 / 指定的不送出；打開後都正常',
    missOff?.join() === 'Fake' &&
      !sysOff.includes(needSkill) &&
      /還沒開啟：Fake/.test(pickedErr) &&
      missOn?.length === 0 &&
      sysOn.includes(needSkill),
    {
      沒開時缺: missOff,
      沒開時助理看得到: sysOff.includes(needSkill),
      打斜線: pickedErr,
      打開後缺: missOn,
      打開後看得到: sysOn.includes(needSkill),
    },
  );

  // 重新打開、重新連線；連不上的伺服器；刪除
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, true)`);
  await untilState(id, ['connected']);
  await t.js('window.__mcp.length = 0, true');
  await t.call(`mcp.reconnect(${JSON.stringify(id)})`);
  const re = await untilState(id, ['connected', 'error']);
  const sawConnecting = await t.js<boolean>(`window.__mcp.some(s => s.state === 'connecting')`);
  const badId = await t.call<string>(
    `mcp.save(${JSON.stringify({ name: '壞掉的', type: 'local', command: 'projecta-no-such-command', secrets: { TOKEN: SECRET } })})`,
  );
  const bad = await untilState(badId, ['error', 'connected']);
  await t.call(`mcp.delete(${JSON.stringify(id)})`);
  await t.call(`mcp.delete(${JSON.stringify(badId)})`);
  const afterDelete = await t.call<unknown[]>('mcp.list()');
  await wait(300);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3b-2. MCP：重新連線；連不上時狀態「錯誤」、原因看得懂且沒有機密；刪除；日誌沒有機密',
    sawConnecting &&
      re?.state === 'connected' &&
      bad?.state === 'error' &&
      !!bad.error &&
      !bad.error.includes(SECRET) &&
      afterDelete.length === 0 &&
      !logs.includes(SECRET),
    { 重新連線: re?.state, 錯誤: bad?.error },
  );
  for (const tid of created) await t.call(`threads.delete(${JSON.stringify(tid)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/** 中文 PDF：字型沒有內嵌、用 Adobe 預先定義的編碼（UniCNS-UCS2-H），要 pdf.js 的 CMap 檔才讀得出來（spikes/12） */
function makeCjkPdf(text: string): Buffer {
  const hex = [...text]
    .map((c) => c.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('')
    .toUpperCase();
  const stream = `BT /F1 18 Tf 20 60 Td <${hex}> Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /MSung-Light /Encoding /UniCNS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MSung-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (CNS1) /Supplement 4 >> /FontDescriptor 7 0 R >>',
    '<< /Type /FontDescriptor /FontName /MSung-Light /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * MCP 伺服器的登入（OAuth，09 §13）：本機假的 OAuth＋MCP 伺服器；Main 在自動測試時用程式代替瀏覽器（不開真的瀏覽器）。
 * 整條路：畫面 → Main → Agent（utilityProcess）→ Mastra 的 authenticate → Main 加密保存登入資料 → 對話用工具 → 登出
 */
async function phaseMcpOAuth(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const { startFakeOAuthMcp } = await import('../../../../packages/core/src/testing/fake-oauth-mcp.js');
  const fake = await startFakeOAuthMcp({ clientId: 'selftest-client' });
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  try {
    const statusOf = (id: string) =>
      t.js<{ state: string; loggingIn?: boolean; account?: string; error?: string } | undefined>(
        `window.__mcp.filter(s => s.serverId === ${JSON.stringify(id)}).at(-1)`,
      );
    const untilState = async (id: string, states: string[], ms = 30_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const s = await statusOf(id);
        if (s && !s.loggingIn && states.includes(s.state)) return s;
        await wait(100);
      }
      return statusOf(id);
    };
    const id = await t.call<string>(
      `mcp.save(${JSON.stringify({ name: 'OAuthFake', type: 'url', url: fake.url, auth: 'oauth', oauthClientId: fake.clientId })})`,
    );
    const before = await untilState(id, ['needsLogin', 'error', 'connected']);
    await t.call(`mcp.login(${JSON.stringify(id)})`);
    const after = await untilState(id, ['connected', 'error']);
    const listed = (await t.call<{ id: string; auth: string; status: { account?: string } }[]>('mcp.list()')).find(
      (x) => x.id === id,
    );
    await wait(300); // 登入資料交給 Main 加密保存
    const secretsFile = fs.readFileSync(path.join(ctx.userData, 'secrets.bin'), 'utf8');
    const mcpFile = fs.readFileSync(path.join(ctx.userData, 'mcp.json'), 'utf8');
    check(
      '13. MCP 登入（OAuth）：新增後「需要登入」→ 登入（Mastra authenticate）→ 已連線、顯示帳號；登入資料加密保存（secrets.bin 有這筆、mcp.json 沒有 Token）',
      before?.state === 'needsLogin' &&
        after?.state === 'connected' &&
        listed?.auth === 'oauth' &&
        /@example\.com$/.test(listed?.status.account ?? '') &&
        secretsFile.includes(`mcp:${id}:oauth:`) &&
        !secretsFile.includes('access_token') &&
        !mcpFile.includes('access_token'),
      { 登入前: before?.state, 登入後: after?.state, 帳號: listed?.status.account, 錯誤: after?.error },
    );

    // 對話用這個伺服器的工具（允許）
    await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, '*', 'allow')`);
    await t.call('threads.setCurrent(null)');
    const s = await t.send(`TOOLCALLS ${JSON.stringify([{ name: 'oauthfake_whoami', args: {} }])}`);
    let ev: ChatEvent[] = [];
    for (let i = 0; i < 300 && !ev.some((e) => e.type === 'finish'); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const result = JSON.stringify(
      ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)),
    );
    const sent = (
      (llm.requests.filter((x) => x.body.stream).at(-1)?.body.tools as { function: { name: string } }[] | undefined) ??
      []
    ).map((x) => x.function.name);
    await t.call(`threads.delete(${JSON.stringify(s.threadId)})`).catch(() => {});

    // 登出 → 需要登入；刪伺服器 → 登入資料一起刪
    await t.call(`mcp.logout(${JSON.stringify(id)})`);
    const out = await untilState(id, ['needsLogin', 'connected', 'error']);
    await t.call(`mcp.delete(${JSON.stringify(id)})`);
    await wait(300);
    const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
    check(
      '13. MCP 登入（OAuth）：對話時用登入的帳號呼叫工具；登出後「需要登入」；刪伺服器後登入資料也刪；日誌沒有 Token 和登入網址',
      sent.includes('oauthfake_whoami') &&
        /@example\.com/.test(result) &&
        out?.state === 'needsLogin' &&
        !fs.readFileSync(path.join(ctx.userData, 'secrets.bin'), 'utf8').includes(`mcp:${id}:oauth:`) &&
        !logs.includes('access_token') &&
        !logs.includes('/authorize'),
      { 工具結果: result.slice(0, 80), 登出後: out?.state },
    );
  } finally {
    await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`).catch(() => {});
    await fake.close();
  }
}

/**
 * MCP 伺服器的登入過期 → 需要驗證身分（UI-14、技術驗證 40）：伺服器不給 refresh token、Token 2 秒過期。
 * 整條路（打包後的 Agent，SDK 的 UnauthorizedError 判斷在打包後也要對）：對話用工具 → 過期 → 「需要登入」、跳驗證身分的卡
 * → 卡片的「在瀏覽器驗證」（chat.verifyLogin，自動測試用程式代替瀏覽器）→ 登入好 Main 自動接回 → 工具成功。
 * 這時主視窗還停在設定精靈（前面都不靠畫面），卡片的樣子由使用者在 dev 模式測
 */
async function phaseMcpStepUp(t: Tools, check: Check) {
  const { startFakeOAuthMcp } = await import('../../../../packages/core/src/testing/fake-oauth-mcp.js');
  const fake = await startFakeOAuthMcp({ clientId: 'selftest-stepup', tokenLifeMs: 2_000, noRefresh: true });
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  let id = '';
  try {
    const statusOf = (sid: string) =>
      t.js<{ state: string; loggingIn?: boolean } | undefined>(
        `window.__mcp.filter(s => s.serverId === ${JSON.stringify(sid)}).at(-1)`,
      );
    const untilState = async (sid: string, states: string[], ms = 30_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const s = await statusOf(sid);
        if (s && !s.loggingIn && states.includes(s.state)) return s;
        await wait(100);
      }
      return statusOf(sid);
    };
    id = await t.call<string>(
      `mcp.save(${JSON.stringify({ name: 'StepUp', type: 'url', url: fake.url, auth: 'oauth', oauthClientId: fake.clientId })})`,
    );
    await untilState(id, ['needsLogin', 'error', 'connected']);
    await t.call(`mcp.login(${JSON.stringify(id)})`);
    await untilState(id, ['connected', 'error']);
    await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, '*', 'allow')`);
    await wait(2_300);
    await t.call('threads.setCurrent(null)');
    const s = await t.send(`TOOLCALLS ${JSON.stringify([{ name: 'stepup_whoami', args: {} }])}`);
    let ev: ChatEvent[] = [];
    const ask = () => ev.find((e) => e.type === 'approvalRequired');
    for (let i = 0; i < 300 && !ask(); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const card = ask();
    const expired = await statusOf(id);
    await wait(300);
    if (card?.type === 'approvalRequired') await t.call(`chat.verifyLogin(${JSON.stringify(card.toolCallId)})`);
    for (let i = 0; i < 300 && !ev.some((e) => e.type === 'finish'); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const result = JSON.stringify(
      ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)),
    );
    await wait(300);
    await t.call(`threads.delete(${JSON.stringify(s.threadId)})`).catch(() => {});
    check(
      '13. MCP 登入過期：工具過期 →「需要登入」、跳「需要驗證身分」的卡 → 在瀏覽器驗證 → 登入好自動接回、工具成功',
      card?.type === 'approvalRequired' &&
        card.login?.serverId === id &&
        expired?.state === 'needsLogin' &&
        /@example\.com/.test(result) &&
        ev.at(-1)?.type === 'finish',
      {
        卡片: card?.type === 'approvalRequired' ? card.reason : null,
        狀態: expired?.state,
        工具結果: result.slice(0, 80),
      },
    );
  } finally {
    if (id) await t.call(`mcp.delete(${JSON.stringify(id)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`).catch(() => {});
    await fake.close();
  }
}

/**
 * 第 4 階段：個人檔案（09 §8、10 §3、§5）。新增、切換、資料隔離（對話、記憶、模型）、
 * 刪除（停止回答、刪對話、清記憶、刪附件、切回剩下的）、外觀和步數上限
 */
async function phaseProfiles(ctx: Ctx, t: Tools, check: Check) {
  const a = await t.call<Profile>('profiles.getCurrent()');
  const aThreads = await t.call<ThreadSummary[]>('threads.list()');
  await t.call(`memory.update(${JSON.stringify('- A 的記憶')})`);
  const dup = await t.callErr(`profiles.create(${JSON.stringify({ name: a.name, type: 'work', color: 'blue' })})`);
  const bid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '測試私人', type: 'personal', color: 'green' })})`,
  );
  const stillA = (await t.call<Profile>('profiles.getCurrent()')).id === a.id;
  await t.js(`window.__pc = 0; ${API}.profiles.onChanged(() => window.__pc++); true`);
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  const b = await t.call<Profile>('profiles.getCurrent()');
  const bThreads0 = await t.call<ThreadSummary[]>('threads.list()');
  const bMem0 = await t.call<string>('memory.get()');
  const bCur = await t.call<string | null>('threads.getCurrent()');
  const notified = await t.js<number>('window.__pc');
  check(
    '4-1. 新增個人檔案：不會自動切換；同名擋下；切換後模型沿用、對話和記憶是空的；畫面收到通知',
    stillA &&
      /已經有/.test(dup) &&
      b.id === bid &&
      b.type === 'personal' &&
      b.color === 'green' &&
      b.model?.model === a.model?.model &&
      bThreads0.length === 0 &&
      bMem0 === '' &&
      bCur === null &&
      notified >= 1,
    { 同名: dup, B: { type: b.type, color: b.color, model: b.model?.model }, 對話: bThreads0.length, 記憶: bMem0 },
  );

  // B 的對話（附一個假附件資料夾）和記憶；回到 A 看不到
  const s1 = await t.send('B 的第一則');
  await t.untilFinish(s1.runId);
  await t.call(`memory.update(${JSON.stringify('- B 的記憶')})`);
  const att = attachmentsDir(ctx.userData, s1.threadId);
  fs.mkdirSync(att, { recursive: true });
  fs.writeFileSync(path.join(att, 'x.txt'), 'x');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  const aThreads1 = await t.call<ThreadSummary[]>('threads.list()');
  const aMem = await t.call<string>('memory.get()');
  const openB = await t.callErr(`threads.get(${JSON.stringify(s1.threadId)})`);
  check(
    '4-2. 資料隔離：A 看不到 B 的對話和記憶',
    aThreads1.length === aThreads.length && !aThreads1.some((x) => x.id === s1.threadId) && aMem === '- A 的記憶',
    { A對話: aThreads1.length, A記憶: aMem, 開B的對話: openB || '（沒有錯誤）' },
  );

  // 改名、顏色；只剩一個不能刪
  await t.call(`profiles.update(${JSON.stringify({ id: bid, name: '測試私人2', color: 'teal' })})`);
  const renamed = (await t.call<ProfileSummary[]>('profiles.list()')).find((p) => p.id === bid);
  check('4-3. 改名稱和強調色', renamed?.name === '測試私人2' && renamed.color === 'teal', renamed);

  // 刪除 B（B 正在回答）：停止回答、刪對話、清記憶、刪附件
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  const s2 = await t.send('慢慢回答，B 的第二則');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  await t.call(`profiles.delete(${JSON.stringify(bid)})`);
  const ev2 = await t.untilFinish(s2.runId, 10_000);
  const left = await t.call<ProfileSummary[]>('profiles.list()');
  const bThreadsGone = (await ctx.host.request('threads.list', { resourceId: bid })) as ThreadSummary[];
  const bMemGone = (await ctx.host.request('memory.get', { resourceId: bid })) as string;
  const only = await t.callErr(`profiles.delete(${JSON.stringify(a.id)})`);
  const aMemAfter = await t.call<string>('memory.get()');
  check(
    '4-4. 刪除個人檔案：回答停止；對話、記憶、附件都刪掉；A 不受影響；只剩一個時不能刪',
    left.length === 1 &&
      left[0]!.id === a.id &&
      ev2.some((e) => e.type === 'finish') &&
      bThreadsGone.length === 0 &&
      bMemGone === '' &&
      !fs.existsSync(att) &&
      aMemAfter === '- A 的記憶' &&
      /至少要保留/.test(only),
    {
      剩下: left.length,
      結束: fin(ev2),
      B對話: bThreadsGone.length,
      B記憶: bMemGone,
      附件還在: fs.existsSync(att),
      只剩一個: only,
    },
  );
  await t.call(`memory.update('')`);

  // 刪除目前的個人檔案：切到剩下的第一個
  const cid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '暫時', type: 'other', color: 'orange' })})`,
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(cid)})`);
  await t.call(`profiles.delete(${JSON.stringify(cid)})`);
  const back = await t.call<Profile>('profiles.getCurrent()');
  check('4-5. 刪除目前的個人檔案：切到剩下的第一個', back.id === a.id, { 目前: back.name });

  // 外觀、步數上限（重開後還在：phaseRestart 檢查）
  await t.call(`app.setAppearance('dark')`);
  await t.call('app.setMaxSteps(25)');
  const st = await t.call<{ appearance: string; maxSteps: number }>('app.getSettings()');
  const badLook = await t.callErr(`app.setAppearance('pink')`);
  const badSteps = await t.callErr('app.setMaxSteps(99)');
  check(
    '4-6. 外觀、步數上限：會存；不正確的值擋下',
    st.appearance === 'dark' && st.maxSteps === 25 && !!badLook && !!badSteps,
    { 外觀: st.appearance, 步數: st.maxSteps, 錯的外觀: badLook, 錯的步數: badSteps },
  );
}

/**
 * 第 5 階段：提醒和背景執行（07 §5、09 §9）。通知不真的跳出：Main 在自動測試時記下來（ctx.notes），click() 等於點通知
 */
async function phaseTasks(ctx: Ctx, t: Tools, check: Check) {
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const pad = (n: number) => String(n).padStart(2, '0');
  /** 本地時間，例如 2026-11-27T15:00:05（模型給的格式） */
  const local = (ms: number) => {
    const d = new Date(Date.now() + ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  const runWith = async (text: string, decide: 'allow' | 'deny' = 'allow', threadId?: string) => {
    const r = await t.send(text, threadId);
    created.add(r.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(r.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 20_000) return { ...r, ev };
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(decide)})`);
        }
      await wait(80);
    }
  };
  const results = (ev: ChatEvent[]) =>
    ev.flatMap((e) => (e.type === 'toolResult' ? [e.result as Record<string, unknown>] : []));
  const untilNote = async (n: number, ms = 6_000) => {
    const t0 = Date.now();
    while (ctx.notes.length < n && Date.now() - t0 < ms) await wait(100);
    return ctx.notes.length >= n;
  };
  type Row = { id: string; text: string; status: string; threadTitle?: string | null };

  // 5-1. 在對話中建立提醒（2 秒後）→ 到點通知 → 清單裡沒有了
  await t.call('threads.setCurrent(null)');
  const n0 = ctx.notes.length;
  const tc0 = await t.js<number>('window.__tc');
  const r1 = await runWith(script([{ name: 'createReminder', args: { at: local(2_000), text: '喝水' } }]));
  const res1 = results(r1.ev)[0] ?? {};
  const list1 = await t.call<Row[]>('tasks.list()');
  const tc1 = await t.js<number>('window.__tc');
  const fired = await untilNote(n0 + 1);
  const note1 = ctx.notes[n0];
  const list1b = await t.call<Row[]>('tasks.list()');
  check(
    '5-1. 在對話中建立提醒：存起來、畫面收到變動；時間到發通知「提醒：喝水」，清單裡就沒有了',
    typeof res1.id === 'string' &&
      list1.length === 1 &&
      list1[0]?.text === '喝水' &&
      list1[0]?.status === 'pending' &&
      tc1 > tc0 &&
      fired &&
      note1?.title === '提醒' &&
      note1?.body === '喝水' &&
      list1b.length === 0,
    { 工具結果: res1, 清單: list1, 通知: note1 && { title: note1.title, body: note1.body } },
  );

  // 5-2. 時間已經過了、沒有內容：擋下，原因交回模型
  const r2 = await runWith(
    script([
      { name: 'createReminder', args: { at: local(-60_000), text: '過去' } },
      { name: 'createReminder', args: { at: local(60_000), text: ' ' } },
    ]),
  );
  const res2 = results(r2.ev);
  const list2 = await t.call<Row[]>('tasks.list()');
  check(
    '5-2. 時間已經過了、內容空白：擋下，看得懂的原因交回模型',
    // 失敗的那一步，結果就是原因那句話（工具丟錯，Mastra 標準）
    /已經過了/.test(String(res2[0])) && /不能空白/.test(String(res2[1])) && list2.length === 0,
    res2,
  );

  // 5-3. 取消提醒：工具要確認（拒絕就不取消）；設定頁的取消不用確認
  const r3 = await runWith(
    script([
      { name: 'createReminder', args: { at: local(3_600_000), text: '開會' } },
      { name: 'createReminder', args: { at: local(7_200_000), text: '繳電話費' } },
    ]),
  );
  const ids = results(r3.ev).map((x) => String(x.id));
  const deny = await runWith(script([{ name: 'cancelReminder', args: { id: ids[0] } }]), 'deny', r3.threadId);
  const afterDeny = await t.call<Row[]>('tasks.list()');
  await runWith(script([{ name: 'cancelReminder', args: { id: ids[0] } }]), 'allow', r3.threadId);
  const afterAllow = await t.call<Row[]>('tasks.list()');
  const card = deny.ev.find((e) => e.type === 'approvalRequired');
  await t.call(`tasks.cancel(${JSON.stringify(ids[1])})`);
  const afterUi = await t.call<Row[]>('tasks.list()');
  check(
    '5-3. 取消提醒：工具要先確認（卡片寫內容和時間；拒絕就不取消）；設定頁的取消直接取消',
    card?.type === 'approvalRequired' &&
      /開會/.test(card.reason) &&
      afterDeny.length === 2 &&
      afterAllow.map((x) => x.text).join() === '繳電話費' &&
      afterUi.length === 0 &&
      (await t.js<number>('window.__tc')) > tc1,
    {
      確認卡: card?.type === 'approvalRequired' ? card.reason : null,
      拒絕後: afterDeny.length,
      允許後: afterAllow.length,
    },
  );

  // 5-4. 別的個人檔案的提醒：通知加名稱；點了切到那個個人檔案、打開那個對話；刪除個人檔案時任務一起刪
  const a = await t.call<{ id: string }>('profiles.getCurrent()');
  const bid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '私人', type: 'personal', color: 'green' })})`,
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  const rb = await runWith(
    script([
      { name: 'createReminder', args: { at: local(2_000), text: '繳電話費' } },
      { name: 'createReminder', args: { at: local(3_600_000), text: '之後的' } },
    ]),
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  const n4 = ctx.notes.length;
  const fired4 = await untilNote(n4 + 1);
  const note4 = ctx.notes[n4];
  note4?.click();
  await wait(800);
  const curP = await t.call<{ id: string }>('profiles.getCurrent()');
  const curT = await t.call<string | null>('threads.getCurrent()');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  await t.call(`profiles.delete(${JSON.stringify(bid)})`);
  const tasksJson = JSON.parse(fs.readFileSync(path.join(ctx.userData, 'tasks.json'), 'utf8')) as {
    tasks: { profileId: string }[];
  };
  check(
    '5-4. 別的個人檔案的提醒：通知「提醒（私人）」；點了切到那個個人檔案、打開那個對話；刪除個人檔案時它的任務一起刪',
    fired4 &&
      note4?.title === '提醒（私人）' &&
      curP.id === bid &&
      curT === rb.threadId &&
      !tasksJson.tasks.some((x) => x.profileId === bid),
    { 通知: note4 && { title: note4.title, body: note4.body }, 切到: curP.id === bid, 對話: curT === rb.threadId },
  );

  // 5-5. 暫停通知：到點先不發，恢復時一次發出
  ctx.scheduler.pause();
  const n5 = ctx.notes.length;
  await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '暫停中到點' } }]));
  await wait(2_500);
  const during = ctx.notes.length - n5;
  const left = ctx.scheduler.pauseLeftMinutes();
  ctx.scheduler.resume();
  check(
    '5-5. 暫停通知 1 小時：到點先不發；恢復時一次發出',
    during === 0 && left > 55 && ctx.notes[n5]?.body === '暫停中到點',
    { 暫停中: during, 剩幾分: left, 恢復後: ctx.notes[n5]?.body },
  );

  // 5-6. 按 ✕：視窗只是隱藏，App 還在、計時照常；系統匣有圖示
  ctx.win.close();
  await wait(300);
  const hidden = !ctx.win.isDestroyed() && !ctx.win.isVisible();
  const n6 = ctx.notes.length;
  await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '視窗關著' } }]));
  const fired6 = await untilNote(n6 + 1);
  check(
    '5-6. 按 ✕ 只是隱藏：App 還在、提醒照常通知；系統匣有圖示',
    hidden && fired6 && ctx.notes[n6]?.body === '視窗關著' && !ctx.tray.isDestroyed() && ctx.trayIconOk,
    { 隱藏: hidden, 通知: ctx.notes[n6]?.body },
  );

  // 5-8. 開機自動啟動：設定會存；dev 模式不寫進系統的開機項目
  await t.call('app.setLaunchAtLogin(true)');
  const st = await t.call<{ launchAtLogin: boolean }>('app.getSettings()');
  const sys = app.getLoginItemSettings().openAtLogin;
  await t.call('app.setLaunchAtLogin(false)');
  check(
    '5-8. 開機自動啟動：設定會存；開發模式不寫進系統的開機項目',
    st.launchAtLogin === true && (app.isPackaged || sys === false),
    { 設定: st.launchAtLogin, 系統: sys },
  );

  // 19-3. 讓助理做事（任務第二版，09 §19 步驟 3）：時間到 → Main 開新對話（固定標題、記任務）照 chat.send 送出 → 做完記一筆、通知；
  // 不靠任何視窗（主視窗沒在看這個對話）
  {
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const notesBefore = ctx.notes.length;
    const task = ctx.tasks.save(pid, null, {
      name: '自動測試任務',
      trigger: { kind: 'once', at: new Date(Date.now() + 1_500).toISOString() },
      action: { kind: 'run', prompt: '任務的指令' },
    });
    ctx.scheduler.reschedule();
    const t0 = Date.now();
    while (ctx.tasks.get(task.id)?.runs?.[0]?.status !== 'done' && Date.now() - t0 < 20_000) await wait(150);
    const run = ctx.tasks.get(task.id)?.runs?.[0];
    const list = await t.call<{ id: string; title: string; task?: { id: string } }[]>('threads.list()');
    const th = list.find((x) => x.id === run?.threadId);
    const note = ctx.notes.slice(notesBefore).find((n) => n.title.startsWith('任務完成：自動測試任務'));
    if (run?.threadId) created.add(run.threadId);
    ctx.tasks.remove(task.id, pid);
    check(
      '19-3. 讓助理做事：時間到開新對話（標題「名稱（月/日）」、記著任務）、跑完記「完成」、發「任務完成」通知；不靠視窗',
      run?.status === 'done' &&
        !!th &&
        /^自動測試任務（\d+\/\d+）$/.test(th.title) &&
        th.task?.id === task.id &&
        !!note,
      { 執行紀錄: run, 對話標題: th?.title, 通知: note?.title },
    );
  }

  // 19-4. 對話中建立任務（09 §19 步驟 4）：助理叫 createTask → 畫面上的「建立任務」卡帶出內容（讀確認機制送來的，不是工具的原始參數；
  // 12/01 使用者試用時卡片沒帶出內容，單元測試沒測到畫面接起來這段）→ 按「建立」才存
  {
    const args = {
      name: '每週整理',
      schedule: 'weekly',
      time: '16:00',
      weekdays: [5],
      action: 'run',
      text: '整理這週的週報',
    };
    type Card = { kind?: string; time?: string; days?: string[]; what?: string; text?: string };
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const before = ctx.tasks.listFor(pid).length;
    const page0 = await t.js<string>("document.querySelector('.settings') ? '設定頁' : '對話頁'");
    // 自動測試的主視窗一直停在設定精靈（前面都不靠畫面）：結束精靈、重新載入，對話頁才會畫出回答和卡片
    await t.call('app.finishOnboarding()');
    ctx.win.webContents.reload();
    await t.ready();
    const r = await t.send(script([{ name: 'createTask', args }]));
    created.add(r.threadId);
    const t0 = Date.now();
    let card = null as Card | null;
    while (!card && Date.now() - t0 < 10_000) {
      card = await t.js<Card | null>(`(() => {
        const c = document.querySelector('.tkdraft');
        if (!c) return null;
        return {
          kind: c.querySelector('[aria-label="重複"] button.on')?.textContent,
          time: c.querySelector('.pkfld[aria-label="時間"]')?.textContent?.trim(),
          days: [...c.querySelectorAll('.days button.on')].map((b) => b.textContent),
          what: c.querySelector('[aria-label="做什麼"] button.on')?.textContent,
          text: c.querySelector('textarea')?.value,
        };
      })()`);
      if (!card) await wait(100);
    }
    // 找不到卡片：記下畫面當時的樣子（看的是哪個對話、有哪些步驟和卡片），再把確認回掉，不拖累後面的檢查
    const seen = card
      ? null
      : await t.js<unknown>(`(() => ({
          steps: [...document.querySelectorAll('.st .nm')].map((x) => x.textContent),
          cards: [...document.querySelectorAll('.card')].map((x) => x.className),
          title: document.querySelector('.chd b, header b')?.textContent ?? null,
          text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300),
          u: [...document.querySelectorAll('.u')].map((x) => x.textContent).slice(-3),
        }))()`);
    const current = await t.call<string | null>('threads.getCurrent()');
    if (card) await t.js(`document.querySelector('.tkdraft .btn.pri')?.click()`);
    else {
      const ask = (await t.eventsOf(r.runId)).find((e) => e.type === 'approvalRequired');
      if (ask?.type === 'approvalRequired')
        await t.call(`chat.respondApproval(${JSON.stringify(ask.toolCallId)}, 'deny')`);
    }
    await t.untilFinish(r.runId);
    const saved = ctx.tasks.listFor(pid).find((x) => x.name === '每週整理');
    // 建好之後問助理：「查看提醒和任務」要查得到這個任務（2026-12-01 使用者問「有哪些任務」，查詢工具只回單次提醒）
    const listed = saved ? results((await runWith(script([{ name: 'listReminders', args: {} }]))).ev)[0] : undefined;
    const inList = ((listed?.reminders ?? []) as { id: string; type?: string; time?: string }[]).find(
      (x) => x.id === saved?.id,
    );
    if (saved) ctx.tasks.remove(saved.id, pid);
    check(
      '19-4b. 建好的任務，助理用「查看提醒和任務」查得到（類型「任務」、時間「每週五 16:00」）',
      inList?.type === '任務' && inList.time === '每週五 16:00',
      { 查到: inList ?? listed },
    );
    check(
      '19-4. 對話中建立任務：「建立任務」卡帶出內容（每週五 16:00、讓助理做事、指令），按「建立」才存',
      card?.kind === '每週' &&
        card.time === '16:00' &&
        JSON.stringify(card.days) === '["五"]' &&
        card.what === '讓助理做事' &&
        card.text === '整理這週的週報' &&
        !!saved &&
        saved.trigger.kind === 'weekly' &&
        ctx.tasks.listFor(pid).length === before,
      { 卡片: card, 存了: saved?.trigger, 畫面: seen, 目前的對話是這次的: current === r.threadId, 送出前在: page0 },
    );
  }

  // 19-5. 任務卡（09 §19 決定 ⑤）：手動的任務用 chat.send 帶任務 ID、不寫補充 → 提問是「執行「名稱」」、
  // 主視窗畫面上回答最上面「執行任務：名稱」、執行紀錄記「完成」、重開對話讀得回來
  {
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const card = ctx.tasks.save(pid, null, {
      name: '卡片測試',
      trigger: { kind: 'manual' },
      action: { kind: 'run', prompt: '任務卡的指令' },
    });
    const r = await t.call<{ runId: string; threadId: string }>(
      `chat.send(${JSON.stringify({ text: '', task: card.id })})`,
    );
    created.add(r.threadId);
    await t.untilFinish(r.runId);
    await wait(300);
    const line = await t.js<string | null>(
      `[...document.querySelectorAll('.think .th0 span')].map((x) => x.textContent).find((x) => x.startsWith('執行任務：')) ?? null`,
    );
    const msgs = await t.call<{ role: string; text: string; taskCard?: { name: string } }[]>(
      `threads.get(${JSON.stringify(r.threadId)})`,
    );
    const run = ctx.tasks.get(card.id)?.runs?.[0];
    ctx.tasks.remove(card.id, pid);
    check(
      '19-5. 任務卡：在目前的對話裡跑，提問「執行「名稱」」、畫面上「執行任務：名稱」、記一筆完成、重開對話讀得回來',
      msgs[0]?.text === '執行「卡片測試」' &&
        line === '執行任務：卡片測試' &&
        run?.status === 'done' &&
        run.threadId === r.threadId &&
        msgs.find((m) => m.role === 'assistant')?.taskCard?.name === '卡片測試',
      { 提問: msgs[0]?.text, 畫面: line, 執行紀錄: run, 紀錄裡: msgs.find((m) => m.role === 'assistant')?.taskCard },
    );
  }

  // 收尾：刪掉這段的對話；留一個「關掉 App 時還沒到點」的提醒，重開後檢查「錯過」（phaseRestart）
  const rm = await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '關掉時還沒到' } }]));
  ctx.scheduler.stop(); // 這次不讓它響
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  void rm;
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
  await wait(1_600);
}

/** 重開後要接回的、還在等確認的回答（第一次跑留下，重開後檢查，09 §21） */
const PENDING_FILE = 'selftest-pending.json';

/** 09 §21：確認改用 Mastra 原生的暫停 / 接回——Agent 重新啟動接得回來；暫停中資料庫沒有金鑰；留一個給 App 重開後接回 */
async function phaseConfirm(ctx: Ctx, t: Tools, check: Check) {
  const prev = await t.call<string | null>('threads.getCurrent()');
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-confirm-')));
  await t.call(`folders.add(${JSON.stringify(ws)})`);
  // 建資料夾：Workspace 原生的 mkdir（09 §24），路徑是樹裡的（授權資料夾掛在 /資料夾名稱）
  const mkdir = (p: string) =>
    `TOOLCALLS ${JSON.stringify([{ name: 'mastra_workspace_mkdir', args: { path: `/${path.basename(ws)}/${path.basename(p)}` } }])}`;
  const until = async (ok: () => Promise<boolean>, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await ok()) return true;
      await wait(100);
    }
    return false;
  };
  const askOf = async (runId: string) => {
    const live = await t.call<{ events: ChatEvent[] }[]>('chat.live()');
    const ev = live.flatMap((r) => r.events).filter((e) => e.runId === runId);
    const last = ev.at(-1);
    return last?.type === 'approvalRequired' ? last : null;
  };

  // 21-1. 等確認時 Agent 重新啟動：回答沒有被收尾，確認卡還在；允許後接著完成
  await t.call('threads.setCurrent(null)');
  const a = path.join(ws, '重新啟動後');
  const r1 = await t.send(mkdir(a));
  const waited = await until(async () => !!(await askOf(r1.runId)));
  await t.call('app.restartAgent()');
  await t.untilStatus('running', 15_000);
  await wait(1_000);
  const still = await askOf(r1.runId);
  if (still) await t.call(`chat.respondApproval(${JSON.stringify(still.toolCallId)}, 'allow')`);
  const ev1 = await t.untilFinish(r1.runId, 30_000);
  check(
    '21-1. 等確認時 Agent 重新啟動：回答沒被收尾、確認卡還在；允許後接著完成（09 §21）',
    waited &&
      !!still &&
      ev1.at(-1)?.type === 'finish' &&
      (ev1.at(-1) as { reason?: string }).reason === 'complete' &&
      fs.existsSync(a),
    {
      等到確認: waited,
      重新啟動後還在: !!still,
      結束: (ev1.at(-1) as { reason?: string })?.reason,
      建好: fs.existsSync(a),
    },
  );
  await t.call(`threads.delete(${JSON.stringify(r1.threadId)})`).catch(() => {});

  // 21-2. 暫停中：資料庫和設定檔裡都找不到 Key（Mastra 暫停時會存 requestContext，技術驗證 21 第 3 段）；留給重開後接回
  await t.call('threads.setCurrent(null)');
  const b = path.join(ws, '重開後');
  const r2 = await t.send(mkdir(b));
  const parked = await until(async () => !!(await askOf(r2.runId)));
  await wait(500);
  const hits: string[] = [];
  const unreadable: string[] = [];
  const read = (p: string) => {
    try {
      if (fs.readFileSync(p).includes(Buffer.from(KEY))) hits.push(path.relative(ctx.userData, p));
    } catch {
      unreadable.push(path.relative(ctx.userData, p));
    }
  };
  const scan = (dir: string) => {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      if (fs.statSync(p).isDirectory()) scan(p);
      else read(p);
    }
  };
  // App 自己的資料：Agent 的資料庫（data）和最上層的設定檔（Chromium 自己的快取、Local Storage 正被鎖著，也不會有 Key）
  scan(path.join(ctx.userData, 'data'));
  for (const n of fs.readdirSync(ctx.userData))
    if (fs.statSync(path.join(ctx.userData, n)).isFile()) read(path.join(ctx.userData, n));
  const dbRead = !unreadable.some((x) => x.includes('assistant.db'));
  check(
    '21-2. 暫停等確認中：資料庫和設定檔裡都找不到 Key（09 §21）',
    parked && hits.length === 0 && dbRead && unreadable.length === 0,
    {
      暫停: parked,
      找到: hits,
      讀不到: unreadable,
    },
  );
  fs.writeFileSync(
    path.join(ctx.userData, PENDING_FILE),
    JSON.stringify({ threadId: r2.threadId, runId: r2.runId, path: b }),
  );
  await t.call(`threads.setCurrent(${JSON.stringify(prev)})`);
}

/** 第 6a 階段：懸浮球本身（09 §10、提案-懸浮球 §1、§4、§5） */
async function phaseBall(ctx: Ctx, t: Tools, check: Check) {
  const bw = ctx.ball.win!;
  const bjs = <T>(code: string) => bw.webContents.executeJavaScript(code, true) as Promise<T>;
  const t0 = Date.now();
  while (bw.webContents.isLoading() && Date.now() - t0 < 10_000) await wait(100);
  await wait(500);
  // 前面的提醒測試讓球在跳：先停下來；最後把目前的對話設回來（重開後的檢查要用）
  ctx.ball.stopAlert();
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const stateOf = () => bjs<string>(`document.querySelector('[data-state]')?.dataset.state ?? ''`);
  const classOf = () => bjs<string>(`document.querySelector('[data-state]')?.className ?? ''`);

  // 前一段最後的回答播的「完成」等它播完
  for (let i = 0; i < 40 && (await stateOf()) !== 'idle'; i++) await wait(100);
  // 6a-1. 球的視窗：置頂；主視窗不能呼叫 ball.*（「不在工作列」Electron 沒有讀取的方法，只在建立時設定，這裡不檢查）
  const fromMain = await t.callErr('ball.getView()');
  const fromBall = await bjs<string>(`${API}.ball.getView().then(() => '', (e) => e.message)`);
  check(
    '6a-1. 懸浮球視窗：置頂；主視窗不能呼叫 ball.*，球的視窗可以；出現的動畫播完就拿掉',
    bw.isAlwaysOnTop() &&
      /不允許/.test(fromMain) &&
      fromBall === '' &&
      (await stateOf()) === 'idle' &&
      // 出現的動畫播完要拿掉，不然換狀態時又滾一次（使用者錄到的左右橫移）
      !(await classOf()).includes('appear'),
    { 主視窗: fromMain, 球: fromBall || '可以', 狀態: await stateOf() },
  );

  // 6a-2. 跟著回答：工作中 → 完成 → 約 2.4 秒後待機
  await t.call('threads.setCurrent(null)');
  const r = await t.send('慢慢回答，球的狀態');
  await wait(300);
  const during = await stateOf();
  await t.untilFinish(r.runId);
  await wait(150);
  const after = await stateOf();
  await wait(2_600);
  const later = await stateOf();
  await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
  check(
    '6a-2. 球跟著回答：工作中 → 完成 → 約 2.4 秒後待機',
    during === 'work' && after === 'done' && later === 'idle',
    {
      回答中: during,
      結束: after,
      之後: later,
    },
  );

  // 6a-3. 主視窗打開 → 偷看（滑到最近的邊緣）；關掉 → 回原位
  const home = ctx.ball.state().at;
  ctx.ball.setMainOpen(true);
  await wait(700);
  const pk = ctx.ball.state();
  const pkCls = await classOf();
  ctx.ball.setMainOpen(false);
  await wait(700);
  const back = ctx.ball.state();
  check(
    '6a-3. 主視窗打開：球滑到最近的螢幕邊緣偷看；關掉：回原位',
    !!pk.peeking &&
      Math.abs(pk.at.x - home.x) > 20 &&
      pkCls.includes('peek-') &&
      back.peeking === null &&
      Math.round(back.at.x) === Math.round(home.x) &&
      Math.round(back.at.y) === Math.round(home.y),
    { 原位: home, 偷看: pk.at, 邊: pk.peeking, 回來: back.at },
  );

  // 6a-4. 提醒到點：一直跳；點球停下
  ctx.ball.alert();
  await wait(200);
  const jumping = await stateOf();
  await bjs(`${API}.ball.click()`);
  await wait(200);
  const stopped = await stateOf();
  // 點了也展開小面板（另一個視窗，09 §18）；小面板的視窗才能呼叫 panel.*，球的不行
  const pw = ctx.ball.panelWin!;
  const panelShown = ctx.ball.state().panel && pw.isVisible();
  const panelFromBall = await bjs<string>(`${API}.panel.requestClose().then(() => '', (e) => e.message)`);
  ctx.ball.closePanel(true);
  await wait(200);
  check(
    '6a-4. 提醒到點：球一直跳；點球就停、展開小面板（另一個視窗）；球的視窗不能呼叫 panel.*',
    jumping === 'alert' &&
      stopped === 'idle' &&
      panelShown &&
      /不允許/.test(panelFromBall) &&
      !ctx.ball.state().panel &&
      !pw.isVisible(),
    { 到點: jumping, 點了: stopped, 面板展開: panelShown, 球呼叫panel: panelFromBall, 收起後: ctx.ball.state().panel },
  );

  // 6c-1. 其他 App 全螢幕時自動隱藏：偵測有在跑（讀得到最前面的視窗）、藏起來 → 滾回來的流程正常。
  // 不用「開一個全螢幕視窗」測：使用者正在用電腦時，Windows 不讓背景的程式搶到最前面，測試視窗不會是前景（2026-11-27 試過）；真的全螢幕交給使用者試
  if (process.platform === 'win32') {
    const until = async (ok: () => boolean, ms: number) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (ok()) return Date.now() - t0;
        await wait(100);
      }
      return null;
    };
    await wait(700);
    const seen = ctx.fsLast() as { cls?: string } | null;
    ctx.fsPause(true);
    ctx.ball.setFsHidden(true);
    const hidMs = await until(() => !ctx.ball.state().visible, 4_000);
    ctx.ball.setFsHidden(false);
    const backMs = await until(() => ctx.ball.state().visible, 5_000);
    ctx.fsPause(false);
    check(
      '6c-1. 全螢幕偵測有在跑；全螢幕時球播完隱藏動畫藏起來，離開時滾回來',
      ctx.fsDetectOk && !!seen?.cls && hidMs !== null && backMs !== null,
      { 偵測載入: ctx.fsDetectOk, 最前面的視窗: seen?.cls, 藏起來毫秒: hidMs, 回來毫秒: backMs },
    );
    await wait(1_500);
  }

  // 6a-7. 藏起再顯示幾次之後：真的畫在螢幕上、收得到滑鼠。
  // 技術驗證 22：backgroundThrottling: false 會讓 Chromium 接滑鼠的子視窗一直藏著（11/27 起點不到）；拿掉之後 hide 再 showInactive 畫面是空的
  // （2026-12-01），所以球藏起來就關掉、出現時重建。點不點得到用 Windows API 看子視窗（假的滑鼠事件不經過 Windows，量不到）；畫面用螢幕擷取量
  if (process.platform === 'win32') {
    const shown = async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 8_000 && ctx.ball.state().vis !== 'shown') await wait(100);
      return ctx.ball.state().vis === 'shown';
    };
    const painted: number[] = [];
    for (let i = 0; i < 3; i++) {
      ctx.ball.setHidden(true);
      await wait(1_600);
      ctx.ball.setHidden(false);
      await shown();
      await wait(300);
      painted.push(await paintedPixels(ctx.ball.win!, '.body'));
    }
    const bwin = ctx.ball.win!;
    const pwin = ctx.ball.panelWin!;
    const child = inputChildVisible(bwin);
    check(
      '6a-7. 球藏起再顯示 3 次：每次都真的畫在螢幕上、接滑鼠的子視窗還在（點得到）；兩個視窗都沒關掉 backgroundThrottling',
      painted.every((n) => n > 500) &&
        child === true &&
        ctx.ball.state().visible &&
        bwin.webContents.getBackgroundThrottling() &&
        pwin.webContents.getBackgroundThrottling(),
      { 洋紅像素: painted, 子視窗顯示: child, 狀態: ctx.ball.state() },
    );
  }

  // 6b：09 §20 的情境（小面板開關、頁面重新載入、拖動、螢幕變更），小面板有沒有真的畫在螢幕上用螢幕擷取量（決定 ⑥）
  if (process.platform === 'win32') {
    const until = async (ok: () => boolean, ms = 8_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms && !ok()) await wait(100);
      return ok();
    };
    const ballJs = (code: string) => ctx.ball.win!.webContents.executeJavaScript(code, true) as Promise<unknown>;
    const clickBall = () => ballJs(`${API}.ball.click()`);
    const phase = () => ctx.ball.state().panelPhase;
    const pw = () => ctx.ball.panelWin!;
    /** 展開好了（伸縮動畫約 0.75 秒）再量小面板畫在螢幕上的像素 */
    const openAndMeasure = async () => {
      const ok = await until(() => phase() === 'open');
      await wait(900);
      return ok ? await paintedPixels(pw(), '.pnl') : -1;
    };
    const closeIt = async () => {
      if (phase() !== 'closed') await clickBall();
      return (await until(() => phase() === 'closed')) && !pw().isVisible();
    };

    // 6b-1. 開關 5 次：每次展開都真的畫在螢幕上、收起後視窗藏起來（12/01 兩次「開著卻透明」）。
    // 量的是螢幕擷取：沒畫出來的那次記下小面板視窗的狀態，分得出是被別的視窗蓋住，還是又「開著卻透明」（2026-12-03）
    const px: number[] = [];
    const notPainted: unknown[] = [];
    let hid = true;
    for (let i = 0; i < 5; i++) {
      await clickBall();
      const n = await openAndMeasure();
      px.push(n);
      if (n <= 5_000)
        notPainted.push({
          第幾次: i + 1,
          狀態: phase(),
          顯示: pw().isVisible(),
          最上層: pw().isAlwaysOnTop(),
          不透明度: pw().getOpacity(),
          位置: pw().getBounds(),
          焦點視窗: BrowserWindow.getFocusedWindow()?.getTitle() ?? '（不是這個 App 的視窗）',
        });
      hid = (await closeIt()) && hid;
    }
    check('6b-1. 小面板開關 5 次：每次展開都真的畫在螢幕上，收起後視窗藏起來', px.every((n) => n > 5_000) && hid, {
      洋紅像素: px,
      收起: hid,
      ...(notPainted.length ? { 沒畫出來時: notPainted } : {}),
    });

    // 6b-2. 小面板的頁面重新載入中點球（#1）：載入好才送展開，回報了才算開著，畫在螢幕上
    pw().webContents.reload();
    await clickBall();
    const during = phase();
    const px2 = await openAndMeasure();
    const closed2 = await closeIt();
    check('6b-2. 小面板頁面重新載入中點球：載入好才展開、畫在螢幕上', during === 'opening' && px2 > 5_000 && closed2, {
      點的時候: during,
      洋紅像素: px2,
    });

    // 6b-3. 球的頁面重新載入後點（#3）：狀態從 Main 拿，點得開
    ctx.ball.win!.webContents.reload();
    await until(() => !ctx.ball.win!.webContents.isLoading());
    await wait(500);
    await clickBall();
    const px3 = await openAndMeasure();
    const closed3 = await closeIt();
    check('6b-3. 球的頁面重新載入後點：小面板展開、畫在螢幕上', px3 > 5_000 && closed3, { 洋紅像素: px3 });

    // 6b-4. 小面板開著時拖球（#4）：先收起再拖；放開後球停著（放開那一刻的位置＝0.5 秒後的位置）。
    // 拖動中球跟著電腦真正的游標走：測試時有人動滑鼠，球會被拖到別的地方、記成新位置（正確行為），
    // 所以不跟拖之前的原位比（2026-12-03：使用者同時在用電腦，三次失敗都是這樣）
    const home = ctx.ball.state().home;
    await clickBall();
    await until(() => phase() === 'open');
    await ballJs(`${API}.ball.press(true).then(() => ${API}.ball.dragStart())`);
    const phase4 = phase();
    await wait(200);
    await ballJs(`${API}.ball.dragEnd().then(() => ${API}.ball.press(false))`);
    const released = ctx.ball.state().at;
    await wait(500);
    const st4 = ctx.ball.state();
    check(
      '6b-4. 小面板開著時拖球：先收起小面板；放開後球停著，沒有被偷看或滑動搶著搬',
      phase4 === 'closed' && !pw().isVisible() && Math.hypot(st4.at.x - released.x, st4.at.y - released.y) < 2,
      { 拖的時候: phase4, 原位: home, 放開時: released, 放開後: st4.at },
    );

    // 6b-5. 主視窗開著時（偷看中）按住球沒移動就放開：不算拖動（畫面要移動超過 4px 才開始拖），球留在偷看的位置；主視窗關掉後回原位
    ctx.ball.setMainOpen(true);
    await until(() => !!ctx.ball.state().peeking);
    await wait(600);
    const peekAt = ctx.ball.state().at;
    await ballJs(`${API}.ball.press(true)`);
    await wait(300);
    await ballJs(`${API}.ball.press(false)`);
    await wait(600);
    const st5 = ctx.ball.state();
    ctx.ball.setMainOpen(false);
    await wait(700);
    const back5 = ctx.ball.state();
    check(
      '6b-5. 偷看中按住球沒移動就放開：還在偷看的位置；主視窗關掉後回原位',
      !!st5.peeking &&
        Math.hypot(st5.at.x - peekAt.x, st5.at.y - peekAt.y) < 2 &&
        !back5.peeking &&
        Math.hypot(back5.at.x - back5.home.x, back5.at.y - back5.home.y) < 2,
      { 偷看: peekAt, 放開後: st5.at, 回原位: back5.at },
    );

    // 6b-6. 小面板開著時螢幕設定變了（#8）：小面板不收起、搬到該在的位置，照樣畫在螢幕上
    await clickBall();
    await until(() => phase() === 'open');
    ctx.ball.refreshDisplays();
    await wait(300);
    const phase6 = phase();
    const px6 = await openAndMeasure();
    const closed6 = await closeIt();
    check('6b-6. 小面板開著時螢幕設定變了：小面板不收起、照樣畫在螢幕上', phase6 === 'open' && px6 > 5_000 && closed6, {
      之後: phase6,
      洋紅像素: px6,
    });
  }

  // 6b-7、6b-8：球是小面板的子視窗（2026-12-02：一開始打字，Windows 就把小面板排到球前面）
  if (process.platform === 'win32') {
    const until = async (ok: () => boolean, ms = 8_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms && !ok()) await wait(100);
      return ok();
    };
    const clickBall = () =>
      ctx.ball.win!.webContents.executeJavaScript(`${API}.ball.click()`, true) as Promise<unknown>;
    const phase = () => ctx.ball.state().panelPhase;

    // 6b-7. 小面板展開後被 Windows 排到最前面（打字、拿焦點時會這樣）：球還是在小面板前面
    await clickBall();
    await until(() => phase() === 'open');
    await wait(400);
    const above1 = windowAbove(ctx.ball.win!, ctx.ball.panelWin!);
    ctx.ball.panelWin!.moveTop();
    ctx.ball.panelWin!.focus();
    await wait(400);
    const above2 = windowAbove(ctx.ball.win!, ctx.ball.panelWin!);
    await clickBall();
    await until(() => phase() === 'closed');
    check(
      '6b-7. 球在小面板前面；小面板被排到最前面之後還是（子視窗）；小面板收起時球照樣看得到',
      above1 && above2 && ctx.ball.win!.getParentWindow() === ctx.ball.panelWin && ctx.ball.state().visible,
      { 展開後: above1, 小面板被排到最前面後: above2 },
    );

    // 6b-8. 小面板的頁面當掉：小面板重建，球（子視窗會一起被關掉）也重建、滾出來、畫在螢幕上，點得開新的小面板
    const oldPanel = ctx.ball.panelWin!;
    oldPanel.webContents.forcefullyCrashRenderer();
    const back = await until(
      () => !!ctx.ball.panelWin && ctx.ball.panelWin !== oldPanel && !!ctx.ball.win && ctx.ball.state().vis === 'shown',
      12_000,
    );
    await until(() => !ctx.ball.panelWin!.webContents.isLoading());
    await wait(500);
    const px8 = back ? await paintedPixels(ctx.ball.win!, '.body') : -1;
    const child8 = back && ctx.ball.win!.getParentWindow() === ctx.ball.panelWin;
    if (back) await clickBall();
    const open8 = back && (await until(() => phase() === 'open'));
    if (open8) {
      await clickBall();
      await until(() => phase() === 'closed');
    }
    check(
      '6b-8. 小面板的頁面當掉：兩個視窗都重建，球畫在螢幕上、還是小面板的子視窗，點得開',
      back && px8 > 500 && child8 && open8,
      {
        重建: back,
        洋紅像素: px8,
        子視窗: child8,
        點得開: open8,
      },
    );
  }

  // 6a-9～6a-12. 懸浮球造型（09 §22）：出現條件的原文只在本機的 docs/private/ball-phrases.json（不進 git），沒有就跳過這幾項
  const phraseFile = path.resolve(import.meta.dirname, '../../../../docs/private/ball-phrases.json');
  const phrases = fs.existsSync(phraseFile)
    ? (JSON.parse(fs.readFileSync(phraseFile, 'utf8')) as Record<string, string>)
    : null;
  // 球的視窗可能在 6b-8 被重建過：用現在的那個
  const bjsNow = <T>(code: string) => ctx.ball.win!.webContents.executeJavaScript(code, true) as Promise<T>;
  const skinClass = () => bjsNow<string>(`document.querySelector('[data-state]')?.className ?? ''`);
  const swapping = (cls: string) => bjsNow<boolean>(`!!document.querySelector('.${cls}')`);
  const skinNow = async () => (await t.call<{ ballSkin?: string }>('profiles.getCurrent()')).ballSkin;
  if (!phrases?.xiaoai || !phrases.halo) {
    for (const n of ['6a-9', '6a-10', '6a-11', '6a-12'])
      check(`${n}. 懸浮球造型（略過：本機沒有 docs/private/ball-phrases.json）`, true);
  } else {
    const say = (text: string) => t.call<boolean>(`app.trySkinPhrase(${JSON.stringify(text)})`);

    // 6a-9. Main 比對出現條件、換過去（吸掉、吐出的動畫，約 6.8 秒）、設定記住、記成解開的、系統匣有造型的圖；
    //       沒解開的造型畫面拿不到；再說一次換回白球（輸入框先篩：ballPhraseCandidate 的單元測試）
    const near = await say(phrases.xiaoai.slice(0, -1));
    const toX = await say(phrases.xiaoai);
    await wait(400);
    const swapPlayed = await swapping('swapbox');
    await wait(7_000);
    const xClass = await skinClass();
    const xSet = {
      ballSkin: await skinNow(),
      unlockedSkins: (await t.call<{ unlockedSkins?: string[] }>('app.getSettings()')).unlockedSkins,
    };
    const seen = await t.call<{ current: string; skins: { id: string }[] }>('app.ballSkins()');
    const toB = await say(phrases.xiaoai);
    await wait(7_400);
    const bClass = await skinClass();
    const bSaved = await skinNow();
    check(
      '6a-9. 懸浮球造型：換過去（播換造型的動畫）、設定記住、記成解開的、沒解開的拿不到、系統匣有造型的圖；再說一次換回白球',
      !near &&
        toX &&
        swapPlayed &&
        / xiaoai\b/.test(xClass) &&
        xSet.ballSkin === 'xiaoai' &&
        (xSet.unlockedSkins ?? []).includes('xiaoai') &&
        seen.current === 'xiaoai' &&
        seen.skins.map((x) => x.id).join() === 'xiaoai' &&
        ctx.traySkinsOk &&
        toB &&
        !/xiaoai/.test(bClass) &&
        bSaved === undefined,
      {
        差一個字: near,
        換過去: toX,
        播動畫: swapPlayed,
        class: xClass,
        存檔: xSet,
        畫面拿得到: seen.skins.map((x) => x.id),
        造型系統匣圖: ctx.traySkinsOk,
        換回: toB,
        白球的class: bClass,
        換回後存的: bSaved ?? '（沒有）',
        畫面目前: seen.current,
      },
    );

    // 6a-10. 另一個造型：換過去（降下來套上的動畫）、設定記住；再說一次回白球（飛走的動畫）
    const toH = await say(phrases.halo);
    await wait(400);
    const hIn = await swapping('hswap');
    await wait(2_600);
    const hClass = await skinClass();
    const hSaved = await skinNow();
    const toB2 = await say(phrases.halo);
    await wait(400);
    const hOut = await swapping('hswap');
    await wait(2_600);
    const b2Class = await skinClass();
    check(
      '6a-10. 另一個造型：換過去（播動畫）、設定記住；再說一次回白球（播動畫）',
      toH &&
        hIn &&
        / halo\b/.test(hClass) &&
        /\btablet\b/.test(hClass) &&
        hSaved === 'halo' &&
        toB2 &&
        hOut &&
        !/halo|tablet/.test(b2Class) &&
        (await skinNow()) === undefined,
      {
        換過去: toH,
        播動畫: hIn,
        class: hClass,
        存檔: hSaved,
        換回: toB2,
        換回的動畫: hOut,
        白球的class: b2Class,
        最後存的: (await skinNow()) ?? '（沒有）',
      },
    );

    // 6a-11. 設定頁「助理設定」的懸浮球造型：縮圖是白球＋解開的（名字是造型包裡的 name，不是說的那句）；
    //        點縮圖換造型（球跟著換）；沒解開的選不到；重新載入
    const seen2 = await t.call<{ skins: { id: string; label: string; name?: string }[] }>('app.ballSkins()');
    const labels = Object.fromEntries(seen2.skins.map((x) => [x.id, x.label]));
    await t.js(`document.querySelector('.side .foot')?.click(); true`);
    await wait(300);
    const navOk = await t.js<boolean>(
      `(() => { const b = [...document.querySelectorAll('.scat .item')].find((x) => x.textContent.includes('助理設定')); b?.click(); return !!b; })()`,
    );
    await wait(400);
    const tiles = await t.js<string[]>(`[...document.querySelectorAll('.skins .sk .nm')].map((x) => x.textContent)`);
    // 用名字那一格找（縮圖裡的造型 SVG 也有文字節點）
    await t.js(
      `[...document.querySelectorAll('.skins .sk')].find((x) => x.querySelector('.nm')?.textContent === ${JSON.stringify(labels.xiaoai ?? '')})?.click(); true`,
    );
    await wait(7_400);
    const picked = await skinNow();
    const pickedClass = await skinClass();
    const locked = await t.call<string>(`app.setBallSkin('halo-alt')`).then(
      () => 'ok',
      (e: unknown) => String(e),
    );
    await t.call<string>(`app.setBallSkin('ball')`);
    await wait(7_400);
    const reload = await t.call<unknown>('app.reloadSkins()').then(
      () => 'ok',
      (e: unknown) => String(e),
    );
    await t.js(`document.querySelector('.scat .foot')?.click(); true`);
    check(
      '6a-11. 設定頁的懸浮球造型：在助理設定頁、縮圖是白球和解開的（名字是造型包裡的）、點縮圖換造型、沒解開的選不到、重新載入',
      navOk &&
        seen2.skins.every((x) => !!x.name && x.label === x.name) &&
        labels.xiaoai !== phrases.xiaoai &&
        tiles.join() === ['白球', ...seen2.skins.map((x) => x.label)].join() &&
        picked === 'xiaoai' &&
        / xiaoai\b/.test(pickedClass) &&
        locked !== 'ok' &&
        reload === 'ok' &&
        (await skinNow()) === undefined,
      {
        助理設定頁: navOk,
        縮圖數: tiles.length,
        點了之後: picked,
        球的class: pickedClass,
        沒解開的: locked,
        重新載入: reload,
      },
    );

    // 6a-12. 每個個人檔案一個造型（2026-12-03）：換到另一個個人檔案，球換成它的（白球）；換回來，球換回原本的（播動畫）；
    //        解開的造型兩個個人檔案都拿得到
    await t.call(`app.setBallSkin('halo')`);
    await wait(3_000);
    const pa = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const pb = await t.call<string>(
      `profiles.create(${JSON.stringify({ name: '造型測試', type: 'other', color: 'orange' })})`,
    );
    await t.call(`profiles.setCurrent(${JSON.stringify(pb)})`);
    await wait(400);
    const outPlayed = await swapping('hswap');
    await wait(2_600);
    const bView = await t.call<{ current: string; skins: { id: string }[] }>('app.ballSkins()');
    const bCls = await skinClass();
    await t.call(`profiles.setCurrent(${JSON.stringify(pa)})`);
    await wait(400);
    const inPlayed = await swapping('hswap');
    await wait(2_600);
    const aView = await t.call<{ current: string }>('app.ballSkins()');
    const aCls = await skinClass();
    // 收拾：回白球、刪掉測試用的個人檔案
    await t.call(`app.setBallSkin('ball')`);
    await wait(3_000);
    await t.call(`profiles.delete(${JSON.stringify(pb)})`);
    check(
      '6a-12. 每個個人檔案一個造型：換個人檔案球跟著換（播動畫），新的個人檔案是白球；解開的造型共用',
      bView.current === 'ball' &&
        !/halo|tablet/.test(bCls) &&
        bView.skins.some((x) => x.id === 'halo') &&
        outPlayed &&
        aView.current === 'halo' &&
        / halo\b/.test(aCls) &&
        inPlayed &&
        (await skinNow()) === undefined,
      {
        另一個: { 目前: bView.current, class: bCls, 拿得到: bView.skins.map((x) => x.id), 動畫: outPlayed },
        換回來: { 目前: aView.current, class: aCls, 動畫: inPlayed },
      },
    );
  }

  // 6a-5. 系統匣隱藏：播完隱藏動畫才藏起來，設定記住（重開後檢查 6a-6）
  ctx.ball.setHidden(true);
  await wait(1_800);
  const st = await t.call<{ ballHidden?: boolean }>('app.getSettings()');
  check(
    '6a-5. 系統匣「隱藏懸浮球」：播完動畫後視窗藏起來，設定記住',
    !ctx.ball.state().visible && st.ballHidden === true,
    {
      看得到: ctx.ball.state().visible,
      設定: st.ballHidden,
    },
  );
}
