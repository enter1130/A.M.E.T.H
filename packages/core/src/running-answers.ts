// 還沒存進紀錄的回答（10 §6.3「回答沒做完時的最後一行」）：排隊中、回答中，和沒存進紀錄就結束的（出錯、停止、中途斷掉）。
// 技術驗證 49：Mastra 一般模式沒有原生的「找出被打斷的回答」（listActiveRuns 要 durable 模式），資料庫留下的紀錄也沒有對話 ID、提問，
// 所以 App 自己記：排進去、開始時記下這個回答（回答 ID、對話、提問、附件、Skill、任務卡）；結束時紀錄裡有這個回答（或暫停等確認）就拿掉，
// 沒有（出錯、停止時什麼都還沒存）就記下怎麼結束的；Agent 啟動時還沒結束的就是中途斷掉（App 關掉、助理當掉、排隊中就關掉）。
// 這些都一直留著，開對話時放在原本的位置（主視窗、小面板、App 重開後看到的一樣），刪除對話時才拿掉；只給畫面看，不送給模型。
// 記在 App 資料夾的一個小檔案：新對話在回答開始時資料庫裡還沒有那個對話，記不進對話的 metadata。
// 做完的步驟由 Mastra 原生的 savePerStep 存（第一步還沒做完就斷掉時，提問也沒存，畫面用這裡記的提問補上）。
// 還沒做完的那一步 Mastra 不存（一般模式、Durable 都只在一步做完時存，2026-12-15 查過）：這一步已經顯示的內容（思考、文字、工具）
// 也記在這裡，最多每秒寫一次；一步做完就清掉
import fs from 'node:fs';
import type { AnswerEnd, AnswerTiming, AskedWith, AttachmentInfo, ChatEventBody, ThreadPart } from '@projecta/shared';
import { writeJson } from '@projecta/shared/node';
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
  /**
   * 開始的時間（ISO），開對話時照這個放回原本的位置。排隊中還沒開始的沒有：
   * App 重開時才補上重開的時間——它沒開始過，關掉前存好的內容都在它前面
   */
  at?: string;
  /** 沒存進紀錄就結束了：怎麼結束的（還在排隊、回答中的沒有） */
  end?: AnswerEnd;
  /** 還沒做完的那一步已經顯示的內容 */
  step?: StepSoFar;
}

/** 要記的這個回答：提問的文字、附件（App 資料夾裡的複本，只記名稱、種類、檔名、讀不到的原因）、Skill、任務卡；重試時再送一次 */
export function recordOf(
  runId: string,
  threadId: string,
  resourceId: string,
  q: {
    text: string;
    attachments?: Pick<AttachmentInfo, 'name' | 'kind' | 'file' | 'unreadable'>[];
    asked?: AskedWith | undefined;
  },
  at?: number,
): Omit<RunningAnswer, 'end'> {
  return {
    runId,
    threadId,
    resourceId,
    text: q.text,
    ...(q.attachments?.length
      ? {
          attachments: q.attachments.map((a) => ({
            name: a.name,
            kind: a.kind,
            ...(a.file ? { file: a.file } : {}),
            ...(a.unreadable !== undefined ? { unreadable: a.unreadable } : {}),
          })),
        }
      : {}),
    ...(q.asked ? { asked: q.asked } : {}),
    ...(at !== undefined ? { at: new Date(at).toISOString() } : {}),
  };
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
      // 程序剛啟動，沒有回答在跑：還沒結束的都是中途斷掉的；排隊中還沒開始的放在最後（補上現在的時間）
      const now = new Date().toISOString();
      for (const r of Array.isArray(saved) ? saved : [])
        if (r?.runId && r.threadId) this.list.set(r.runId, { ...r, at: r.at ?? now, end: r.end ?? { kind: 'cut' } });
    } catch {
      /* 沒有檔案或壞掉：當成沒有 */
    }
    this.save();
  }

  /** 排進去、開始（第一段或接回）：記下這個回答 */
  start(r: Omit<RunningAnswer, 'end'>): void {
    this.list.set(r.runId, r);
    this.save();
  }

  /**
   * 這一段結束：沒給 end（紀錄裡有這個回答、暫停等確認、排隊中取消）就拿掉；暫停中的由 Mastra 記著，App 重開後照樣接得回來。
   * 給了 end（紀錄裡沒有這個回答）：留著，記下怎麼結束的；還沒做完的那一步的內容也留著
   */
  end(runId: string, end?: AnswerEnd): void {
    const r = this.list.get(runId);
    if (!r) return;
    const step = this.steps.get(runId);
    if (!end) this.list.delete(runId);
    else {
      if (step?.parts.length) r.step = step.snapshot();
      r.end = end;
    }
    this.steps.delete(runId);
    this.save();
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

  /** 這個對話沒存進紀錄就結束的回答（照時間） */
  endedIn(threadId: string): (RunningAnswer & { at: string })[] {
    return [...this.list.values()]
      .filter((x): x is RunningAnswer & { at: string } => x.threadId === threadId && !!x.end && !!x.at)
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
    // 寫的是整份，還在等的那次（progress）不用再寫：留著的話，回答結束後會晚一次用舊的清單寫檔
    // （2026-12-23 查到：好幾個 MastraService 共用資料夾的測試偶發失敗，就是被前一個晚到的寫入蓋掉）
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const [id, step] of this.steps) {
      const r = this.list.get(id);
      if (r && step.parts.length) r.step = step.snapshot();
    }
    try {
      // 跟 Main 的設定檔同一個寫法：先寫暫存檔再改名，改名被擋住（防毒在掃剛寫好的檔案）時稍等再試
      writeJson(this.file, [...this.list.values()]);
    } catch {
      /* 還是寫不進去：只是少了提示，不影響回答 */
    }
  }
}
