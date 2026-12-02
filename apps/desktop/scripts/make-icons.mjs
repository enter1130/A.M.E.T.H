// App 圖示和系統匣圖示（09 §11 決定 ④、§22 決定 ④'）
// 公開版：白球（懸浮球原本的角色：白色圓球＋兩個長圓眼睛，比例照 docs/mockups/animations.html）
// 彩蛋「小愛」（09 §22）：原創的電子幽靈（mockup UI-09 和 UI-09 編輯器）——只有系統匣跟著模式換
// 用法（在 apps/desktop 底下）：npx electron scripts/make-icons.mjs
// 產生：resources/icon.ico（16～256px）、icon.png（512px）、tray.png（16px）、tray@1.5x.png（24px）、tray@2x.png（32px）——白球
//       resources/xiaoai/tray*.png（同三個大小）、xiaoai/icon.png（512px，參考用）——小愛；halo/、halo-alt/ 同樣兩種——其他造型
// 用 Electron 把 SVG 畫成 PNG（不另外裝套件），32px 以下用簡化版
import { app, BrowserWindow } from 'electron';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import process from 'node:process';

// 使用者在編輯器調好的設定（2026-12-02）
const S = {
  pin: { x: 63.5, y: 36, k: 0.35, rot: 6 },
  eyes: { x: 50, y: 52, gap: 15 },
  crown: { x: 43.5, y: 60.5, k: 1.15, rot: 0 },
};
const PINK = '#ff8fc4', GOLD = '#ffcc4d', CYAN = '#7df9ff', PLUM = '#7a2357';
const GHOST = 'M 30 80 V 48 a 20 20 0 0 1 40 0 V 80 l -6.7 -6 l -6.6 6 l -6.7 -6 l -6.7 6 l -6.6 -6 Z';

/** 四角星，中心 (0,0)，半徑 r */
function starPath(r, c = 0.18) {
  return `M 0 ${-r} C ${r * c} ${-r * c} ${r * c} ${-r * c} ${r} 0 C ${r * c} ${r * c} ${r * c} ${r * c} 0 ${r} C ${-r * c} ${r * c} ${-r * c} ${r * c} ${-r} 0 C ${-r * c} ${-r * c} ${-r * c} ${-r * c} 0 ${-r} Z`;
}

/**
 * 白球：80px 座標的圓球（半徑 39，外圈 35.5～39 是灰色的邊），眼睛寬 12、高 22、圓角 6，中心 (40 ± 14, 40)——
 * 跟原本的系統匣圖示（make-tray-icon.mjs，2026-12-02 前）同一個比例；48px 以上加一點立體的漸層和眼睛的反光
 */
function ballArt(small) {
  const eyes = [26, 54].map((cx) => `<rect x="${cx - 6}" y="29" width="12" height="22" rx="6" fill="#23262f"/>` +
    (small ? '' : `<ellipse cx="${cx - 2}" cy="34" rx="2" ry="2.5" fill="#fff" opacity=".9"/>`)).join('');
  const body = small
    ? '<circle cx="40" cy="40" r="37.25" fill="#f6f7f9" stroke="#9a9fa8" stroke-width="3.5"/>'
    : `<defs><radialGradient id="bb" cx="34%" cy="28%" r="80%"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#f6f7f9"/><stop offset="1" stop-color="#d9dce1"/></radialGradient></defs>
       <circle cx="40" cy="40" r="37.25" fill="url(#bb)" stroke="#9a9fa8" stroke-width="3.5"/>
       <ellipse cx="26" cy="17" rx="11" ry="7" fill="#fff" opacity=".55"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">${body}${eyes}</svg>`;
}

