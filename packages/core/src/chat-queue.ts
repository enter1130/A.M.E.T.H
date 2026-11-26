// 回答的佇列和事件規則（docs/04 §7、§8）：每個對話各自排隊；開頭、結尾、流水號由這裡統一處理
// 真正產生回答的是 Runner（第 1 階段是假的，第 2 階段是 Mastra），換 Runner 不影響這些規則
import type { ChatEvent, ChatEventBody, ChatSendResult } from '@projecta/shared';
import type { RunOutcome } from './translate.js';

export interface RunContext<A> {
  runId: string;
  threadId: string;
  args: A;
  signal: AbortSignal;
  /** 送出中間的事件（文字、思考、工具…）；開頭和結尾不要自己送 */
  out(body: ChatEventBody): void;
}

/** 產生一次回答；回傳結束原因。丟出例外時，佇列會送「App 內部錯誤」 */
export type Runner<A> = (ctx: RunContext<A>) => Promise<RunOutcome>;

export interface ChatQueueOptions<A> {
  runner: Runner<A>;
  /** 「開始」事件裡的提供者和模型名稱 */
  describe: (args: A) => { provider: string; model: string };
  newId?: (prefix: string) => string;
  /** 回答出錯（Runner 丟例外）時記日誌 */
  onRunnerError?: (err: unknown) => void;
}

interface Run<A> {
  runId: string;
  threadId: string;
  args: A;
  seq: number;
  ended: boolean;
  started: boolean;
  ac: AbortController;
  /** 結束（送出「結束」事件）時 resolve */
  done: Promise<void>;
  resolveDone: () => void;
}

const randomId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

export class ChatQueue<A extends { threadId?: string }> {
  private readonly runs = new Map<string, Run<A>>();
  /** 每個對話各自排隊（04 §8）：第一個是正在回答的，後面是排隊中的 */
  private readonly queues = new Map<string, Run<A>[]>();
  private readonly newId: (prefix: string) => string;

  constructor(
    private readonly emit: (event: ChatEvent) => void,
    private readonly o: ChatQueueOptions<A>,
  ) {
    this.newId = o.newId ?? randomId;
  }

  /** chat.send：馬上回傳回答 ID 和對話 ID（新對話在這裡產生 ID），內容用事件陸續送出 */
  send(args: A): ChatSendResult {
    const threadId = args.threadId || this.newId('thread');
    let resolveDone = () => {};
    const done = new Promise<void>((r) => (resolveDone = r));
    const run: Run<A> = {
      runId: this.newId('run'),
      threadId,
      args,
      seq: 0,
      ended: false,
      started: false,
      ac: new AbortController(),
      done,
      resolveDone,
    };
    this.runs.set(run.runId, run);
    const q = this.queues.get(threadId) ?? [];
    q.push(run);
    this.queues.set(threadId, q);
    // 開頭固定（04 §7 規則 1）：開始 → 思考中；要排隊的改成 開始 → 排隊中
    this.out(run, { type: 'start', ...this.o.describe(args) });
    if (q.length === 1) this.begin(run);
    else this.out(run, { type: 'state', state: 'queued' });
    return { runId: run.runId, threadId };
  }

  /** chat.stop：只停止那一個回答；排隊中的直接取消 */
  stop(runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.ended) return false;
    if (run.started) run.ac.abort();
    else this.end(run, { state: 'stopped', reason: 'stopped' });
    return true;
  }

  /**
   * 停止符合條件的回答，等它們真的結束（停止的部分回答存好）才回傳（刪除個人檔案時：它正在回答和排隊中的全部停掉，09 §8）。
   * 不等的話，停止的回答會在對話刪掉之後才存進去，把對話又建回來
   */
  async stopWhere(match: (args: A) => boolean): Promise<number> {
    const runs = [...this.runs.values()].filter((r) => match(r.args));
    for (const r of runs) this.stop(r.runId);
    await Promise.all(runs.map((r) => r.done));
    return runs.length;
  }

  /** 正在進行或排隊中的回答數 */
  get activeCount(): number {
    return this.runs.size;
  }

  private begin(run: Run<A>): void {
    run.started = true;
    this.out(run, { type: 'state', state: 'thinking' });
    const ctx: RunContext<A> = {
      runId: run.runId,
      threadId: run.threadId,
      args: run.args,
      signal: run.ac.signal,
      out: (body) => {
        if (!run.ended) this.out(run, body);
      },
    };
    this.o
      .runner(ctx)
      .catch((err: unknown): RunOutcome => {
        this.o.onRunnerError?.(err);
        if (run.ac.signal.aborted) return { state: 'stopped', reason: 'stopped' };
        this.out(run, { type: 'error', category: 'internal', message: '發生內部錯誤', retryable: true });
        return { state: 'failed', reason: 'error' };
      })
      .then((outcome) => this.end(run, outcome));
  }

  /** 結尾固定（04 §7 規則 2）：狀態改變 → 結束，「結束」剛好一個；接著讓同一個對話的下一個開始 */
  private end(run: Run<A>, outcome: RunOutcome): void {
    if (run.ended) return;
    this.out(run, { type: 'state', state: outcome.state });
    this.out(run, { type: 'finish', reason: outcome.reason, ...(outcome.usage ? { usage: outcome.usage } : {}) });
    run.ended = true;
    this.runs.delete(run.runId);
    run.resolveDone();
    const q = this.queues.get(run.threadId) ?? [];
    const wasFirst = q[0] === run;
    const rest = q.filter((r) => r !== run);
    if (rest.length) this.queues.set(run.threadId, rest);
    else this.queues.delete(run.threadId);
    if (wasFirst && rest[0]) this.begin(rest[0]);
  }

  private out(run: Run<A>, body: ChatEventBody): void {
    this.emit({ runId: run.runId, threadId: run.threadId, seq: ++run.seq, ...body } as ChatEvent);
  }
}
