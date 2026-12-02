// 懸浮球的造型 halo 的元素和特效（09 §22；照 docs/private/ 裡定案的 mockup，數值不改）
// 產生的是固定的 SVG / HTML 字串（不含使用者的內容），用 innerHTML 放進球裡
import { doc, doneStars, mark, suck, type BallState } from '../fx';
import type { SkinModule } from '../../ballSkin';

/** 光環（80px 座標；球的圓心 40,40、半徑 40）：光暈、細線、繞圈的亮點（切換動畫飛的那個不要亮點） */
const halo = (run = true) => `<g class="hx-haloF"><g class="hx-haloT"><g class="hx-halo" transform="rotate(-8 40 -6)">
    <ellipse class="hx-glow" cx="40" cy="-6" rx="25" ry="7" fill="none" stroke="#5fd6ff" stroke-width="5" opacity=".25"/>
    <ellipse class="hx-line" cx="40" cy="-6" rx="25" ry="7" fill="none" stroke="#7fe3ff" stroke-width="1.8"/>
    ${run ? '<ellipse class="hx-run" cx="40" cy="-6" rx="25" ry="7" fill="none" stroke="#fff" stroke-width="2.4" pathLength="100" stroke-dasharray="10 90" stroke-linecap="round"/>' : ''}
  </g></g></g>`;

/** 白色兔耳蝴蝶結：兩片長長的耳朵＋中間的結，別在頭的右上方 */
const BOW = `<g class="hx-bow" transform="translate(62 8) rotate(18)">
    <path class="hx-ear l" d="M -1 0 C -9 -6 -12 -18 -7 -24 C -3 -19 -1 -10 1 -1 Z" fill="#fff" stroke="#c9d6e8" stroke-width="1"/>
    <path class="hx-ear r" d="M 1 0 C 10 -4 16 -14 13 -21 C 8 -17 4 -9 -1 -1 Z" fill="#fff" stroke="#c9d6e8" stroke-width="1"/>
    <path d="M -6 2 Q 0 0 6 2 Q 0 5 -6 2 Z" fill="#fff" stroke="#c9d6e8" stroke-width="1"/>
    <circle r="2.2" fill="#eaf2ff" stroke="#c9d6e8" stroke-width=".8"/>
  </g>`;

/** 炸蝦（另一個配色的提醒到點）：金黃色凹凸的麵衣＋紅橘色分岔的蝦尾 */
const SHRIMP = `<svg class="snack alt-s" viewBox="-14 -9 28 18" width="28" height="18"><g transform="rotate(-14)">
    <path d="M 7.5 -0.5 Q 10 -3.5 13 -4.5 Q 11.6 -2 12.2 -0.6 Q 10.6 -1.2 9.6 -0.2 Q 11 1.4 12.6 3.4 Q 9.6 2.8 7.6 1.2 Z" fill="#e2572b"/>
    <path d="M -11.5 0.5 Q -12 -3.2 -8.6 -3.8 Q -7.4 -5.4 -5 -4.6 Q -3.6 -5.8 -1.6 -4.9 Q 0 -5.9 1.8 -4.8 Q 3.6 -5.3 5 -4 Q 7.4 -3.6 8.4 -1.6 Q 9.2 0.6 7.6 1.8 Q 6.4 3.4 4 3.6 Q 1.8 4.8 -0.6 4.2 Q -2.6 5.2 -4.8 4.4 Q -7 5 -8.6 3.8 Q -11.2 3.4 -11.5 0.5 Z" fill="#f7a823"/>
    <path d="M -11 1.4 Q -9.6 3.8 -6.6 4.2 Q -3.2 4.6 0 3.6 Q 4 3.2 7.8 1.2 Q 6.4 3.4 4 3.6 Q 1.8 4.8 -0.6 4.2 Q -2.6 5.2 -4.8 4.4 Q -7 5 -8.6 3.8 Q -10.4 3.2 -11 1.4 Z" fill="#ef8a14"/>
    <g fill="#fcc94a"><circle cx="-8.4" cy="-1.6" r="1.5"/><circle cx="-5" cy="-2.6" r="1.3"/><circle cx="-1.4" cy="-2.9" r="1.4"/><circle cx="2" cy="-2.6" r="1.2"/><circle cx="5" cy="-1.6" r="1.1"/><circle cx="-6.6" cy="1" r="1.1"/><circle cx="-2.8" cy="0.4" r="1"/><circle cx="1" cy="0.6" r="1"/><circle cx="4.4" cy="1" r=".8"/></g>
    <g fill="none" stroke="#fde7a6" stroke-width=".55" stroke-linecap="round"><path d="M -9.4 -1.4 Q -8.6 -2.6 -7.4 -2.4"/><path d="M -2.4 -3.2 Q -1.4 -4 -0.4 -3.6"/><path d="M 3.6 -1.8 Q 4.4 -2.4 5.4 -2"/></g>
  </g></svg>`;

