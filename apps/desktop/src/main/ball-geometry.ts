// 懸浮球的位置計算（提案-懸浮球 §1、§6 #2 #6；09 §10 決定 ③）：純函式，方便測試
// 座標一律是螢幕座標（DIP）；記住的是「球的中心」

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Display {
  id: number;
  bounds: Rect;
  workArea: Rect;
}
export interface Point {
  x: number;
  y: number;
}

/** 球的直徑（桌面上 60px，2026-11-27 使用者決定：80px 太大、48px 太小；animations.html 的 80px 等比例縮小；展開小面板時也是 60px） */
export const BALL = 60;
/**
 * 球的視窗（透明、點穿）：大小固定 900×900、球在正中間，展開小面板也不改大小、不移動（透明視窗改大小在 Windows 會閃，2026-11-27 使用者回報）。
 * 面板往左或往右（球在螢幕左半邊時往右）、往上或往下（球在上半部時往下）都放得下
 */
export const WIN_W = 900;
export const WIN_H = 900;
export const BALL_X = 450;
export const BALL_Y = 450;
/** 第一次出現：工作區右下角，離邊緣 24px */
export const MARGIN = 24;
/** 偷看時露出 45% */
export const PEEK_SHOW = 0.45;

export const windowFor = (c: Point): Rect => ({
  x: Math.round(c.x - BALL_X),
  y: Math.round(c.y - BALL_Y),
  width: WIN_W,
  height: WIN_H,
});

const inside = (p: Point, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** 第一次出現的位置：主螢幕右下角（工作列上方） */
export function defaultCenter(primary: Display): Point {
  const w = primary.workArea;
  return { x: w.x + w.width - MARGIN - BALL / 2, y: w.y + w.height - MARGIN - BALL / 2 };
}

/** 記住的位置還在某個螢幕的工作區裡就用它；那個螢幕不在了（拔掉、改排列）就回到主螢幕右下角 */
export function homeCenter(saved: Point | undefined, displays: Display[], primary: Display): Point {
  if (saved && displays.some((d) => inside(saved, d.workArea))) return saved;
  return defaultCenter(primary);
}

/** 球所在的螢幕（中心點落在哪個螢幕；都不在就找最近的） */
export function displayOf(c: Point, displays: Display[]): Display {
  const hit = displays.find((d) => inside(c, d.bounds));
  if (hit) return hit;
  const dist = (d: Display) => {
    const b = d.bounds;
    const dx = Math.max(b.x - c.x, 0, c.x - (b.x + b.width));
    const dy = Math.max(b.y - c.y, 0, c.y - (b.y + b.height));
    return dx * dx + dy * dy;
  };
  return [...displays].sort((a, b) => dist(a) - dist(b))[0]!;
}

/**
 * 偷看（§1）：滑到最近的左 / 右螢幕邊緣，露出 45%。
 * 那一邊外面還有別的螢幕（左右排列的相鄰邊）就不能躲，改去另一邊；兩邊都有螢幕時才用最近的那邊
 */
export function peekTarget(c: Point, displays: Display[]): { side: 'left' | 'right'; center: Point } {
  const d = displayOf(c, displays);
  const b = d.bounds;
  const neighbor = (side: 'left' | 'right') =>
    displays.some((o) => {
      if (o.id === d.id) return false;
      const touches = side === 'left' ? o.bounds.x + o.bounds.width === b.x : o.bounds.x === b.x + b.width;
      return touches && c.y >= o.bounds.y && c.y < o.bounds.y + o.bounds.height;
    });
  const nearRight = b.x + b.width - c.x < c.x - b.x;
  let side: 'left' | 'right' = nearRight ? 'right' : 'left';
  const other = side === 'right' ? 'left' : 'right';
  if (neighbor(side) && !neighbor(other)) side = other;
  // 露出 45%：球的中心在螢幕外一點點（30 − 27 px）
  const shown = BALL * PEEK_SHOW;
  const x = side === 'right' ? b.x + b.width - shown + BALL / 2 : b.x + shown - BALL / 2;
  const y = Math.min(Math.max(c.y, b.y + BALL / 2), b.y + b.height - BALL / 2);
  return { side, center: { x, y } };
}

/** 出現 / 隱藏從哪一邊滾：球在螢幕右半就從右邊，左半就從左邊 */
export function rollSide(c: Point, displays: Display[]): 'left' | 'right' {
  const b = displayOf(c, displays).bounds;
  return c.x >= b.x + b.width / 2 ? 'right' : 'left';
}

/** 球在螢幕上半部：右鍵選單、小面板往下展開 */
export function inUpperHalf(c: Point, displays: Display[]): boolean {
  const b = displayOf(c, displays).bounds;
  return c.y < b.y + b.height / 2;
}
