// 執行任務送給 Agent 的內容（07 §5.9 ④，2026-12-17）：時間到 / 馬上執行一次、打 / 選的是同一份，執行紀錄同一套
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MCP_LOGGING_IN,
  UserError,
  type AgentChatSendArgs,
  type ChatSent,
  type SkillDraft,
  type TaskDraft,
} from '@projecta/shared';
import { attachmentsDir } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';
import { QueuedCopies } from './attachments.js';
import { createHandlers, type HandlerDeps, type StartTaskRun } from './handlers.js';
import { ConfigStore } from './store/config.js';
import type { McpStore } from './store/mcp.js';
import { SecretStore, type Crypto } from './store/secrets.js';
import { SkillStore } from './store/skills.js';
import { TaskStore } from './store/tasks.js';
import { TaskRunner } from './task-runner.js';

const crypto: Crypto = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s),
  decryptStringAsync: async (b) => ({ result: b.toString(), shouldReEncrypt: false }),
};
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;
const skill: SkillDraft = { name: '三點摘要', description: '整理成三點', instructions: '列三點', references: [] };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handlers-'));
});

const setup = async (over: Partial<HandlerDeps> = {}) => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), crypto);
  await secrets.load();
  const cfg = new ConfigStore(dir, secrets);
  const provider = await cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' });
  cfg.setModel({ providerId: provider, model: 'claude-x', vision: true, reasoning: false });
  const tasks = new TaskStore(dir, () => false);
  const skills = new SkillStore(path.join(dir, 'skills'));
  const skillId = skills.save(skill);
  cfg.setSkillEnabled(skillId, true);
  const me = cfg.currentProfile().id;
  /** 送給 Agent 的 chat.send */
  const sent: AgentChatSendArgs[] = [];
  const shown: ChatSent[] = [];
  let fail = '';
  const host = {
    status: 'running',
    request: vi.fn(async (name: string, args: AgentChatSendArgs) => {
      // 停止：測試裡都當成排隊中就取消
      if (name === 'chat.stop') return { dropped: true };
      if (name !== 'chat.send') return [];
      if (fail) throw new Error(fail);
      sent.push(args);
      return { runId: `run-${sent.length}`, threadId: args.threadId };
    }),
  } as unknown as AgentHost;
  const notes: string[] = [];
  // handlers 和 runner 互相需要對方（跟 index.ts 一樣）
  const box: { created?: ReturnType<typeof createHandlers> } = {};
  const runner = new TaskRunner({
    store: tasks,
    start: (task, thread) => box.created!.startTaskRun({ task, thread } satisfies StartTaskRun),
    stop: async () => {},
    notify: (t, b) => notes.push(`${t}｜${b}`),
    onChanged: () => {},
    suspended: async () => [],
    log,
    ready: () => true,
  });
  await runner.agentUp();
  const deps: Pick<
    HandlerDeps,
    | 'host'
    | 'cfg'
    | 'log'
    | 'tasks'
    | 'skills'
    | 'mcp'
    | 'userData'
    | 'queuedCopies'
    | 'runTask'
    | 'runTaskHere'
    | 'onChatSent'
    | 'onCurrentThreadChanged'
    | 'onTasksChanged'
    | 'onSkillsChanged'
  > = {
    host,
    cfg,
    log,
    tasks,
    skills,
    mcp: { has: () => true, list: () => [] } as unknown as McpStore,
    userData: dir,
    queuedCopies: new QueuedCopies(dir),
    runTask: (t) => runner.enqueue(t),
    runTaskHere: (t, send) => runner.runHere(t, send),
    onChatSent: (s) => shown.push(s),
    onCurrentThreadChanged: () => {},
    onTasksChanged: () => {},
    onSkillsChanged: () => {},
  };
  box.created = createHandlers({ ...deps, ...over } as HandlerDeps);
  const call = async (name: string, args?: unknown) => box.created!.handlers[name]!(args);
  const save = (over: Partial<TaskDraft> = {}) =>
    tasks.save(me, null, {
      name: '週報',
      trigger: { kind: 'manual' },
      action: { kind: 'run', prompt: '整理這週的週報', skill: { id: skillId } },
      allow: ['mastra_workspace_write_file'],
      ...over,
    });
  return { cfg, tasks, runner, me, skillId, sent, shown, notes, call, save, setFail: (m: string) => (fail = m) };
};

