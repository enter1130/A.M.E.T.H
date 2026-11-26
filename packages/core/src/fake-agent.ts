// 假 Agent（第 1 階段用）：不呼叫 LLM，照 docs/04 的規則送出寫死的事件
// 第 2 階段換成 Mastra，但事件的規則（開頭固定、結尾固定、流水號連續、排隊）不變
import type { ChatEvent, ChatEventBody, ChatSendArgs, ChatSendResult } from '@projecta/shared';

export interface FakeAgentOptions {
  /** 每段文字之間的間隔（毫秒） */
  chunkDelayMs?: number;
  /** 產生 ID（測試時可以固定） */
  newId?: (prefix: string) => string;
}

interface Run {
  runId: string;
  threadId: string;
  text: string;
  seq: number;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const randomId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;

export class FakeAgent {
  private readonly runs = new Map<string, Run>();
  /** 每個對話各自排隊（04 §8）：第一個是正在回答的，後面是排隊中的 */
  private readonly queues = new Map<string, Run[]>();
  private readonly chunkDelayMs: number;
  private readonly newId: (prefix: string) => string;

  constructor(
    private readonly emit: (event: ChatEvent) => void,
    opts: FakeAgentOptions = {},
  ) {
    this.chunkDelayMs = opts.chunkDelayMs ?? 60;
    this.newId = opts.newId ?? randomId;
  }

  /** chat.send：馬上回傳回答 ID 和對話 ID，內容用事件陸續送出 */
  send(args: ChatSendArgs): ChatSendResult {
    if (typeof args?.text !== 'string' || !args.text.trim()) throw new Error('text 不能是空的');
    const threadId = args.threadId || this.newId('thread');
    const run: Run = { runId: this.newId('run'), threadId, text: args.text, seq: 0, stopped: false, timer: null };
    this.runs.set(run.runId, run);
    const q = this.queues.get(threadId) ?? [];
    q.push(run);
    this.queues.set(threadId, q);
    // 開頭固定（04 §7 規則 1）：開始 → 思考中；要排隊的改成 開始 → 排隊中
    this.out(run, { type: 'start', provider: 'fake', model: 'fake-model' });
    if (q.length === 1) this.begin(run);
    else this.out(run, { type: 'state', state: 'queued' });
    return { runId: run.runId, threadId };
  }

  /** chat.stop：只停止那一個回答（排隊中的也可以停） */
  stop(runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.stopped) return false;
    run.stopped = true;
    if (run.timer) clearTimeout(run.timer);
    this.end(run, 'stopped', 'stopped');
    return true;
  }

  /** 正在進行或排隊中的回答數 */
  get activeCount(): number {
    return this.runs.size;
  }

  private begin(run: Run): void {
    this.out(run, { type: 'state', state: 'thinking' });
    const reply = `收到：「${run.text}」。這是第 1 階段的假回答，用來測試事件從 Agent 經過 Main 送到畫面。`;
    const chunks = reply.match(/.{1,4}/gsu) ?? [];
    let i = 0;
    const next = () => {
      if (run.stopped) return;
      if (i < chunks.length) {
        this.out(run, { type: 'text', text: chunks[i++] ?? '' });
        run.timer = setTimeout(next, this.chunkDelayMs);
      } else {
        this.end(run, 'done', 'complete');
      }
    };
    run.timer = setTimeout(next, this.chunkDelayMs);
  }

  /** 結尾固定（04 §7 規則 2）：狀態改變 → 結束，「結束」剛好一個；接著讓同一個對話的下一個開始 */
  private end(run: Run, state: 'done' | 'stopped', reason: 'complete' | 'stopped'): void {
    this.out(run, { type: 'state', state });
    this.out(run, { type: 'finish', reason, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } });
    this.runs.delete(run.runId);
    const q = this.queues.get(run.threadId) ?? [];
    const wasFirst = q[0] === run;
    const rest = q.filter((r) => r !== run);
    if (rest.length) this.queues.set(run.threadId, rest);
    else this.queues.delete(run.threadId);
    if (wasFirst && rest[0]) this.begin(rest[0]);
  }

  private out(run: Run, body: ChatEventBody): void {
    this.emit({ runId: run.runId, threadId: run.threadId, seq: ++run.seq, ...body } as ChatEvent);
  }
}
