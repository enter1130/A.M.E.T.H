// 畫面上「做一件事，失敗就顯示原因」的共用寫法：每個畫面不再自己寫 try/catch 和 setErr(errText(e))
// 原因放在哪裡照 UI-35：表單按「儲存」沒成功 → 按鈕左邊（FormActions）；一列的設定值、按鈕 → 那一列的標籤下面（Lbl）
import { useState } from 'react';
import { errText } from '@projecta/shared';

export function useErr() {
  const [err, setErr] = useState('');
  /** 做到一半（「儲存中…」、按鈕灰掉，不能連按） */
  const [busy, setBusy] = useState(false);
  /** 先清掉上次的錯誤再做；失敗時把原因放進 err。回傳做成了沒有 */
  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    setErr('');
    setBusy(true);
    try {
      await f();
      return true;
    } catch (e) {
      setErr(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { err, setErr, busy, run };
}

/** 清單、設定頁每一列各自的錯誤（key 是那一列）：原因只顯示在出問題的那一列下面 */
export function useRowErrs() {
  const [errs, setErrs] = useState<Record<string, string>>({});
  const run = async (key: string, f: () => Promise<unknown>): Promise<boolean> => {
    setErrs((x) => ({ ...x, [key]: '' }));
    try {
      await f();
      return true;
    } catch (e) {
      setErrs((x) => ({ ...x, [key]: errText(e) }));
      return false;
    }
  };
  return { of: (key: string) => errs[key] ?? '', run };
}
