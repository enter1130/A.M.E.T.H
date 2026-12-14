// 乙：純 JS 的 jimp 在 Agent 這邊直接縮（跟甲同樣的規則：長邊 2048，PNG 和 JPEG 85）
// 執行：node spikes/80-mcp-image-resize/jimp.cjs（跑完 main.cjs 之後，data/ 才有圖）
const { Jimp } = require('jimp');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const out = {};
  for (const name of ['noise-1600.png', 'screen-3840.png']) {
    const t0 = performance.now();
    const img = await Jimp.read(fs.readFileSync(path.join(__dirname, 'data', name)));
    const tRead = performance.now();
    const scale = Math.min(1, 2048 / Math.max(img.width, img.height));
    if (scale < 1) img.resize({ w: Math.round(img.width * scale) });
    const tResize = performance.now();
    const png = await img.getBuffer('image/png');
    const tPng = performance.now();
    const jpg = await img.getBuffer('image/jpeg', { quality: 85 });
    out[name] = {
      縮小後尺寸: { width: img.width, height: img.height },
      png: png.length,
      jpeg85: jpg.length,
      讀圖毫秒: Math.round(tRead - t0),
      縮小毫秒: Math.round(tResize - tRead),
      存PNG毫秒: Math.round(tPng - tResize),
      存JPEG毫秒: Math.round(performance.now() - tPng),
    };
  }
  console.log(JSON.stringify(out, null, 2));
  const o = JSON.parse(fs.readFileSync(path.join(__dirname, 'out.json'), 'utf8'));
  o.乙 = out;
  fs.writeFileSync(path.join(__dirname, 'out.json'), JSON.stringify(o, null, 2));
})();
