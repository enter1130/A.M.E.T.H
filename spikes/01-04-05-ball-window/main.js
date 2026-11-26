// 技術驗證 #1 點穿、#4 拖曳偵測、#5 永遠置頂和焦點（Windows）
// npm start：開視窗手動試；npm run selftest：用系統層級的滑鼠鍵盤自動跑一遍（滑鼠游標會被移動）
const { app, BrowserWindow, ipcMain, screen, nativeImage, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const SELFTEST = process.argv.includes('--selftest');
let ball, target, source, mode = 'hover'; // hover：只有球的圓形範圍接收滑鼠，其他地方點穿；solid：整個視窗都接收
const evs = [];
const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));

const testFile = path.join(app.getPath('temp'), 'projecta-spike-測試檔案.txt');
fs.writeFileSync(testFile, '技術驗證用的測試檔案');
const icon = nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 0x99), { width: 32, height: 32 });

function createWindows() {
  const wa = screen.getPrimaryDisplay().workArea;
  const X = wa.x + 100, Y = wa.y + 100;
  const common = { frame: false, show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } };
  target = new BrowserWindow({ ...common, x: X, y: Y, width: 500, height: 400 });
  target.loadFile('other.html', { query: { role: 'target' } });
  source = new BrowserWindow({ ...common, x: X + 620, y: Y + 50, width: 220, height: 160 });
  source.loadFile('other.html', { query: { role: 'source' } });
  // 懸浮球視窗：透明、無邊框、永遠置頂、不顯示在工作列、平常不搶焦點
  ball = new BrowserWindow({
    ...common, x: X + 150, y: Y + 50, width: 300, height: 300,
    transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: process.env.FOCUSABLE === '1', hasShadow: false,
  });
  ball.setAlwaysOnTop(true, 'screen-saver');
  ball.loadFile('ball.html');
  ball.setIgnoreMouseEvents(true, { forward: true });
  return { X, Y };
}

ipcMain.on('hover', (_e, h) => { evs.push({ t: 'hover', h, at: Date.now() }); if (mode === 'hover') ball.setIgnoreMouseEvents(!h, { forward: true }); });
ipcMain.on('ev', (_e, m) => { m.at = Date.now(); evs.push(m); if (!SELFTEST && m.t !== 'dragover') log(m); });
ipcMain.on('startdrag', (e) => e.sender.startDrag({ file: testFile, icon }));

// 座標：Electron 用 DIP，系統的滑鼠用實際像素
const px = (x, y) => { const p = screen.dipToScreenPoint({ x, y }); return `${Math.round(p.x)} ${Math.round(p.y)}`; };
const input = (actions) => new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'input.ps1'), actions], () => res()));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const since = (t0, type) => evs.filter((e) => e.at >= t0 && e.t === type);

async function pixelAt(x, y) {
  const d = screen.getDisplayNearestPoint({ x, y });
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } });
  const img = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  const bmp = img.thumbnail.toBitmap(); const w = img.thumbnail.getSize().width;
  const ix = Math.round((x - d.bounds.x) * d.scaleFactor), iy = Math.round((y - d.bounds.y) * d.scaleFactor);
  const i = (iy * w + ix) * 4; return { r: bmp[i + 2], g: bmp[i + 1], b: bmp[i] }; // BGRA
}