/** 牛奶瓶的形狀（瓶身外框、牛奶的裁切形狀共用） */
const BOTTLE = 'M -3 -11 V -8 Q -9 -6 -9 -1 V 12 Q -9 15 -6 15 H 6 Q 9 15 9 12 V -1 Q 9 -6 3 -8 V -11 Z';

/**
 * 平板螢幕上的畫面（.body 裡、臉的後面；只有平板、而且是那個狀態才看得到，見 halo.css）。
 * 牛奶的裁切形狀用固定的 id：同一個視窗裡同時只有一顆球在工作中（切換動畫的兩顆都是待機）
 */
const SCREENS =
  '<div class="up"><i class="bar"><b></b></i></div>' +
  `<div class="bell"><span class="snack hx-s">🌭</span>${SHRIMP}
    <svg class="rings" viewBox="-14 -12 28 24" width="30" height="26"><path class="ring" d="M -12.5 -4 Q -13.5 0 -12.5 4 M 12.5 -4 Q 13.5 0 12.5 4" fill="none" stroke="#2f7fe0" stroke-width="1.4" stroke-linecap="round"/></svg></div>` +
  '<div class="noface"><svg viewBox="-12 -12 24 24" width="26" height="26"><path d="M -6 -6 L 6 6 M 6 -6 L -6 6" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></svg></div>' +
  '<div class="lock"><span class="tm">10<i>:</i>24</span><span class="dt"></span></div>' +
  `<div class="typing">${[1, 2, 3, 4, 5, 6].map((i) => `<i class="dot d${i}"></i>`).join('')}<i class="caret"></i></div>` +
  // 送出：輸入框摺成的平面紙飛機＋飛過的虛線
  '<svg class="splane" viewBox="-11 -8 22 16"><path class="pf ps" d="M -10 1 L 10 -7 L 3 7 L 0 2 Z" fill="#fff" stroke="#2f7fe0" stroke-width="1.2" stroke-linejoin="round"/><path class="ps" d="M 0 2 L 10 -7" fill="none" stroke="#2f7fe0" stroke-width="1"/></svg>' +
  '<svg class="strail" viewBox="0 0 34 30"><path d="M 0 30 Q 14 26 32 2" fill="none" stroke="#2f7fe0" stroke-width="1.2" stroke-dasharray="3 3" stroke-linecap="round" pathLength="40"/></svg>' +
  '<span class="qface">?</span>' +
  '<div class="okface"><svg viewBox="-12 -12 24 24" width="28" height="28"><path d="M -7 0.5 L -2 5.5 L 7.5 -5" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>' +
  `<div class="bsod"><svg class="bsodsvg" viewBox="0 0 56 44" preserveAspectRatio="xMidYMid slice">
    <rect width="56" height="44" fill="#0078d7"/>
    <text x="5" y="17" font-family="Segoe UI,sans-serif" font-size="14" fill="#fff">:(</text>
    <rect x="5" y="21" width="40" height="1.6" rx=".8" fill="#fff" opacity=".95"/><rect x="5" y="24.4" width="30" height="1.6" rx=".8" fill="#fff" opacity=".95"/>
    <rect x="5" y="28.6" width="14" height="1.4" rx=".7" fill="#fff" opacity=".8"/>
    <g transform="translate(5 32)"><rect width="8" height="8" fill="#fff"/>
      <path d="M1 1h2v2H1zM5 1h2v2H5zM1 5h2v2H1zM4 4h1v1H4zM5 5h2v2H5zM3 3h1v1H3z" fill="#0078d7"/></g>
    <rect x="15" y="33" width="26" height="1.2" rx=".6" fill="#fff" opacity=".75"/><rect x="15" y="36" width="20" height="1.2" rx=".6" fill="#fff" opacity=".75"/>
  </svg></div>` +
  `<svg class="milk" viewBox="-12 -17 24 34" width="26" height="36"><defs><clipPath id="hxMilk"><path d="${BOTTLE}"/></clipPath></defs>
    <path d="${BOTTLE}" fill="rgba(255,255,255,.75)"/>
    <g clip-path="url(#hxMilk)"><rect class="milkLv" x="-10" y="-5" width="20" height="22" fill="#ffb3cd"/>
      <circle class="bub" cx="-4" cy="12" r="1"/><circle class="bub b2" cx="3" cy="13" r=".8"/><circle class="bub b3" cx="0" cy="12" r=".7"/></g>
    <path d="${BOTTLE}" fill="none" stroke="#9fb2c8" stroke-width="1.1"/>
    <rect class="cap" x="-4.2" y="-15.5" width="8.4" height="4.5" rx="1.2" fill="#ff7fa8" stroke="#e0628c" stroke-width=".8"/>
    <circle class="lbl" cx="0" cy="6" r="4.6" fill="#fff" stroke="#f3c2d2" stroke-width=".6"/>
    <g class="berry"><path d="M 0 9 Q -3.2 6.4 -2.6 3.8 Q -1.6 2.6 0 3.4 Q 1.6 2.6 2.6 3.8 Q 3.2 6.4 0 9 Z" fill="#ff4d6d"/>
      <path d="M -1.8 3.4 L 0 1.8 L 1.8 3.4 L 0 2.9 Z" fill="#3cb371"/>
      <circle cx="-1" cy="5.4" r=".35" fill="#ffe08a"/><circle cx="1" cy="6.2" r=".35" fill="#ffe08a"/><circle cx="0" cy="4.6" r=".35" fill="#ffe08a"/></g>
    <g class="choco"><rect x="-2.8" y="2.6" width="5.6" height="6.8" rx=".8" fill="#6b3b22"/>
      <path d="M 0 2.6 V 9.4 M -2.8 4.9 H 2.8 M -2.8 7.1 H 2.8" stroke="#3f2213" stroke-width=".45"/>
      <path d="M 2.8 6.2 L 1.2 9.4 H 2 Q 2.8 9.4 2.8 8.6 Z" fill="#c9cdd6"/></g>
    <path d="M -7 -2 V 10" stroke="#fff" stroke-width="1.2" stroke-linecap="round" opacity=".7"/></svg>`;

