// 技術驗證 19 第 4 段：小面板「跳出來卻是透明的」只在 App 裡發生（第 3 段單獨一個面板都正常）
// 照 App 的組合逐一加：BALL=1 點穿的透明球視窗（一直播動畫）、MAIN=1 開著的一般主視窗、MOVETOP=1 展開後對球 moveTop()
// 面板量的時候是洋紅色（不會跟背後撞色），用 Electron 自己的螢幕擷取讀那塊
// 執行：在專案根目錄 BALL=1 MAIN=1 MOVETOP=1 npx electron spikes/19-two-windows/combo.cjs
const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
const path = require('node:path');

const on = (k) => process.env[k] === '1';
const t0 = Date.now();
const log = (...a) => console.log(String(Math.round((Date.now() - t0) / 1000)).padStart(4) + 's', ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const common = {
  frame: false,
  transparent: true,
  resizable: false,
  skipTaskbar: true,
  hasShadow: false,
  alwaysOnTop: true,
  show: false,
  backgroundColor: '#00000000',
  type: 'toolbar',
  // SANDBOX=1：跟 App 一樣（sandbox、contextIsolation、App 的 preload）
  webPreferences: on('SANDBOX')
    ? { preload: path.resolve('apps/desktop/out/preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    : { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
};

async function magenta(b) {
  const d = screen.getDisplayMatching(b);
  const s = d.scaleFactor;
  const [src] = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.size.width * s), height: Math.round(d.size.height * s) },
  });
  const img = src.thumbnail;
  const sz = img.getSize();
  const bmp = img.toBitmap();
  let n = 0;
  for (const fx of [0.3, 0.5, 0.7])
    for (const fy of [0.3, 0.5, 0.7]) {
      const x = Math.round((b.x - d.bounds.x + b.width * fx) * (sz.width / d.size.width));
      const y = Math.round((b.y - d.bounds.y + b.height * fy) * (sz.height / d.size.height));
      const i = (y * sz.width + x) * 4;
      if (bmp[i + 2] > 230 && bmp[i + 1] < 30 && bmp[i] > 230) n++;
    }
  return n;
}

app.whenReady().then(async () => {
  const wa = screen.getPrimaryDisplay().workArea;
  // 球在右下角（跟使用者的一樣），面板在球的左上方、膠囊那一端疊在球的視窗上
  const c = { x: wa.x + wa.width - 120, y: wa.y + wa.height - 60 };
  let main = null;
  if (on('MAIN')) {
    main = new BrowserWindow({ width: 900, height: 600, x: wa.x + 40, y: wa.y + 40, show: true, title: '主視窗（驗證）' });
    await main.loadURL('data:text/html,<body style="background:%23333;color:%23fff;font:20px sans-serif">主視窗（驗證）</body>');
  }
  let panel0 = null;
  if (on('PANELFIRST')) panel0 = new BrowserWindow({ ...common, width: 440, height: 532, focusable: true });
  let ball = null;
  if (on('BALL')) {
    ball = new BrowserWindow({ ...common, x: c.x - 180, y: c.y - 100, width: 360, height: 200, focusable: false });
    ball.setAlwaysOnTop(true, 'screen-saver');
    ball.setIgnoreMouseEvents(true, { forward: true });
    await ball.loadURL(
      'data:text/html,<style>html,body{margin:0;background:transparent}@keyframes b{50%{transform:scale(1.1)}}div{position:absolute;left:150px;top:70px;width:60px;height:60px;border-radius:50%;background:%23fff;animation:b 1s infinite}</style><div></div>',
    );
    ball.showInactive();
  }
  const panel = panel0 ?? new BrowserWindow({ ...common, width: 440, height: 532, focusable: true });
  panel.setAlwaysOnTop(true, 'screen-saver');
  await panel.loadFile(path.join(__dirname, 'panel.html'));
  await panel.webContents.executeJavaScript("document.getElementById('p').style.background = '#ff00ff'");
  // BACKDROP=1：面板裡多一個用了 backdrop-filter 的元素（App 的個人檔案選單 .menu 這樣寫）；HIDDENBD=1：這個元素看不到（visibility hidden）
  if (on('BACKDROP') || on('HIDDENBD'))
    await panel.webContents.executeJavaScript("(() => { const m = document.createElement('div'); m.style.cssText = 'position:absolute;left:30px;top:60px;width:120px;height:80px;background:rgba(255,255,255,.5);backdrop-filter:saturate(180%) blur(20px)' + (process.env.X ? '' : ''); document.getElementById('p').appendChild(m); return true; })()");
  if (on('HIDDENBD')) await panel.webContents.executeJavaScript("document.querySelector('#p div:last-child').style.visibility = 'hidden'");
  log('組合：', JSON.stringify({ BALL: on('BALL'), MAIN: on('MAIN'), MOVETOP: on('MOVETOP'), BACKDROP: on('BACKDROP'), HIDDENBD: on('HIDDENBD') }));
  await wait(Number(process.env.WAIT ?? 10) * 1000);
  const res = [];
  for (let i = 0; i < Number(process.env.N ?? 3); i++) {
    panel.setBounds({ x: Math.round(c.x - 360 - 40), y: Math.round(c.y + 30 - 452 - 40), width: 440, height: 532 });
    panel.show();
    panel.focus();
    if (on('MOVETOP') && ball) ball.moveTop();
    panel.webContents.send('open', { down: false, right: false });
    await wait(700);
    const n = await magenta(panel.getBounds());
    res.push(n);
    log(`第 ${i + 1} 次展開：洋紅色 ${n}/9 → ${n >= 7 ? '有畫出來' : '透明'}；位置 ${JSON.stringify(panel.getBounds())}`);
    panel.hide();
    await wait(1500);
  }
  console.log('結果：' + JSON.stringify(res));
  app.quit();
});
