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
 * 球的視窗（透明、點穿）：固定 360×200、球在正中間，**永遠不改大小**（09 §18、spikes/19）。
 * 原本球和小面板同一個 900×900 的視窗，拖動時要換成小視窗、放開再換回來；Windows 改透明視窗大小要重新準備整塊畫面，
 * 球會透明 76～172 毫秒（2026-12-01 使用者回報拖動開始時閃一下）。小面板改成自己一個視窗後，球的視窗只要放得下球的動畫：
 * 左右各留 130px 給「出現 / 隱藏」從旁邊滾進來（ball.css rollInA），上下留給抓起、落地、跳動、影子。
 * 偷看時視窗一大半在螢幕外，Windows 不會推回來（spikes/19 B）
 */
export const BALL_WIN = { width: 360, height: 200 };
export function ballWindow(c: Point): Rect {
  return {
    x: Math.round(c.x - BALL_WIN.width / 2),
    y: Math.round(c.y - BALL_WIN.height / 2),
    ...BALL_WIN,
  };
}

/**
 * 小面板的視窗（09 §18 決定 ③）：不透明、大小剛好是面板（陰影和圓角交給 Windows，2026-12-01 從透明視窗改過來）、建好藏著，點球時放到球旁邊。
 * 版面照 UI-05：面板 360×452（panel.css .stack / .pnl），輸入膠囊（44px、離面板底 8px）的中心對齊球心：
 * 面板的右緣在球心（球在左半邊：左緣在球心），面板底邊 = 球心 + 30（球在上半部：面板頂邊 = 球心 − 30，往下展開）
 */
export const PANEL = { width: 360, height: 452 };
export const PANEL_MARGIN = 0;
export function panelLayout(c: Point, displays: Display[]): { win: Rect; up: boolean; left: boolean } {
  const up = inUpperHalf(c, displays);
  const left = rollSide(c, displays) === 'left';
  // 限制在球所在螢幕的工作區裡（09 §20 #6：螢幕矮時往上展開會伸到上面那台縮放比例不同的螢幕）；放不下就往內移，膠囊就不再對齊球心
  const a = displayOf(c, displays).workArea;
  const sx = clamp(left ? c.x : c.x - PANEL.width, a.x, a.x + a.width - PANEL.width);
  const sy = clamp(up ? c.y - 30 : c.y + 30 - PANEL.height, a.y, a.y + a.height - PANEL.height);
  return {
    win: {
      x: Math.round(sx - PANEL_MARGIN),
      y: Math.round(sy - PANEL_MARGIN),
      width: PANEL.width + PANEL_MARGIN * 2,
      height: PANEL.height + PANEL_MARGIN * 2,
    },
    up,
    left,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** 第一次出現：工作區右下角，離邊緣 24px */
export const MARGIN = 24;
/** 偷看時露出 45% */
export const PEEK_SHOW = 0.45;

const inside = (p: Point, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** 第一次出現的位置：主螢幕右下角（工作列上方） */
export function defaultCenter(primary: Display): Point {
  const w = primary.workArea;
  return { x: w.x + w.width - MARGIN - BALL / 2, y: w.y + w.height - MARGIN - BALL / 2 };
}

/** 記住的位置還在某個螢幕的工作區裡就用它；那個螢幕不在了（拔掉、改排列）就回到主螢幕右下角 */
export function homeCenter(saved: Point | undefined, displays: Display[], primary: Display): Point {
  // 以前存的位置可能有一部分在螢幕外（拖曳沒限制，2026-11-30 之前）：拉回工作區裡
  if (saved && displays.some((d) => inside(saved, d.workArea))) return keepOnScreen(saved, displays);
  return defaultCenter(primary);
}

/**
 * 球整顆留在工作區裡（拖曳、放開、啟動時）：碰到邊就停住，拖不出去（2026-11-30 使用者回報可以拖到螢幕外看不到的地方）。
 * 用「沒限制前的位置」找螢幕，才拖得到旁邊的螢幕；只有偷看會刻意讓球一半在螢幕外（peekTarget）
 */
export function keepOnScreen(c: Point, displays: Display[]): Point {
  const a = displayOf(c, displays).workArea;
  const r = BALL / 2;
  return { x: clamp(c.x, a.x + r, a.x + a.width - r), y: clamp(c.y, a.y + r, a.y + a.height - r) };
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