describe('執行任務送給 Agent 的內容', () => {
  it('打 / 選：提問是任務的指令、補充的話接在後面；任務的 Skill、預先允許；記著任務卡和補充的話；記一筆執行、佔一個位置', async () => {
    const { tasks, sent, shown, call, save, skillId } = await setup();
    const t = save();
    const r = (await call('chat.send', { text: ' 用英文寫 ', task: t.id })) as { runId: string; threadId: string };
    expect(sent[0]).toMatchObject({
      text: '整理這週的週報\n用英文寫',
      skill: { id: skillId, name: '三點摘要' },
      allow: ['mastra_workspace_write_file'],
      taskCard: { id: t.id, name: '週報', prompt: '整理這週的週報', extra: '用英文寫' },
    });
    expect(sent[0]?.task).toBeUndefined();
    expect(shown[0]).toMatchObject({ runId: r.runId, text: '整理這週的週報\n用英文寫', taskCard: { id: t.id } });
    expect(tasks.get(t.id)?.runs?.[0]).toMatchObject({ status: 'running', threadId: r.threadId });

    // 它還在跑：另一個任務「馬上執行一次」排在後面
    const u = save({ name: '月報', action: { kind: 'run', prompt: '整理這個月的月報', skill: { id: skillId } } });
    expect(await call('tasks.runNow', u.id)).toBe('queued');
    expect(sent).toHaveLength(1);
    // 沒寫補充：提問就是指令
    const v = save({ name: '日報', action: { kind: 'run', prompt: '整理今天的日報' }, allow: [] });
    await call('chat.send', { text: '', task: v.id });
    expect(sent[1]).toMatchObject({ text: '整理今天的日報', taskCard: { id: v.id, prompt: '整理今天的日報' } });
    expect(sent[1]?.taskCard?.extra).toBeUndefined();
    expect(sent[1]?.skill).toBeUndefined();
    expect(sent[1]?.allow).toBeUndefined();
  });

  it('馬上執行一次：提問是任務的指令、任務的 Skill、預先允許；新對話記著任務，提問記著任務卡（重試、繼續照它走）', async () => {
    const { sent, shown, call, save, skillId } = await setup();
    const t = save({ trigger: { kind: 'weekly', time: '16:00', days: [5] } });
    expect(await call('tasks.runNow', t.id)).toBe('started');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      text: '整理這週的週報',
      skill: { id: skillId },
      allow: ['mastra_workspace_write_file'],
      task: { id: t.id, name: '週報' },
    });
    expect(sent[0]?.taskCard).toEqual({ id: t.id, name: '週報', prompt: '整理這週的週報' });
    expect(shown[0]).toMatchObject({ text: '整理這週的週報', taskCard: { id: t.id } });
  });

  it('任務的回答按「繼續」：提問只有「繼續」、帶預先允許、記一筆執行；已結束的任務也可以', async () => {
    const { tasks, sent, shown, call, save } = await setup();
    const t = save();
    tasks.setStatus([t.id], 'ended');
    const r = (await call('chat.send', { text: '繼續', task: t.id, continued: true })) as { threadId: string };
    expect(sent[0]).toMatchObject({
      text: '繼續',
      allow: ['mastra_workspace_write_file'],
      taskCard: { id: t.id, name: '週報', prompt: '整理這週的週報', extra: '繼續', continued: true },
    });
    expect(shown[0]?.text).toBe('繼續');
    expect(tasks.get(t.id)).toMatchObject({ status: 'ended', runs: [{ status: 'running', threadId: r.threadId }] });
  });

  it('同一個任務上一次還沒結束：打 / 再選、馬上執行一次都不送，附件也不複製', async () => {
    const { sent, call, save } = await setup();
    const t = save();
    await call('chat.send', { text: '', task: t.id });
    const file = path.join(dir, '會議紀錄.txt');
    fs.writeFileSync(file, 'x');
    const threadId = `thread-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`;
    await expect(
      call('chat.send', { text: '', task: t.id, threadId, attachments: [{ path: file, name: '會議紀錄.txt' }] }),
    ).rejects.toThrow('這個任務正在執行或排隊中');
    await expect(call('tasks.runNow', t.id)).rejects.toThrow('這個任務正在執行或排隊中');
    expect(sent).toHaveLength(1);
    expect(fs.existsSync(attachmentsDir(dir, threadId))).toBe(false);
  });

  it('打 / 選的任務送不出去：複製好的附件刪掉（資料夾空了也刪）、不記執行，之後可以再選', async () => {
    const { tasks, sent, call, save, setFail } = await setup();
    const t = save();
    const file = path.join(dir, '會議紀錄.txt');
    fs.writeFileSync(file, 'x');
    const threadId = `thread-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`;
    setFail('助理沒有回應');
    await expect(
      call('chat.send', { text: '', task: t.id, threadId, attachments: [{ path: file, name: '會議紀錄.txt' }] }),
    ).rejects.toThrow('助理沒有回應');
    expect(fs.existsSync(attachmentsDir(dir, threadId))).toBe(false);
    expect(tasks.get(t.id)?.runs ?? []).toEqual([]);
    setFail('');
    await call('chat.send', { text: '', task: t.id, threadId, attachments: [{ path: file, name: '會議紀錄.txt' }] });
    expect(sent[0]?.attachments).toHaveLength(1);
  });

  it('排隊中就取消：這次複製的附件刪掉（全面檢查 08E-29）', async () => {
    const { call } = await setup();
    const file = path.join(dir, '會議紀錄.txt');
    fs.writeFileSync(file, 'x');
    const threadId = `thread-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`;
    const send = () =>
      call('chat.send', { text: '整理', threadId, attachments: [{ path: file, name: '會議紀錄.txt' }] }) as Promise<{
        runId: string;
      }>;
    const first = await send();
    await call('chat.stop', { runId: first.runId });
    expect(fs.existsSync(attachmentsDir(dir, threadId))).toBe(false);
  });
});

