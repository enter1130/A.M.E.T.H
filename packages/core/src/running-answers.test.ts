import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RunningAnswers } from './running-answers.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'running-')), 'running-answers.json');
const a = (runId: string, threadId = 't1') => ({
  runId,
  threadId,
  resourceId: 'me',
  text: `提問 ${runId}`,
  at: new Date(2026, 11, 8, 10, Number(runId.slice(1))).toISOString(),
});
const ends = (r: RunningAnswers, threadId: string) => r.endedIn(threadId).map((x) => [x.text, x.end]);

describe('還沒存進紀錄的回答（10 §6.3，技術驗證 49）', () => {
  it('紀錄裡有這個回答的不留；App 重開時還沒結束的（回答中、排隊中）都算中途斷掉', () => {
    const f = file();
    const r1 = new RunningAnswers(f);
    r1.start(a('r1'));
    r1.start(a('r2', 't2'));
    r1.start(a('r3', 't2'));
    r1.end('r1');
    // 沒有結束 r2、r3 就「關掉」：重開
    const r2 = new RunningAnswers(f);
    expect(r2.endedIn('t1')).toEqual([]);
    expect(ends(r2, 't2')).toEqual([
      ['提問 r2', { kind: 'cut' }],
      ['提問 r3', { kind: 'cut' }],
    ]);
  });

  it('沒存進紀錄就結束的（出錯、停止）一直留著：再問新的、App 重開後都還在，照時間排', () => {
    const f = file();
    const r = new RunningAnswers(f);
    r.start(a('r1'));
    r.end('r1', { kind: 'error', category: 'network', message: '網路連線失敗' });
    r.start(a('r2'));
    r.end('r2', { kind: 'stopped' });
    r.start(a('r3'));
    r.end('r3');
    expect(ends(new RunningAnswers(f), 't1')).toEqual([
      ['提問 r1', { kind: 'error', category: 'network', message: '網路連線失敗' }],
      ['提問 r2', { kind: 'stopped' }],
    ]);
  });

  it('還沒做完的那一步已經顯示的內容：沒存進紀錄就結束時一起留著', () => {
    const f = file();
    const r = new RunningAnswers(f);
    r.start(a('r1'));
    const step = { parts: [{ type: 'reasoning' as const, text: '想一下' }], snapshot: () => ({ parts: step.parts }) };
    r.progress('r1', step as never);
    r.end('r1', { kind: 'stopped' });
    expect(new RunningAnswers(f).endedIn('t1')[0]).toMatchObject({ step: { parts: [{ text: '想一下' }] } });
  });

  it('回答結束後不再晚一次寫檔：還在等的那次寫入跟著取消（不然會用舊的清單蓋掉之後寫的）', () => {
    vi.useFakeTimers();
    try {
      const f = file();
      const r = new RunningAnswers(f);
      r.start(a('r1'));
      const step = { parts: [{ type: 'text' as const, text: '一' }], snapshot: () => ({ parts: step.parts }) };
      r.progress('r1', step as never);
      r.end('r1');
      fs.writeFileSync(f, '之後寫的');
      vi.advanceTimersByTime(5_000);
      expect(fs.readFileSync(f, 'utf8')).toBe('之後寫的');
    } finally {
      vi.useRealTimers();
    }
  });

  it('刪除對話一起拿掉；檔案壞掉當成沒有', () => {
    const f = file();
    new RunningAnswers(f).start(a('r1'));
    const r = new RunningAnswers(f);
    r.forgetThread('t1');
    expect(new RunningAnswers(f).endedIn('t1')).toEqual([]);
    fs.writeFileSync(f, '{壞掉');
    expect(new RunningAnswers(f).endedIn('t1')).toEqual([]);
  });
});
