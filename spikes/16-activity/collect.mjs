// 技術驗證 16 第 1 段：收集電腦使用習慣（提案-電腦使用習慣 §4、§7）
// 每 3 秒讀一次前景視窗的「程式名稱、視窗標題」（Windows API，koffi，方法同 apps/desktop/src/main/fullscreen.ts）
// 閒置（沒有操作超過 IDLE_SEC）不算時間；黑名單直接丟掉；記憶體裡累計時間，每 FLUSH_MIN 分鐘存一次統計
// 統計存在 spikes/16-activity/data/<日期>.json（.gitignore 已排除 spikes/**/data/），不存流水帳
// 執行：在專案根目錄 node spikes/16-activity/collect.mjs [--flush-min 60]；Ctrl+C 停止（會先存檔）
//       node spikes/16-activity/collect.mjs --once   只讀一次目前的前景視窗（確認讀得到）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const POLL_MS = 3000;
const IDLE_SEC = 180;
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const FLUSH_MIN = arg('--flush-min', 60);
const DATA = path.join('spikes', '16-activity', 'data');

// ---- 黑名單（提案 §6）：程式名稱、標題關鍵字；命中就整筆丟掉，只記次數 ----
const BLOCK_APPS = ['1password', 'keepass', 'keepassxc', 'bitwarden', 'dashlane', 'lastpass', 'enpass', 'credentialuibroker', 'consent'];
const BLOCK_TITLE = [
  /inprivate/i, /incognito/i, /無痕/, /私密瀏覽/, /private browsing/i,
  /密碼/, /password/i, /passcode/i, /網路銀行/, /銀行/, /\bbank/i, /證券/,
  /\.env\b/i, /secret/i, /credential/i, /api[ _-]?key/i, /token/i,
];
// 不算使用的系統畫面
const SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'XamlExplorerHostIslandWindow', 'ForegroundStaging', 'MultitaskingViewFrame']);

// ---- Windows API ----
const koffi = createRequire(import.meta.url)('koffi');
const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const LASTINPUTINFO = koffi.struct('LASTINPUTINFO', { cbSize: 'uint32', dwTime: 'uint32' });
const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void* h, _Out_ uint8_t* buf, int n)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(void* h, _Out_ uint8_t* buf, int n)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void* h, _Out_ uint32* pid)');
const GetLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(_Inout_ LASTINPUTINFO* p)');
const GetTickCount = kernel32.func('uint32 __stdcall GetTickCount()');
const OpenProcess = kernel32.func('void* __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void* h, uint32 flags, _Out_ uint8_t* buf, _Inout_ uint32* size)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* h)');

const wstr = (fn, h, n = 512) => {
  const b = Buffer.alloc(n * 2);
  const len = fn(h, b, n);
  return b.toString('utf16le', 0, len * 2);
};
function appOf(hwnd) {
  const pid = [0];
  GetWindowThreadProcessId(hwnd, pid);
  const hp = OpenProcess(0x1000, false, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!hp) return '';
  try {
    const b = Buffer.alloc(1024);
    const size = [512];
    if (!QueryFullProcessImageNameW(hp, 0, b, size)) return '';
    return path.win32.basename(b.toString('utf16le', 0, size[0] * 2)).replace(/\.exe$/i, '');
  } finally {
    CloseHandle(hp);
  }
}
function idleSec() {
  const li = { cbSize: koffi.sizeof(LASTINPUTINFO), dwTime: 0 };
  GetLastInputInfo(li);
  return ((GetTickCount() - li.dwTime) >>> 0) / 1000;
}
function foreground() {
  const h = GetForegroundWindow();
  if (!h) return null;
  const cls = wstr(GetClassNameW, h, 256);
  if (SHELL_CLASSES.has(cls)) return null;
  return { app: appOf(h), title: wstr(GetWindowTextW, h).trim().slice(0, 200), cls };
}
const blocked = (w) => BLOCK_APPS.includes(w.app.toLowerCase()) || BLOCK_TITLE.some((r) => r.test(w.title));

if (process.argv.includes('--once')) {
  const w = foreground();
  console.log(w ? { app: w.app, 標題字數: w.title.length, 黑名單: blocked(w), 閒置秒數: idleSec() } : '沒有前景視窗');
  process.exit(0);
}

// ---- 記憶體統計 ----
const today = () => new Date().toLocaleDateString('sv-SE'); // 2026-11-30
let day = today();
let items = new Map(); // "app\ttitle" → 秒
let stats = { blocked: 0, idleSec: 0, samples: 0 };

function flush() {
  fs.mkdirSync(DATA, { recursive: true });
  const file = path.join(DATA, `${day}.json`);
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { day, items: [], blocked: 0, idleSec: 0, samples: 0 };
  const merged = new Map(old.items.map((i) => [`${i.app}\t${i.title}`, i.sec]));
  for (const [k, s] of items) merged.set(k, (merged.get(k) ?? 0) + s);
  const out = {
    day,
    items: [...merged].map(([k, sec]) => ({ app: k.split('\t')[0], title: k.split('\t')[1], sec })).sort((a, b) => b.sec - a.sec),
    blocked: old.blocked + stats.blocked,
    idleSec: old.idleSec + stats.idleSec,
    samples: old.samples + stats.samples,
  };
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`${new Date().toLocaleTimeString('sv-SE')} 存檔：${out.items.length} 項、${(fs.statSync(file).size / 1024).toFixed(1)} KB、黑名單丟掉 ${out.blocked} 次`);
  items = new Map();
  stats = { blocked: 0, idleSec: 0, samples: 0 };
}

const sec = POLL_MS / 1000;
setInterval(() => {
  if (today() !== day) {
    flush();
    day = today();
  }
  stats.samples++;
  if (idleSec() > IDLE_SEC) return void (stats.idleSec += sec);
  const w = foreground();
  if (!w || !w.app) return;
  if (blocked(w)) return void stats.blocked++;
  const k = `${w.app}\t${w.title}`;
  items.set(k, (items.get(k) ?? 0) + sec);
}, POLL_MS);
setInterval(flush, FLUSH_MIN * 60_000);
const stop = () => {
  flush();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log(`開始收集（每 ${sec} 秒一次、每 ${FLUSH_MIN} 分鐘存檔，Ctrl+C 停止）；不在畫面印出標題`);
