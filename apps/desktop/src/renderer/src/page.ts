// 每個頁面（主視窗、懸浮球、小面板）一開始呼叫一次 setupPage()：深淺色、動畫長度
// - 外觀照系統的深淺色；使用者在「一般」選的外觀由 Main 設成 nativeTheme（10 §4.7），跟著 prefers-color-scheme 就會換；球本身固定白色（10 §5.6）
// - 動畫長度只寫在 MS：設成 CSS 變數（--t-<名稱>）給 CSS 用，程式也照這裡算什麼時候播完。
//   懸浮球的 anim.css 是 animations.html 原封不動搬來的（數值不改，提案-懸浮球 §4），它的長度另外寫在 ball/mood.ts、BallApp.tsx
export const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

export const MS = {
  /** 側欄滑出、滑回（main-window.css） */
  side: 200,
  /** 拖檔案的虛線框縮回迴紋針（main-window.css） */
  dropZone: 400,
  /** 懸浮球（ball.css）：放下、落地、按一下、出現 / 隱藏的滾動、小面板展開收起時壓一下 */
  land: 500,
  drop: 830,
  press: 360,
  roll: 1_300,
  squash: 450,
  /** 換造型（09 §22）：降下來、飛走、閃一下；鳥居；吸進去（跟吞檔案一樣，anim.css 的吸氣 3.4 秒） */
  swap: 2_400,
  torii: 3_000,
  swallow: 3_400,
} as const;

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function setupPage(): void {
  const root = document.documentElement;
  const apply = () => (root.dataset.theme = darkQuery.matches ? 'dark' : 'light');
  apply();
  darkQuery.addEventListener('change', apply);
  for (const [k, v] of Object.entries(MS)) root.style.setProperty(`--t-${k}`, `${v}ms`);
}