async function selftest({ X, Y }) {
  const R = [];
  const check = (name, ok, detail) => { R.push({ name, ok, detail }); log(ok === null ? '－' : ok ? '✔' : '✘', name, detail ?? ''); };
  const C = { x: X + 300, y: Y + 200 };          // 球的中心
  const corner = { x: X + 170, y: Y + 70 };      // 球視窗裡、圓形外面的透明角落（下面是紅色視窗）
  const S = { x: X + 730, y: Y + 130 };          // 來源視窗裡的「測試檔案」
  target.show(); source.showInactive(); ball.showInactive();
  await wait(1200);
  target.focus(); await wait(300);

  // #1 點穿
  let t0 = Date.now();
  await input(`move ${px(corner.x, corner.y)}; sleep 150; click; sleep 300`);
  await wait(300);
  check('#1-a 點球周圍的透明處，點到後面的視窗', since(t0, 'target-click').length > 0 && since(t0, 'ball-click').length === 0, { target: since(t0, 'target-click').length, ball: since(t0, 'ball-click').length });
  t0 = Date.now();
  await input(`glide ${px(corner.x, corner.y)} ${px(C.x, C.y)} 12; sleep 200; click; sleep 300`);
  await wait(300);
  check('#1-b 點球本身，球收到、後面的視窗沒收到', since(t0, 'ball-click').length > 0 && since(t0, 'target-click').length === 0, { target: since(t0, 'target-click').length, ball: since(t0, 'ball-click').length, hover: since(t0, 'hover').map((e) => e.h) });

  // #5 焦點：點球不搶走別的視窗的焦點
  check('#5-a 點球後，原本的視窗還保有焦點', target.isFocused() && !ball.isFocused(), { targetFocused: target.isFocused(), ballFocused: ball.isFocused() });

  // #5 展開小面板時輸入欄要能打字
  ball.setFocusable(true); ball.setIgnoreMouseEvents(false); ball.focus(); ball.webContents.send('panel', true);
  await wait(400); t0 = Date.now();
  await input('keys abc; sleep 300');
  await wait(300);
  const typed = since(t0, 'input').pop();
  check('#5-b 展開小面板時，輸入欄可以打字', typed && typed.v === 'abc', { value: typed && typed.v, ballFocused: ball.isFocused() });
  ball.webContents.send('panel', false); ball.setFocusable(process.env.FOCUSABLE === '1'); ball.setIgnoreMouseEvents(true, { forward: true });
  target.focus(); await wait(300);

  // #5 永遠置頂：把紅色視窗叫到最前面、再點它一下，球還是在上面（截圖看球中心是不是綠色）
  target.moveTop(); target.focus();
  await input(`move ${px(X + 30, Y + 30)}; click; sleep 400`);
  const p = await pixelAt(C.x, C.y);
  check('#5-c 別的視窗被點到最前面時，球還在最上層', p.g > 150 && p.r < 120, p);

  // #4 拖曳偵測（點穿模式）：從來源視窗拖檔案到球上
  const drag = async (to, label) => {
    t0 = Date.now();
    await input(`move ${px(S.x, S.y)}; sleep 150; down; glide ${px(S.x, S.y)} ${px(S.x - 15, S.y)} 4; glide ${px(S.x - 15, S.y)} ${px(to.x, to.y)} 30; sleep 500; up; sleep 500`);
    await wait(400);
    const enter = since(t0, 'dragenter'), over = since(t0, 'dragover'), drop = since(t0, 'drop');
    return { label, ballDragenter: enter.length, ballDragoverOnCircle: over.filter((e) => e.inC).length, ballDrop: drop.length, files: drop[0]?.files, targetDragenter: since(t0, 'target-dragenter').length, targetDrop: since(t0, 'target-drop').length };
  };
  const a = await drag(C, '點穿模式，拖到球上');
  check('#4-a 點穿模式：拖到球上方時收到事件', a.ballDragoverOnCircle > 0, a);
  check('#4-b 點穿模式：放開拿得到檔案路徑', a.ballDrop > 0 && (a.files || [])[0] === testFile, a.files);
  const c = await drag(corner, '點穿模式，拖到透明角落');
  // 拖著檔案先經過球、再拖到旁邊的透明處放開
  const via = async () => { t0 = Date.now(); await input(`move ${px(S.x, S.y)}; sleep 150; down; glide ${px(S.x, S.y)} ${px(S.x - 15, S.y)} 4; glide ${px(S.x - 15, S.y)} ${px(C.x, C.y)} 25; sleep 300; glide ${px(C.x, C.y)} ${px(corner.x, corner.y)} 20; sleep 400; up; sleep 500`); await wait(400);
    return { ballOverCircle: since(t0, 'dragover').filter((e) => e.inC).length, ballDrop: since(t0, 'drop').length, targetDrop: since(t0, 'target-drop').length }; };
  const v = await via();
  check('#4-e 點穿模式：拖著檔案經過球、再到旁邊放開，檔案落到後面的視窗', v.ballOverCircle > 0 && v.ballDrop === 0 && v.targetDrop > 0, v);
  check('#4-c 點穿模式：拖到透明角落，檔案落到後面的視窗（不被球攔走）', c.ballDrop === 0 && c.targetDrop > 0, c);

  // 對照組：整個視窗都接收滑鼠
  mode = 'solid'; ball.setIgnoreMouseEvents(false);
  const b = await drag(C, '整個視窗接收，拖到球上');
  check('#4-d 對照組（整個視窗接收滑鼠）：拖到球上收到事件、拿得到路徑', b.ballDragoverOnCircle > 0 && b.ballDrop > 0, b);
  mode = 'hover'; ball.setIgnoreMouseEvents(true, { forward: true });

  const out = { when: new Date().toISOString(), electron: process.versions.electron, displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, scale: d.scaleFactor })), results: R };
  fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.json'), JSON.stringify(out, null, 2));
  app.exit(R.every((x) => x.ok !== false) ? 0 : 1);
}

app.whenReady().then(() => {
  const pos = createWindows();
  if (SELFTEST) { selftest(pos); return; }
  target.show(); source.show(); ball.show();
  log('手動測試：點球、點球旁邊的透明處、把檔案從檔案總管或藍色視窗拖到球上；結果會印在這裡');
});
app.on('window-all-closed', () => app.quit());
