// 技術驗證 80：MCP 回傳的圖超過 5 MB 時先縮小（2026-12-14）
// 問題 1：Agent 跑在 utility process，那裡能不能用 nativeImage？
// 問題 2（甲）：交給 Main 縮：來回傳圖加縮小要多久、縮完多大
// 執行：專案根目錄 npx electron spikes/80-mcp-image-resize/main.cjs
const { app, nativeImage, utilityProcess } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, 'data');
const LIMIT = 5 * 1024 * 1024;
const out = {};

/** 假的大圖：雜訊（壓不小，最壞的情況）和像螢幕截圖的（大塊顏色＋細線） */
function makeImages() {
  const noise = (w, h) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = Math.random() * 256;
      buf[i + 1] = Math.random() * 256;
      buf[i + 2] = Math.random() * 256;
      buf[i + 3] = 255;
    }
    return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG();
  };
  const screen = (w, h) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const block = ((x >> 6) + (y >> 5)) % 7;
        const line = x % 3 === 0 && y % 17 < 9 ? 60 : 0; // 像文字的細線
        const noiseBit = Math.random() * 24; // 漸層、反鋸齒
        buf[i] = (block * 37 + line + noiseBit) & 255;
        buf[i + 1] = (block * 53 + noiseBit) & 255;
        buf[i + 2] = (block * 91 + line) & 255;
        buf[i + 3] = 255;
      }
    return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG();
  };
  const files = { 'noise-1600.png': noise(1600, 1200), 'screen-3840.png': screen(3840, 2160) };
  for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(DATA, n), b);
  return files;
}

/** 甲：Main 縮小。照順序試：原尺寸 → 長邊 2048 的 PNG → 長邊 2048 的 JPEG 85 */
function shrink(buf) {
  const t0 = performance.now();
  const img = nativeImage.createFromBuffer(buf);
  const { width, height } = img.getSize();
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const small = scale < 1 ? img.resize({ width: Math.round(width * scale), quality: 'good' }) : img;
  const png = small.toPNG();
  const jpg = small.toJPEG(85);
  return {
    原本: { width, height, bytes: buf.length },
    縮小後尺寸: small.getSize(),
    png: png.length,
    jpeg85: jpg.length,
    png在上限內: png.length <= LIMIT,
    毫秒: Math.round(performance.now() - t0),
  };
}

app.whenReady().then(async () => {
  const files = makeImages();
  out.假圖 = Object.fromEntries(Object.entries(files).map(([n, b]) => [n, b.length]));
  // 問題 1：utility process 裡試 nativeImage
  const child = utilityProcess.fork(path.join(__dirname, 'child.cjs'));
  const fromChild = await new Promise((r) => child.once('message', r));
  out.utilityProcess = fromChild.probe;
  // 問題 2：甲，圖從 Agent 傳到 Main 縮、再傳回去（跟 App 一樣走 MessagePort 的 postMessage）
  out.甲 = {};
  for (const name of Object.keys(files)) {
    const t0 = performance.now();
    child.postMessage({ type: 'send', name });
    const sent = await new Promise((r) => child.once('message', r)); // Agent 讀檔、轉 base64 傳過來
    const res = shrink(Buffer.from(sent.base64, 'base64'));
    const back = nativeImage.createFromBuffer(Buffer.from(sent.base64, 'base64'));
    void back;
    child.postMessage({ type: 'back', base64: Buffer.alloc(res.png).toString('base64') });
    await new Promise((r) => child.once('message', r));
    out.甲[name] = { ...res, 含來回傳送毫秒: Math.round(performance.now() - t0) };
  }
  child.kill();
  fs.writeFileSync(path.join(__dirname, 'out.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  app.quit();
});
