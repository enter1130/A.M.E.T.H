// 懸浮球的特效（汗、星星、失敗的線、氣流、檔案、?、!、紙飛機、墨鏡）：照 docs/mockups/animations.html 第 403–432 行的產生方式，數值不改
// 產生的是固定的 SVG / HTML 字串（不含使用者的內容），用 innerHTML 放進球的 .fx 和 .face
const C = 40,
  R = 40,
  rad = (d: number) => (d * Math.PI) / 180;
const A = [C + R * Math.cos(rad(-45)), C + R * Math.sin(rad(-45))] as const;
const dir = (deg: number) => [Math.cos(rad(deg)), Math.sin(rad(deg))] as const;
const f = (n: number) => n.toFixed(1);
const O = [A[0] - dir(-45)[0] * 2, A[1] - dir(-45)[1] * 2] as const;

export const drops = () =>
  (
    [
      [-83, 11],
      [-45, 15],
      [-7, 10],
    ] as const
  )
    .map(([deg, w], i) => {
      const [c, s] = dir(deg);
      const x = O[0] + c * 3,
        y = O[1] + s * 3,
        h = w * 1.6;
      return `<svg class="drop" viewBox="0 0 12 19" width="${w}" height="${f(h)}" style="left:${f(x - w / 2)}px;top:${f(y)}px;--r:${deg - 90}deg;animation-delay:${i * 0.1}s"><path d="M6 1.2C8.4 6.4 11 9.9 11 13a5 5 0 0 1-10 0C1 9.9 3.6 6.4 6 1.2z"/><ellipse cx="4.2" cy="12.6" rx="1.3" ry="2" fill="#fff" stroke="none"/></svg>`;
    })
    .join('');

const STAR = 'M0-10C.9-3 3-.9 10 0C3 .9.9 3 0 10C-.9 3-3 .9-10 0C-3-.9-.9-3 0-10Z';
const starsAt = (P: readonly [number, number], dl: number) =>
  (
    [
      [-15, -5, 14],
      [0, 0, 28],
      [8, 16, 12],
    ] as const
  )
    .map(([ox, oy, s], i) => {
      const x = P[0] + ox,
        y = P[1] + oy;
      return `<svg class="star" viewBox="-11 -11 22 22" width="${s}" height="${s}" style="left:${f(x - s / 2)}px;top:${f(y - s / 2)}px;animation-delay:${i * dl}s"><path d="${STAR}"/></svg>`;
    })
    .join('');
/** 完成：大星中心在墨鏡右緣外側 */
export const doneStars = () => starsAt([76, 30], 0.12);

export const lines = (len: number, dl: number) =>
  (
    [
      [0, len * 0.75],
      [7, len * 1.15],
      [14, len * 0.9],
    ] as const
  )
    .map(
      ([dx, l], i) =>
        `<svg class="gl" viewBox="0 0 4 ${f(l + 2)}" width="4" height="${f(l + 2)}" style="left:${f(A[0] - 7 + dx)}px;top:${f(A[1] - 24)}px"><line x1="2" y1="1" x2="2" y2="${f(l + 1)}" pathLength="1" style="animation-delay:${i * dl}s"/></svg>`,
    )
    .join('');

export const suck = () =>
  `<div class="suck">${[
    'M -40 8 Q 0 18 40 52',
    'M -48 44 Q 0 38 40 52',
    'M -38 96 Q 4 80 40 52',
    'M -18 -14 Q 16 14 40 52',
    'M -30 72 Q 10 66 40 52',
  ]
    .map(
      (p, i) => `<span class="sk" style="offset-path:path('${p}');animation-delay:${(i * 0.16).toFixed(2)}s"></span>`,
    )
    .join('')}</div>`;

export const mark = (cls: 'q' | 'x', ch: string) =>
  `<span class="mk ${cls}" style="left:${f(A[0] - 4)}px;top:${f(A[1] - 26)}px">${ch}</span>`;

export const doc = () =>
  `<svg class="doc" viewBox="0 0 14 16" width="14" height="16"><path d="M1 1h8l4 4v10H1z" fill="#fff" stroke="#6b7280" stroke-width="1.3"/><path d="M9 1v4h4M4 9h6M4 12h6" fill="none" stroke="#6b7280" stroke-width="1.3"/></svg>`;

export const PLANE =
  '<div class="o3"><div class="o3s"><div class="o3r"><div class="p3"><i class="pw1"></i><i class="pw2"></i><i class="pk"></i></div></div></div></div>';
export const SG = '<b class="sg"><i></i><i></i></b>';

/** 每種狀態：球的 class、右上角特效、臉上的配件（animations.html 的 ROWS） */
export type BallState =
  'idle' | 'typing' | 'shoot' | 'work' | 'confirm' | 'done' | 'error' | 'alert' | 'inhale' | 'reject';
export const STATES: Record<BallState, { cls: string; fx: string; face?: string }> = {
  idle: { cls: 'idle-a', fx: '' },
  // 小面板有字還沒送出：紙飛機一直繞圈（10 §7）；送出那一刻射出（shoot）
  typing: { cls: 'typ loop', fx: PLANE },
  shoot: { cls: 'typ', fx: PLANE },
  work: { cls: 'work work-a', fx: drops() },
  confirm: { cls: 'conf conf-a', fx: mark('q', '?') },
  done: { cls: 'done done-a', fx: doneStars(), face: SG },
  error: { cls: 'err err-a', fx: lines(11, 0.12) },
  alert: { cls: 'alert alert-a', fx: mark('x', '!') },
  inhale: { cls: 'drag drag-b', fx: suck() + doc() },
  reject: { cls: 'rej rej-a', fx: '' },
};
