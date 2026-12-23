// 確認卡改到一半的內容（建立 / 修改任務、新增 / 修改 Skill、MCP 要你填的資料）放在 Main：
// 主視窗和小面板開著同一張卡時兩邊是同一份，按「新增」「儲存」「送出」送的就是兩邊一起改的（全面檢查）。
// 設定頁的表單沒有確認卡，欄位是這個視窗自己的
import { useEffect, useState } from 'react';
import { errText } from '@projecta/shared';
import { api } from '../state';

/** 這個視窗：Main 通知回來的是自己改的就不用再套一次（不然打字快時會被前一個字蓋回去） */
const WINDOW_ID = crypto.randomUUID();

export interface CardDraft {
  /** 改過的欄位（沒改過的照卡片原本的內容） */
  values: Record<string, unknown>;
  set: (field: string, value: unknown) => void;
  /** 跟 Main 拿、存不成功的原因 */
  err: string;
}

/** 確認卡（toolCallId）的內容 */
export function useCardDraft(toolCallId: string): CardDraft {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    // 卡片出現時拿另一個視窗已經改的；拿到之前自己先改的那幾欄照自己的
    api.chat.cardDraft(toolCallId).then(
      (v) => live && setValues((cur) => ({ ...v, ...cur })),
      (e) => live && setErr(errText(e)),
    );
    const off = api.chat.onCardDraft((c) => {
      if (c.toolCallId === toolCallId && c.from !== WINDOW_ID) setValues((cur) => ({ ...cur, [c.field]: c.value }));
    });
    return () => {
      live = false;
      off();
    };
  }, [toolCallId]);
  return {
    values,
    err,
    set: (field, value) => {
      setValues((cur) => ({ ...cur, [field]: value }));
      api.chat.setCardDraft({ toolCallId, field, value, from: WINDOW_ID }).then(
        () => setErr(''),
        (e) => setErr(errText(e)),
      );
    },
  };
}

/** 表單的一欄：在確認卡裡放卡片那份（兩個視窗同步），不然是這個視窗自己的 */
export function useField<T>(card: CardDraft | undefined, field: string, init: T): [T, (v: T) => void] {
  const [own, setOwn] = useState(init);
  if (!card) return [own, setOwn];
  return [field in card.values ? (card.values[field] as T) : init, (v) => card.set(field, v)];
}