describe('確認卡改到一半的內容（主視窗和小面板同一份）', () => {
  it('還在等的確認：記下每一欄、通知所有視窗；確認結束了就不記、讀到空的', async () => {
    const waiting = new Set(['tc-1']);
    const told: unknown[] = [];
    const { call } = await setup({
      parkedRun: (id) => (waiting.has(id) ? { runId: 'r', threadId: 't', profileId: 'p', seq: 1 } : null),
      onCardDraft: (c) => told.push(c),
    });
    await call('chat.setCardDraft', { toolCallId: 'tc-1', field: 'name', value: '週報', from: 'w1' });
    await call('chat.setCardDraft', { toolCallId: 'tc-1', field: 'days', value: [1, 5], from: 'w2' });
    expect(await call('chat.cardDraft', 'tc-1')).toEqual({ name: '週報', days: [1, 5] });
    expect(told).toEqual([
      { toolCallId: 'tc-1', field: 'name', value: '週報', from: 'w1' },
      { toolCallId: 'tc-1', field: 'days', value: [1, 5], from: 'w2' },
    ]);
    // 回覆了、停掉了：不再等這個確認
    waiting.delete('tc-1');
    await call('chat.setCardDraft', { toolCallId: 'tc-1', field: 'name', value: '月報', from: 'w1' });
    expect(told).toHaveLength(2);
    expect(await call('chat.cardDraft', 'tc-1')).toEqual({});
  });
});

describe('刪對話（UI-43）', () => {
  it('任務「最近執行」用那段對話的標成對話已刪除、通知任務改了；threadId 留著；沒用到的不動', async () => {
    const onTasksChanged = vi.fn();
    const { tasks, call, save } = await setup({ onTasksChanged });
    const t = save();
    tasks.addRun(t.id, { at: 'A', threadId: 'th-a', status: 'done' });
    tasks.addRun(t.id, { at: 'B', threadId: 'th-b', status: 'failed' });
    await call('threads.delete', 'th-a');
    expect(tasks.get(t.id)?.runs).toEqual([
      { at: 'B', threadId: 'th-b', status: 'failed' },
      { at: 'A', threadId: 'th-a', status: 'done', threadGone: true },
    ]);
    expect(onTasksChanged).toHaveBeenCalledTimes(1);
    // 跟任務無關的對話：不通知
    await call('threads.delete', 'th-x');
    expect(onTasksChanged).toHaveBeenCalledTimes(1);
  });
});

describe('設成目前的對話（全面檢查 12）', () => {
  it('先請 Agent 查是不是這個個人檔案的：不是就不換、丟原因；是就換', async () => {
    const mine = 'thread-00000000-0000-0000-0000-000000000001';
    const other = 'thread-00000000-0000-0000-0000-000000000002';
    const checked: unknown[] = [];
    const host = {
      status: 'running',
      request: vi.fn(async (name: string, args: { threadId?: string }) => {
        if (name !== 'threads.check') return [];
        checked.push(args);
        if (args.threadId === other) throw new UserError('找不到這個對話');
      }),
    } as unknown as AgentHost;
    const { cfg, me, call } = await setup({ host });
    await expect(call('threads.setCurrent', other)).rejects.toThrow('找不到這個對話');
    expect(cfg.currentThread).toBeNull();
    await call('threads.setCurrent', mine);
    expect(cfg.currentThread).toBe(mine);
    expect(checked).toEqual([
      { resourceId: me, threadId: other },
      { resourceId: me, threadId: mine },
    ]);
  });
});

