// 送出了一則提問：建立或補上那次回答的提問文字和附件（03 §2 chat.onSent，2026-11-30）
// 提問只有這一個來源（Main 組好的，任務卡是「執行「名稱」」）：主視窗和懸浮球小面板都會收到（包含送出的那個視窗），
// 補上進行中的回答時（chat.live）也用它；收到幾次、跟「開始」事件誰先到都要一樣
import { markUnreadable, type AnswerTiming, type ChatSent, type ThreadPart } from '@projecta/shared';
import type { LivePart, LiveRun, LiveStep } from './state';
import { waitingText } from './components/toolText';

/**
 * 一步的狀態（進行中收到結果、存好的紀錄同一條，全面檢查 38b）：停止的是 stop；出錯或在卡片上拒絕、取消的是 bad。
 * 原本存好的只看出錯，拒絕、取消的那一步重開對話後從紅 ✕ 變綠 ✓
 */
export function stepStateOf(
  result: unknown,
  isError: boolean | undefined,
  decided?: string,
  stopped?: boolean,
): LiveStep['state'] {
  if (stopped || (result && typeof result === 'object' && (result as { stopped?: boolean }).stopped)) return 'stop';
  return isError || decided === 'deny' ? 'bad' : 'ok';
}

/**
 * 存好的工具步驟 → 畫面的步驟：存好的回答（Answer.tsx 的 storedParts）和 App 重開後補上的暫停中回答共用。
 * 狀態、確認的決定、檔案、圖片照存好的；秒數另外給（存好的回答直接顯示，進行中的換成開始和結束）
 */
export function storedStep(
  p: Extract<ThreadPart, { type: 'tool' }>,
  timing: AnswerTiming | undefined,
): { step: Omit<LiveStep, 'from' | 'to'>; sec?: number } {
  const t = timing?.steps?.[p.toolCallId];
  return {
    step: {
      toolCallId: p.toolCallId,
      toolName: p.toolName,
      args: p.args,
      result: p.result,
      state: stepStateOf(p.result, p.isError, t?.decided, t?.stopped),
      ...(t?.decided ? { approval: { reason: '', decided: t.decided } } : {}),
      ...(p.files ? { files: p.files } : {}),
      ...(p.images?.length ? { images: p.images } : {}),
    },
    ...(t?.sec !== undefined ? { sec: t.sec } : {}),
  };
}

/**
 * App 重開後補上的暫停中回答：暫停前存好的內容 → 進行中回答的內容（2026-12-15），之後的事件接在後面。
 * 步驟用 storedStep；秒數換成開始 0、結束＝秒數（畫面看的是兩者的差）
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
      const { step, sec } = storedStep(p, timing);
      const st: LiveStep = { ...step, from: 0, ...(sec !== undefined ? { to: sec * 1000 } : {}) };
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

/** 在等你的對話（確認、登入、回答）→ 側欄那一列的小字「等待你確認：卡片的標題」，跟回答裡那一步同一句（全面檢查） */
export function waitingOf(runs: readonly LiveRun[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of runs) {
    if (r.finished) continue;
    const w = r.parts.flatMap((p) => (p.kind === 'tools' ? p.steps : [])).find((x) => x.state === 'wait');
    if (w) m.set(r.threadId, `${waitingText(w.approval)}${w.approval?.reason ? `：${w.approval.reason}` : ''}`);
  }
  return m;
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
          ? x
          : {
              ...x,
              userText: s.text,
              ...extra,
              ...(att.length && x.unreadable ? { attachments: markUnreadable(att, x.unreadable) } : {}),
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
