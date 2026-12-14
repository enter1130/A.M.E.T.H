// 畫面上「做一件事，失敗就顯示原因」的共用寫法：每個畫面不再自己寫 try/catch 和 setErr(errText(e))
import { useState } from 'react';
import { errText } from '@projecta/shared';

export function useErr() {
  const [err, setErr] = useState('');
  /** 先清掉上次的錯誤再做；失敗時把原因放進 err。回傳做成了沒有 */
  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    setErr('');
    try {
      await f();
      return true;
    } catch (e) {
      setErr(errText(e));
      return false;
    }
  };
  return { err, setErr, run };
}
