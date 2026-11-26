// 技術驗證 #7：懸浮球動畫、排隊氣泡在「透明、無邊框、永遠置頂」視窗裡的效能和畫面正確性
// npm run selftest：逐一播放每種動畫 4 秒，量每秒畫面數、卡頓、CPU，並截圖存到 shots/
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MEASURE_MS = 4000;

function makeWin(transparent) {
  const d = screen.getPrimaryDisplay().workArea;
  const w = new BrowserWindow({
    x: d.x + d.width - 520, y: d.y + d.height - 340, width: 480, height: 300, show: false,
    frame: !transparent ? true : false, transparent, resizable: false, alwaysOnTop: true, skipTaskbar: true,
    focusable: false, hasShadow: false, backgroundColor: transparent ? '#00000000' : '#f3f4f6',
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  if (transparent) w.setIgnoreMouseEvents(true, { forward: true });
  return w;
}

const once = (ch) => new Promise((r) => ipcMain.once(ch, (_e, v) => r(v)));

async function run(win, names, label, shotDir) {
  const rows = [];
  const rpid = win.webContents.getOSProcessId();
  for (const n of names) {
    win.webContents.send('show', n);
    await wait(700);
    app.getAppMetrics(); // 重設 CPU 的計算起點
    const m = once('measured');
    win.webContents.send('measure', MEASURE_MS);
    await wait(MEASURE_MS / 2);
    if (shotDir) { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(shotDir, n.split(' ')[0] + '.png'), img.toPNG()); }
    const r = await m;
    const met = app.getAppMetrics();
    const cpu = (type, pid) => +(met.filter((x) => (pid ? x.pid === pid : x.type === type)).reduce((s, x) => s + x.cpu.percentCPUUsage, 0)).toFixed(1);
    const row = { 視窗: label, 動畫: n, ...r, '畫面程序 CPU%': cpu(null, rpid), 'GPU 程序 CPU%': cpu('GPU'), 'Main CPU%': cpu('Browser') };
    rows.push(row); log(row);
  }
  return rows;
}

app.whenReady().then(async () => {
  const hz = screen.getPrimaryDisplay().displayFrequency;
  log('螢幕更新率：', hz, 'Hz');
  const shotDir = path.join(__dirname, 'shots'); fs.mkdirSync(shotDir, { recursive: true });

  // 1) 透明置頂視窗（跟正式懸浮球一樣）
  const t = makeWin(true);
  const ready = once('ready'); t.loadFile('anim.html'); const names = await ready;
  t.showInactive(); await wait(800);
  const rows = await run(t, names, '透明', shotDir);
  t.destroy();

  // 2) 對照組：一般不透明視窗，只測最重的幾種
  const o = makeWin(false);
  const ready2 = once('ready'); o.loadFile('anim.html'); await ready2;
  o.showInactive(); await wait(800);
  rows.push(...await run(o, names.filter((n) => /^(typ|queue|all|drag)/.test(n)), '不透明（對照）'));
  o.destroy();

  const target = Math.min(hz, 60) * 0.9; // 60Hz 螢幕要有 54 fps 以上
  const R = rows.filter((r) => r.視窗 === '透明').map((r) => ({ name: r.動畫, ok: r.fps >= target && r.超過33毫秒 <= 2, detail: r }));
  R.forEach((x) => log(x.ok ? '✔' : '✘', x.name, `${x.detail.fps} fps，最慢一格 ${x.detail.max} 毫秒，畫面程序 CPU ${x.detail['畫面程序 CPU%']}%，GPU ${x.detail['GPU 程序 CPU%']}%`));
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify({ when: new Date().toISOString(), electron: process.versions.electron, hz, rows }, null, 2));
  app.exit(R.every((x) => x.ok) ? 0 : 1);
});
app.on('window-all-closed', () => {}); // 量測途中換視窗時不要自動結束
