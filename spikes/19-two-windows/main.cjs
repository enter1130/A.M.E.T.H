// 技術驗證 19：懸浮球和小面板分成兩個視窗（09 §18 決定 ⑥）
// 第 1 段（自動，幾秒）：
//   A. 球的固定小視窗（360×200）一步一步跨過兩個縮放比例不同的螢幕：大小、位置有沒有被 Windows 改掉
//   B. 偷看：球躲到左右邊緣（視窗一半在螢幕外）：Windows 會不會把視窗推回來
// 第 2 段（加 --manual，使用者手動試）：拖動（Main 跟著游標搬視窗，不改大小）、點球展開 / 收起面板、
//   點別處收起（面板失去焦點）、點球時「失去焦點」和「按下球」的先後順序、系統右鍵選單
// 執行：在專案根目錄 npx electron spikes/19-two-windows/main.cjs [--manual]
const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
const path = require('node:path');

const MANUAL = process.argv.includes('--manual');
const BW = 360, BH = 200; // 球的視窗（決定 ①），球在正中間
const PW = 380, PH = 520; // 面板的視窗（決定 ③）
const t0 = Date.now();
const log = (ev, data) => console.log(`${String(Date.now() - t0).padStart(6)}ms ${ev}${data ? ' ' + JSON.stringify(data) : ''}`);
const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let ball, panel;
/** 球的中心（螢幕座標） */
let at;
// 跨螢幕的換算（Windows）：視窗跨在兩個縮放比例不同的螢幕上時，同一個位置設兩次（FIX=twice）
const TWICE = process.env.FIX === 'twice';
const place = (w, b) => { w.setBounds(b); if (TWICE) w.setBounds(b); };
/** 差 1 像素以內當作一樣（換算進位） */
const same = (g, w) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(g[k] - w[k]) <= 1);
const ballBounds = (c) => ({ x: Math.round(c.x - BW / 2), y: Math.round(c.y - BH / 2), width: BW, height: BH });

function createWindows() {
  const common = {
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  };
  ball = new BrowserWindow({ ...common, ...ballBounds(at), focusable: false });
  ball.setAlwaysOnTop(true, 'screen-saver');
  ball.setIgnoreMouseEvents(true, { forward: true });
  ball.loadFile(path.join(__dirname, 'ball.html'));
  panel = new BrowserWindow({ ...common, width: PW, height: PH, focusable: true });
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.loadFile(path.join(__dirname, 'panel.html'));
  panel.on('blur', () => {
    // 決定 ④：剛按下球（300 毫秒內）造成的失去焦點不收，由球的點擊決定
    const since = Date.now() - pressedAt;
    log('面板失去焦點', { 距離按下球: pressedAt ? since + 'ms' : '沒按' });
    if (pressedAt && since < 300) return;
    hidePanel('點別處');
  });
}

// ---- 面板：放到球旁邊再顯示（不改大小）；球在上半部往下、左半邊往右 ----
let pressedAt = 0;
function showPanel() {
  const d = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).workArea;
  const down = at.y < d.y + d.height / 2;
  const right = at.x < d.x + d.width / 2;
  const x = right ? at.x - 30 : at.x + 30 - PW;
  const y = down ? at.y + 40 : at.y - 40 - PH;
  const b = {
    x: Math.round(Math.min(Math.max(x, d.x), d.x + d.width - PW)),
    y: Math.round(Math.min(Math.max(y, d.y), d.y + d.height - PH)),
    width: PW,
    height: PH,
  };
  place(panel, b);
  panel.show();
  panel.webContents.send('open', { down, right });
  log('面板展開', { 要的: b, 實際: panel.getBounds() });
}
function hidePanel(why) {
  if (!panel.isVisible()) return;
  panel.hide();
  log('面板收起', { 原因: why });
}

