// 假 Agent（第 1 階段用；第 2 階段起只給自動測試用）：不呼叫 LLM，照 docs/04 的規則送出寫死的事件
// 佇列和事件規則在 ChatQueue，這裡只有「假的回答」
import type { ChatEvent, ChatSendArgs } from '@projecta/shared';
import { ChatQueue, type Runner } from './chat-queue.js';

export interface FakeAgentOptions {
  /** 每段文字之間的間隔（毫秒） */
  chunkDelayMs?: number;
  /** 產生 ID（測試時可以固定） */
  newId?: (prefix: string) => string;
}

export function fakeRunner(chunkDelayMs = 60): Runner<ChatSendArgs> {
  return ({ args, signal, out }) =>
    new Promise((resolve) => {
      const reply = `收到：「${args.text}」。這是假回答，用來測試事件從 Agent 經過 Main 送到畫面。`;
      const chunks = reply.match(/.{1,4}/gsu) ?? [];
      let i = 0;
      let timer: ReturnType<typeof setTimeout>;
      const done = (stopped: boolean) =>
        resolve(
          stopped
            ? { state: 'stopped', reason: 'stopped' }
            : { state: 'done', reason: 'complete', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } },
        );
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        done(true);
      });
      const next = () => {
        if (signal.aborted) return;
        if (i < chunks.length) {
          out({ type: 'text', text: chunks[i++] ?? '' });
          timer = setTimeout(next, chunkDelayMs);
        } else done(false);
      };
      timer = setTimeout(next, chunkDelayMs);
    });
}

export class FakeAgent extends ChatQueue<ChatSendArgs> {
  constructor(emit: (event: ChatEvent) => void, opts: FakeAgentOptions = {}) {
    super(emit, {
      runner: fakeRunner(opts.chunkDelayMs ?? 60),
      // 假的回答沒有工具，不會暫停等確認（09 §21），也就不會被接回
      resumer: () => Promise.reject(new Error('假的 Agent 沒有需要確認的工具')),
      describe: () => ({ provider: 'fake', model: 'fake-model' }),
      ...(opts.newId ? { newId: opts.newId } : {}),
    });
  }

  override send(args: ChatSendArgs) {
    if (typeof args?.text !== 'string' || !args.text.trim()) throw new Error('text 不能是空的');
    return super.send(args);
  }
}
