// 技術驗證 22 第 1 段：球的每一種動畫實際畫到多遠（09 §20 決定 ③：球的視窗最小可以多小）
// 用 App 實際的樣式（anim.css、ball.css、panel.css）和球的畫法（BallApp.tsx 的結構、fx.ts 的特效），
// 在 400×400 的透明視窗裡把每一種狀態 / 動作播一遍，每 50 毫秒用 capturePage 讀畫面，記下有顏色的像素離球心最遠到哪
// 執行：先在專案根目錄跑 node spikes/22-ball-window/states.mjs（產生 states.json），再 npx electron spikes/22-ball-window/measure.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const CSS = ['anim.css', 'ball.css', 'panel.css'].map((f) =>
  fs.readFileSync(path.join(ROOT, 'apps/desktop/src/renderer/src/ball', f), 'utf8'),
);
const STATES = JSON.parse(fs.readFileSync(path.join(__dirname, 'states.json'), 'utf8'));
const W = 400;
const C = 200; // 球心

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--surface:#fff;--ink:#1d1d1f;--accent:#0071e3}
${CSS.join('\n')}
/* 量測用：球心放在 (200, 200) */
html,body{margin:0;width:${W}px;height:${W}px;background:transparent;overflow:hidden}
.stagebox{left:${C - 40}px !important;top:${C - 40}px !important}
</style></head><body><div id="fb" class="fb" style="width:100%;height:100%"></div>
<script>
window.render = (wrap, st) => {
  document.getElementById('fb').className = 'fb ' + wrap;
  document.getElementById('fb').innerHTML = '<div class="stagebox"><div class="bot ' + st.cls + '"><div class="shadow"></div><div class="unit"><div class="body"><div class="hl"></div><div class="face"><div class="eyewrap"><div class="eyeset eyes"><i></i><i></i></div><div class="eyeset cv"><i></i><i></i></div><div class="eyeset hp"><i></i><i></i></div></div><b class="mouth"></b><b class="xm"></b>' + (st.face || '') + '</div></div><div class="fx">' + (st.fx || '') + '</div></div></div></div>';
};
</script></body></html>`;

// 要量的：10 種狀態（待機時的外層）＋外層的動作（用待機的球）
const CASES = [
  ...Object.keys(STATES).map((k) => ({ name: '狀態：' + k, wrap: '', st: k, ms: 4200 })),
  { name: '抓起（held）', wrap: 'held', st: 'idle', ms: 1500 },
  { name: '落地（putdown）', wrap: 'putdown', st: 'idle', ms: 1200 },
  { name: '壓一下（sq）', wrap: 'sq', st: 'idle', ms: 800 },
  { name: '右鍵按下（press）', wrap: 'press', st: 'idle', ms: 800 },
  { name: '偷看（右邊）', wrap: 'peek-right', st: 'idle', ms: 3800 },
  { name: '偷看（左邊）', wrap: 'peek-left', st: 'idle', ms: 3800 },
  { name: '回原位（land）', wrap: 'land', st: 'idle', ms: 800 },
  { name: '出現（從右邊滾進來）', wrap: 'appear', st: 'idle', ms: 1500 },
  { name: '出現（從左邊滾進來）', wrap: 'appear from-left', st: 'idle', ms: 1500 },
  { name: '消失（往右滾出去）', wrap: 'vanish', st: 'idle', ms: 1500 },
  { name: '吸入檔案停住（hold）', wrap: 'hold', st: 'inhale', ms: 2500 },
];

/** 有顏色的像素（alpha > 12）的範圍，回傳離球心的距離 */
function extent(img) {
  const { width, height } = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  let l = W, r = -1, t = W, b = -1;
  const sx = width / W;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (bmp[(y * width + x) * 4 + 3] > 12) {
        if (x < l) l = x;
        if (x > r) r = x;
        if (y < t) t = y;
        if (y > b) b = y;
      }
  if (r < 0) return null;
  return { left: Math.round(C - l / sx), right: Math.round(r / sx - C), up: Math.round(C - t / sx), down: Math.round(b / sx - C) };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: W,
    transparent: true,
    frame: false,
    show: true,
    x: 40,
    y: 40,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: { backgroundThrottling: false },
  });
  const file = path.join(app.getPath('temp'), 'spike22-measure.html');
  fs.writeFileSync(file, page);
  await win.loadFile(file);
  await new Promise((r) => setTimeout(r, 1000)); // 等第一格畫出來
  const all = { left: 0, right: 0, up: 0, down: 0 };
  const rows = [];
  for (const c of CASES) {
    await win.webContents.executeJavaScript(`render(${JSON.stringify(c.wrap)}, ${JSON.stringify(STATES[c.st])})`);
    const m = { left: 0, right: 0, up: 0, down: 0 };
    const t0 = Date.now();
    let frames = 0,
      failed = 0;
    while (Date.now() - t0 < c.ms) {
      try {
        const e = extent(await win.webContents.capturePage());
        frames++;
        if (e) for (const k of Object.keys(m)) m[k] = Math.max(m[k], e[k]);
      } catch {
        failed++;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    m.frames = frames;
    m.failed = failed;
    for (const k of Object.keys(all)) all[k] = Math.max(all[k], m[k]);
    rows.push({ 情況: c.name, ...m });
    console.log(`${c.name}：左 ${m.left}、右 ${m.right}、上 ${m.up}、下 ${m.down}（${m.frames} 格，失敗 ${m.failed}）`);
  }
  console.log(`\n全部最遠（離球心，DIP）：左 ${all.left}、右 ${all.right}、上 ${all.up}、下 ${all.down}`);
  fs.writeFileSync(path.join(__dirname, 'measure.json'), JSON.stringify({ rows, all }, null, 1));
  app.quit();
});
