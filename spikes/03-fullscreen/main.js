// 技術驗證 #3：其他 App 全螢幕時懸浮球自動隱藏（Windows）
// npm run selftest：用程式開各種視窗自動測；npm run watch：一直偵測並印出來，讓你手動開影片全螢幕、簡報、遊戲試
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsd = require('./fsdetect');

const log = (...a) => console.log(new Date().toLocaleTimeString('zh-TW', { hour12: false }), ...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
ipcMain.on('hover', () => {}); ipcMain.on('ev', () => {});

let ball, hiddenByFs = false, lastChange = 0, polls = 0, pollMs = 0;
// 球在哪個螢幕（實際像素的範圍）
const ballMonitor = () => { const b = ball.getBounds(); const d = screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }); return screen.dipToScreenRect(null, d.bounds); };
const sameMonitor = (m, r) => Math.abs(m.left - r.x) <= 2 && Math.abs(m.top - r.y) <= 2;

// 每 0.5 秒偵測一次：最前面的視窗在「球所在的螢幕」上全螢幕 → 隱藏；離開 → 顯示
function tick() {
  const t = process.hrtime.bigint();
  const s = fsd.detect();
  polls++; pollMs += Number(process.hrtime.bigint() - t) / 1e6;
  const hide = s.full && sameMonitor(s.monitor, ballMonitor());
  if (hide !== hiddenByFs) {
    hiddenByFs = hide; lastChange = Date.now();
    if (hide) ball.hide(); else ball.showInactive();
    log(hide ? '→ 隱藏球' : '→ 顯示球', { 視窗類別: s.cls, 系統狀態: s.quns });
  }
  return s;
}

function createBall() {
  const d = screen.getPrimaryDisplay().workArea;
  ball = new BrowserWindow({
    x: d.x + d.width - 260, y: d.y + d.height - 260, width: 300, height: 300, show: false, frame: false, transparent: true,
    resizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  ball.setAlwaysOnTop(true, 'screen-saver');
  ball.setIgnoreMouseEvents(true, { forward: true });
  ball.loadFile('ball.html');
}

const testWin = (opts) => {
  const w = new BrowserWindow({ show: false, backgroundColor: '#3060e0', title: '技術驗證 #3 測試視窗', ...opts });
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="margin:0;background:#3060e0;color:#fff;font:20px sans-serif;display:grid;place-items:center;height:100vh">技術驗證 #3 測試視窗</body>'));
  return w;
};
// 等到球的狀態變成 want，回傳花了多久
const until = async (want, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (hiddenByFs === want) return Date.now() - t0; await wait(50); } return null; };

async function selftest() {
  const R = [];
  const check = (name, ok, detail) => { R.push({ name, ok, detail }); log(ok === null ? '－' : ok ? '✔' : '✘', name, detail ?? ''); };
  const [d1, d2] = screen.getAllDisplays().sort((a, b) => (a.id === screen.getPrimaryDisplay().id ? -1 : 1));
  ball.showInactive(); await wait(800);

  // 一般視窗
  let w = testWin({ x: d1.workArea.x + 100, y: d1.workArea.y + 100, width: 600, height: 400 });
  w.show(); w.focus(); await wait(1200);
  check('#3-a 一般大小的視窗在最前面：球不隱藏', !hiddenByFs && ball.isVisible(), fsd.detect());

  // 最大化（工作列還在）
  w.maximize(); await wait(1200);
  check('#3-b 視窗最大化（工作列還看得到）：球不隱藏', !hiddenByFs, fsd.detect());
  w.unmaximize(); await wait(300);

  // 真的全螢幕（像影片按全螢幕）
  w.setFullScreen(true); w.focus();
  let ms = await until(true);
  check('#3-c 視窗進入全螢幕：1 秒內隱藏球', ms !== null && ms <= 1000 && !ball.isVisible(), { 花了毫秒: ms, 偵測: fsd.detect() });
  w.setFullScreen(false);
  ms = await until(false);
  check('#3-d 離開全螢幕：1 秒內球回來', ms !== null && ms <= 1000 && ball.isVisible(), { 花了毫秒: ms });
  w.close(); await wait(300);

  // 無邊框、剛好蓋滿螢幕（像瀏覽器 F11、無邊框視窗模式的遊戲）
  w = testWin({ frame: false, ...d1.bounds });
  w.show(); w.setBounds(d1.bounds); w.focus();
  ms = await until(true);
  check('#3-e 無邊框視窗剛好蓋滿螢幕（像 F11、無邊框遊戲）：隱藏球', ms !== null && ms <= 1000, { 花了毫秒: ms, 偵測: fsd.detect() });
  w.close(); ms = await until(false);
  check('#3-f 那個視窗關掉：球回來', ms !== null && ms <= 1000, { 花了毫秒: ms });

  // 另一個螢幕全螢幕：球在主螢幕，不受影響
  if (d2) {
    w = testWin({ x: d2.workArea.x + 100, y: d2.workArea.y + 100, width: 600, height: 400 });
    w.show(); w.setFullScreen(true); w.focus(); await wait(1500);
    const s = fsd.detect();
    check('#3-g 另一個螢幕有 App 全螢幕：主螢幕上的球不隱藏', s.full && !hiddenByFs && ball.isVisible(), { 偵測到另一個螢幕全螢幕: s.full, 球隱藏: hiddenByFs });
    w.setFullScreen(false); w.close(); await wait(500);
  } else check('#3-g 另一個螢幕全螢幕', null, '只有一個螢幕，略過');

  // 桌面本身蓋滿螢幕，但不能算全螢幕
  const dk = fsd.check(fsd.desktopHwnd());
  check('#3-h 桌面（Progman）不算全螢幕', !dk.full && dk.reason === '桌面或工作列', dk);

  // 效能：偵測一次花多久、每 0.5 秒偵測時 Main 的 CPU
  const c0 = process.cpuUsage(), t0 = Date.now(), p0 = polls, m0 = pollMs;
  await wait(10000);
  const c1 = process.cpuUsage(c0), el = Date.now() - t0;
  const cpu = ((c1.user + c1.system) / 1000) / el * 100;
  const per = (pollMs - m0) / (polls - p0);
  const detectCpu = per / 500 * 100; // 偵測本身：每 500 毫秒做一次，一次花 per 毫秒
  check('#3-i 偵測本身的 CPU 用量小於 1%', detectCpu < 1, { '偵測本身（%）': +detectCpu.toFixed(2), '偵測一次（毫秒）': +per.toFixed(3), '整個 Main 程序（%，含 Electron 自己的背景工作）': +cpu.toFixed(2), 次數: polls - p0 });

  fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.json'), JSON.stringify({ when: new Date().toISOString(), electron: process.versions.electron, results: R }, null, 2));
  app.exit(R.every((x) => x.ok !== false) ? 0 : 1);
}

app.whenReady().then(() => {
  createBall();
  setInterval(tick, 500);
  if (process.argv.includes('--selftest')) { selftest(); return; }
  ball.showInactive();
  log('偵測中：開影片全螢幕、簡報放映、遊戲試試看，球（右下角綠色）應該會隱藏；這個視窗按 Ctrl+C 結束');
  setInterval(() => { const s = fsd.detect(); log('前景：', { 類別: s.cls, 全螢幕: s.full, 系統狀態: s.quns, 球: hiddenByFs ? '隱藏' : '顯示' }); }, 3000);
});
app.on('window-all-closed', (e) => e.preventDefault());
