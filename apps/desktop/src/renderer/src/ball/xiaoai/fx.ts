// 彩蛋「小愛」的元素和特效（09 §22；照 docs/mockups/懸浮球-07-電子幽靈.html，數值不改）
// 產生的是固定的 SVG / HTML 字串（不含使用者的內容），用 innerHTML 放進球裡
import { doc, doneStars, mark, PLANE, type BallState } from '../fx';

const STAR = 'M0-10C.9-3 3-.9 10 0C3 .9.9 3 0 10C-.9 3-3 .9-10 0C-3-.9-.9-3 0-10Z';

/** 身體：故障色偏（平常看不到）、幽靈的形狀、下襬飄散的小方塊；放在 .body 最前面 */
export const BODY_BACK =
  '<div class="glitch"><i></i><i></i></div><div class="gbody"></div>' +
  `<div class="bits">${(
    [
      [14, 72, 0],
      [28, 76, 0.8],
      [44, 73, 1.6],
      [55, 77, 0.4],
      [36, 80, 2.2],
      [66, 72, 1.2],
    ] as const
  )
    .map(([x, y, d]) => `<span style="left:${x}px;top:${y}px;animation-delay:${d}s"></span>`)
    .join('')}</div>`;

/** 光環、髮飾：照 App 圖示的比例換算到 80px 的座標（頭的圓心 40,32、半徑 28）；放在 .body 最後面 */
export const ACCESSORIES = `<svg class="acc" viewBox="0 0 80 80">
  <g class="haloT"><g transform="rotate(-10 29.9 2.4)">
    <ellipse cx="29.9" cy="2.4" rx="30.3" ry="9" fill="none" stroke="#7df9ff" stroke-width="4.5" opacity=".22"/>
    <ellipse class="hline" cx="29.9" cy="2.4" rx="30.3" ry="9" fill="none" stroke="#bffcff" stroke-width="1.6"/>
    <ellipse class="hrun" cx="29.9" cy="2.4" rx="30.3" ry="9" fill="none" stroke="#fff" stroke-width="2.4" pathLength="100" stroke-dasharray="14 86" stroke-linecap="round"/>
  </g>
  <path transform="translate(46.2 7.4) scale(.53)" d="${STAR}" fill="#fff" stroke="#c8fdff" stroke-width="1.4"/></g>
  <g transform="translate(60.9 14.4) rotate(6) scale(.054) translate(-230 -205)" stroke-linejoin="round" stroke-linecap="round">
    <path d="M 105 325 C 110 280 120 232 160 207 C 232 178 330 150 357 38 C 372 120 366 162 300 202 C 240 240 190 252 150 287 C 126 310 112 345 105 375 Z" fill="#7df9ff" fill-opacity=".6" stroke="#e6feff" stroke-width="18"/>
    <path d="M 105 325 C 140 290 190 262 248 248" fill="none" stroke="#e6feff" stroke-width="14"/>
    <path d="M 228 150 C 233 185 240 192 292 193 C 246 200 240 210 242 250 C 232 222 222 218 184 222 C 220 210 224 198 228 150 Z" fill="#fff" stroke="#bffcff" stroke-width="10"/>
  </g></svg>`;

/** 臉上：臉紅（失敗時才看得到） */
export const FACE = '<div class="blush"><i></i><i></i></div>';

/** 輸入中：繞著飛的小星光 */
const ORB = `<div class="gorb"><svg viewBox="-11 -11 22 22" width="12" height="12"><path d="${STAR}"/></svg></div>`;

/** 工作中（在唱歌）：右邊、頭的高度冒出的音符，青色、粉紅交錯；r 往另一邊搖 */
const NOTES = (
  [
    [62, 22, 0, '♪', ''],
    [68, 16, 0.7, '♫', 'p r'],
    [58, 12, 1.4, '♪', 'p'],
    [70, 26, 2.1, '♫', 'r'],
  ] as const
)
  .map(
    ([x, y, d, ch, c]) =>
      `<span class="gnote ${c}" style="left:${x}px;top:${y}px;animation-delay:${d}s">${ch}</span>`,
  )
  .join('');

