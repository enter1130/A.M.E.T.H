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
 * 球的視窗（透明、點穿）：最大 900×900，展開小面板也不改大小（透明視窗改大小在 Windows 會閃，2026-11-27 使用者回報）。
 * 視窗一定整個放在球所在的螢幕裡（2026-11-30）：原本固定 900×900、球在正中間，螢幕比 900 小（例如 1920×1200 縮放 150% 只有 800 高）
 * 或球在角落時，視窗會伸出螢幕、壓到別的螢幕，Windows 會自己把它縮小，面板就跟球分開（使用者回報）。
 * 所以球不一定在視窗正中間：Main 算好球在視窗裡的位置（layoutFor 的 ball）告訴畫面
 */
export const WIN_W = 900;
export const WIN_H = 900;
/** 球在視窗裡的位置（視窗左上角起算） */
export interface BallLayout {
  win: Rect;
  ball: Point;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * 拖曳中的視窗：只包住球的小方塊（球在正中間），拖曳中只搬視窗、球在視窗裡的位置不變。
 * 原因（2026-11-30 使用者回報）：
 * - 大視窗跨在兩個縮放比例不同的螢幕上時，Electron 用「視窗大部分所在的螢幕」換算位置，不是球所在的螢幕，球會偏離游標；小視窗永遠跟著球在同一個螢幕
 * - 偷看時球心在大視窗邊上，直接拖會一路被裁掉一半；小視窗球一定在正中間
 * 大小留給抓起、落地的動畫（球 60px）
 */
export const DRAG_WIN = 200;
export function dragLayout(c: Point): BallLayout {
  const h = DRAG_WIN / 2;
  return { win: { x: Math.round(c.x) - h, y: Math.round(c.y) - h, width: DRAG_WIN, height: DRAG_WIN }, ball: { x: h, y: h } };
}

/** 第一次出現：工作區右下角，離邊緣 24px */
export const MARGIN = 24;
/** 偷看時露出 45% */
export const PEEK_SHOW = 0.45;

/**
 * 球的中心在 c 時，視窗放哪裡、球在視窗裡的哪裡：
 * 視窗大小是 900×900 和球所在螢幕的工作區（扣掉工作列）取比較小的；盡量讓球在正中間，碰到工作區邊就停在邊上（不伸出去），球改成偏一邊。
 * 用工作區不用整個螢幕：實測 Windows 會把視窗縮到工作區的高度（1920×1200、150% 要求 800 高，實際變 752，2026-11-30）
 * 偷看時球的中心在螢幕外一點點：視窗貼齊螢幕邊，球畫在視窗邊上，超出的部分本來就看不到
 */
export function layoutFor(c: Point, displays: Display[]): BallLayout {
  const b = displayOf(c, displays).workArea;
  const width = Math.min(WIN_W, b.width);
  const height = Math.min(WIN_H, b.height);
  const x = Math.round(clamp(c.x - width / 2, b.x, b.x + b.width - width));
  const y = Math.round(clamp(c.y - height / 2, b.y, b.y + b.height - height));
  return { win: { x, y, width, height }, ball: { x: Math.round(c.x) - x, y: Math.round(c.y) - y } };
}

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
