// 技術驗證 #2 偷看（視窗部分移到螢幕外）、#6 多螢幕和縮放（Windows）
// npm run selftest：用程式擺放視窗、截圖量測，不會移動滑鼠
const { app, BrowserWindow, ipcMain, screen, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const BALL = 80, WIN = 300, OFF = (WIN - BALL) / 2; // 球在視窗正中間，視窗左上角到球左緣是 110
const PEEK = 0.45;                                     // 偷看時露出 45%
const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
ipcMain.on('hover', () => {}); ipcMain.on('ev', () => {});

let ball;
function createBall() {
  ball = new BrowserWindow({
    width: WIN, height: WIN, show: false, frame: false, transparent: true, resizable: process.env.FIX === 'resizable',
    ...(process.env.FIX === 'minmax' ? { minWidth: WIN, maxWidth: WIN, minHeight: WIN, maxHeight: WIN } : {}), alwaysOnTop: true,
    skipTaskbar: true, focusable: false, hasShadow: false, webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  ball.setAlwaysOnTop(true, 'screen-saver');
  ball.setIgnoreMouseEvents(true, { forward: true });
  ball.loadFile('ball.html');
}

// 把「球」（不是視窗）的左上角放到 (bx, by)，回傳實際的視窗位置
async function placeBall(bx, by) {
  ball.setBounds({ x: Math.round(bx - OFF), y: Math.round(by - OFF), width: WIN, height: WIN });
  await wait(500);
  return ball.getBounds();
}

// 截取某個螢幕，回傳量測工具（座標用 DIP，內部換成實際像素）
async function shot(d) {
  const W = Math.round(d.size.width * d.scaleFactor), H = Math.round(d.size.height * d.scaleFactor);
  const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: W, height: H } });
  const s = srcs.find((x) => String(x.display_id) === String(d.id));
  const img = s.thumbnail, bmp = img.toBitmap(), w = img.getSize().width, h = img.getSize().height;
  const px = (ix, iy) => { const i = (iy * w + ix) * 4; return { r: bmp[i + 2], g: bmp[i + 1], b: bmp[i] }; };
  const green = (c) => c.g > 150 && c.r < 120 && c.b < 140;
  return {
    size: { w, h },
    // 在球中心那一列，往左右找綠色的範圍（實際像素）
    rowSpan(cxDip, cyDip) {
      const iy = Math.round((cyDip - d.bounds.y) * d.scaleFactor);
      let ix = Math.min(w - 1, Math.max(0, Math.round((cxDip - d.bounds.x) * d.scaleFactor)));
      if (!green(px(ix, iy))) { // 中心不在螢幕內（偷看時），從螢幕邊緣找
        ix = cxDip < d.bounds.x ? 0 : w - 1;
        if (!green(px(ix, iy))) return { left: null, right: null, width: 0 };
      }
      let l = ix, r = ix;
      while (l > 0 && green(px(l - 1, iy))) l--;
      while (r < w - 1 && green(px(r + 1, iy))) r++;
      return { left: l, right: r, width: r - l + 1 };
    },
  };
}

// 偷看：找最近的螢幕左右邊緣（球中心離哪一邊近就去哪一邊）
const nearestEdge = (cx, cy) => { const d = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) }); const b = d.bounds; return { d, side: cx - b.x <= b.x + b.width - cx ? 'left' : 'right' }; };

