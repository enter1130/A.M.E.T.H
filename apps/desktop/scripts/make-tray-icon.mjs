// 系統匣圖示（09 §9 決定 ④）：懸浮球角色的臉，白色圓球＋兩個眼睛（比例照 docs/mockups/animations.html）
// 用法：node scripts/make-tray-icon.mjs → resources/tray.png（16px）、tray@1.5x.png（24px）、tray@2x.png（32px）
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import zlib from 'node:zlib';

const BODY = [0xf6, 0xf7, 0xf9];
const EDGE = [0x9a, 0x9f, 0xa8];
const EYE = [0x23, 0x26, 0x2f];

function crc32(buf) {
  let c,
    crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 在 80×80 的角色座標裡，這一點是什麼顏色（null ＝ 透明） */
function colorAt(x, y) {
  const r = Math.hypot(x - 40, y - 40);
  if (r > 39) return null;
  // 眼睛：寬 12、高 22、圓角 6，中心在 (40 ± 14, 40)
  for (const cx of [26, 54]) {
    const dx = Math.abs(x - cx) - 0;
    const dy = Math.max(0, Math.abs(y - 40) - 5);
    if (dx <= 6 && Math.hypot(Math.max(0, dx - 0), dy) <= 6 && Math.abs(y - 40) <= 11) return EYE;
  }
  return r > 35.5 ? EDGE : BODY;
}

function draw(size) {
  const SS = 8;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      let n = 0;
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt(((px + (sx + 0.5) / SS) / size) * 80, ((py + (sy + 0.5) / SS) / size) * 80);
          if (!c) continue;
          n++;
          for (let i = 0; i < 3; i++) sum[i] += c[i];
        }
      const o = (py * size + px) * 4;
      if (n) for (let i = 0; i < 3; i++) out[o + i] = Math.round(sum[i] / n);
      out[o + 3] = Math.round((n / (SS * SS)) * 255);
    }
  return png(size, out);
}

const dir = new URL('../resources/', import.meta.url);
fs.mkdirSync(dir, { recursive: true });
for (const [name, size] of [
  ['tray.png', 16],
  ['tray@1.5x.png', 24],
  ['tray@2x.png', 32],
])
  fs.writeFileSync(new URL(name, dir), draw(size));
