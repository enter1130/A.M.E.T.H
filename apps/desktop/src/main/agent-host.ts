// Main 這邊管理 Agent：啟動、收發訊息、逾時、心跳、當掉後重啟（docs/03 §3、§5）
// 不直接依賴 Electron（啟動方式由外面傳入），所以可以單獨寫測試
import { EventEmitter } from 'node:events';
import {
  CRASH_MAX_IN_WINDOW,
  CRASH_WINDOW_MS,
  errText,
  HEARTBEAT_FN,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_MISSES,
  IPC_ERROR_MESSAGES,
  isAgentToMainFn,
  timeoutFor,
  type AgentStatus,
  type AgentToMainFn,
  type ChatEvent,
  type ChatEventBody,
  type IpcErrorCode,
  type IpcMessage,
  type McpStatus,
  UserError,
} from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';

/** Agent 程序（utilityProcess 或測試用的假程序） */
export interface AgentProcess {
  readonly pid?: number | undefined;
  postMessage(message: IpcMessage): void;
  kill(): boolean;
  on(event: 'message', listener: (message: IpcMessage) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
}

export class IpcError extends Error {
  constructor(
    readonly code: IpcErrorCode,
    message = IPC_ERROR_MESSAGES[code],
  ) {
    super(message);
  }
}

interface AgentHostOptions {
  fork: () => AgentProcess;
  log: Logger;
  heartbeatMs?: number;
  maxMisses?: number;
  crashWindowMs?: number;
  crashMax?: number;
  restartDelayMs?: number;
  now?: () => number;
  /** Agent 向 Main 發的請求（03 §3.7）：只會收到白名單裡的功能 */
  onAgentRequest?: (fn: AgentToMainFn, args: unknown) => Promise<unknown>;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  fn: string;
}

/** 進行中的回答：Agent 當掉時要由 Main 代替送出收尾的事件（03 §5.2） */
interface LiveRun {
  threadId: string;
  lastSeq: number;
  /** 暫停等使用者確認中（09 §21）：Agent 結束時不收尾，新的 Agent 會接回 */
  parked?: boolean;
}

interface AgentHostEvents {
  event: [ChatEvent];
  status: [AgentStatus];
  /** MCP 伺服器的連線狀態（03 §3.8） */
  mcpStatus: [McpStatus];
}

export class AgentHost extends EventEmitter<AgentHostEvents> {
  private child: AgentProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly runs = new Map<string, LiveRun>();
  private crashes: number[] = [];
  private misses = 0;
  private waitingPong = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;
  /** 使用者手動重新啟動：這次結束不算當掉 */
  private manualRestart = false;
  private _status: AgentStatus = 'restarting';
  private readonly o: Required<Omit<AgentHostOptions, 'onAgentRequest'>> & Pick<AgentHostOptions, 'onAgentRequest'>;

  constructor(opts: AgentHostOptions) {
    super();
    this.o = {
      heartbeatMs: HEARTBEAT_INTERVAL_MS,
      maxMisses: HEARTBEAT_MAX_MISSES,
      crashWindowMs: CRASH_WINDOW_MS,
      crashMax: CRASH_MAX_IN_WINDOW,
      restartDelayMs: 300,
      now: Date.now,
      ...opts,
    };
  }

  get status(): AgentStatus {
    return this._status;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** 啟動 Agent；收到第一個心跳回覆後才算「運作中」 */
  start(): void {
    if (this.child) return;
    this.stopping = false;
    this.setStatus('restarting');
    const child = this.o.fork();
    this.child = child;
    this.o.log.info('Agent 啟動', { pid: child.pid });
    child.on('message', (m) => this.onMessage(child, m));
    child.on('exit', (code) => this.onExit(child, code));
    this.misses = 0;
    this.waitingPong = false;
    this.ping();
    this.heartbeat = setInterval(() => this.tick(), this.o.heartbeatMs);
  }

  /** 使用者按「重新啟動」：清掉當掉紀錄，重新開始 */
  restart(): void {
    this.o.log.info('使用者手動重新啟動 Agent');
    this.crashes = [];
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.child) {
      this.manualRestart = true;
      // 馬上改成「重新啟動中」：舊的 Agent 還沒真的結束前，請求不能再送給它
      this.clearHeartbeat();
      this.setStatus('restarting');
      this.child.kill(); // 結束後 onExit 會馬上重新啟動
    } else this.start();
  }

  /** App 結束時：停止 Agent，不再重啟 */
  stop(): void {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.clearHeartbeat();
    this.child?.kill();
  }