async function selftest() {
  const R = [];
  const check = (name, ok, detail) => { R.push({ name, ok, detail }); log(ok === null ? '－' : ok ? '✔' : '✘', name, detail ?? ''); };
  const displays = screen.getAllDisplays();
  log('螢幕：', displays.map((d) => ({ id: d.id, bounds: d.bounds, scale: d.scaleFactor })));
  ball.showInactive(); await wait(800);

  for (const [n, d] of displays.entries()) {
    const tag = `螢幕${n + 1}（${d.scaleFactor * 100}%）`;
    const b = d.bounds, cy = b.y + Math.round(b.height / 2) - BALL / 2;

    // #6 在這個螢幕中間：球的大小（實際像素）＝ 80 × 縮放比例，不模糊（邊緣清楚的綠色寬度）
    let bx = b.x + Math.round(b.width / 2) - BALL / 2;
    let got = await placeBall(bx, cy);
    let s = await shot(d); let span = s.rowSpan(bx + BALL / 2, cy + BALL / 2);
    const expect = Math.round(BALL * d.scaleFactor);
    check(`#6-a ${tag} 球的大小正確（實際像素 ≈ 80 × ${d.scaleFactor}）`, Math.abs(span.width - expect) <= 3, { 量到: span.width, 應該: expect });
    check(`#6-b ${tag} 視窗放到指定位置，沒有跳位置、大小不變（取整誤差最多 1 像素）`, got.x === Math.round(bx - OFF) && got.y === Math.round(cy - OFF) && Math.abs(got.width - WIN) <= 1 && Math.abs(got.height - WIN) <= 1, got);

    // #2 偷看：左邊緣、右邊緣，露出 45%
    for (const side of ['left', 'right']) {
      const vis = BALL * PEEK;
      bx = side === 'left' ? b.x - (BALL - vis) : b.x + b.width - vis;
      const want = { x: Math.round(bx - OFF), y: Math.round(cy - OFF) };
      got = await placeBall(bx, cy);
      s = await shot(d); span = s.rowSpan(bx + BALL / 2, cy + BALL / 2);
      const visPx = Math.round(vis * d.scaleFactor);
      check(`#2 ${tag} 偷看（${side === 'left' ? '左' : '右'}邊緣）：視窗停在螢幕外的位置，露出 45%`,
        got.x === want.x && got.y === want.y && Math.abs(span.width - visPx) <= 3 && (side === 'left' ? span.left === 0 : span.right === s.size.w - 1),
        { 要的位置: want, 實際: { x: got.x, y: got.y }, 露出的實際像素: span.width, 應該: visPx });
      // 停 2 秒後再看一次，確認系統沒有把它拉回螢幕內
      await wait(2000);
      const again = ball.getBounds();
      check(`#2 ${tag} 偷看（${side === 'left' ? '左' : '右'}）：停 2 秒後還在原位`, again.x === want.x && again.y === want.y, again);
    }

    // #6 最近的螢幕邊緣
    const p1 = nearestEdge(b.x + 100, b.y + 100), p2 = nearestEdge(b.x + b.width - 100, b.y + 100);
    check(`#6-c ${tag} 偷看找最近的邊緣`, p1.d.id === d.id && p1.side === 'left' && p2.d.id === d.id && p2.side === 'right', { 靠左的點: p1.side, 靠右的點: p2.side });
  }

  // #6 在兩個螢幕之間移動：一步一步移過去（像拖曳），大小不變、最後位置正確
  if (displays.length > 1) {
    const [a, c] = displays;
    const from = { x: a.bounds.x + a.bounds.width / 2, y: a.bounds.y + a.bounds.height / 2 };
    const to = { x: c.bounds.x + c.bounds.width / 2, y: c.bounds.y + c.bounds.height / 2 };
    const sizes = [];
    for (let i = 0; i <= 20; i++) {
      const x = from.x + (to.x - from.x) * i / 20, y = from.y + (to.y - from.y) * i / 20;
      // 移動一律用 setBounds 帶固定寬高；用 setPosition 在 125% 這種非整數縮放下，每移一次視窗就大 1 像素（FIX=position 可以重現）
      if (process.env.FIX === 'position') ball.setPosition(Math.round(x - WIN / 2), Math.round(y - WIN / 2)); else ball.setBounds({ x: Math.round(x - WIN / 2), y: Math.round(y - WIN / 2), width: WIN, height: WIN });
      await wait(40); const g = ball.getBounds(); sizes.push(`${g.width}x${g.height}`);
    }
    await wait(500);
    const g = ball.getBounds(); const s2 = await shot(c);
    const span = s2.rowSpan(g.x + WIN / 2, g.y + WIN / 2);
    const uniq = [...new Set(sizes)];
    const dims = sizes.flatMap((x) => x.split('x').map(Number));
    check('#6-d 從螢幕 1 移到螢幕 2：途中視窗大小不累積變大（取整誤差最多 1 像素）', Math.max(...dims) - WIN <= 1 && Math.min(...dims) >= WIN - 1, uniq);
    check('#6-e 移到螢幕 2 後球的大小正確', Math.abs(span.width - Math.round(BALL * c.scaleFactor)) <= 3, { 量到: span.width, 應該: Math.round(BALL * c.scaleFactor), 螢幕2縮放: c.scaleFactor });
  } else check('#6-d 兩個螢幕之間移動', null, '只有一個螢幕，略過');

  const out = { when: new Date().toISOString(), electron: process.versions.electron, displays: displays.map((d) => ({ id: d.id, bounds: d.bounds, scale: d.scaleFactor })), results: R };
  fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.json'), JSON.stringify(out, null, 2));
  app.exit(R.every((x) => x.ok !== false) ? 0 : 1);
}

app.whenReady().then(() => {
  createBall();
  if (process.argv.includes('--selftest')) { selftest(); return; }
  ball.show();
});
app.on('window-all-closed', () => app.quit());