describe('移除授權資料夾（全面檢查 13）', () => {
  it('告訴 Agent 這個個人檔案現在的授權資料夾（進行中的回答不能再讀寫移除的）', async () => {
    const got: [string, unknown][] = [];
    const host = {
      status: 'running',
      request: vi.fn(async (name: string, args: unknown) => void got.push([name, args])),
    } as unknown as AgentHost;
    const { cfg, me, call } = await setup({ host });
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
    cfg.addFolder(a);
    cfg.addFolder(b);
    await call('folders.remove', a);
    expect(got).toEqual([['folders.changed', { resourceId: me, folders: [b] }]]);
  });

  it('清單標出找不到的資料夾（改名、刪掉、隨身碟拔掉）：設定頁寫找不到，打招呼不算它', async () => {
    const { cfg, call } = await setup();
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
    cfg.addFolder(a);
    cfg.addFolder(b);
    fs.rmSync(b, { recursive: true });
    expect(await call('folders.list')).toEqual([{ path: a }, { path: b, missing: true }]);
  });
});

describe('「需要登入」的卡（chat.verifyLogin）', () => {
  const parked = { runId: 'r1', threadId: 't1', profileId: 'p1', seq: 1, login: { serverId: 'hr', server: 'HR' } };

  it('已經登入好了：等接回那一步的結果，接不回時把原因丟給卡片', async () => {
    const asked: string[] = [];
    let fail = '';
    let profileId = '';
    const { call, cfg, me } = await setup({
      mcp: { has: () => true, list: () => [], isOAuth: () => true } as unknown as McpStore,
      parkedRun: (id) => (id === 'c1' ? { ...parked, profileId } : null),
      mcpStatus: () => ({ serverId: 'hr', profileId, state: 'connected' }),
      resumeLogin: async (id) => {
        asked.push(id);
        if (fail) throw new Error(fail);
      },
    });
    profileId = me;
    // 這個個人檔案沒有啟用：跟設定頁的登入同一個檢查（全面檢查 14）
    await expect(call('chat.verifyLogin', { toolCallId: 'c1' })).rejects.toThrow('這個個人檔案沒有啟用這個伺服器');
    cfg.setMcpEnabled('hr', true);
    await call('chat.verifyLogin', { toolCallId: 'c1' });
    expect(asked).toEqual(['c1']);
    fail = '助理目前無法使用';
    await expect(call('chat.verifyLogin', { toolCallId: 'c1' })).rejects.toThrow('助理目前無法使用');
  });

  it('那一步已經不在等了：說這個確認已經結束了', async () => {
    const { call } = await setup({ parkedRun: () => null });
    await expect(call('chat.verifyLogin', { toolCallId: 'c1' })).rejects.toThrow('這個確認已經結束了');
  });
});

describe('存 MCP 伺服器（全面檢查 08D-4）', () => {
  it('有個人檔案在等瀏覽器登入時不存（改名會重建連線，登入接不上）；登入完就能存', async () => {
    const saved: unknown[] = [];
    let loggingIn = true;
    const { call, cfg } = await setup({
      mcp: {
        has: () => true,
        list: () => [],
        save: async (a: unknown) => (saved.push(a), 'hr'),
      } as unknown as McpStore,
      mcpStatus: (serverId, profileId) => ({ serverId, profileId, state: 'needsLogin', loggingIn }),
      configureMcp: async () => {},
    });
    cfg.setMcpEnabled('hr', true);
    await expect(call('mcp.save', { id: 'hr', name: 'HR2', type: 'url', url: 'https://x' })).rejects.toThrow(
      MCP_LOGGING_IN,
    );
    expect(saved).toEqual([]);
    loggingIn = false;
    await call('mcp.save', { id: 'hr', name: 'HR2', type: 'url', url: 'https://x' });
    expect(saved).toHaveLength(1);
  });
});

