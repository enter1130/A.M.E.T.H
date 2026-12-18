// 對話裡的卡片（一般確認、建立和修改任務、新增 Skill、填資料、登入）共用的回覆（UI-31）：
// 按了之後按鈕先不能按；送出去了卡片會收起來，送不出去就恢復、卡片裡一行說原因，可以再按
import { useState } from 'react';
import type { ApprovalDecision } from '@projecta/shared';
import { IcWarn } from './icons';
import { useErr } from './useErr';

/** 回覆這張卡；送不出去時丟錯（原因） */
export type Respond = (decision: ApprovalDecision, content?: unknown) => Promise<void>;

export function useReply(respond: Respond) {
  const { err, run } = useErr();
  const [busy, setBusy] = useState(false);
  const send = async (decision: ApprovalDecision, content?: unknown) => {
    setBusy(true);
    if (!(await run(() => respond(decision, content)))) setBusy(false);
  };
  return { busy, err, send };
}

/** 上一次按了之後存不了的原因：說的是那時候的內容，內容改過就不再顯示 */
export function useProblem(problem: string | undefined, content: unknown): string {
  const now = JSON.stringify(content);
  const [first] = useState(now);
  return problem && now === first ? problem : '';
}

/** 卡片裡的原因：按鈕正上方，圖示＋一行橘色小字（跟設定頁的提醒同一種，UI-12） */
export function CardNote({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <div className="warn">
      <IcWarn />
      {text}
    </div>
  );
}
