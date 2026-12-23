// Agent 要 Main 代做的事（03 §3.7）：一格對一個白名單功能、只動送出訊息那個個人檔案的、存了會通知畫面
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TO_MAIN_ALLOWED, type SkillDraft, type TaskDraft } from '@projecta/shared';
import { mergeTaskEdit } from '@projecta/tools';
import { createAgentRequests } from './agent-requests.js';
import { ConfigStore } from './store/config.js';
import type { McpStore } from './store/mcp.js';
import { SecretStore, type Crypto } from './store/secrets.js';
import { SkillStore } from './store/skills.js';
import { TaskStore } from './store/tasks.js';

const crypto: Crypto = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s),
  decryptStringAsync: async (b) => ({ result: b.toString(), shouldReEncrypt: false }),
};
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;
const draft: TaskDraft = {
  name: '週報',
  trigger: { kind: 'weekly', time: '16:00', days: [5] },
  action: { kind: 'remind', text: '交週報' },
};
const skill: SkillDraft = {
  name: '整理會議紀錄',
  description: '整理會議紀錄時',
  instructions: '列出決定和待辦',
  references: [],
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentreq-'));
});

const setup = async () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), crypto);
  await secrets.load();
  const cfg = new ConfigStore(dir, secrets);
  const tasks = new TaskStore(dir, () => false);
  const skills = new SkillStore(dir);
  const me = cfg.currentProfile().id;
  const other = cfg.createProfile({ name: '私人', type: 'other', color: 'blue' });
  const onTasksChanged = vi.fn();
  const onSkillsChanged = vi.fn();
  const trashItem = vi.fn(async () => {});
  const req = createAgentRequests({
    cfg,
    log,
    tasks,
    skills,
    mcp: { isOAuth: () => false, has: () => true, list: () => [] } as unknown as McpStore,
    mcpStatus: () => undefined,
    userData: dir,
    onTasksChanged,
    onSkillsChanged,
    openLoginPage: async () => {},
    shrinkImage: () => null,
    trashItem,
  });
  return { cfg, tasks, skills, me, other, onTasksChanged, onSkillsChanged, trashItem, req };
};