describe('存任務：指定的 Skill 需要的 MCP 伺服器（全面檢查 08A-13）', () => {
  it('這個個人檔案沒開啟就不存（到點才失敗）；開了就存；需要登入是一時的，照樣存', async () => {
    const { cfg, call, tasks, me } = await setup({
      mcp: { has: () => true, list: () => [{ id: 'hr', name: 'HR' }] } as unknown as McpStore,
      mcpStatus: (serverId, profileId) => ({ serverId, profileId, state: 'needsLogin' }),
    });
    const skills = (await call('skills.list')) as { id: string }[];
    const sid = skills[0]!.id;
    await call('skills.save', { draft: { ...skill, mcp: [{ id: 'hr', name: 'HR' }] }, id: sid });
    const draft = {
      name: '查人事',
      trigger: { kind: 'manual' },
      action: { kind: 'run', prompt: '查', skill: { id: sid } },
    };
    await expect(call('tasks.save', { draft })).rejects.toThrow('HR（這個個人檔案沒開啟）');
    expect(tasks.listFor(me)).toHaveLength(0);
    cfg.setMcpEnabled('hr', true);
    await call('tasks.save', { draft });
    expect(tasks.listFor(me)).toHaveLength(1);
  });
});

describe('回答裡的樹裡路徑連結（全面檢查）', () => {
  it('請 Agent 用目前對話的掛載樹換成電腦上的位置再開；沒有對話、對不到寫找不到', async () => {
    const file = path.join(dir, '下載', '報價單.pdf');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    const asked: { path?: string }[] = [];
    const shownIn: string[] = [];
    const host = {
      status: 'running',
      request: vi.fn(async (name: string, a: { path?: string }) => {
        if (name !== 'files.resolve') return [];
        asked.push(a);
        return a.path === '/下載/報價單.pdf' ? file : null;
      }),
    } as unknown as AgentHost;
    const { cfg, call } = await setup({ host, showInFolder: (p) => void shownIn.push(p) });
    await expect(call('app.openLocalLink', { href: '/下載/報價單.pdf' })).rejects.toThrow('找不到這個檔案');
    expect(asked).toEqual([]);
    const threadId = `thread-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`;
    cfg.setCurrentThread(threadId);
    const href = '/%E4%B8%8B%E8%BC%89/%E5%A0%B1%E5%83%B9%E5%96%AE.pdf';
    expect(await call('app.openLocalLink', { href, reveal: true })).toEqual({ action: 'shown' });
    expect(shownIn).toEqual([path.resolve(file)]);
    expect(asked[0]).toMatchObject({
      resourceId: cfg.currentProfile().id,
      threadId,
      path: '/下載/報價單.pdf',
      ownFolder: cfg.ownFolder(),
    });
    await expect(call('app.openLocalLink', { href: '/沒有/a.txt' })).rejects.toThrow('找不到這個檔案');
  });
});

describe('助理的資料夾（UI-34）', () => {
  it('送出時帶這個個人檔案的助理的資料夾；設定頁拿得到路徑；打開時沒有就先建', async () => {
    const opened: string[] = [];
    const { cfg, sent, call } = await setup({
      openPath: async (p) => {
        opened.push(p);
        return '';
      },
    });
    await call('chat.send', { text: '你好' });
    expect(sent[0]!.ownFolder).toBe(cfg.ownFolder());
    expect(await call('folders.own')).toBe(cfg.ownFolder());
    expect(fs.existsSync(cfg.ownFolder())).toBe(false);
    await call('folders.openOwn');
    expect(opened).toEqual([cfg.ownFolder()]);
    expect(fs.statSync(cfg.ownFolder()).isDirectory()).toBe(true);
  });

  it('刪除個人檔案：它的助理的資料夾移到資源回收筒；別的個人檔案的不動', async () => {
    const trashed: string[] = [];
    const { cfg, me, call } = await setup({
      trashItem: async (p) => {
        trashed.push(p);
      },
      mcp: { has: () => true, list: () => [], deleteAuthForProfile: () => {} } as unknown as McpStore,
      configureMcp: async () => {},
    });
    const work = cfg.createProfile({ name: '工作', type: 'work', color: 'blue' });
    for (const id of [me, work]) fs.mkdirSync(cfg.ownFolder(id), { recursive: true });
    const gone = cfg.ownFolder(work);
    await call('profiles.delete', work);
    expect(trashed).toEqual([gone]);
    expect(cfg.listProfiles().map((p) => p.id)).toEqual([me]);
  });
});
