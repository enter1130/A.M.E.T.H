// utility process（跟 App 的 Agent 一樣）：能不能用 nativeImage
const fs = require('node:fs');
const path = require('node:path');
const probe = {};
try {
  const electron = require('electron');
  probe.electron模組有的 = Object.keys(electron).sort();
  probe.nativeImage型別 = typeof electron.nativeImage;
  if (electron.nativeImage) {
    const buf = fs.readFileSync(path.join(__dirname, 'data', 'noise-1600.png'));
    const img = electron.nativeImage.createFromBuffer(buf);
    probe.讀得到尺寸 = img.getSize();
    probe.縮小後 = img.resize({ width: 800 }).getSize();
  }
} catch (e) {
  probe.錯誤 = String(e);
}
process.parentPort.postMessage({ probe });
process.parentPort.on('message', (e) => {
  const m = e.data;
  if (m.type === 'send')
    process.parentPort.postMessage({ base64: fs.readFileSync(path.join(__dirname, 'data', m.name)).toString('base64') });
  if (m.type === 'back') process.parentPort.postMessage({ ok: m.base64.length });
});