/** 被吸到頭頂上方阿列夫一的眼睛（40,-16）的小方塊 */
const ALEPH_SUCK = [
  'M -40 8 Q 0 0 40 -16',
  'M -48 44 Q 0 20 40 -16',
  'M -18 62 Q 8 22 40 -16',
  'M 112 28 Q 80 0 40 -16',
  'M 100 66 Q 72 18 40 -16',
];
const gsuck = () =>
  `<div>${ALEPH_SUCK.flatMap((p, i) =>
    [0, 0.25].map(
      (d) => `<span class="gsk" style="offset-path:path('${p}');animation-delay:${(i * 0.08 + d).toFixed(2)}s"></span>`,
    ),
  ).join('')}</div>`;

/** 阿列夫一的眼睛：杏仁形的眼眶、藍白發光邊緣帶一點橘的虹膜、兩層反向旋轉的能量流、黑色瞳孔（沒有光柱，使用者：像外星人的光） */
const ALEPH = `<svg class="galeph" viewBox="-30 -16 60 32" width="56" height="30">
  <defs>
    <radialGradient id="alIris"><stop offset="0" stop-color="#fff"/><stop offset=".3" stop-color="#d9fbff"/><stop offset=".55" stop-color="#4fb6ff"/>
      <stop offset=".8" stop-color="#2346c7"/><stop offset="1" stop-color="#ff9b6a"/></radialGradient>
    <clipPath id="alLens"><path d="M -27 0 Q 0 -17 27 0 Q 0 17 -27 0 Z"/></clipPath>
  </defs>
  <path d="M -29 0 Q 0 -20 29 0 Q 0 20 -29 0 Z" fill="none" stroke="#7df9ff" stroke-width="3" opacity=".35"/>
  <path d="M -27 0 Q 0 -17 27 0 Q 0 17 -27 0 Z" fill="#0a0f2e"/>
  <g clip-path="url(#alLens)">
    <circle r="12.5" fill="url(#alIris)"/>
    <g class="swirl" fill="none" stroke="#e6feff" stroke-width="1.1" stroke-linecap="round" opacity=".85">
      <path d="M 0 -11 A 11 11 0 0 1 9.5 5.5"/><path d="M -9.5 5.5 A 11 11 0 0 1 -6 -9"/><path d="M 4 9 A 10 10 0 0 1 -8 6"/></g>
    <g class="swirl2" fill="none" stroke="#9fd8ff" stroke-width=".8" stroke-linecap="round" opacity=".8">
      <path d="M 7 -4 A 8 8 0 0 1 -2 7.7"/><path d="M -7 3 A 8 8 0 0 1 2 -7.7"/></g>
    <circle class="pupil" r="4.6" fill="#03040c"/>
  </g>
  <path d="M -27 0 Q 0 -17 27 0 Q 0 17 -27 0 Z" fill="none" stroke="#bffcff" stroke-width=".9"/>
</svg>`;

/** 失敗時躲的門：深紫門板、青色發光門框、拱形門頂、小門把 */
const DOOR = `<svg class="gdoor" viewBox="0 0 34 70" width="34" height="70">
  <path d="M 2 70 V 16 A 15 15 0 0 1 32 16 V 70 Z" fill="#3a1640" stroke="#7df9ff" stroke-width="2"/>
  <path d="M 6 70 V 17 A 11 11 0 0 1 28 17 V 70" fill="none" stroke="#bffcff" stroke-width=".8" opacity=".6"/>
  <circle cx="9" cy="44" r="1.8" fill="#ffcc4d"/></svg>`;

/** 拒絕：被阿列夫一吸進去又吐出來的檔案＋小 ✕ */
const SPIT =
  '<svg class="gspit" viewBox="0 0 14 16" width="14" height="16"><path d="M1 1h8l4 4v10H1z" fill="#fff" stroke="#6b7280" stroke-width="1.3"/><path d="M9 1v4h4M4 9h6M4 12h6" fill="none" stroke="#6b7280" stroke-width="1.3"/></svg>' +
  '<span class="gno">✕</span>';

/** 每種狀態的特效（取代白球的 fx；臉上不戴墨鏡） */
export const FX: Record<BallState, string> = {
  idle: '',
  typing: ORB,
  // 送出：小星光換成紙飛機射出（照白球）
  shoot: PLANE,
  work: NOTES,
  confirm: mark('q', '?'),
  done: doneStars(),
  error: DOOR,
  alert: mark('x', '!'),
  inhale: ALEPH + gsuck() + doc(),
  reject: ALEPH + SPIT,
};

/** 切換動畫（白球 ↔ 小愛）：阿列夫一的眼睛＋被吸的小方塊（直接用吞檔案的） */
export const SWAP_FX = ALEPH + gsuck();
