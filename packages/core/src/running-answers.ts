// 回答做到一半 App 被關掉（當機、強制結束、關機、開發時重開）：重開後在那段對話最後標「App 關掉時還沒回答完 · 重試」
// 技術驗證 49：Mastra 一般模式沒有原生的「找出被打斷的回答」（listActiveRuns 要 durable 模式），資料庫留下的紀錄也沒有對話 ID、提問，
// 所以 App 自己記：回答開始時記「正在回答」（回答 ID、對話、提問、附件、Skill、任務卡），這一段結束（做完、停止、出錯、暫停等確認）就拿掉；
// Agent 啟動時還留著的就是被打斷的。記在 App 資料夾的一個小檔案：新對話在回答開始時資料庫裡還沒有那個對話，記不進對話的 metadata。
// 做完的步驟由 Mastra 原生的 savePerStep 存（第一步還沒做完就被打斷時，提問也沒存，畫面用這裡記的提問補上）。
// 還沒做完的那一步 Mastra 不存（一般模式、Durable 都只在一步做完時存，2026-12-15 查過）：這一步已經顯示的內容（思考、文字、工具）
// 也記在這裡，最多每秒寫一次；一步做完就清掉。重開後接在「App 關掉時還沒回答完」上面
import fs from 'node:fs';
import type { AnswerTiming, AskedWith, AttachmentInfo, ChatEventBody, ThreadPart } from '@projecta/shared';
import type { RunTiming } from './run-timing.js';

/** 還沒做完的那一步最多多久寫一次檔 */
const STEP_SAVE_MS = 1000;

/** 還沒做完的那一步已經顯示的內容（跟存好的回答同一種格式，畫面用同一套顯示） */
interface StepSoFar {
  parts: ThreadPart[];
  timing?: AnswerTiming;
}

interface RunningAnswer {
  runId: string;
  threadId: string;
  resourceId: string;
  /** 提問的文字（重試時再送一次） */
  text: string;
  /** 提問的附件（App 資料夾裡的複本；重試時再送一次） */
  attachments?: AttachmentInfo[];
  /** 提問打 / 指定的 Skill、執行的任務卡（重試時一起再送） */
  asked?: AskedWith;
  /** 開始的時間（ISO） */
  at: string;
  /** Agent 啟動時還留著：被打斷了 */
  interrupted?: boolean;
  /** 還沒做完的那一步已經顯示的內容 */
  step?: StepSoFar;
}

/** 照送給畫面的事件記這一步的內容（思考、文字接在同一種的後面；工具記呼叫和結果） */
export class StepParts {
  readonly parts: ThreadPart[] = [];

  constructor(
    private readonly timing: RunTiming | undefined,
    /** 這一步開始時已經有幾段思考 */
    private readonly thinksBefore: number,
  ) {}

  see(e: ChatEventBody): void {
    const last = this.parts.at(-1);
    if (e.type === 'reasoning' || e.type === 'text') {
      if (last?.type === e.type) last.text += e.text;
      else this.parts.push({ type: e.type, text: e.text });
    } else if (e.type === 'toolCall') {
      if (!this.parts.some((p) => p.type === 'tool' && p.toolCallId === e.toolCallId))
        this.parts.push({ type: 'tool', toolCallId: e.toolCallId, toolName: e.toolName, args: e.args });
    } else if (e.type === 'toolResult') {
      const p = this.parts.find((x) => x.type === 'tool' && x.toolCallId === e.toolCallId);
      if (p?.type === 'tool') Object.assign(p, { result: e.result, ...(e.isError ? { isError: true } : {}) });
    }
  }

  /** 現在的內容：思考秒數只算這一步的；還沒有結果的工具算被停止（跟按停止一樣） */
  snapshot(): StepSoFar {
    const all = this.timing?.result();
    const ids = new Set(this.parts.flatMap((p) => (p.type === 'tool' ? [p.toolCallId] : [])));
    const thinkSecs = all?.thinkSecs?.slice(this.thinksBefore);
    const steps = Object.fromEntries(Object.entries(all?.steps ?? {}).filter(([id]) => ids.has(id)));
    const timing: AnswerTiming = {
      ...(thinkSecs?.length ? { thinkSecs } : {}),
      ...(Object.keys(steps).length ? { steps } : {}),
    };
    return { parts: this.parts.map((p) => ({ ...p })), ...(Object.keys(timing).length ? { timing } : {}) };
  }
}

export class RunningAnswers {
  private readonly list = new Map<string, RunningAnswer>();
  /** 回答中、還沒做完的那一步：寫檔時才取內容 */
  private readonly steps = new Map<string, StepParts>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly file: string) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as RunningAnswer[];
      // 程序剛啟動，沒有回答在跑：還留著的都是被打斷的
      for (const r of Array.isArray(saved) ? saved : [])
        if (r?.runId && r.threadId) this.list.set(r.runId, { ...r, interrupted: true });
    } catch {
      /* 沒有檔案或壞掉：當成沒有 */
    }
    this.save();
  }

  /** 回答開始（第一段或接回）：這個對話之前被打斷的不再標（使用者已經繼續了） */
  start(r: Omit<RunningAnswer, 'interrupted'>): void {
    for (const [id, x] of this.list) if (x.threadId === r.threadId && x.interrupted) this.list.delete(id);
    this.list.set(r.runId, r);
    this.save();
  }

  /** 這一段結束（做完、停止、出錯、暫停等確認都算；暫停中的由 Mastra 記著，App 重開後照樣接得回來） */
  end(runId: string): void {
    this.steps.delete(runId);
    if (this.list.delete(runId)) this.save();
  }

  /** 這一步又多了內容：最多每秒寫一次檔 */
  progress(runId: string, step: StepParts): void {
    this.steps.set(runId, step);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, STEP_SAVE_MS);
  }

  /** 這一步做完了（Mastra 存進資料庫了）：馬上清掉，重開後不會跟存好的重複 */
  stepDone(runId: string): void {
    this.steps.delete(runId);
    const r = this.list.get(runId);
    if (r?.step) {
      delete r.step;
      this.save();
    }
  }

  /** 這個對話被打斷的回答（照開始的時間） */
  interruptedIn(threadId: string): RunningAnswer[] {
    return [...this.list.values()]
      .filter((x) => x.threadId === threadId && x.interrupted)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** 刪除對話時一起拿掉 */
  forgetThread(threadId: string): void {
    let changed = false;
    for (const [id, x] of this.list)
      if (x.threadId === threadId) {
        this.list.delete(id);
        this.steps.delete(id);
        changed = true;
      }
    if (changed) this.save();
  }

  private save(): void {
    for (const [id, step] of this.steps) {
      const r = this.list.get(id);
      if (r && step.parts.length) r.step = step.snapshot();
    }
    try {
      // 先寫暫存檔再改名：寫到一半被關掉也不會留下壞掉的檔案
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...this.list.values()]));
      fs.renameSync(tmp, this.file);
    } catch {
      /* 寫不進去：只是少了提示，不影響回答 */
    }
  }
}
