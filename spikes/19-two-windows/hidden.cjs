// 技術驗證 19 第 3 段：小面板「有跳出來、卻是透明的」（2026-12-01 使用者回報）
// 透明視窗先藏著，過一段時間再顯示，畫面有沒有真的到螢幕上；用 Electron 自己的螢幕擷取讀那塊的顏色（面板是深色）
// 三種做法：
//   hide：照 App 現在的做法，建好藏著（show:false / hide），要用時 show()
//   keep：一直顯示，不用時透明、點穿（CSS 藏起內容 + setIgnoreMouseEvents），要用時拿掉點穿、顯示內容
//   fresh：要用時才建立
// 執行：在專案根目錄 npx electron spikes/19-two-windows/hidden.cjs [等幾秒，預設 75]
const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
const path = require('node:path');

const WAIT = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 75) * 1000;
const t0 = Date.now();
const log = (...a) => console.log(String(Math.round((Date.now() - t0) / 1000)).padStart(4) + 's', ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const opts = {
  width: 440,
  height: 532,
  frame: false,
  transparent: true,
  resizable: false,
  skipTaskbar: true,
  hasShadow: false,
  alwaysOnTop: true,
  show: false,
  backgroundColor: '#00000000',
  type: 'toolbar',
  focusable: true,
  webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
};

const make = async (x, y) => {
  const w = new BrowserWindow({ ...opts, x, y });
  w.setAlwaysOnTop(true, 'screen-saver');
  await w.loadFile(path.join(__dirname, 'panel.html'));
  // 面板塗成洋紅色：不會跟背後的視窗（例如 VS Code 的深色背景）撞色，量測才準
  await w.webContents.executeJavaScript("document.getElementById('p').style.background = '#ff00ff'");
  return w;
};

/** 螢幕上那塊的中間是不是洋紅色（面板塗成 #ff00ff）：取 9 個點，洋紅色的有幾個 */
async function painted(b) {
  const d = screen.getDisplayMatching(b);
  const s = d.scaleFactor;
  const [src] = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.size.width * s), height: Math.round(d.size.height * s) },
  });
  const img = src.thumbnail;
  const sz = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  let dark = 0;
  for (const fx of [0.3, 0.5, 0.7])
    for (const fy of [0.3, 0.5, 0.7]) {
      const x = Math.round((b.x - d.bounds.x + b.width * fx) * (sz.width / d.size.width));
      const y = Math.round((b.y - d.bounds.y + b.height * fy) * (sz.height / d.size.height));
      const i = (y * sz.width + x) * 4;
      const [B, G, R] = [bmp[i], bmp[i + 1], bmp[i + 2]];
      if (R > 230 && G < 30 && B > 230) dark++;
    }
  return dark;
}

const show = async (name, w, how) => {
  if (how === 'keep') {
    w.setIgnoreMouseEvents(false);
    w.webContents.executeJavaScript(`document.getElementById('p').style.visibility = 'visible'`);
    w.focus();
  } else {
    w.show();
    w.focus();
  }
  w.webContents.send('open', { down: false, right: false });
  await wait(700);
  const n = await painted(w.getBounds());
  log(`${name}：螢幕上洋紅色的點 ${n}/9 → ${n >= 7 ? '有畫出來' : '透明（沒畫出來）'}`);
  return n;
};
const hideIt = async (w, how) => {
  if (how === 'keep') {
    w.webContents.executeJavaScript(`document.getElementById('p').style.visibility = 'hidden'`);
    w.setIgnoreMouseEvents(true, { forward: true });
  } else w.hide();
};

app.whenReady().then(async () => {
  const wa = screen.getPrimaryDisplay().workArea;
  const y = wa.y + 40;
  // 三個視窗並排，各自在不同位置，不互相擋到
  const hideW = await make(wa.x + 20, y);
  const keepW = await make(wa.x + 480, y);
  // 照 App：藏著的時候改位置（setBounds）再顯示
  const moveW = await make(wa.x + 20, y + 200);
  keepW.webContents.executeJavaScript(`document.getElementById('p').style.visibility = 'hidden'`);
  keepW.setIgnoreMouseEvents(true, { forward: true });
  keepW.showInactive();
  log('建好：hide 藏著、keep 顯示但透明點穿；馬上各試一次');
  const r = { now: {}, long: {}, again: {} };
  r.now.hide = await show('馬上 hide', hideW, 'hide');
  await hideIt(hideW, 'hide');
  r.now.keep = await show('馬上 keep', keepW, 'keep');
  await hideIt(keepW, 'keep');

  log(`等 ${WAIT / 1000} 秒（視窗藏著 / 透明）…`);
  await wait(WAIT);
  r.long.hide = await show(`藏 ${WAIT / 1000} 秒後 hide`, hideW, 'hide');
  r.long.keep = await show(`透明 ${WAIT / 1000} 秒後 keep`, keepW, 'keep');
  hideW.hide();
  moveW.setBounds({ x: wa.x + 60, y: y + 20, width: 440, height: 532 });
  log('move：Electron 以為在', JSON.stringify(moveW.getBounds()));
  r.long.move = await show(`藏 ${WAIT / 1000} 秒、改位置後 move`, moveW, 'move');
  moveW.hide();
  const fresh = await make(wa.x + 20, y);
  // fresh 跟 hide 同一個位置：先把 hide 收起來
  hideW.hide();
  r.long.fresh = await show('要用時才建立 fresh', fresh, 'fresh');
  fresh.destroy();

  // 再收起、馬上再開一次（App 裡點兩下的情況）
  await hideIt(keepW, 'keep');
  await wait(1500);
  r.again.hide = await show('再開一次 hide', hideW, 'hide');
  hideW.hide();
  r.again.keep = await show('再開一次 keep', keepW, 'keep');
  console.log('\n結果（9 個點裡洋紅色的數量，7 以上算有畫出來）：' + JSON.stringify(r));
  app.quit();
});
