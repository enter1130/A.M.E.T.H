// 技術驗證 22 第 2 段：球的視窗縮小（160×140）＋「穿不穿過去」由 Main 判斷（09 §20 決定 ①③）
// - 球的視窗：透明、置頂、不搶焦點、預設滑鼠穿過去（不用 forward：不靠 Windows 的「穿過去還收得到移動」）
// - Main 每 40 毫秒讀游標位置：在球的圓裡（半徑 32）就接收滑鼠、不在就穿過去；按住 / 拖動中一直接收
// - 出現 / 消失：Main 照 App 的 rollInA 曲線移動視窗（130 DIP、1.3 秒、滾過頭再彈回；消失倒著走），畫面只播臉和身體的翻滾
// - 控制面板：藏起再顯示 ×20、播出現 / 消失、看紀錄（點擊、右鍵、拖動、拖檔案進來，只記事件和數量）
// 執行：在專案根目錄 npx electron spikes/22-ball-window/ball.cjs（先跑過 states.mjs）
// 環境變數：SPIKE_LOG=檔案（紀錄也寫進檔案）、SPIKE_AUTO=cycle（啟動後自動藏起再顯示）、SPIKE_N=次數、
//   SPIKE_NOTHROTTLE=1（重現：backgroundThrottling: false）、SPIKE_SHOW=show、SPIKE_NOIGNORE=1、SPIKE_FOCUSABLE=1（排除用）
const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
const fs = require('fs');
const path = require('path');

const W = 160,
  H = 140,
  BX = 80,
  BY = 70; // 球心在視窗裡的位置
const t0 = Date.now();
let ctl = null;
const log = (ev, data) => {
  const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${ev}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(line);
  if (process.env.SPIKE_LOG) fs.appendFileSync(process.env.SPIKE_LOG, line + '\n');
  if (ctl && !ctl.isDestroyed()) ctl.webContents.send('log', line);
};

let ball = null;
let at; // 球心（螢幕座標）
let interactive = false;
let pressed = false;
let drag = null;
let tween = null;
const stats = { 接收切換: 0, 點擊: 0, 右鍵: 0, 拖動: 0, 拖檔案進來: 0 };

const bounds = (c) => ({ x: Math.round(c.x - BX), y: Math.round(c.y - BY), width: W, height: H });
const place = (c) => {
  at = c;
  // 每次都連大小一起設：視窗有一部分在螢幕外時，Electron 換算大小會跑掉（只 setPosition 量到 194×140）
  const b = bounds(c);
  if (ball && !ball.isDestroyed()) ball.setBounds(b);
};
const setInteractive = (on) => {
  if (process.env.SPIKE_NOIGNORE || on === interactive || !ball || ball.isDestroyed()) return;
  interactive = on;
  ball.setIgnoreMouseEvents(!on);
  stats.接收切換++;
};

function createBall() {
  ball = new BrowserWindow({
    ...bounds(at),
    transparent: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    type: 'toolbar',
    hasShadow: false,
    focusable: !process.env.SPIKE_FOCUSABLE ? false : true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: !process.env.SPIKE_NOTHROTTLE } // 設成 false 會讓藏起再顯示後收不到滑鼠（技術驗證 22 結果）,
  });
  ball.setAlwaysOnTop(true, 'screen-saver');
  if (!process.env.SPIKE_NOIGNORE) ball.setIgnoreMouseEvents(true);
  interactive = !!process.env.SPIKE_NOIGNORE;
  ball.loadFile(path.join(__dirname, 'ball.html'), { query: { states: path.join(__dirname, 'states.json') } });
  ball.webContents.on('console-message', (e) => log('球的畫面', { level: e.level, msg: e.message }));
  ball.webContents.on('render-process-gone', (_e, d) => log('球的畫面當掉', d));
}

// 診斷：每秒記一次游標離球心多遠、收不收滑鼠、視窗在哪
setInterval(() => {
  if (!ball || ball.isDestroyed()) return;
  const p = screen.getCursorScreenPoint();
  log('狀態', {
    游標: p,
    球心: { x: Math.round(at.x), y: Math.round(at.y) },
    距離: Math.round(Math.hypot(p.x - at.x, p.y - at.y)),
    收滑鼠: interactive,
    看得到: ball.isVisible(),
    視窗: ball.getBounds(),
  });
}, 1000);

// ---- Main 判斷游標在不在球上（不靠畫面、不靠 forward） ----
setInterval(() => {
  if (!ball || ball.isDestroyed() || !ball.isVisible()) return;
  if (pressed || drag) return setInteractive(true);
  const p = screen.getCursorScreenPoint();
  setInteractive(Math.hypot(p.x - at.x, p.y - at.y) <= 32);
}, 40);

