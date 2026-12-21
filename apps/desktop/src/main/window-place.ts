// 主視窗的大小、位置（UI-38 ⑪）：記住上次的（還有是不是放到最大），下次開 App 照原樣；
// 那個位置不在任何螢幕上了（螢幕拔掉、解析度變了）就回到預設大小、主螢幕中間（不給 x、y，Electron 會放在中間）
import type { MainWindowPlace } from '@projecta/shared';

type Rect = { x: number; y: number; width: number; height: number };

export const MAIN_DEFAULT = { width: 900, height: 680 };
/** 最小的視窗（比這個小的存檔當成壞掉的） */
const MIN = { width: 480, height: 360 };

/**
 * 開視窗時用的大小、位置、要不要放到最大：上次的視窗正中間在某個螢幕的工作區裡才照上次的（大小不超過那個工作區），
 * 不然預設大小、主螢幕中間、不放大
 */
export function mainPlace(
  saved: MainWindowPlace | undefined,
  workAreas: readonly Rect[],
): { bounds: Partial<Rect> & typeof MAIN_DEFAULT; maximized: boolean } {
  const fallback = { bounds: { ...MAIN_DEFAULT }, maximized: false };
  if (!saved || saved.width < MIN.width || saved.height < MIN.height) return fallback;
  const cx = saved.x + saved.width / 2;
  const cy = saved.y + saved.height / 2;
  const wa = workAreas.find((a) => cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height);
  if (!wa) return fallback;
  const width = Math.min(saved.width, wa.width);
  const height = Math.min(saved.height, wa.height);
  return {
    bounds: {
      x: Math.min(Math.max(saved.x, wa.x), wa.x + wa.width - width),
      y: Math.min(Math.max(saved.y, wa.y), wa.y + wa.height - height),
      width,
      height,
    },
    maximized: saved.maximized,
  };
}