describe('Agent 的請求', () => {
  it('一格對一個白名單功能，不多不少', async () => {
    const { req } = await setup();
    expect(Object.keys(req).sort()).toEqual([...AGENT_TO_MAIN_ALLOWED].sort());
  });

  it('沒帶或帶了不存在的個人檔案：一律拒絕（不會退回目前的個人檔案）', async () => {
    const { req } = await setup();
    expect(() => req['tasks.list']({})).toThrow('找不到這個個人檔案');
    expect(() => req['tasks.save']({ resourceId: 'profile-x', draft })).toThrow('找不到這個個人檔案');
    await expect(req['files.trash']({ paths: [] })).rejects.toThrow('找不到這個個人檔案');
  });

  it('移到資源回收筒：授權資料夾裡面的可以，授權資料夾本身、沒授權的不行', async () => {
    const { cfg, me, trashItem, req } = await setup();
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agentreq-docs-')));
    const file = path.join(folder, '發票.pdf');
    fs.writeFileSync(file, 'x');
    cfg.addFolder(folder);
    await expect(req['files.trash']({ resourceId: me, paths: [folder] })).rejects.toThrow('是資料夾本身，不能刪除');
    await expect(req['files.trash']({ resourceId: me, paths: [dir] })).rejects.toThrow();
    expect(trashItem).not.toHaveBeenCalled();
    await expect(req['files.trash']({ resourceId: me, paths: [file] })).resolves.toEqual({ trashed: 1 });
    expect(trashItem).toHaveBeenCalledWith(file);
  });

  it('存任務：記下那次回答的對話、通知畫面；別的個人檔案看不到、改不了、刪不了', async () => {
    const { tasks, me, other, onTasksChanged, req } = await setup();
    const id = req['tasks.save']({ resourceId: me, threadId: 'thread-1', draft }) as string;
    expect(tasks.get(id)).toMatchObject({ profileId: me, threadId: 'thread-1', name: '週報' });
    expect(onTasksChanged).toHaveBeenCalledTimes(1);

    expect(req['tasks.list']({ resourceId: other })).toEqual([]);
    expect(req['tasks.get']({ resourceId: other, id })).toBeNull();
    expect(() => req['tasks.save']({ resourceId: other, draft, id })).toThrow();
    expect(() => req['tasks.remove']({ resourceId: other, id })).toThrow();
    expect(tasks.get(id)?.status).toBe('pending');

    expect(req['tasks.remove']({ resourceId: me, id })).toEqual({ removed: id });
    expect(tasks.get(id)).toBeUndefined();
  });

  it('存任務：指定的 Skill 要在、要在這個個人檔案啟用（UI-40，跟表單同一句）；原本指定的被刪掉才說「已刪除」', async () => {
    const { cfg, skills, me, req } = await setup();
    const sid = skills.save(skill);
    const run = (id: string): TaskDraft => ({ ...draft, action: { kind: 'run', prompt: '', skill: { id } } });
    // 對不到的（例如助理填了中文名稱）、沒啟用的：沒有啟用
    expect(() => req['tasks.save']({ resourceId: me, draft: run('整理會議紀錄') })).toThrow('指定的 Skill 沒有啟用');
    expect(() => req['tasks.save']({ resourceId: me, draft: run(sid) })).toThrow('指定的 Skill 沒有啟用');
    cfg.setSkillEnabled(sid, true, me);
    const id = req['tasks.save']({ resourceId: me, draft: run(sid) }) as string;
    // 存著的任務原本指定它、現在刪掉了：已刪除
    skills.delete(sid);
    cfg.removeSkillEverywhere(sid);
    expect(() => req['tasks.save']({ resourceId: me, draft: run(sid), id })).toThrow('指定的 Skill 已刪除');
  });

  it('刪 Skill（UI-40）：列出指定它的等待中任務；重複的暫停，單次、手動的照原本留著', async () => {
    const { cfg, skills, tasks, me, req } = await setup();
    const sid = skills.save(skill);
    cfg.setSkillEnabled(sid, true, me);
    const act = { kind: 'run' as const, prompt: '', skill: { id: sid } };
    const save = (d: TaskDraft) => req['tasks.save']({ resourceId: me, draft: d }) as string;
    const weekly = save({ ...draft, action: act });
    const manual = save({ name: '整理信件', trigger: { kind: 'manual' }, action: act });
    const other = save(draft);
    expect(tasks.usingSkill(sid).map((t) => t.name)).toEqual(['週報', '整理信件']);
    tasks.pauseForSkill(sid);
    expect(tasks.get(weekly)?.paused).toBe(true);
    expect(tasks.get(manual)?.paused).toBeUndefined();
    expect(tasks.get(other)?.paused).toBeUndefined();
  });

  it('對話中的 Skill（UI-42）：清單有中文名稱和有沒有啟用；拿那一筆帶指定它的任務那一句；修改照 ID；刪除跟設定頁同一個（任務暫停）', async () => {
    const { cfg, skills, tasks, me, onTasksChanged, onSkillsChanged, req } = await setup();
    const sid = skills.save(skill);
    cfg.setSkillEnabled(sid, true, me);
    const t = req['tasks.save']({
      resourceId: me,
      draft: { ...draft, action: { kind: 'run', prompt: '', skill: { id: sid } } },
    }) as string;
    expect(req['skills.list']({ resourceId: me })).toEqual([
      { id: sid, name: '整理會議紀錄', description: '整理會議紀錄時', instructions: '列出決定和待辦', enabled: true },
    ]);
    expect(req['skills.get']({ resourceId: me, id: sid })).toMatchObject({
      id: sid,
      name: '整理會議紀錄',
      usage: '任務「週報」指定了它，重複的會暫停，要改成別的 Skill 才能再執行。',
    });
    expect(req['skills.get']({ resourceId: me, id: 'skill-none' })).toBeNull();
    expect(() => req['skills.get']({ resourceId: 'nobody', id: sid })).toThrow('找不到這個個人檔案');
    req['skills.save']({ resourceId: me, id: sid, draft: { ...skill, name: '會議紀錄' } });
    expect(skills.get(sid).name).toBe('會議紀錄');
    req['skills.remove']({ resourceId: me, id: sid });
    expect(skills.ids()).not.toContain(sid);
    expect(cfg.skillsEnabled(me)).not.toContain(sid);
    expect(tasks.get(t)?.paused).toBe(true);
    expect(onTasksChanged).toHaveBeenCalled();
    // 修改、刪除都通知畫面重讀 Skill 清單（全面檢查第二組 3）
    expect(onSkillsChanged).toHaveBeenCalledTimes(2);
  });

  it('助理看到的任務跟設定頁同一份：每筆同一種樣子，錯過的、已結束的也在；清單上的都拿得到、改得了、刪得掉', async () => {
    const { tasks, me, onTasksChanged, req } = await setup();
    const day = 86_400_000;
    const once = (name: string, ms: number): TaskDraft => ({
      name,
      trigger: { kind: 'once', at: new Date(Date.now() + ms).toISOString() },
      action: { kind: 'remind', text: name.replace('提醒', '') },
    });
    const ids = ['開會提醒', '繳費提醒', '倒垃圾提醒'].map(
      (n, i) => req['tasks.save']({ resourceId: me, threadId: 'thread-1', draft: once(n, (i + 1) * day) }) as string,
    );
    const weekly = req['tasks.save']({ resourceId: me, draft }) as string;
    tasks.setPaused(weekly, me, true);
    tasks.setStatus([ids[1]!], 'missed');
    tasks.setStatus([ids[2]!], 'ended');
    const list = req['tasks.list']({ resourceId: me }) as Record<string, string>[];
    expect(list.map((t) => [t.name, t.text, t.what, t.status])).toEqual([
      ['繳費提醒', '繳費', '只提醒', '錯過了'],
      ['開會提醒', '開會', '只提醒', '等待中'],
      ['週報', '交週報', '只提醒', '等待中'],
      ['倒垃圾提醒', '倒垃圾', '只提醒', '已結束'],
    ]);
    expect(list[2]!.time).toMatch(/（已暫停）$/);
    expect(Object.keys(list[0]!).sort()).toEqual(['id', 'name', 'status', 'text', 'time', 'what']);

    // 已結束的：拿得到，改成之後的時間存得進去（回到等待中）
    const got = req['tasks.get']({ resourceId: me, id: ids[2] }) as { name: string; time: string; draft: TaskDraft };
    expect(got).toMatchObject({ name: '倒垃圾提醒', draft: { name: '倒垃圾提醒', action: { text: '倒垃圾' } } });
    expect(got.draft.notify).toBeUndefined();
    req['tasks.save']({ resourceId: me, draft: mergeTaskEdit(got.draft, { time: '10:00' }), id: ids[2] });
    expect(tasks.get(ids[2]!)).toMatchObject({ status: 'pending', threadId: 'thread-1' });
    // 錯過的：刪得掉，真的刪掉
    onTasksChanged.mockClear();
    expect(req['tasks.remove']({ resourceId: me, id: ids[1] })).toEqual({ removed: ids[1] });
    expect(tasks.get(ids[1]!)).toBeUndefined();
    expect(onTasksChanged).toHaveBeenCalledTimes(1);
    expect(() => req['tasks.remove']({ resourceId: me, id: ids[1] })).toThrow('找不到這個任務，可能已經刪除了');
  });

  it('存 Skill：在那次回答的個人檔案啟用、其他個人檔案關閉，通知開著的視窗（設定存檔時的通知）', async () => {
    const { cfg, me, other, req } = await setup();
    await Promise.resolve();
    const changed = vi.fn();
    cfg.onChanged = changed;
    const id = req['skills.save']({ resourceId: other, draft: skill }) as string;
    expect(cfg.skillsEnabled(other)).toContain(id);
    expect(cfg.skillsEnabled(me)).not.toContain(id);
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