// ---- 出現 / 消失：Main 移動視窗，畫面播翻滾 ----
// 視窗的位移照 App ball.css 的 rollInA（1.3 秒）：0% 130px → 66.7% -6px（ease）→ 83.3% 3px（ease-out）→ 100% 0（ease）
// 消失是 reverse：同一條曲線倒著走（rollIn(1 - t)），跟 CSS 的 animation-direction: reverse 一樣
const ROLL_MS = 1300;
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  return (x) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const fx = ((ax * t + bx) * t + cx) * t - x;
      const d = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(fx) < 1e-5 || !d) break;
      t -= fx / d;
    }
    return ((ay * t + by) * t + cy) * t;
  };
}
const EASE = bezier(0.25, 0.1, 0.25, 1);
const EASE_OUT = bezier(0, 0, 0.58, 1);
const KEYS = [
  [0, 130, EASE],
  [0.667, -6, EASE_OUT],
  [0.833, 3, EASE],
  [1, 0],
];
function rollIn(p) {
  for (let i = 0; i < KEYS.length - 1; i++) {
    const [a, va, fn] = KEYS[i];
    const [b, vb] = KEYS[i + 1];
    if (p <= b) return va + (vb - va) * fn((p - a) / (b - a));
  }
  return 0;
}
/** 球心在 home，視窗偏移 offset(p)·dir，p 是 0→1 的進度 */
function roll(home, dir, offset, done) {
  if (tween) clearInterval(tween);
  const s = Date.now();
  const step = () => {
    const p = Math.min(1, (Date.now() - s) / ROLL_MS);
    place({ x: home.x + dir * offset(p), y: home.y });
    if (p >= 1) {
      clearInterval(tween);
      tween = null;
      done?.();
    }
  };
  step();
  tween = setInterval(step, 16);
}
const sideOf = () => {
  const d = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).bounds;
  return at.x >= d.x + d.width / 2 ? 1 : -1;
};
function appear() {
  const home = { ...at };
  const dir = sideOf();
  place({ x: home.x + dir * rollIn(0), y: home.y });
  if (process.env.SPIKE_SHOW === 'show') ball.show();
  else ball.showInactive();
  ball.webContents.send('roll', { visible: true, dir });
  roll(home, dir, rollIn, () => log('出現完成'));
}
function vanish(done) {
  const home = { ...at };
  const dir = sideOf();
  ball.webContents.send('roll', { visible: false, dir });
  roll(home, dir, (p) => rollIn(1 - p), () => {
    ball.hide();
    place(home);
    done?.();
  });
}

// ---- 畫面送來的 ----
ipcMain.on('down', () => {
  pressed = true;
});
ipcMain.on('dragStart', () => {
  if (tween) clearInterval(tween);
  const cur = screen.getCursorScreenPoint();
  const dx = cur.x - at.x,
    dy = cur.y - at.y;
  drag = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    place({ x: p.x - dx, y: p.y - dy });
  }, 16);
  stats.拖動++;
  log('開始拖');
});
ipcMain.on('up', (_e, kind) => {
  pressed = false;
  if (drag) {
    clearInterval(drag);
    drag = null;
    log('放開', { 球: { x: Math.round(at.x), y: Math.round(at.y) } });
  } else if (kind === 'click') {
    stats.點擊++;
    log('點擊', { 第幾次: stats.點擊 });
  }
});
ipcMain.on('menu', () => {
  stats.右鍵++;
  log('右鍵選單');
  Menu.buildFromTemplate([
    { label: '開啟主頁面', click: () => log('選單：開啟主頁面') },
    { label: '新對話', click: () => log('選單：新對話') },
    { label: '設定', click: () => log('選單：設定') },
  ]).popup({ window: ball });
});
ipcMain.on('drop', (_e, n) => {
  stats.拖檔案進來++;
  log('拖檔案進來', { 檔案數: n });
});

// ---- 控制面板 ----
ipcMain.on('ctl', async (_e, cmd) => {
  if (cmd === 'cycle') {
    log('開始：藏起再顯示 ×20（每次播完消失、出現）');
    for (let i = 0; i < Number(process.env.SPIKE_N || 20); i++) {
      await new Promise((r) => vanish(r));
      await new Promise((r) => setTimeout(r, 150));
      appear();
      await new Promise((r) => setTimeout(r, 1000));
    }
    log('藏起再顯示 ×20 完成：請點球、右鍵、拖動，看還有沒有反應');
  }
  if (cmd === 'appear') {
    if (ball.isVisible()) await new Promise((r) => vanish(r));
    appear();
  }
  if (cmd === 'vanish') vanish();
  if (cmd === 'stats') log('統計', stats);
});

app.whenReady().then(() => {
  const wa = screen.getPrimaryDisplay().workArea;
  at = { x: wa.x + wa.width - 24 - 30, y: wa.y + wa.height - 24 - 30 };
  createBall();
  ball.webContents.once('did-finish-load', () => {
    appear();
    log('球出現在右下角；Main 每 40 毫秒判斷游標在不在球上');
    if (process.env.SPIKE_AUTO === 'cycle') setTimeout(() => ipcMain.emit('ctl', {}, 'cycle'), 2000);
  });
  ctl = new BrowserWindow({
    width: 520,
    height: 420,
    x: wa.x + 40,
    y: wa.y + 40,
    title: '技術驗證 22 控制面板',
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  ctl.setMenu(null);
  ctl.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(`<!doctype html><meta charset="utf-8"><body style="font:13px system-ui;margin:12px">
<b>技術驗證 22 第 2 段</b>
<p><button id="c">藏起再顯示 ×20</button> <button id="a">播出現動畫</button> <button id="v">播消失動畫</button> <button id="s">看統計</button></p>
<pre id="l" style="height:300px;overflow:auto;background:#f4f4f6;padding:8px;font:12px ui-monospace,Consolas"></pre>
<script>const {ipcRenderer}=require('electron');const l=document.getElementById('l');
ipcRenderer.on('log',(_e,s)=>{l.textContent+=s+'\\n';l.scrollTop=l.scrollHeight});
c.onclick=()=>ipcRenderer.send('ctl','cycle');a.onclick=()=>ipcRenderer.send('ctl','appear');v.onclick=()=>ipcRenderer.send('ctl','vanish');s.onclick=()=>ipcRenderer.send('ctl','stats');</script>`),
  );
  ctl.on('closed', () => {
    log('統計', stats);
    app.quit();
  });
});
