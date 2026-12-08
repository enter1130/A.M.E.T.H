import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RunningAnswers } from './running-answers.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'running-')), 'running-answers.json');
const a = (runId: string, threadId = 't1') => ({
  runId,
  threadId,
  resourceId: 'me',
  text: `提問 ${runId}`,
  at: new Date(2026, 11, 8, 10, Number(runId.slice(1))).toISOString(),
});

describe('正在回答的紀錄（App 被關掉時找出被打斷的回答，技術驗證 49）', () => {
  it('結束的回答不留；App 重開時還留著的算被打斷', () => {
    const f = file();
    const r1 = new RunningAnswers(f);
    r1.start(a('r1'));
    r1.start(a('r2', 't2'));
    r1.end('r1');
    // 沒有結束 r2 就「關掉」：重開
    const r2 = new RunningAnswers(f);
    expect(r2.interruptedIn('t1')).toEqual([]);
    expect(r2.interruptedIn('t2').map((x) => x.text)).toEqual(['提問 r2']);
    // 再重開一次還在（使用者還沒繼續）
    expect(new RunningAnswers(f).interruptedIn('t2')).toHaveLength(1);
  });

  it('同一個對話開始新的回答（重試或繼續問）：被打斷的不再標', () => {
    const f = file();
    new RunningAnswers(f).start(a('r1'));
    const r = new RunningAnswers(f);
    expect(r.interruptedIn('t1')).toHaveLength(1);
    r.start(a('r3'));
    expect(r.interruptedIn('t1')).toEqual([]);
    r.end('r3');
    expect(new RunningAnswers(f).interruptedIn('t1')).toEqual([]);
  });

  it('刪除對話一起拿掉；檔案壞掉當成沒有', () => {
    const f = file();
    new RunningAnswers(f).start(a('r1'));
    const r = new RunningAnswers(f);
    r.forgetThread('t1');
    expect(new RunningAnswers(f).interruptedIn('t1')).toEqual([]);
    fs.writeFileSync(f, '{壞掉');
    expect(new RunningAnswers(f).interruptedIn('t1')).toEqual([]);
  });
});
