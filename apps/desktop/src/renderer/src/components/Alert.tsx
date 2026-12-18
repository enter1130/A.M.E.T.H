// 確認視窗（10 §1、§4.1、§6.2）：瀏覽器原生的 <dialog>，用 showModal() 打開（2026-12-11）。
// 原生的行為：Esc 關掉（cancel 事件）、打開時焦點到第一個能操作的（所以「取消」放最前面＝預設）、Tab 不會跑到後面的頁面、
// 關掉後焦點回到原本的地方、蓋在最上層（不用搬到 body、不用調 z-index）。
// 原本 8 個一直放在畫面上只用 CSS 藏起來，按鈕的 autoFocus 只在第一次載入時作用、Esc 收不到；有 3 個另外用 createPortal 搬到 body
import { useEffect, useRef, type ReactNode } from 'react';

export function Alert({
  open,
  onClose,
  className,
  role = 'alertdialog',
  label,
  children,
}: {
  open: boolean;
  /** 按 Esc（原生的 cancel）時：關掉＝取消 */
  onClose: () => void;
  className?: string;
  /** 要使用者輸入的（重新命名）用 dialog；只是確認的用 alertdialog */
  role?: 'dialog' | 'alertdialog';
  label?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={'alert' + (className ? ` ${className}` : '')}
      role={role}
      aria-label={label}
      // Esc 只關這個視窗：不往上傳到 document 上的 Esc（懸浮球小面板收起、側欄離開選取模式）
      onKeyDown={(e) => e.key === 'Escape' && e.stopPropagation()}
      onCancel={(e) => {
        // 開關由 open 決定：Esc 交給呼叫的地方關（跟按「取消」一樣）
        e.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

/** 先問的確認視窗（UI-35 ⑤：只用來先問，沒成功的不跳視窗）：標題、說明、「取消」「刪除」；按了先關掉確認視窗再做 */
export function Confirm(p: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  text: string;
  /** 按鈕的字，預設「刪除」 */
  action?: string;
  /** 不做的那個按鈕的字，預設「取消」 */
  cancel?: string;
  onConfirm: () => unknown;
}) {
  return (
    <Alert open={p.open} onClose={p.onClose}>
      <b>{p.title}</b>
      <p>{p.text}</p>
      <div className="row">
        <button onClick={p.onClose}>{p.cancel ?? '取消'}</button>
        <button
          className="del"
          onClick={() => {
            p.onClose();
            void p.onConfirm();
          }}
        >
          {p.action ?? '刪除'}
        </button>
      </div>
    </Alert>
  );
}

/**
 * 沒有「取消／儲存」的設定頁最下面紅字的「刪除…」那一列（UI-03、UI-35）；off：現在不能刪的原因（灰掉，寫在下面）；
 * err：刪不掉、清除不了的原因（紅字，寫在下面）
 */
export function DangerRow(p: { label: string; off?: ReactNode; err?: string; onClick: () => void }) {
  return p.off ? (
    <div className="gr danger off">
      <span className="lbl">
        {p.label}
        <small>{p.off}</small>
      </span>
    </div>
  ) : (
    <div className="gr danger" onClick={p.onClick}>
      {p.err ? (
        <span className="lbl">
          {p.label}
          <small className="err">{p.err}</small>
        </span>
      ) : (
        p.label
      )}
    </div>
  );
}
