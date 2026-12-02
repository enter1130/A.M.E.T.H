// 送出了一則提問：建立或補上那次回答的提問文字和附件（03 §2 chat.onSent，2026-11-30）
// 主視窗和懸浮球小面板都會收到（包含送出的那個視窗），所以收到幾次、跟「開始」事件誰先到都要一樣
import type { ChatSent } from '@projecta/shared';
import type { LiveRun } from './state';

export function withSent(runs: LiveRun[], s: ChatSent, now: number): LiveRun[] {
  // App 重開後補上的暫停中回答：用存好的那則提問的時間，紀錄裡那則提問和之後的才會換成即時顯示（09 §21）
  const sentAt = s.at ? Date.parse(s.at) : now;
  const att = s.attachments ?? [];
  const extra = {
    ...(att.length ? { attachments: att } : {}),
    ...(s.skill ? { skill: s.skill } : {}),
    ...(s.taskCard ? { taskCard: s.taskCard } : {}),
  };
  const has = runs.find((x) => x.runId === s.runId);
  if (has)
    return runs.map((x) =>
      // 已經補過的不再改送出時間（第二次收到）；「開始」先到的那份還沒有文字，用這次的時間
      x.runId === s.runId ? { ...x, userText: s.text, ...extra, sentAt: x.userText ? x.sentAt : sentAt } : x,
    );
  return [
    ...runs,
    {
      runId: s.runId,
      threadId: s.threadId,
      userText: s.text,
      ...extra,
      sentAt,
      queued: false,
      started: false,
      answer: '',
      reasoning: '',
      parts: [],
      toolSteps: 0,
      provider: '',
      model: '',
    },
  ];
}
