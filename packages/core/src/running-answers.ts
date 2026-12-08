// 回答做到一半 App 被關掉（當機、強制結束、關機、開發時重開）：重開後在那段對話最後標「App 關掉時還沒回答完 · 重試」
// 技術驗證 49：Mastra 一般模式沒有原生的「找出被打斷的回答」（listActiveRuns 要 durable 模式），資料庫留下的紀錄也沒有對話 ID、提問，
// 所以 App 自己記：回答開始時記「正在回答」（回答 ID、對話、提問、附件），這一段結束（做完、停止、出錯、暫停等確認）就拿掉；
// Agent 啟動時還留著的就是被打斷的。記在 App 資料夾的一個小檔案：新對話在回答開始時資料庫裡還沒有那個對話，記不進對話的 metadata。
// 做完的步驟由 Mastra 原生的 savePerStep 存（第一步還沒做完就被打斷時，提問也沒存，畫面用這裡記的提問補上）
import fs from 'node:fs';
import type { AttachmentInfo } from '@projecta/shared';

export interface RunningAnswer {
  runId: string;
  threadId: string;
  resourceId: string;
  /** 提問的文字（重試時再送一次） */
  text: string;
  /** 提問的附件（App 資料夾裡的複本；重試時再送一次） */
  attachments?: AttachmentInfo[];
  /** 開始的時間（ISO） */
  at: string;
  /** Agent 啟動時還留著：被打斷了 */
  interrupted?: boolean;
}

export class RunningAnswers {
  private readonly list = new Map<string, RunningAnswer>();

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
    if (this.list.delete(runId)) this.save();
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
        changed = true;
      }
    if (changed) this.save();
  }

  private save(): void {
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
