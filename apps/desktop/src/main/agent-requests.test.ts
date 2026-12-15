// Agent 要 Main 代做的事（03 §3.7）：一格對一個白名單功能、只動送出訊息那個個人檔案的、存了會通知畫面
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TO_MAIN_ALLOWED, type SkillDraft, type TaskDraft } from '@projecta/shared';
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
  const req = createAgentRequests({
    cfg,
    log,
    tasks,
    skills,
    mcp: { isOAuth: () => false } as unknown as McpStore,
    userData: dir,
    onTasksChanged,
    openLoginPage: async () => {},
    shrinkImage: () => null,
    trashItem: async () => {},
  });
  return { cfg, tasks, skills, me, other, onTasksChanged, req };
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

  it('刪除單次提醒是取消（跟設定頁一樣），任務是刪掉', async () => {
    const { tasks, me, req } = await setup();
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const r = req['tasks.create']({ resourceId: me, at, text: '開會' }) as { id: string };
    req['tasks.remove']({ resourceId: me, id: r.id });
    expect(tasks.get(r.id)?.status).toBe('cancelled');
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
