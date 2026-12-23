// 任務的「下一次」（09 §19 決定 ④）：電腦時區；測試在台灣時區的日期上算
import { describe, expect, it } from 'vitest';
import {
  checkTaskDraft,
  draftFromArgs,
  dueAt,
  fmtTrigger,
  nextRun,
  parseTime,
  taskDraftChanges,
  taskPrompt,
  taskSkillProblem,
  type TaskDraft,
} from './tasks.js';

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const iso = (x: Date | null) =>
  x
    ? `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()} ${x.getHours()}:${String(x.getMinutes()).padStart(2, '0')}（${'日一二三四五六'[x.getDay()]}）`
    : null;

describe('檢查任務的內容（表單和 Main 同一份）', () => {
  const now = local(2026, 12, 17, 10, 0).getTime();
  const base: TaskDraft = {
    name: ' 開會提醒 ',
    trigger: { kind: 'once', at: '2026-12-18T09:00' },
    action: { kind: 'remind', text: ' 開會 ' },
  };
  const problem = (d: Partial<TaskDraft>) => {
    const r = checkTaskDraft({ ...base, ...d }, now);
    return 'problem' in r ? r.problem : null;
  };

  it('可以存：回整理好的內容；做完通知、預先允許只有讓助理做事的有', () => {
    expect(checkTaskDraft({ ...base, notify: true, allow: ['moveFiles'] }, now)).toEqual({
      draft: {
        name: '開會提醒',
        trigger: { kind: 'once', at: local(2026, 12, 18, 9, 0).toISOString() },
        action: { kind: 'remind', text: '開會' },
      },
    });
    expect(
      checkTaskDraft(
        {
          name: '週報',
          trigger: { kind: 'weekly', time: '9:05', days: [5, 1, 5] },
          action: { kind: 'run', prompt: '', skill: { id: 'skill-1' } },
          allow: ['moveFiles'],
        },
        now,
      ),
    ).toEqual({
      draft: {
        name: '週報',
        trigger: { kind: 'weekly', time: '09:05', days: [1, 5] },
        action: { kind: 'run', prompt: '', skill: { id: 'skill-1' } },
        notify: true,
        allow: ['moveFiles'],
      },
    });
  });

  it('不能存：回給使用者看的原因', () => {
    expect(problem({})).toBeNull();
    expect(problem({ name: ' ' })).toBe('請填任務名稱');
    expect(problem({ name: 'x'.repeat(21) })).toBe('名稱最多 20 個字');
    expect(problem({ trigger: { kind: 'once', at: '' } })).toBe('請填日期和時間');
    expect(problem({ trigger: { kind: 'once', at: '2026-12-17T09:00' } })).toBe('這個時間已經過了：12/17（四）09:00');
    expect(problem({ trigger: { kind: 'daily', time: '25:00' } })).toBe('請填時間，例如 16:00');
    expect(problem({ trigger: { kind: 'weekly', time: '09:00', days: [] } })).toBe('每週要選至少一天');
    expect(problem({ trigger: undefined })).toBe('請選什麼時候：單次、重複或手動');
    expect(problem({ action: { kind: 'remind', text: ' ' } })).toBe('請填提醒內容');
    expect(problem({ action: { kind: 'remind', text: 'x'.repeat(201) } })).toBe('提醒內容最多 200 個字');
    expect(problem({ action: { kind: 'run', prompt: ' ' } })).toBe('請填要助理做的事，或選一個 Skill');
    expect(problem({ trigger: { kind: 'manual' } })).toBe('手動的任務只能讓助理做事');
  });

  it('不能存：說是哪一欄（原因顯示在那一列下面，UI-35）', () => {
    const field = (d: Partial<TaskDraft>) => {
      const r = checkTaskDraft({ ...base, ...d }, now);
      return 'field' in r ? r.field : null;
    };
    expect(field({ name: '' })).toBe('name');
    expect(field({ trigger: { kind: 'once', at: '' } })).toBe('at');
    expect(field({ trigger: { kind: 'daily', time: '' } })).toBe('time');
    expect(field({ trigger: { kind: 'weekly', time: '09:00', days: [] } })).toBe('days');
    expect(field({ trigger: { kind: 'monthly', time: '09:00', day: 0 } })).toBe('day');
    expect(field({ action: { kind: 'remind', text: '' } })).toBe('text');
    expect(field({ trigger: { kind: 'manual' } })).toBe('kind');
  });

  it('助理沒填的不補預設值：卡片照樣跳，檢查說少了什麼', () => {
    const args = { name: '月報', action: 'run' as const, text: '整理月報' };
    expect(problem(draftFromArgs({ ...args, schedule: 'monthly', time: '09:00' }))).toBe('每月要選 1～31 號');
    expect(problem(draftFromArgs({ ...args, schedule: 'weekly', time: '09:00' }))).toBe('每週要選至少一天');
    expect(problem(draftFromArgs({ ...args, schedule: 'daily' }))).toBe('請填時間，例如 16:00');
    expect(problem(draftFromArgs({ ...args, schedule: 'once' }))).toBe('請填日期和時間');
  });
});

