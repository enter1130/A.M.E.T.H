// 送出了一則提問：建立或補上那次回答的提問文字和附件（03 §2 chat.onSent，2026-11-30）
// 主視窗和懸浮球小面板都會收到（包含送出的那個視窗），所以收到幾次、跟「開始」事件誰先到都要一樣
import type { ChatSent } from '@projecta/shared';
import type { LivePart, LiveRun, LiveStep } from './state';

/**
 * App 重開後補上的暫停中回答：暫停前存好的內容 → 進行中回答的內容（2026-12-15），之後的事件接在後面。
 * 秒數、確認的決定照存好的（開始、結束只用來算秒數，畫面看的是兩者的差）；步驟的狀態跟存好的紀錄同一個判斷（Answer.tsx 的 storedParts）
 */
function fromStored({ parts, timing }: NonNullable<ChatSent['stored']>) {
  const out: LivePart[] = [];
  let answer = '';
  let toolSteps = 0;
  let k = 0;
  for (const p of parts) {
    const last = out.at(-1);
    if (p.type === 'text') {
      answer += p.text;
      if (last?.kind === 'text') last.text += p.text;
      else out.push({ kind: 'text', text: p.text });
    } else if (p.type === 'reasoning')
      out.push({ kind: 'reasoning', text: p.text, from: 0, to: (timing?.thinkSecs?.[k++] ?? 0) * 1000 });
    else if (p.type === 'organize') out.push({ kind: 'organize', from: 0, ms: p.sec * 1000 });
    else {
      toolSteps += 1;
      const t = timing?.steps?.[p.toolCallId];
      const res = p.result as { stopped?: boolean } | undefined;
      const st: LiveStep = {
        toolCallId: p.toolCallId,
        toolName: p.toolName,
        args: p.args,
        result: p.result,
        state: t?.stopped || res?.stopped ? 'stop' : p.isError ? 'bad' : 'ok',
        from: 0,
        ...(t?.sec ? { to: t.sec * 1000 } : {}),
        ...(t?.decided ? { approval: { reason: '', decided: t.decided } } : {}),
      };
      if (last?.kind === 'tools') last.steps.push(st);
      else out.push({ kind: 'tools', steps: [st] });
    }
  }
  return { parts: out, answer, toolSteps };
}

/** 存好的內容接在前面：前後都是工具步驟時合成一組（跟事件照順序收到時一樣） */
function join(before: LivePart[], after: LivePart[]): LivePart[] {
  const last = before.at(-1);
  const first = after[0];
  if (last?.kind === 'tools' && first?.kind === 'tools')
    return [...before.slice(0, -1), { kind: 'tools', steps: [...last.steps, ...first.steps] }, ...after.slice(1)];
  return [...before, ...after];
}

export function withSent(runs: LiveRun[], s: ChatSent, now: number): LiveRun[] {
  // App 重開後補上的暫停中回答：用存好的那則提問的時間，紀錄裡那則提問和之後的才會換成即時顯示（09 §21），
  // 暫停前存好的內容放在最前面
  const sentAt = s.at ? Date.parse(s.at) : now;
  const att = s.attachments ?? [];
  const extra = {
    ...(att.length ? { attachments: att } : {}),
    ...(s.skill ? { skill: s.skill } : {}),
    ...(s.taskCard ? { taskCard: s.taskCard } : {}),
  };
  const stored = s.stored ? fromStored(s.stored) : { parts: [], answer: '', toolSteps: 0 };
  const has = runs.find((x) => x.runId === s.runId);
  if (has)
    return runs.map((x) =>
      x.runId !== s.runId
        ? x
        : // 已經補過的不再改（第二次收到）；「開始」先到的那份還沒有文字，用這次的時間、存好的內容放在前面
          x.userText
          ? { ...x, userText: s.text, ...extra }
          : {
              ...x,
              userText: s.text,
              ...extra,
              sentAt,
              parts: join(stored.parts, x.parts),
              answer: stored.answer + x.answer,
              toolSteps: stored.toolSteps + x.toolSteps,
            },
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
      ...stored,
      provider: '',
      model: '',
    },
  ];
}
