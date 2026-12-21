// 回答收尾（05、09 §21）：只動「這次」新增的訊息——停止的標記、回答 ID、時間、Mastra 沒存的錯誤和工具；對話清單用的開頭和模型
import type { Memory } from '@mastra/memory';
import { isCutReason, plainText, PREVIEW_MAX, type AgentChatSendArgs, type AnswerTiming } from '@projecta/shared';
import type { RunOutcome } from './translate.js';
import type { RunTiming, TimingState } from './run-timing.js';
import { messagesSince, STOPPED_MARK, textOf, type DbMessage } from './thread-view.js';

/** 收尾只讀這個回答的訊息（技術驗證 41）：run 是第一段開始的時間（沒記到就讀整段）、segment 是這一段開始的時間 */
export interface Since {
  run?: number;
  segment: number;
}

/**
 * 回答結束後（只動「這次」新增的訊息）：
 * - 錯誤：Mastra 沒把錯誤存進這個回答時，把分類好的錯誤記在最後一則（開對話時一樣有錯誤那一行）
 * - 停止：部分回答標「（已停止）」
 * - 記下最後一則回答的開頭、模型、第一則提問（標題還沒產生時的暫用標題），給側欄清單用
 */
export async function afterRun(
  memory: Memory,
  timing: RunTiming | undefined,
  runId: string,
  threadId: string,
  args: AgentChatSendArgs,
  outcome: RunOutcome,
  since: Since,
  realResults: Map<string, unknown>,
  abortedCalls: Set<string>,
  stepReasoning: string,
): Promise<RunOutcome> {
  const thread = await memory.getThreadById({ threadId });
  if (!thread) return outcome;
  const stopped = outcome.state === 'stopped';
  const suspended = outcome.state === 'suspended';
  // 思考中按停止、Mastra 什麼回答都沒存：把已經收到的思考存成一則回答，標「（已停止）」（05：已經顯示的都要保留）
  if (stopped && stepReasoning.trim()) {
    const saved = await messagesSince(memory, threadId, args.resourceId, since.segment);
    if (!saved.some((m) => m.role === 'assistant'))
      await memory.saveMessages({
        messages: [
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            createdAt: new Date(),
            threadId,
            resourceId: args.resourceId,
            content: {
              format: 2,
              // 只存思考；「（已停止）」和 stopped 由下面原本的收尾步驟標上（跟一般停止同一套）
              parts: [
                { type: 'reasoning', reasoning: stepReasoning, details: [{ type: 'text', text: stepReasoning }] },
              ],
            },
          },
        ] as never,
      });
  }
  // 這個回答的訊息（從第一段開始，含使用者那則）；這一段新增的回答用時間分出來
  const all = await messagesSince(memory, threadId, args.resourceId, since.run);
  const mine = all.filter((m) => m.role === 'assistant' && new Date(m.createdAt).getTime() >= since.segment);
  const fixes = new Map<string, DbMessage['content']>();
  // 同一則訊息可能被下面好幾步修改：每一步都接著前一步改好的內容
  const patch = (m: DbMessage, f: (c: DbMessage['content']) => DbMessage['content']) =>
    fixes.set(m.id, f(fixes.get(m.id) ?? m.content));
  const setMeta = (m: DbMessage, extra: Record<string, unknown>) =>
    patch(m, (c) => ({ ...c, metadata: { ...c.metadata, ...extra } }));
  // 按停止時被 Mastra 記成「已中斷」的工具：換成工具真正的結果（例如「已搬 2 個，剩 2 個」）
  for (const m of mine) {
    const parts = m.content.parts ?? [];
    if (!parts.some((p) => p.type === 'tool-invocation' && abortedCalls.has(String(p.toolInvocation?.toolCallId))))
      continue;
    patch(m, (c) => ({
      ...c,
      parts: parts.map((p) => {
        const id = String(p.toolInvocation?.toolCallId);
        return p.type === 'tool-invocation' && abortedCalls.has(id) && realResults.has(id)
          ? { ...p, toolInvocation: { ...p.toolInvocation, result: realResults.get(id) } }
          : p;
      }),
    }));
  }
  // 回答 ID：暫停前、接回後 Mastra 各存一則，開啟對話時靠它合成一則（09 §21 決定 ⑤）。
  // 標在「最後一則提問之後、還沒標的回答」：暫停那一段的回答 Mastra 稍晚才存，要到接回那一段收尾時才標得到（同一個對話一次只跑一個回答）
  const lastUser = all.map((m) => m.role).lastIndexOf('user');
  // 做完了，但整個回答（含暫停前那一段）一個字都沒寫：只有思考或工具，畫面要說「模型沒有寫出回答 · 繼續」（技術驗證 51）
  if (
    outcome.state === 'done' &&
    outcome.reason === 'complete' &&
    !all
      .slice(lastUser + 1)
      .some((m) => m.role === 'assistant' && (m.content.parts ?? []).some((p) => p.type === 'text' && p.text?.trim()))
  )
    outcome = { ...outcome, reason: 'noAnswer' };
  for (const m of all.slice(lastUser + 1)) {
    if (m.role !== 'assistant' || m.content.metadata?.runId) continue;
    setMeta(m, { runId });
  }
  const last = mine.at(-1);
  // 回答的時間和結果：回答結束時記在這個回答最後一則上（暫停中先不寫，存在對話 metadata，見下面）。
  // 跟回答 ID 一樣看「最後一則提問之後」：暫停中按停止時，暫停那一段的回答在這一段開始前就存好了，不算這一段新增的
  const runLast = all
    .slice(lastUser + 1)
    .filter((m) => m.role === 'assistant')
    .at(-1);
  if (!suspended && timing && runLast) {
    const r = outcome.state === 'done' ? outcome.reason : undefined;
    const tm: AnswerTiming = timing.result(isCutReason(r) ? r : undefined);
    // Mastra 沒存的工具（記憶）：整個回答的一起記在最後一則（模型看不到 metadata），開啟對話時放回去
    const hidden = timing.state.hidden;
    setMeta(runLast, { timing: tm, ...(hidden?.length ? { hiddenTools: hidden } : {}) });
  }
  // 出錯、紀錄裡這個回答沒有存到錯誤（例如前面幾步存好了，出錯的那一步 Mastra 沒存）：錯誤記在最後一則，開對話時一樣有錯誤那一行
  // 出錯時也記下用的提供者、模型：重開對話後錯誤的「詳細資訊」看得到（全面檢查 08B-22）
  if (outcome.state === 'failed' && runLast)
    setMeta(runLast, {
      errorLlm: { provider: args.llm.providerName, model: args.llm.model },
      ...(outcome.error && !(runLast.content.parts ?? []).some((p) => p.type === 'error')
        ? { error: outcome.error }
        : {}),
    });
  if (stopped && last) {
    patch(last, (c) => {
      const parts = [...(c.parts ?? [])];
      const i = parts.map((p) => p.type).lastIndexOf('text');
      if (i >= 0) parts[i] = { ...parts[i]!, text: (parts[i]!.text ?? '') + STOPPED_MARK };
      else parts.push({ type: 'text', text: STOPPED_MARK });
      return { ...c, parts, content: (c.content ?? '') + STOPPED_MARK, metadata: { ...c.metadata, stopped: true } };
    });
  }
  if (fixes.size)
    await memory.updateMessages({
      messages: [...fixes].map(([id, content]) => ({ id, content: content as never })),
    });
  const lastAnswer = [...all].reverse().find((m) => m.role === 'assistant');
  const meta = thread.metadata ?? {};
  // 這個回答沒有回答（例如一開始就出錯）：留著上一次的
  const preview = lastAnswer
    ? plainText(textOf(lastAnswer).replace(STOPPED_MARK, '')).slice(0, PREVIEW_MAX)
    : String(meta.preview ?? '');
  // 暫停中的回答記到一半的時間：存在對話 metadata（App 重開後接回用）；回答結束就拿掉
  const pending = { ...((meta.pendingTiming as Record<string, TimingState> | undefined) ?? {}) };
  if (suspended && timing) pending[runId] = timing.state;
  else delete pending[runId];
  // Mastra 存對話 metadata 是合併（不是取代）：一定要寫這個欄位，拿掉的才會真的拿掉
  // 標題用寫回當下的：回答中使用者改了名，不會被一開始讀到的舊標題蓋回（全面檢查 08B-28）
  const latest = await memory.getThreadById({ threadId });
  await memory.updateThread({
    id: threadId,
    title: latest?.title ?? thread.title ?? '',
    metadata: {
      ...meta,
      pendingTiming: pending,
      preview,
      // 側欄右鍵的模型資訊：最近一次回答用的（全面檢查 01-21：原本只記第一次，中途換了模型還是顯示舊的）
      provider: args.llm.providerName,
      model: args.llm.model,
    },
  });
  return outcome;
}
