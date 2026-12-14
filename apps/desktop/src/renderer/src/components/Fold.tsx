// 回答裡「標題 ›」那一行（思考、執行任務、使用了 Skill、讀了附件、工具步驟；樣式 .think，10 §2）：點一下展開 / 收合
import { useEffect, useState, type ReactNode } from 'react';
import { IcChev } from './icons';

export function Fold(p: {
  title: ReactNode;
  className?: string;
  /** 進行中：一開始展開，結束時自動收合 */
  live?: boolean;
  /** 固定展開、不能收（工具步驟等你確認），不顯示箭頭 */
  pinned?: boolean;
  /** 標題閃動（思考中：預設收起，點開看即時的內容，UI-21） */
  blink?: boolean;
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
    <div className={['think', p.className, p.blink && 'live', show && 'open'].filter(Boolean).join(' ')}>
      <div className="th0" onClick={toggle}>
        <span>{p.title}</span>
        {!p.pinned && <IcChev />}
      </div>
      {p.children(show)}
    </div>
  );
}