  /** 送請求給 Agent，等回覆；逾時（一般 10 秒）就回覆「助理沒有回應」 */
  request(fn: string, args?: unknown, timeoutMs = timeoutFor(fn)): Promise<unknown> {
    const child = this.child;
    if (!child || (this._status !== 'running' && fn !== HEARTBEAT_FN)) {
      return Promise.reject(new IpcError('agentUnavailable'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (fn !== HEARTBEAT_FN) this.o.log.warn('請求逾時', { fn, timeoutMs });
        reject(new IpcError('timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, fn });
      child.postMessage({ kind: 'req', id, fn, args });
    });
  }

  private onMessage(child: AgentProcess, m: IpcMessage): void {
    if (child !== this.child || !m || typeof m !== 'object') return;
    if (m.kind === 'res') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) {
        // chat.send 的回覆：記下回答，Agent 當掉時才知道要收拾哪些
        if (p.fn === 'chat.send') {
          const r = m.result as { runId?: string; threadId?: string } | undefined;
          if (r?.runId && r.threadId && !this.runs.has(r.runId))
            this.runs.set(r.runId, { threadId: r.threadId, lastSeq: 0 });
        }
        p.resolve(m.result);
      } else
        p.reject(
          // Agent 回 rejected：使用者看得懂的原因，轉回 UserError（跟 Agent 收到 Main 的一樣，03 §3）
          m.error.code === 'rejected' ? new UserError(m.error.message) : new IpcError(m.error.code, m.error.message),
        );
    } else if (m.kind === 'evt') {
      const e = m.event;
      const run = this.runs.get(e.runId) ?? { threadId: e.threadId, lastSeq: 0 };
      run.lastSeq = Math.max(run.lastSeq, e.seq);
      // 暫停等確認（09 §21）：狀態變成等待確認時記著，之後任何事件（使用者已回覆、結束）就不是了
      run.parked =
        e.type === 'state' ? e.state === 'awaitingApproval' : e.type === 'approvalRequired' ? run.parked : false;
      if (e.type === 'finish') this.runs.delete(e.runId);
      else this.runs.set(e.runId, run);
      this.emit('event', e);
    } else if (m.kind === 'mcpStatus') {
      // MCP 伺服器狀態改變（03 §3.8）：不是回答事件，另外通知
      this.emit('mcpStatus', m.status);
    } else if (m.kind === 'req') {
      // Agent 向 Main 發請求（03 §3.7）：只接受白名單裡的功能
      const reply = (r: IpcMessage) => {
        if (child === this.child) child.postMessage(r);
      };
      if (!isAgentToMainFn(m.fn) || !this.o.onAgentRequest) {
        this.o.log.warn('拒絕 Agent 的請求（不在白名單）', { fn: m.fn });
        reply({
          kind: 'res',
          id: m.id,
          ok: false,
          error: { code: 'notAllowed', message: IPC_ERROR_MESSAGES.notAllowed },
        });
        return;
      }
      this.o.onAgentRequest(m.fn, m.args).then(
        (result) => reply({ kind: 'res', id: m.id, ok: true, result }),
        (err: unknown) => {
          const code = err instanceof UserError ? 'rejected' : 'failed';
          // 只記哪個功能、哪一種失敗：訊息可能有路徑、檔名（08 §3）
          this.o.log.warn('Agent 的請求在 Main 失敗', { fn: m.fn, code });
          reply({ kind: 'res', id: m.id, ok: false, error: { code, message: errText(err) } });
        },
      );
    }
  }

  private ping(): void {
    this.waitingPong = true;
    this.request(HEARTBEAT_FN, undefined, this.o.heartbeatMs).then(
      () => {
        this.waitingPong = false;
        this.misses = 0;
        if (this._status !== 'running') {
          this.setStatus('running');
          this.o.log.info('Agent 運作中', { pid: this.child?.pid });
        }
      },
      () => {
        /* 由 tick 計算沒回應的次數 */
      },
    );
  }

  /** 每 10 秒：上一次心跳沒回 → 次數 +1；連續 3 次 → 判定卡住，強制結束 */
  private tick(): void {
    if (!this.child) return;
    if (this.waitingPong) this.misses++;
    if (this.misses >= this.o.maxMisses) {
      this.o.log.error('Agent 沒有回應，判定卡住，強制結束', { misses: this.misses, pid: this.child.pid });
      this.clearHeartbeat();
      this.child.kill();
      return;
    }
    this.ping();
  }

  private onExit(child: AgentProcess, code: number): void {
    if (child !== this.child) return;
    this.child = null;
    this.clearHeartbeat();
    // 還在等回覆的請求：回覆「助理已重新啟動，請重試」（03 §5.2）
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new IpcError('agentRestarted'));
    }
    // 當掉（不是 App 結束、手動重新啟動）：先改狀態再送收尾事件，聽事件的人（例如任務的排隊）這時已經知道 Agent 不在了；
    // 手動重新啟動本來就是先改狀態（restart）
    const crashed = !this.stopping && !this.manualRestart;
    let giveUp = false;
    if (crashed) {
      const now = this.o.now();
      this.crashes = this.crashes.filter((t) => now - t < this.o.crashWindowMs);
      this.crashes.push(now);
      this.o.log.error('Agent 結束', { code, crashesInWindow: this.crashes.length });
      giveUp = this.crashes.length >= this.o.crashMax;
      if (giveUp) this.o.log.error('Agent 短時間內當掉太多次，停止自動重新啟動', { windowMs: this.o.crashWindowMs });
      this.setStatus(giveUp ? 'failed' : 'restarting');
    }
    // 進行中和排隊中的回答：代替 Agent 送出 狀態改變：失敗 → 結束（中途斷掉，畫面寫「沒回答完」，全面檢查第二組 6）。
    // 暫停等確認的不收尾：狀態存在資料庫裡，新的 Agent 啟動時會找回來（09 §21 決定 ④）
    for (const [runId, run] of this.runs) {
      if (run.parked) continue;
      const out = (body: ChatEventBody) =>
        this.emit('event', { runId, threadId: run.threadId, seq: ++run.lastSeq, ...body } as ChatEvent);
      out({ type: 'state', state: 'failed' });
      out({ type: 'finish', reason: 'interrupted' });
    }
    const ended = [...this.runs].filter(([, r]) => !r.parked);
    if (ended.length) this.o.log.warn('Agent 結束時有進行中的回答，已代替送出收尾事件', { count: ended.length });
    for (const [runId] of ended) this.runs.delete(runId);

    if (this.stopping) {
      this.o.log.info('Agent 已結束（App 結束）', { code });
      return;
    }
    if (this.manualRestart) {
      this.manualRestart = false;
      this.o.log.info('Agent 已結束（手動重新啟動）', { code });
      this.start();
      return;
    }
    if (giveUp) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, this.o.restartDelayMs);
  }

  private clearHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private setStatus(s: AgentStatus): void {
    if (s === this._status) return;
    this._status = s;
    this.emit('status', s);
  }
}
