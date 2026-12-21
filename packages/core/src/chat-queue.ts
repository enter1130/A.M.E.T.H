// 回答的佇列和事件規則（docs/04 §7、§8）：每個對話各自排隊；開頭、結尾、流水號由這裡統一處理
// 真正產生回答的是 Runner（MastraService），這裡只管規則，不管回答怎麼產生
// 等使用者確認（09 §21）：這一段串流暫停（Mastra 原生的執行前確認，或工具執行中的 suspend），回答還沒結束——不送「結束」、同一個對話後面的照樣排隊；
// 使用者回覆後用同一個回答 ID、接著的流水號繼續（Resumer）。App 重開後找回來的暫停回答用 adopt 放回來
import type { ChatEvent, ChatEventBody, ChatSendResult } from '@projecta/shared';
import type { Reply } from '@projecta/tools';
import type { RunOutcome } from './translate.js';

interface RunContext<A> {
  runId: string;
  threadId: string;
  args: A;
  signal: AbortSignal;
  /** 送出中間的事件（文字、思考、工具…）；開頭和結尾不要自己送 */
  out(body: ChatEventBody): void;
}

/** Runner 丟出例外時，佇列送的錯誤 */
export const INTERNAL_ERROR = {
  type: 'error',
  category: 'internal',
  message: '發生內部錯誤',
  retryable: true,
} as const;

/** 產生一次回答（第一段）；回傳這一段怎麼結束。丟出例外時，佇列會送 INTERNAL_ERROR */
export type Runner<A> = (ctx: RunContext<A>) => Promise<RunOutcome>;
/** 使用者對暫停的那張卡的回覆 */
export interface ResumeReply {
  toolCallId: string;
  reply: Reply;
}
/** 接回暫停的回答（使用者回覆了）：同一個回答 ID，接著送事件 */
export type Resumer<A> = (ctx: RunContext<A>, r: ResumeReply) => Promise<RunOutcome>;

interface ChatQueueOptions<A> {
  runner: Runner<A>;
  resumer: Resumer<A>;
  /** 「開始」事件裡的提供者和模型名稱 */
  describe: (args: A) => { provider: string; model: string };
  newId?: (prefix: string) => string;
  /** 回答出錯（Runner 丟例外）時記日誌 */
  onRunnerError?: (err: unknown) => void;
  /** 排進去、還沒開始的回答：記下來（App 關掉時還在，重開後可以重試；10 §6.3） */
  queued?: (r: { runId: string; threadId: string; args: A }) => void;
  /** 排隊中就取消的回答：拿掉 queued 記的 */
  dropped?: (runId: string) => void;
}

/** 暫停中、等使用者確認的回答 */
interface ParkedRun {
  runId: string;
  threadId: string;
  toolCallId: string;
}

interface Run<A> {
  runId: string;
  threadId: string;
  /** 這次回答的設定；App 重開後找回來的暫停回答，要等 Main 回覆時再給 */
  args?: A;
  seq: number;
  ended: boolean;
  started: boolean;
  ac: AbortController;
  /** 暫停在哪一個工具（等使用者確認）；null＝沒有暫停 */
  parked: string | null;
  /** 結束（送出「結束」事件）時 resolve */
  done: Promise<void>;
  resolveDone: () => void;
}

const randomId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
type Ended = Exclude<RunOutcome, { state: 'suspended' }>;

