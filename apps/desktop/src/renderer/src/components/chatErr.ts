// 對話頁「按了沒成功」的原因（10 §6.5、UI-38 ⑧）：一律寫在輸入膠囊正上方那一行，送出失敗、附件收不下、
// 個人檔案選單、側欄刪對話、檔案標籤、圖片、回答裡的檔案連結都放這裡；下一次操作（再做一件事、送出）就換掉或清掉。
// 一個視窗只有一個對話頁（主視窗、小面板各自一份），所以放在模組裡，Markdown 的連結這種拿不到畫面資料的也能用
import { useSyncExternalStore } from 'react';
import { errText } from '@projecta/shared';

/** 那一行現在寫的：沒成功的原因，或做完了看不出來的結果（ok，例如「已複製圖片」，全面檢查 08E-15） */
export interface ChatLine {
  text: string;
  ok?: boolean;
}
let line: ChatLine = { text: '' };
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

function setLine(next: ChatLine) {
  if (next.text === line.text && !!next.ok === !!line.ok) return;
  line = next;
  for (const f of subs) f();
}

export const setChatErr = (text: string) => setLine({ text });
/** 做完了畫面上看不出來的（複製圖片、另存新檔）：同一行寫結果，沒有警告圖示 */
export const setChatDone = (text: string) => setLine({ text, ok: true });

/** 先清掉上次的原因再做；失敗時寫上「prefix：原因」（沒給 prefix 就只寫原因）。回傳做成了沒有 */
export async function runChat(f: () => Promise<unknown>, prefix = ''): Promise<boolean> {
  setChatErr('');
  try {
    await f();
    return true;
  } catch (e) {
    setChatErr(prefix ? `${prefix}：${errText(e)}` : errText(e));
    return false;
  }
}

export const useChatLine = (): ChatLine => useSyncExternalStore(subscribe, () => line);