function ghostArt(small) {
  let uid = 0;
  const id = (p) => p + uid++;
  const t = (o) => `translate(${o.x} ${o.y}) rotate(${o.rot}) scale(${o.k})`;
  const out = [];

  // 底：深莓紫圓角方形
  const bg = id('b');
  out.push(`<defs><linearGradient id="${bg}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a1640"/><stop offset="1" stop-color="${PLUM}"/></linearGradient></defs>
    <rect x="4" y="4" width="92" height="92" rx="22" fill="url(#${bg})"/>`);

  // 身體：鋸齒下襬，64～88 之間慢慢變透明，下面散幾個小方塊
  const g = id('g'), m = id('m'), l = id('l');
  const glitch = small ? '' : `<g opacity=".7"><path d="${GHOST}" fill="${CYAN}" transform="translate(-2.5 0)"/><path d="${GHOST}" fill="#ff3d8b" transform="translate(2.5 0)"/></g>`;
  const bits = [[34, 82, .75], [44, 86, .5], [53, 83, .65], [62, 88, .4], [48, 91, .3]]
    .map(([x, y, o]) => `<rect x="${x}" y="${y}" width="${small ? 4 : 3}" height="${small ? 4 : 3}" rx=".6" fill="${PINK}" opacity="${o}"/>`).join('');
  out.push(`<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff5fa"/><stop offset="1" stop-color="${PINK}"/></linearGradient>
    <linearGradient id="${l}" x1="0" y1="64" x2="0" y2="88" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
    <mask id="${m}"><rect x="0" y="0" width="100" height="100" fill="url(#${l})"/></mask></defs>
    <g mask="url(#${m})">${glitch}<path d="${GHOST}" fill="url(#${g})"/></g>${bits}`);

  // 光環：頭頂上方斜斜的細光環＋光暈，星星在前半圈
  const line = small ? 2 : 1.3;
  const ring = 'cx="0" cy="-28" rx="17" ry="5" transform="rotate(-10 0 -28)" fill="none"';
  out.push(`<g transform="${t(S.crown)}">
    <ellipse ${ring} stroke="${CYAN}" stroke-width="${line * 3}" opacity=".22"/>
    <ellipse ${ring} stroke="#bffcff" stroke-width="${line}"/>
    <path d="${starPath(small ? 3.8 : 3)}" transform="translate(9.1 -25.2)" fill="#fff" stroke="#c8fdff" stroke-width=".6"/></g>`);

  // 髮飾：照使用者手繪稿的 S 形光帶＋四角星（原始座標 500×500，以 (230,205) 為中心縮成 1/10）
  const ss = small ? 1.35 : 1;
  out.push(`<g transform="${t(S.pin)}"><g transform="scale(.1) translate(-230 -205)" stroke-linejoin="round" stroke-linecap="round">
    <path d="M 105 325 C 110 280 120 232 160 207 C 232 178 330 150 357 38 C 372 120 366 162 300 202 C 240 240 190 252 150 287 C 126 310 112 345 105 375 Z"
      fill="${CYAN}" fill-opacity=".55" stroke="#e6feff" stroke-width="18"/>
    <path d="M 105 325 C 140 290 190 262 248 248" fill="none" stroke="#e6feff" stroke-width="14"/>
    <g transform="translate(236 205) scale(${ss}) translate(-236 -205)">
      <path d="M 228 150 C 233 185 240 192 292 193 C 246 200 240 210 242 250 C 232 222 222 218 184 222 C 220 210 224 198 228 150 Z"
        fill="#fff" stroke="#bffcff" stroke-width="10"/></g></g></g>`);

  // 眼睛：金色，中間星形瞳孔
  for (const x of [S.eyes.x - S.eyes.gap / 2, S.eyes.x + S.eyes.gap / 2]) {
    const e = id('e');
    out.push(`<g transform="translate(${x} ${S.eyes.y})"><defs><linearGradient id="${e}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c98a1a"/><stop offset=".45" stop-color="${GOLD}"/><stop offset="1" stop-color="#ffe08a"/></linearGradient></defs>
      <ellipse cx="0" cy="0" rx="4.3" ry="5.8" fill="url(#${e})"/>
      <path d="${starPath(2.9, 0.2)}" fill="#fff8e1"/>
      <circle cx="-2" cy="-3.2" r=".9" fill="#fff"/></g>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${out.join('')}</svg>`;
}

/**
 * 造型 halo（alt：另一個配色，光環、蝴蝶結左右鏡射）：平板（白色外殼＋發光的螢幕、螢幕上兩個圓眼睛）、頭上斜斜的光環、右上的白色蝴蝶結。
 * 座標跟懸浮球一樣是 80px（ball/halo/fx.ts、halo.css 的 .tablet）；畫面放大到 -8～88、-18～78，光環和蝴蝶結才放得下；32px 以下線條加粗
 */
function haloArt(alt) {
  const c = alt
    ? { frame: '#f1eff5', screen: '#e3dcf3', eye: '#8c85b9', eyeDark: '#4b4576', ring: '#ff5f7e', glow: '#ff3d6b' }
    : { frame: '#eef1f6', screen: '#cdebff', eye: '#4a9bf0', eyeDark: '#1f4fb8', ring: '#7fe3ff', glow: '#5fd6ff' };
  return (small) => {
    const mirror = (svg) => (alt ? `<g transform="translate(80 0) scale(-1 1)">${svg}</g>` : svg);
    const ring = 'cx="40" cy="-6" rx="25" ry="7" fill="none" transform="rotate(-8 40 -6)"';
    const halo = `<ellipse ${ring} stroke="${c.glow}" stroke-width="${small ? 9 : 6}" opacity=".3"/>
      <ellipse ${ring} stroke="${c.ring}" stroke-width="${small ? 5 : 2.4}"/>`;
    const sw = small ? 2.2 : 1.2;
    const bow = `<g transform="translate(62 8) rotate(18)" stroke="#9fb2c8" stroke-width="${sw}" fill="#fff">
      <path d="M -1 0 C -9 -6 -12 -18 -7 -24 C -3 -19 -1 -10 1 -1 Z"/><path d="M 1 0 C 10 -4 16 -14 13 -21 C 8 -17 4 -9 -1 -1 Z"/>
      <circle r="2.6"/></g>`;
    const body = `<rect x="3" y="14" width="74" height="63" rx="12" fill="${c.frame}" stroke="#9aa3b2" stroke-width="${small ? 3.5 : 2}"/>
      <rect x="10" y="21" width="60" height="49" rx="6" fill="${c.screen}"/>` +
      (small ? '' : '<circle cx="40" cy="17.5" r="1.6" fill="#6b7385"/><path d="M 14 21 L 26 21 L 14 44 Z" fill="#fff" opacity=".45"/>');
    const eyes = [28, 52].map((cx) => `<ellipse cx="${cx}" cy="46" rx="${small ? 8 : 6.5}" ry="${small ? 9 : 7.5}" fill="${small ? c.eyeDark : c.eye}"/>` +
      (small ? '' : `<circle cx="${cx - 2}" cy="43" r="2.4" fill="#fff"/>`)).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-8 -18 96 96">${body}${eyes}${mirror(halo + bow)}</svg>`;
  };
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

app.whenReady().then(async () => {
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
  // 彩蛋：小愛（只有系統匣用，icon.png 給文件參考）
  const xa = new URL('xiaoai/', dir);
  fs.mkdirSync(xa, { recursive: true });
  await tray(ghostArt, xa);
  fs.writeFileSync(new URL('icon.png', xa), await render(ghostArt, 512));
  // 造型 halo、halo-alt（一樣只有系統匣用）
  for (const [name, alt] of [['halo', false], ['halo-alt', true]]) {
    const d = new URL(name + '/', dir);
    fs.mkdirSync(d, { recursive: true });
    await tray(haloArt(alt), d);
    fs.writeFileSync(new URL('icon.png', d), await render(haloArt(alt), 512));
  }
  process.stdout.write('完成：白球 icon.ico（' + sizes.join('、') + 'px）、icon.png、tray*.png；造型 xiaoai/、halo/、halo-alt/ 的 tray*.png、icon.png\n');
  app.quit();
}).catch((e) => { process.stderr.write(String(e?.stack ?? e) + '\n'); app.exit(1); });
