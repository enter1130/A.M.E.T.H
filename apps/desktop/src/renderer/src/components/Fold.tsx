// 回答裡「標題 ›」那一行（思考、執行任務、使用了 Skill、讀了附件、工具步驟；樣式 .think，10 §2）：點一下展開 / 收合
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { IcChev } from './icons';

export function Fold(p: {
  title: ReactNode;
  className?: string;
  /** 進行中：一開始展開，結束時自動收合 */
  live?: boolean;
  /** 固定展開、不能收（工具步驟等你確認），不顯示箭頭 */
  pinned?: boolean;
  /** 使用者點開時（要讀內容的，例如 Skill 的做法） */
  onOpen?: () => void;
  /** 內容；open：現在展開著 */
  children: (open: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(!!p.live);
  useEffect(() => setOpen(!!p.live), [p.live]);
  const show = open || !!p.pinned;
  const toggle = () => {
    if (p.pinned) return;
    if (!open) p.onOpen?.();
    setOpen(!open);
  };
  return (
    <div className={['think', p.className, show && 'open'].filter(Boolean).join(' ')}>
      <div
        className="th0"
        onClick={toggle}
        {...(p.pinned ? {} : { role: 'button', tabIndex: 0, 'aria-expanded': show, onKeyDown: keyToggle(toggle) })}
      >
        <span>{p.title}</span>
        {!p.pinned && <IcChev />}
      </div>
      {p.children(show)}
    </div>
  );
}

/** 不是 <button> 的「點一下展開」：Enter、空白鍵也能按（全面檢查 08B-35） */
export const keyToggle = (f: () => void) => (e: KeyboardEvent) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  f();
};