export class ChatQueue<A extends { threadId?: string }> {
  private readonly runs = new Map<string, Run<A>>();
  /** 每個對話各自排隊（04 §8）：第一個是正在回答（或暫停等確認）的，後面是排隊中的 */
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
    const run = this.newRun(this.newId('run'), threadId, args);
    const q = this.queues.get(threadId) ?? [];
    q.push(run);
    this.queues.set(threadId, q);
    // 開頭固定（04 §7 規則 1）：開始 → 思考中；要排隊的改成 開始 → 排隊中
    this.out(run, { type: 'start', ...this.o.describe(args) });
    const queued = q.length > 1;
    if (queued) {
      this.o.queued?.({ runId: run.runId, threadId, args });
      this.out(run, { type: 'state', state: 'queued' });
    } else this.begin(run);
    return { runId: run.runId, threadId, ...(queued ? { queued } : {}) };
  }

  /**
   * App 重開（或 Agent 重新啟動）後找回來的暫停回答：放回那個對話的最前面，等使用者回覆。
   * 流水號在回覆時由 Main 帶上（respond 的 seq，畫面靠它略過重複的事件）
   */
  adopt(p: ParkedRun): void {
    if (this.runs.has(p.runId)) return;
    const run = this.newRun(p.runId, p.threadId);
    run.started = true;
    run.parked = p.toolCallId;
    this.queues.set(p.threadId, [run, ...(this.queues.get(p.threadId) ?? [])]);
  }

  /**
   * 使用者回覆了暫停中的回答：接著跑（同一個回答 ID）。args：這次回答的設定（Main 每次都依那個對話的個人檔案重新組；
   * App 重開後找回來的回答只能從這裡拿到）。回傳 false：沒有在等這個回覆
   */
  respond(runId: string, reply: Reply, args?: A, seq?: number): boolean {
    const run = this.runs.get(runId);
    if (!run || run.ended || !run.parked) return false;
    if (args) run.args = args;
    if (!run.args) throw new Error('缺少這次回答的設定');
    if (seq) run.seq = Math.max(run.seq, seq);
    const toolCallId = run.parked;
    run.parked = null;
    run.ac = new AbortController();
    // 等的時候按停止：接回時就是已經停止（暫停的狀態清掉、工具不執行；技術驗證 21 D、66）。
    // 「使用者已回覆」由接回的那一段送（實際的決定，MastraService.openStream），停止不送（04 §7）
    if (reply.decision === 'stopped') run.ac.abort();
    this.drive(run, (ctx) => this.o.resumer(ctx, { toolCallId, reply }));
    return true;
  }

  /**
   * chat.stop：只停止那一個回答；排隊中的直接取消；暫停中的＝停止（接回並馬上中止）。
   * args：暫停中的回答沒有設定時用的（App 重開後找回來的才沒有）；有設定的一律用它自己的。
   * 回傳 dropped：排隊中直接取消的（提問不會存進紀錄，Main 刪掉這次複製的附件，全面檢查 08E-29）
   */
  stop(runId: string, args?: A): false | 'stopped' | 'dropped' {
    const run = this.runs.get(runId);
    if (!run || run.ended) return false;
    if (run.parked) return this.respond(runId, { decision: 'stopped' }, run.args ?? args) && 'stopped';
    if (run.started) {
      run.ac.abort();
      return 'stopped';
    }
    this.o.dropped?.(runId);
    this.end(run, { state: 'stopped', reason: 'stopped' });
    return 'dropped';
  }

  /**
   * 停止符合條件的回答，等它們真的結束（停止的部分回答存好）才回傳（刪除對話、個人檔案時，09 §8）。
   * 不等的話，停止的回答會在對話刪掉之後才存進去，把對話又建回來
   */
  async stopWhere(
    match: (r: { threadId: string; args?: A }) => boolean,
    args?: (threadId: string) => A,
  ): Promise<number> {
    const runs = [...this.runs.values()].filter((r) => match(r));
    for (const r of runs) this.stop(r.runId, args?.(r.threadId));
    await Promise.all(runs.map((r) => r.done));
    return runs.length;
  }

  /** 正在進行或排隊中的回答數（不含暫停等確認的：那些存在資料庫裡，App 結束也接得回來）。目前只有測試用 */
  get activeCount(): number {
    return [...this.runs.values()].filter((r) => !r.parked).length;
  }

  /** 暫停中、等使用者確認的回答 */
  parkedRuns(): ParkedRun[] {
    return [...this.runs.values()]
      .filter((r) => r.parked)
      .map((r) => ({ runId: r.runId, threadId: r.threadId, toolCallId: r.parked! }));
  }

  /**
   * 這個回答現在等的就是這張卡嗎：回答 ID 和工具呼叫 ID 都要對上（已經換到下一張卡的舊回覆不算，全面檢查 08C-37）
   */
  waitingFor(runId: string | undefined, toolCallId: string | undefined): ParkedRun | undefined {
    return this.parkedRuns().find((r) => r.runId === runId && r.toolCallId === toolCallId);
  }

  private newRun(runId: string, threadId: string, args?: A): Run<A> {
    let resolveDone = () => {};
    const done = new Promise<void>((r) => (resolveDone = r));
    const run: Run<A> = {
      runId,
      threadId,
      ...(args ? { args } : {}),
      seq: 0,
      ended: false,
      started: false,
      ac: new AbortController(),
      parked: null,
      done,
      resolveDone,
    };
    this.runs.set(runId, run);
    return run;
  }

  private begin(run: Run<A>): void {
    run.started = true;
    this.out(run, { type: 'state', state: 'thinking' });
    this.drive(run, this.o.runner);
  }

  /** 跑一段（第一段或接回）：結束就收尾、讓下一個開始；暫停就停在這裡等回覆 */
  private drive(run: Run<A>, fn: (ctx: RunContext<A>) => Promise<RunOutcome>): void {
    const ctx: RunContext<A> = {
      runId: run.runId,
      threadId: run.threadId,
      args: run.args!,
      signal: run.ac.signal,
      out: (body) => {
        if (!run.ended) this.out(run, body);
      },
    };
    fn(ctx)
      .catch((err: unknown): RunOutcome => {
        this.o.onRunnerError?.(err);
        if (run.ac.signal.aborted) return { state: 'stopped', reason: 'stopped' };
        this.out(run, INTERNAL_ERROR);
        return { state: 'failed', reason: 'error', error: { category: 'internal', message: INTERNAL_ERROR.message } };
      })
      .then((outcome) => {
        if (outcome.state === 'suspended') run.parked = outcome.toolCallId;
        else this.end(run, outcome);
      });
  }

  /** 結尾固定（04 §7 規則 2）：狀態改變 → 結束，「結束」剛好一個；接著讓同一個對話的下一個開始 */
  private end(run: Run<A>, outcome: Ended): void {
    if (run.ended) return;
    this.out(run, { type: 'state', state: outcome.state });
    this.out(run, { type: 'finish', reason: outcome.reason, ...(outcome.usage ? { usage: outcome.usage } : {}) });
    run.ended = true;
    run.parked = null;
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
