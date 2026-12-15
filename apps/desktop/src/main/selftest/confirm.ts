// 自動測試：確認卡的暫停 / 接回（09 §21）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type ChatEvent } from '@projecta/shared';
import { type Ctx, KEY, wait, type Check, type Tools, PENDING_FILE } from './common.js';

/** 09 §21：確認改用 Mastra 原生的暫停 / 接回——Agent 重新啟動接得回來；暫停中資料庫沒有金鑰；留一個給 App 重開後接回 */
export async function phaseConfirm(ctx: Ctx, t: Tools, check: Check) {
  const prev = await t.call<string | null>('threads.getCurrent()');
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-confirm-')));
  await t.call(`folders.add(${JSON.stringify(ws)})`);
  // 建資料夾：Workspace 原生的 mkdir（09 §24），路徑是樹裡的（授權資料夾掛在 /資料夾名稱）
  const mkdir = (p: string) =>
    `TOOLCALLS ${JSON.stringify([{ name: 'mastra_workspace_mkdir', args: { path: `/${path.basename(ws)}/${path.basename(p)}` } }])}`;
  const until = async (ok: () => Promise<boolean>, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await ok()) return true;
      await wait(100);
    }
    return false;
  };
  const askOf = async (runId: string) => {
    const live = await t.call<{ events: ChatEvent[] }[]>('chat.live()');
    const ev = live.flatMap((r) => r.events).filter((e) => e.runId === runId);
    const last = ev.at(-1);
    return last?.type === 'approvalRequired' ? last : null;
  };

  // 21-1. 等確認時 Agent 重新啟動：回答沒有被收尾，確認卡還在；允許後接著完成
  await t.call('threads.setCurrent(null)');
  const a = path.join(ws, '重新啟動後');
  const r1 = await t.send(mkdir(a));
  const waited = await until(async () => !!(await askOf(r1.runId)));
  await t.call('app.restartAgent()');
  await t.untilStatus('running', 15_000);
  await wait(1_000);
  const still = await askOf(r1.runId);
  if (still) await t.call(`chat.respondApproval(${JSON.stringify(still.toolCallId)}, 'allow')`);
  const ev1 = await t.untilFinish(r1.runId, 30_000);
  check(
    '21-1. 等確認時 Agent 重新啟動：回答沒被收尾、確認卡還在；允許後接著完成（09 §21）',
    waited &&
      !!still &&
      ev1.at(-1)?.type === 'finish' &&
      (ev1.at(-1) as { reason?: string }).reason === 'complete' &&
      fs.existsSync(a),
    {
      等到確認: waited,
      重新啟動後還在: !!still,
      結束: (ev1.at(-1) as { reason?: string })?.reason,
      建好: fs.existsSync(a),
    },
  );
  await t.call(`threads.delete(${JSON.stringify(r1.threadId)})`).catch(() => {});

  // 21-2. 暫停中：資料庫和設定檔裡都找不到 Key（Mastra 暫停時會存 requestContext，技術驗證 21 第 3 段）；留給重開後接回。
  // 用任務卡、先做一步不用問的（列出檔案）再到要問的：重開後檢查前面的步驟、任務卡都補回畫面（2026-12-15）
  await t.call('threads.setCurrent(null)');
  const b = path.join(ws, '重開後');
  const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
  const card = ctx.tasks.save(pid, null, {
    name: '重開測試',
    trigger: { kind: 'manual' },
    action: { kind: 'run', prompt: '任務卡的指令' },
  });
  const steps = [
    { name: 'mastra_workspace_list_files', args: { path: `/${path.basename(ws)}` } },
    { name: 'mastra_workspace_mkdir', args: { path: `/${path.basename(ws)}/${path.basename(b)}` } },
  ];
  const r2 = await t.call<{ runId: string; threadId: string }>(
    `chat.send(${JSON.stringify({ text: `TOOLCALLS ${JSON.stringify(steps)}`, task: card.id })})`,
  );
  const parked = await until(async () => !!(await askOf(r2.runId)));
  await wait(500);
  const hits: string[] = [];
  const unreadable: string[] = [];
  const read = (p: string) => {
    try {
      if (fs.readFileSync(p).includes(Buffer.from(KEY))) hits.push(path.relative(ctx.userData, p));
    } catch {
      unreadable.push(path.relative(ctx.userData, p));
    }
  };
  const scan = (dir: string) => {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      if (fs.statSync(p).isDirectory()) scan(p);
      else read(p);
    }
  };
  // App 自己的資料：Agent 的資料庫（data）和最上層的設定檔（Chromium 自己的快取、Local Storage 正被鎖著，也不會有 Key）
  scan(path.join(ctx.userData, 'data'));
  for (const n of fs.readdirSync(ctx.userData))
    if (fs.statSync(path.join(ctx.userData, n)).isFile()) read(path.join(ctx.userData, n));
  const dbRead = !unreadable.some((x) => x.includes('assistant.db'));
  check(
    '21-2. 暫停等確認中：資料庫和設定檔裡都找不到 Key（09 §21）',
    parked && hits.length === 0 && dbRead && unreadable.length === 0,
    {
      暫停: parked,
      找到: hits,
      讀不到: unreadable,
    },
  );
  fs.writeFileSync(
    path.join(ctx.userData, PENDING_FILE),
    JSON.stringify({ threadId: r2.threadId, runId: r2.runId, path: b, taskId: card.id }),
  );
  await t.call(`threads.setCurrent(${JSON.stringify(prev)})`);
}
