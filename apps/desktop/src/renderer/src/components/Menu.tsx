// 選單和彈出面板（個人檔案選單、右鍵選單、附件清單、任務的時間 / 日期面板）：一律用原生的 popover
// - 點外面、按 Esc 由瀏覽器關，不自己監聽 click、keydown；放在最上層，不會被捲動區切掉
// - 接在按鈕旁邊的：按鈕加 m.trigger（點一下打開 / 關上），位置在 CSS 用 position-area 對著 m.anchor 寫
// - 右鍵選單：onContextMenu={m.openAt} 從滑鼠位置打開（擋掉瀏覽器的選單、不往外傳），超出視窗就往上、往左移（離邊緣 8px）
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';

export function useMenu() {
  const id = 'm' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  /** 選單對齊的元素（CSS anchor） */
  const anchor = { anchorName: `--${id}` } as CSSProperties;
  return {
    id,
    ref,
    open,
    setOpen,
    at,
    anchor,
    /** 打開選單的按鈕 */
    trigger: { popoverTarget: id, 'aria-expanded': open, style: anchor },
    openAt: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setAt({ x: e.clientX, y: e.clientY });
      ref.current?.showPopover();
    },
    close: () => ref.current?.hidePopover(),
  };
}
export type MenuState = ReturnType<typeof useMenu>;

/** 有打開的選單：Esc 只關選單（瀏覽器關），不做那個畫面自己的 Esc */
export const menuOpen = () => !!document.querySelector(':popover-open');

export function Menu(p: { m: MenuState; className: string; role?: string; label?: string; children: ReactNode }) {
  const { m } = p;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = m.ref.current;
    if (!m.open || !m.at || !el) return setPos(null);
    const g = 8;
    setPos({
      left: Math.max(g, Math.min(m.at.x, window.innerWidth - el.offsetWidth - g)),
      top: Math.max(g, Math.min(m.at.y, window.innerHeight - el.offsetHeight - g)),
    });
  }, [m.open, m.at]);
  const style: CSSProperties = m.at
    ? (pos ?? { left: m.at.x, top: m.at.y })
    : ({ positionAnchor: `--${m.id}` } as CSSProperties);
  return (
    <div
      ref={m.ref}
      id={m.id}
      popover="auto"
      role={p.role ?? 'menu'}
      aria-label={p.label}
      className={p.className}
      style={style}
      onToggle={(e) => m.setOpen((e as unknown as ToggleEvent).newState === 'open')}
    >
      {p.children}
    </div>
  );
}
