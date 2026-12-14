// 自動測試：設定檔（第 4 階段）
import fs from 'node:fs';
import path from 'node:path';
import { type Profile, type ProfileSummary, type ThreadSummary } from '@projecta/shared';
import { attachmentsDir } from '@projecta/shared/node';
import { type Ctx, wait, API, type Check, type Tools, fin } from './common.js';

/**
 * 第 4 階段：個人檔案（09 §8、10 §3、§5）。新增、切換、資料隔離（對話、記憶、模型）、
 * 刪除（停止回答、刪對話、清記憶、刪附件、切回剩下的）、外觀和步數上限
 */
export async function phaseProfiles(ctx: Ctx, t: Tools, check: Check) {
  const a = await t.call<Profile>('profiles.getCurrent()');
  const aThreads = await t.call<ThreadSummary[]>('threads.list()');
  await t.call(`memory.update(${JSON.stringify('- A 的記憶')})`);
  const dup = await t.callErr(`profiles.create(${JSON.stringify({ name: a.name, type: 'work', color: 'blue' })})`);
  const bid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '測試私人', type: 'personal', color: 'green' })})`,
  );
  const stillA = (await t.call<Profile>('profiles.getCurrent()')).id === a.id;
  await t.js(`window.__pc = 0; ${API}.app.onConfigChanged(() => window.__pc++); true`);
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  const b = await t.call<Profile>('profiles.getCurrent()');
  const bThreads0 = await t.call<ThreadSummary[]>('threads.list()');
  const bMem0 = await t.call<string>('memory.get()');
  const bCur = await t.call<string | null>('threads.getCurrent()');
  const notified = await t.js<number>('window.__pc');
  check(
    '4-1. 新增個人檔案：不會自動切換；同名擋下；切換後模型沿用、對話和記憶是空的；畫面收到通知',
    stillA &&
      /已經有/.test(dup) &&
      b.id === bid &&
      b.type === 'personal' &&
      b.color === 'green' &&
      b.model?.model === a.model?.model &&
      bThreads0.length === 0 &&
      bMem0 === '' &&
      bCur === null &&
      notified >= 1,
    { 同名: dup, B: { type: b.type, color: b.color, model: b.model?.model }, 對話: bThreads0.length, 記憶: bMem0 },
  );

  // B 的對話（附一個假附件資料夾）和記憶；回到 A 看不到
  const s1 = await t.send('B 的第一則');
  await t.untilFinish(s1.runId);
  await t.call(`memory.update(${JSON.stringify('- B 的記憶')})`);
  const att = attachmentsDir(ctx.userData, s1.threadId);
  fs.mkdirSync(att, { recursive: true });
  fs.writeFileSync(path.join(att, 'x.txt'), 'x');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  const aThreads1 = await t.call<ThreadSummary[]>('threads.list()');
  const aMem = await t.call<string>('memory.get()');
  const openB = await t.callErr(`threads.get(${JSON.stringify(s1.threadId)})`);
  check(
    '4-2. 資料隔離：A 看不到 B 的對話和記憶',
    aThreads1.length === aThreads.length && !aThreads1.some((x) => x.id === s1.threadId) && aMem === '- A 的記憶',
    { A對話: aThreads1.length, A記憶: aMem, 開B的對話: openB || '（沒有錯誤）' },
  );

  // 改名、顏色；只剩一個不能刪
  await t.call(`profiles.update(${JSON.stringify({ id: bid, name: '測試私人2', color: 'teal' })})`);
  const renamed = (await t.call<ProfileSummary[]>('profiles.list()')).find((p) => p.id === bid);
  check('4-3. 改名稱和強調色', renamed?.name === '測試私人2' && renamed.color === 'teal', renamed);

  // 刪除 B（B 正在回答）：停止回答、刪對話、清記憶、刪附件
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  const s2 = await t.send('慢慢回答，B 的第二則');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  await t.call(`profiles.delete(${JSON.stringify(bid)})`);
  const ev2 = await t.untilFinish(s2.runId, 10_000);
  const left = await t.call<ProfileSummary[]>('profiles.list()');
  const bThreadsGone = (await ctx.host.request('threads.list', { resourceId: bid })) as ThreadSummary[];
  const bMemGone = (await ctx.host.request('memory.get', { resourceId: bid })) as string;
  const only = await t.callErr(`profiles.delete(${JSON.stringify(a.id)})`);
  const aMemAfter = await t.call<string>('memory.get()');
  check(
    '4-4. 刪除個人檔案：回答停止；對話、記憶、附件都刪掉；A 不受影響；只剩一個時不能刪',
    left.length === 1 &&
      left[0]!.id === a.id &&
      ev2.some((e) => e.type === 'finish') &&
      bThreadsGone.length === 0 &&
      bMemGone === '' &&
      !fs.existsSync(att) &&
      aMemAfter === '- A 的記憶' &&
      /至少要保留/.test(only),
    {
      剩下: left.length,
      結束: fin(ev2),
      B對話: bThreadsGone.length,
      B記憶: bMemGone,
      附件還在: fs.existsSync(att),
      只剩一個: only,
    },
  );
  await t.call(`memory.update('')`);

  // 刪除目前的個人檔案：切到剩下的第一個
  const cid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '暫時', type: 'other', color: 'orange' })})`,
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(cid)})`);
  await t.call(`profiles.delete(${JSON.stringify(cid)})`);
  const back = await t.call<Profile>('profiles.getCurrent()');
  check('4-5. 刪除目前的個人檔案：切到剩下的第一個', back.id === a.id, { 目前: back.name });

  // 外觀、步數上限（重開後還在：phaseRestart 檢查）
  await t.js('window.__pc = 0; true');
  await t.call(`app.setAppearance('dark')`);
  await t.call('app.setMaxSteps(25)');
  await wait(200);
  // 設定存檔時 Main 自動通知畫面重讀（onConfigChanged），不靠按鈕自己重讀
  const lookNotified = await t.js<number>('window.__pc');
  const st = await t.call<{ appearance: string; maxSteps: number }>('app.getSettings()');
  const badLook = await t.callErr(`app.setAppearance('pink')`);
  const badSteps = await t.callErr('app.setMaxSteps(99)');
  check(
    '4-6. 外觀、步數上限：會存、畫面收到「設定改了」的通知；不正確的值擋下',
    st.appearance === 'dark' && st.maxSteps === 25 && lookNotified >= 1 && !!badLook && !!badSteps,
    { 外觀: st.appearance, 步數: st.maxSteps, 通知: lookNotified, 錯的外觀: badLook, 錯的步數: badSteps },
  );
}
