// App 圖示和系統匣圖示（09 §11 決定 ④、§22）
// 公開版：白球（懸浮球原本的角色：白色圓球＋兩個長圓眼睛，比例照 docs/mockups/animations.html）
// 內建造型包（09 §22）：每個造型資料夾裡的 icon.svg（48px 以上）、icon-small.svg（32px 以下，線條加粗；沒有就用 icon.svg）由這裡轉成 PNG
// 用法（在 apps/desktop 底下）：npx electron scripts/make-icons.mjs
// 產生：resources/icon.ico（16～256px）、icon.png（512px）、tray.png（16px）、tray@1.5x.png（24px）、tray@2x.png（32px）——白球
//       skins/<包>/<造型>/tray*.png（同三個大小）、icon.png（512px，參考用）——有 icon.svg 的造型
//       （自己做的造型包自己放 tray*.png，不用這個程式）
// 用 Electron 把 SVG 畫成 PNG（不另外裝套件），32px 以下用簡化版
import { app, BrowserWindow } from 'electron';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import process from 'node:process';

/**
 * 白球：80px 座標的圓球（半徑 39，外圈 35.5～39 是灰色的邊），眼睛寬 12、高 22、圓角 6，中心 (40 ± 14, 40)——
 * 跟原本的系統匣圖示（make-tray-icon.mjs，2026-12-02 前）同一個比例；48px 以上加一點立體的漸層和眼睛的反光
 */
function ballArt(small) {
  const eyes = [26, 54]
    .map(
      (cx) =>
        `<rect x="${cx - 6}" y="29" width="12" height="22" rx="6" fill="#23262f"/>` +
        (small ? '' : `<ellipse cx="${cx - 2}" cy="34" rx="2" ry="2.5" fill="#fff" opacity=".9"/>`),
    )
    .join('');
  const body = small
    ? '<circle cx="40" cy="40" r="37.25" fill="#f6f7f9" stroke="#9a9fa8" stroke-width="3.5"/>'
    : `<defs><radialGradient id="bb" cx="34%" cy="28%" r="80%"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#f6f7f9"/><stop offset="1" stop-color="#d9dce1"/></radialGradient></defs>
       <circle cx="40" cy="40" r="37.25" fill="url(#bb)" stroke="#9a9fa8" stroke-width="3.5"/>
       <ellipse cx="26" cy="17" rx="11" ry="7" fill="#fff" opacity=".55"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">${body}${eyes}</svg>`;
}

/** 多個 PNG 包成一個 .ico（Windows Vista 以後支援 PNG 格式的圖示） */
function ico(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.data)]);
}

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL('about:blank');
    const render = async (art, size) => {
      const svg = art(size <= 32);
      const url = await win.webContents.executeJavaScript(`new Promise((ok, fail) => {
      const img = new Image();
      img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
        c.getContext('2d').drawImage(img, 0, 0, ${size}, ${size}); ok(c.toDataURL('image/png')); };
      img.onerror = () => fail(new Error('SVG 載入失敗'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(svg)});
    })`);
      return Buffer.from(url.split(',')[1], 'base64');
    };
    const tray = async (art, dir) => {
      fs.writeFileSync(new URL('tray.png', dir), await render(art, 16));
      fs.writeFileSync(new URL('tray@1.5x.png', dir), await render(art, 24));
      fs.writeFileSync(new URL('tray@2x.png', dir), await render(art, 32));
    };
    // 公開版：白球
    const dir = new URL('../resources/', import.meta.url);
    fs.mkdirSync(dir, { recursive: true });
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    const pngs = [];
    for (const size of sizes) pngs.push({ size, data: await render(ballArt, size) });
    fs.writeFileSync(new URL('icon.ico', dir), ico(pngs));
    fs.writeFileSync(new URL('icon.png', dir), await render(ballArt, 512));
    await tray(ballArt, dir);
    // 內建造型包：有 icon.svg 的造型
    const skins = new URL('../skins/', import.meta.url);
    const done = [];
    for (const pack of fs.readdirSync(skins, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      for (const sk of fs
        .readdirSync(new URL(pack.name + '/', skins), { withFileTypes: true })
        .filter((e) => e.isDirectory())) {
        const d = new URL(pack.name + '/' + sk.name + '/', skins);
        if (!fs.existsSync(new URL('icon.svg', d))) continue;
        const big = fs.readFileSync(new URL('icon.svg', d), 'utf8');
        const smallFile = new URL('icon-small.svg', d);
        const small = fs.existsSync(smallFile) ? fs.readFileSync(smallFile, 'utf8') : big;
        const art = (isSmall) => (isSmall ? small : big);
        await tray(art, d);
        fs.writeFileSync(new URL('icon.png', d), await render(art, 512));
        done.push(pack.name + '/' + sk.name);
      }
    }
    process.stdout.write(
      '完成：白球 icon.ico（' +
        sizes.join('、') +
        'px）、icon.png、tray*.png；造型 ' +
        done.join('、') +
        ' 的 tray*.png、icon.png\n',
    );
    app.quit();
  })
  .catch((e) => {
    process.stderr.write(String(e?.stack ?? e) + '\n');
    app.exit(1);
  });
