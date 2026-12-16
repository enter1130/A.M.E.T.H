// 任務的「下一次」（09 §19 決定 ④）：電腦時區；測試在台灣時區的日期上算
import { describe, expect, it } from 'vitest';
import { dueAt, fmtTrigger, nextRun, taskDraftChanges, taskName, type TaskDraft } from './tasks.js';

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const iso = (x: Date | null) =>
  x
    ? `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()} ${x.getHours()}:${String(x.getMinutes()).padStart(2, '0')}（${'日一二三四五六'[x.getDay()]}）`
    : null;

describe('下一次什麼時候', () => {
  it('每天：今天的時間還沒到就是今天，過了就是明天（剛好那一刻不算）', () => {
    expect(iso(nextRun({ kind: 'daily', time: '09:00' }, local(2026, 12, 1, 8, 0)))).toBe('2026/12/1 9:00（二）');
    expect(iso(nextRun({ kind: 'daily', time: '09:00' }, local(2026, 12, 1, 9, 0)))).toBe('2026/12/2 9:00（三）');
  });

  it('工作日：星期五晚上之後是下週一', () => {
    expect(iso(nextRun({ kind: 'weekdays', time: '09:00' }, local(2026, 12, 4, 18, 0)))).toBe('2026/12/7 9:00（一）');
  });

  it('每週可多選星期：週二、週五', () => {
    const t = { kind: 'weekly' as const, time: '16:00', days: [2, 5] };
    expect(iso(nextRun(t, local(2026, 12, 1, 17, 0)))).toBe('2026/12/4 16:00（五）');
    expect(iso(nextRun(t, local(2026, 12, 4, 16, 30)))).toBe('2026/12/8 16:00（二）');
  });

  it('每月：沒有那一天就在最後一天（31 號 → 2 月 28 日、4 月 30 日）', () => {
    const t = { kind: 'monthly' as const, time: '09:00', day: 31 };
    expect(iso(nextRun(t, local(2027, 2, 1)))).toBe('2027/2/28 9:00（日）');
    expect(iso(nextRun(t, local(2027, 4, 1)))).toBe('2027/4/30 9:00（五）');
    expect(iso(nextRun(t, local(2027, 1, 31, 10, 0)))).toBe('2027/2/28 9:00（日）');
  });

  it('單次、手動沒有「下一次」；時間格式不對也沒有', () => {
    expect(nextRun({ kind: 'once', at: '2026-12-05T08:00:00Z' }, local(2026, 12, 1))).toBeNull();
    expect(nextRun({ kind: 'manual' }, local(2026, 12, 1))).toBeNull();
    expect(nextRun({ kind: 'daily', time: '9 點' }, local(2026, 12, 1))).toBeNull();
  });

  it('計時用的時間：單次看設定的時間，重複看下一次，手動和暫停沒有', () => {
    expect(dueAt({ trigger: { kind: 'once', at: 'X' } })).toBe('X');
    expect(dueAt({ trigger: { kind: 'daily', time: '09:00' }, next: 'N' })).toBe('N');
    expect(dueAt({ trigger: { kind: 'daily', time: '09:00' }, next: 'N', paused: true })).toBeNull();
    expect(dueAt({ trigger: { kind: 'manual' } })).toBeNull();
  });

  it('畫面上的寫法；名稱', () => {
    expect(fmtTrigger({ kind: 'weekly', time: '16:00', days: [5, 1] })).toBe('每週一、五 16:00');
    expect(fmtTrigger({ kind: 'weekly', time: '10:00', days: [0, 6] })).toBe('每週六、日 10:00');
    expect(fmtTrigger({ kind: 'monthly', time: '09:00', day: 31 })).toBe('每月 31 號 09:00');
    expect(fmtTrigger({ kind: 'manual' })).toBe('手動');
    expect(taskName({ action: { kind: 'remind', text: '喝水' } })).toBe('喝水');
    expect(taskName({ name: '週報', action: { kind: 'run', prompt: '整理週報' } })).toBe('週報');
  });
});

describe('使用者在確認卡上改了哪些（技術驗證 96）', () => {
  const filled: TaskDraft = {
    name: '丟垃圾',
    trigger: { kind: 'daily', time: '08:30' },
    action: { kind: 'run', prompt: '提醒我丟垃圾' },
    notify: true,
    allow: [],
  };
  it('沒改是空的；改了的每一項各一句', () => {
    expect(taskDraftChanges(filled, { ...filled })).toEqual([]);
    expect(
      taskDraftChanges(filled, {
        name: '倒垃圾',
        trigger: { kind: 'daily', time: '09:30' },
        action: { kind: 'run', prompt: '提醒我倒垃圾', skill: { id: 'skill-1' } },
        notify: false,
        allow: ['mastra_workspace_write_file'],
      }),
    ).toEqual([
      '名稱「丟垃圾」→「倒垃圾」',
      '時間 每天 08:30 → 每天 09:30',
      '指令改成「提醒我倒垃圾」',
      '換了 Skill',
      '做完不通知',
      '不用問就可以做的操作改了',
    ]);
    expect(taskDraftChanges(filled, { ...filled, action: { kind: 'remind', text: '丟垃圾' } })).toEqual([
      '改成只提醒',
      '提醒的內容改成「丟垃圾」',
    ]);
  });
});