describe('任務指定的 Skill 對不對（表單和 Main 同一份）', () => {
  const d = { action: { kind: 'run' as const, prompt: '', skill: { id: 'skill-1' } } };
  const ok = { exists: () => true, enabled: () => true, mcpOff: () => [] };
  it('刪掉、沒啟用、需要的 MCP 伺服器沒啟用都擋；沒指定 Skill 不檢查', () => {
    expect(taskSkillProblem(d, ok)).toBeNull();
    expect(taskSkillProblem(d, { ...ok, exists: () => false, enabled: () => false, had: 'skill-1' })).toContain(
      '已刪除',
    );
    expect(taskSkillProblem(d, { ...ok, enabled: () => false })).toContain('沒有啟用');
    expect(taskSkillProblem(d, { ...ok, mcpOff: () => [{ name: 'HR', why: 'off' as const }] })).toBe(
      '指定的 Skill 需要的 MCP 伺服器用不了：HR（這個個人檔案沒啟用）。請先啟用，或重新選擇 Skill',
    );
    expect(taskSkillProblem({ action: { kind: 'run', prompt: '整理' } }, { ...ok, enabled: () => false })).toBeNull();
  });
});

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

  it('畫面上的寫法', () => {
    expect(fmtTrigger({ kind: 'weekly', time: '16:00', days: [5, 1] })).toBe('每週一、五 16:00');
    expect(fmtTrigger({ kind: 'weekly', time: '10:00', days: [0, 6] })).toBe('每週六、日 10:00');
    expect(fmtTrigger({ kind: 'monthly', time: '09:00', day: 31 })).toBe('每月 31 號 09:00');
    expect(fmtTrigger({ kind: 'manual' })).toBe('手動');
  });

  it('時間格式只有一種判斷：統一成 HH:mm；不是時間的回 null', () => {
    expect(parseTime('9:05')).toBe('09:05');
    expect(parseTime(' 16:00 ')).toBe('16:00');
    for (const bad of ['25:00', '9:60', '4 點', '', undefined, '2026-12-05T16:00']) expect(parseTime(bad)).toBeNull();
  });

  it('執行任務時送給助理的提問：任務的指令；只指定 Skill 的寫「請照指定的 Skill 做」；補充的話換行接在後面', () => {
    expect(taskPrompt({ action: { kind: 'run', prompt: '整理週報' } })).toBe('整理週報');
    expect(taskPrompt({ action: { kind: 'run', prompt: '整理週報' } }, '  ')).toBe('整理週報');
    expect(taskPrompt({ action: { kind: 'run', prompt: '整理週報' } }, ' 用英文寫 ')).toBe('整理週報\n用英文寫');
    expect(taskPrompt({ action: { kind: 'run', prompt: '', skill: { id: 's1' } } })).toBe('請照指定的 Skill 做');
    expect(taskPrompt({ action: { kind: 'run', prompt: '', skill: { id: 's1' } } }, '主題是台北 101')).toBe(
      '請照指定的 Skill 做\n主題是台北 101',
    );
    expect(taskPrompt({ action: { kind: 'remind', text: '喝水' } })).toBe('');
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
        paused: true,
      }),
    ).toEqual([
      '名稱「丟垃圾」→「倒垃圾」',
      '時間 每天 08:30 → 每天 09:30',
      '指令改成「提醒我倒垃圾」',
      '換了 Skill',
      '做完不通知',
      '不用問就可以做的操作改了',
      '暫停',
    ]);
    expect(taskDraftChanges(filled, { ...filled, action: { kind: 'remind', text: '丟垃圾' } })).toEqual([
      '改成只提醒',
      '提醒的內容改成「丟垃圾」',
    ]);
  });
});