// ---- 球：點穿、拖動（Main 跟著游標搬視窗，大小不變）、點一下、右鍵選單 ----
ipcMain.on('interactive', (_e, on) => ball.setIgnoreMouseEvents(!on, on ? undefined : { forward: true }));
let drag = null;
ipcMain.on('down', () => {
  pressedAt = Date.now();
  log('按下球', { 面板開著: panel.isVisible() });
});
ipcMain.on('dragStart', () => {
  const cur = screen.getCursorScreenPoint();
  const dx = cur.x - at.x, dy = cur.y - at.y;
  hidePanel('開始拖');
  drag = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    at = { x: p.x - dx, y: p.y - dy };
    const want = ballBounds(at);
    place(ball, want);
    const got = ball.getBounds();
    if (!same(got, want)) log('拖動中被改掉', { 要的: want, 實際: got });
  }, 16);
  log('開始拖');
});
ipcMain.on('dragEnd', () => {
  clearInterval(drag);
  drag = null;
  pressedAt = 0;
  log('放開', { 球: at, 視窗: ball.getBounds() });
});
ipcMain.on('click', () => {
  const wasOpen = panel.isVisible();
  if (wasOpen) hidePanel('點球');
  else showPanel();
  pressedAt = 0;
});
ipcMain.on('menu', () => {
  // 決定 ②：系統的右鍵選單
  Menu.buildFromTemplate([
    { label: '開啟主頁面', click: () => log('選單：開啟主頁面') },
    { label: '新對話', click: () => log('選單：新對話') },
    { label: '設定', click: () => log('選單：設定') },
  ]).popup({ window: ball });
  log('右鍵選單');
});

// ---- 第 1 段：自動 ----
async function auto() {
  const ds = screen.getAllDisplays();
  log('螢幕', ds.map((d) => ({ bounds: d.bounds, scale: d.scaleFactor })));
  ball.showInactive();
  await wait(300);

  // A. 跨螢幕：找兩個上下或左右相鄰的螢幕，球的中心一步 8px 跨過交界
  if (ds.length >= 2) {
    const [a, b] = ds;
    const vertical = a.bounds.y === b.bounds.y + b.bounds.height || b.bounds.y === a.bounds.y + a.bounds.height;
    const up = b.bounds.y < a.bounds.y;
    const cx = Math.round(Math.max(a.bounds.x, b.bounds.x) + Math.min(a.bounds.width, b.bounds.width) / 2);
    const edge = vertical ? (up ? a.bounds.y : a.bounds.y + a.bounds.height) : null;
    const bad = [];
    if (vertical) {
      for (let off = -150; off <= 150; off += 8) {
        at = { x: cx, y: edge + (up ? -off : off) };
        const want = ballBounds(at);
        place(ball, want);
        await wait(16);
        const got = ball.getBounds();
        if (!same(got, want))
          bad.push({ 球心離交界: off, 要的: want, 實際: got });
      }
      check('A. 小視窗跨過兩個縮放比例不同的螢幕：大小和位置都沒被改掉', bad.length === 0, bad);
    } else check('A. 跨螢幕（螢幕不是上下相鄰，這次沒測）', true);
  } else check('A. 跨螢幕（只有一個螢幕，沒測）', true);

  // B. 偷看：每個螢幕的左右邊緣，球露出 45%（球心在螢幕外 3px），視窗一大半在螢幕外
  for (const d of ds) {
    for (const side of ['left', 'right']) {
      const b = d.bounds;
      at = { x: side === 'right' ? b.x + b.width + 3 : b.x - 3, y: b.y + b.height / 2 };
      const want = ballBounds(at);
      place(ball, want);
      await wait(500);
      const got = ball.getBounds();
      check(`B. 偷看（縮放 ${d.scaleFactor}，${side === 'right' ? '右' : '左'}邊）：視窗留在螢幕外，沒被推回來`, same(got, want), { 要的: want, 實際: got });
    }
  }

  // C. 面板顯示 / 隱藏 5 次：大小不變（閃不閃要用眼睛看，第 2 段）
  at = { x: ds[0].workArea.x + ds[0].workArea.width - 60, y: ds[0].workArea.y + ds[0].workArea.height - 60 };
  ball.setBounds(ballBounds(at));
  let fixed = true;
  for (let i = 0; i < 5; i++) {
    showPanel();
    await wait(200);
    if (panel.getBounds().width !== PW || panel.getBounds().height !== PH) fixed = false;
    hidePanel('自動測試');
    await wait(150);
  }
  check('C. 面板顯示 / 隱藏 5 次：大小一直是固定的', fixed);
  console.log(`\n第 1 段結果：${results.filter(Boolean).length}/${results.length} 通過`);
}

app.whenReady().then(async () => {
  const p = screen.getPrimaryDisplay().workArea;
  at = { x: p.x + p.width - 24 - 30, y: p.y + p.height - 24 - 30 };
  createWindows();
  await new Promise((r) => ball.webContents.once('did-finish-load', r));
  if (!MANUAL) {
    await auto();
    return app.quit();
  }
  ball.setBounds(ballBounds(at));
  ball.showInactive();
  log('第 2 段：手動。拖動球（跨螢幕）、點球展開 / 收起面板、點別處收起、右鍵選單；關掉：在這個終端機按 Ctrl+C');
});
app.on('window-all-closed', () => app.quit());