/** 待機打瞌睡時冒的 Zzz */
const ZZZ = (
  [
    [52, 18, 0],
    [56, 14, 0.5],
    [61, 10, 1],
  ] as const
)
  .map(
    ([x, y, d], i) =>
      `<span class="zz" style="left:${x}px;top:${y}px;font-size:${8 + i * 2}px;animation-delay:${d}s">z</span>`,
  )
  .join('');

/** 失敗：兩滴眼淚（放在臉上，跟著頭動） */
const TEARS = '<span class="tear l"></span><span class="tear r"></span>';

/** 一個配色的造型；alt：另一個配色，光環、蝴蝶結左右鏡射 */
export function makeSkin(alt: boolean): SkinModule {
  const mirror = (svg: string) => (alt ? `<g transform="translate(80 0) scale(-1 1)">${svg}</g>` : svg);
  const fx: Record<BallState, string> = {
    idle: ZZZ,
    typing: '',
    // 送出：沒有紙飛機（使用者：不是白球就不要紙飛機），螢幕上還是輸入框
    shoot: '',
    work: '',
    confirm: mark('q', '?'),
    done: doneStars(),
    error: '',
    alert: mark('x', '!'),
    // 吞檔案：白球的氣流、檔案（halo.css 在平板上藏起來，換成 loading 條）
    inhale: suck() + doc(),
    reject: '',
  };
  return {
    // 只有平板的樣子（使用者決定不做圓球）
    cls: alt ? 'halo alt tablet' : 'halo tablet',
    swap: 'halo',
    bodyBack: '',
    accessories: SCREENS,
    face: '',
    stateFace: { error: TEARS },
    outside: `<svg class="hx-acc" viewBox="0 0 80 80">${mirror(halo() + BOW)}</svg>`,
    fx,
    swapFx: `<svg class="fly" viewBox="0 0 80 80" style="overflow:visible">${mirror(halo(false))}</svg>`,
  };
}
