// 自動測試：對話（第 1 階段、§6 第 2a 階段）和第二次啟動的「重開後還在」
import fs from 'node:fs';
import path from 'node:path';
import {
  RENDERER_FUNCTIONS,
  type AgentStatus,
  type ChatEvent,
  type ChatSent,
  type ThreadSummary,
} from '@projecta/shared';
import {
  type Ctx,
  KEY,
  SECRET_TEXT,
  until,
  wait,
  API,
  type Check,
  BROKEN_CONFIG,
  type Tools,
  label,
  seqOk,
  fin,
  PENDING_FILE,
} from './common.js';
import { phase3a, phaseAttach, phaseMemory } from './files.js';
import { phaseMcp, phaseMcpOAuth, phaseMcpStepUp } from './mcp.js';
import { phaseCards } from './cards.js';
import { phaseSettings } from './settings.js';
import { openScreen } from './screen.js';
import { phaseProfiles } from './profiles.js';
import { phaseTasks } from './tasks.js';
import { phaseConfirm } from './confirm.js';
import { phaseBall } from './ball.js';
import { FAKE_REPLY, FAKE_TITLE, startFakeLlm } from '@projecta/shared/testing';

export async function phaseMain(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const { host, logsDir, debug } = ctx;

  // ── 第 1 階段：畫面隔離 ──
  const iso = await t.js<{ require: string; process: string; keys: string[] }>(
    `({ require: typeof require, process: typeof process, keys: Object.entries(${API}).flatMap(([g, o]) => Object.keys(o).map(k => g + '.' + k)).sort() })`,
  );
  const expectKeys = [
    ...RENDERER_FUNCTIONS,
    'chat.onEvent',
    'threads.onCurrentChanged',
    'app.onAgentStatus',
    'app.pathForFile',
    'mcp.onStatusChanged',
    'app.onConfigChanged',
    'app.onBallSkinsChanged',
    'tasks.onChanged',
    'skills.onChanged',
    'app.onNavigate',
    'ball.onView',
    'panel.onOpen',
    'panel.onFiles',
    'chat.onSent',
    'chat.onCardDraft',
  ].sort();
  check(
    '1-8. 畫面碰不到 Node 和 Electron；介面只有開放的功能',
    iso.require === 'undefined' &&
      iso.process === 'undefined' &&
      JSON.stringify(iso.keys) === JSON.stringify(expectKeys),
    { 多的: iso.keys.filter((k) => !expectKeys.includes(k)), 少的: expectKeys.filter((k) => !iso.keys.includes(k)) },
  );

  // ── 2b：第一次開 App 是設定精靈（10 §6.5） ──
  const wizard = await t.js<boolean>(
    `new Promise(r => { let n = 0; const f = () => document.querySelector('.ob.on h2') ? r(true) : ++n > 100 ? r(false) : setTimeout(f, 100); f(); })`,
  );
  check('2b. 第一次開 App 出現設定精靈', wizard);

  // ── 還沒設定 LLM：送不出去、不建立對話（10 §6.5） ──
  const noLlm = await t.callErr(`chat.send({ text: '你好' })`);
  const listEmpty = await t.call<ThreadSummary[]>('threads.list()');
  check('2a. 還沒設定 LLM：送出被擋下，沒有建立對話', /還沒設定 LLM/.test(noLlm) && listEmpty.length === 0, {
    訊息: noLlm,
  });

  // ── 設定 LLM（設定精靈和設定頁會用的同一組功能） ──
  const catalog = await t.call<{ id: string }[]>('providers.catalog()');
  // 設定頁和精靈的順序（UI-35）：先測試畫面上填的，再連同 Key 和查到的模型一次存好
  const draft = { kind: 'openai-compatible', url: llm.url, key: KEY };
  const test = await t.call<{ ok: boolean; models?: string[] }>(`providers.test(${JSON.stringify(draft)})`);
  const pid = await t.call<string>(
    `providers.save(${JSON.stringify({ ...draft, name: '假伺服器', models: test.models })})`,
  );
  const plist = await t.call<unknown[]>('providers.list()');
  await t.call(
    `providers.setModel(${JSON.stringify({ providerId: pid, model: 'fake-model', vision: false, reasoning: false })})`,
  );
  const prof = await t.call<{ id: string }>('profiles.getCurrent()');
  await t.call(`profiles.update(${JSON.stringify({ id: prof.id, nickname: '小明' })})`);
  check(
    '2a. 設定 LLM：清單、測試連線（列出伺服器上的模型）、選模型；畫面讀不回 Key',
    catalog[0]?.id === 'openai' &&
      test.ok &&
      JSON.stringify(test.models) === '["fake-model","other-model"]' &&
      !JSON.stringify(plist).includes(KEY) &&
      JSON.stringify(plist).includes('"hasKey":true'),
    { 測試連線: test, 提供者: plist },
  );
  const read = (f: string) =>
    fs.existsSync(path.join(ctx.userData, f)) ? fs.readFileSync(path.join(ctx.userData, f), 'utf8') : '';
  check(
    '2a-6. Key 加密存檔：secrets.bin 和設定檔裡都沒有明文',
    !read('secrets.bin').includes(KEY) &&
      !['providers.json', 'profiles.json', 'settings.json'].map(read).join('').includes(KEY),
  );

  // ── 送出訊息（新對話） ──
  const s1 = await t.send(SECRET_TEXT);
  const ev1 = await t.untilFinish(s1.runId);
  const l1 = ev1.map(label);
  const text1 = ev1.map((e) => (e.type === 'text' ? e.text : '')).join('');
  check(
    '2a-2. 送出訊息：事件依序、流水號連續、回答完整',
    seqOk(ev1) &&
      l1[0] === 'start' &&
      l1[1] === 'state:thinking' &&
      l1.at(-2) === 'state:done' &&
      fin(ev1) === 'complete' &&
      text1 === FAKE_REPLY,
    { 開頭: l1.slice(0, 2), 結尾: l1.slice(-2), 文字: text1 },
  );
  const cur = await t.call<string | null>('threads.getCurrent()');
  const curEvents = await t.js<(string | null)[]>('window.__cur');
  const list1 = await t.call<ThreadSummary[]>('threads.list()');
  const msgs1 = await t.call<{ role: string; text: string }[]>(`threads.get(${JSON.stringify(s1.threadId)})`);
  check(
    '2a-5. 新對話：成為目前的對話並通知畫面；結束時標題已產生；紀錄有提問和回答',
    cur === s1.threadId &&
      curEvents.includes(s1.threadId) &&
      list1[0]?.id === s1.threadId &&
      list1[0]?.title === FAKE_TITLE &&
      list1[0]?.preview === FAKE_REPLY &&
      msgs1.length === 2,
    { 清單: list1[0], 訊息數: msgs1.length },
  );
  const chatReq = llm.requests.filter((r) => r.body.stream).at(-1);
  const sys = JSON.stringify(((chatReq?.body.messages ?? []) as { role: string }[]).filter((m) => m.role === 'system'));
  // 現在時間不在最前面的指示裡，在這次提問前面另一則（伺服器的前綴快取，spikes/23）
  const ctxMsg = JSON.stringify(((chatReq?.body.messages ?? []) as { role: string }[]).at(-2));
  check(
    '2a. Main 附上 Key、稱呼給 LLM；現在時間在提問前面（不在最前面的指示裡）',
    chatReq?.auth === `Bearer ${KEY}` &&
      !sys.includes('現在時間：') &&
      ctxMsg.includes('現在時間：') &&
      sys.includes('小明'),
    // 「現在時間：…」那行；指示裡可以提到「現在時間」（長期記憶那句叫它不要記，技術驗證 99、100）
    {
      Key: chatReq?.auth === `Bearer ${KEY}`,
      指示裡有時間: sys.includes('現在時間：'),
      提問前有時間: ctxMsg.includes('現在時間：'),
      稱呼: sys.includes('小明'),
    },
  );

  // 2a-8. 助理的名字（UI-10，每個個人檔案一個）：設了就在指示裡說一句；稱呼寫清楚是使用者的（2026-12-02 gemma 拿使用者的稱呼叫自己）。
  // 在另一個對話測，測完刪掉、名字清回空白，不影響後面的檢查
  {
    const cur = await t.call<string | null>('threads.getCurrent()');
    // 助理的名字是每個個人檔案一個（UI-10，2026-12-03 從一般設定搬過來）
    const pid0 = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    await t.call(`profiles.update(${JSON.stringify({ id: pid0, assistantName: '小球' })})`);
    const r = await t.send('你叫什麼名字');
    await t.untilFinish(r.runId);
    const req = llm.requests.filter((x) => x.body.stream).at(-1);
    const sys6 = JSON.stringify(((req?.body.messages ?? []) as { role: string }[]).filter((m) => m.role === 'system'));
    const saved = (await t.call<{ assistantName?: string }>('profiles.getCurrent()')).assistantName;
    await t.call(`profiles.update(${JSON.stringify({ id: pid0, assistantName: '' })})`);
    await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(cur)})`);
    check(
      '2a-8. 助理的名字：設定會存；指示裡有「你的名字是…」，稱呼寫清楚是使用者的',
      saved === '小球' &&
        sys6.includes('你的名字是「小球」') &&
        sys6.includes('請稱呼使用者「小明」（這是使用者，不是你）'),
      { 存的: saved },
    );
  }

  // 2a-9. 角色設定（UI-10）：個人檔案改了，下一則的指示最前面就是改的那段（取代預設那句）；還原預設後換回來
  {
    const cur = await t.call<string | null>('threads.getCurrent()');
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const firstSys = () => {
      const req = llm.requests.filter((x) => x.body.stream).at(-1);
      const sys = ((req?.body.messages ?? []) as { role: string; content: unknown }[]).find((m) => m.role === 'system');
      return String(sys?.content ?? '');
    };
    await t.call(`profiles.update(${JSON.stringify({ id: pid, persona: '你是自動測試用的角色。' })})`);
    const saved = (await t.call<{ persona?: string }>('profiles.getCurrent()')).persona;
    const r = await t.send('你好');
    await t.untilFinish(r.runId);
    const withPersona = firstSys();
    await t.call(`profiles.update(${JSON.stringify({ id: pid, persona: '' })})`);
    const after = (await t.call<{ persona?: string }>('profiles.getCurrent()')).persona;
    const r2 = await t.send('你好', r.threadId);
    await t.untilFinish(r2.runId);
    const back = firstSys();
    await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(cur)})`);
    check(
      '2a-9. 角色設定：存起來、下一則的指示最前面是改的那段（沒有預設那句）；清空後還原預設',
      saved === '你是自動測試用的角色。' &&
        withPersona.startsWith('你是自動測試用的角色。') &&
        !withPersona.includes('你是使用者的個人助理') &&
        after === undefined &&
        back.startsWith('你是使用者的個人助理'),
      { 存的: saved, 指示開頭: withPersona.slice(0, 30), 還原後: after, 還原後的指示開頭: back.slice(0, 30) },
    );
  }

  // ── 排隊、取消排隊、停止（04 §8、05） ──
  const a = await t.send('請慢慢回答', s1.threadId);
  await wait(300);
  const b = await t.send('排隊的訊息', s1.threadId);
  const c = await t.send('也是排隊的訊息', s1.threadId);
  await wait(100);
  await t.call(`chat.stop(${JSON.stringify(c.runId)})`); // 取消排隊中的
  const evC = await t.untilFinish(c.runId);
  await t.call(`chat.stop(${JSON.stringify(a.runId)})`); // 停止回答中的
  const evA = await t.untilFinish(a.runId);
  const evB = await t.untilFinish(b.runId);
  check(
    '2a-3. 排隊：第二則先「排隊中」；取消排隊的那則；停止目前的後，下一則接著回答',
    evC.map(label).join() === 'start,state:queued,state:stopped,finish' &&
      fin(evA) === 'stopped' &&
      evB.map(label)[1] === 'state:queued' &&
      fin(evB) === 'complete',
    { 取消的: evC.map(label), 停止的結尾: evA.slice(-2).map(label), 排隊的: [evB.map(label)[1], fin(evB)] },
  );
  const msgs2 = await t.call<{ role: string; text: string; stopped?: boolean }[]>(
    `threads.get(${JSON.stringify(s1.threadId)})`,
  );
  const stoppedMsg = msgs2.find((m) => m.stopped);
  check('2a-2. 停止：部分回答保留並標記已停止', !!stoppedMsg && stoppedMsg.text.length > 0 && msgs2.length === 6, {
    訊息數: msgs2.length,
    停止的開頭: stoppedMsg?.text.slice(0, 12),
  });

  // ── 步數上限（05）：測試工具一直被呼叫，到上限停下 ──
  const s3 = await t.send('TOOLLOOP');
  const ev3 = await t.untilFinish(s3.runId, 30_000);
  check(
    '2a-4. 步數上限：結束原因「步數上限」，狀態完成',
    fin(ev3) === 'stepLimit' && label(ev3.at(-2)!) === 'state:done',
    {
      工具呼叫: ev3.filter((e) => e.type === 'toolCall').length,
      結尾: ev3.slice(-2).map(label),
    },
  );

  // ── 錯誤（04 §6）：Key 錯誤 → 分類、不能重試；事件裡沒有 Key ──
  const saveKey = (key: string) =>
    t.call(
      `providers.save(${JSON.stringify({ id: pid, kind: 'openai-compatible', name: '假伺服器', url: llm.url, key })})`,
    );
  await saveKey('wrong-key-XYZ');
  const s4 = await t.send('這則會出錯');
  const ev4 = await t.untilFinish(s4.runId);
  const err4 = ev4.find((e) => e.type === 'error');
  await saveKey(KEY);
  check(
    '2a-4. 錯誤：Key 錯誤 → 「API Key 無效」、不能重試；事件裡沒有 Key',
    err4?.type === 'error' &&
      err4.category === 'apiKey' &&
      !err4.retryable &&
      fin(ev4) === 'error' &&
      !JSON.stringify(ev4).includes('wrong-key-XYZ'),
    { 錯誤: err4 },
  );

  // 假伺服器的 401 會把收到的 Key 放進錯誤訊息（像真的提供者）：資料庫檔案（含 WAL）裡也不能有（03 §4）
  await wait(500);
  const dataDir = path.join(ctx.userData, 'data');
  const leaked = fs
    .readdirSync(dataDir)
    .filter((f) => fs.readFileSync(path.join(dataDir, f)).includes('wrong-key-XYZ'));
  check('2a-6. 提供者回應裡帶著 Key：資料庫檔案裡找不到 Key', leaked.length === 0, { 有Key的檔案: leaked });

  // ── 對話清單：重新命名、刪除；刪掉目前的對話 → 變成新對話（03 §7） ──
  await t.call(`threads.rename(${JSON.stringify(s4.threadId)}, '改過的名字')`);
  const renamed = (await t.call<ThreadSummary[]>('threads.list()')).find((x) => x.id === s4.threadId)?.title;
  const emptyName = await t.callErr(`threads.rename(${JSON.stringify(s4.threadId)}, '  ')`);
  await t.call(`threads.setCurrent(${JSON.stringify(s4.threadId)})`);
  await t.call(`threads.delete(${JSON.stringify(s4.threadId)})`);
  const curAfter = await t.call<string | null>('threads.getCurrent()');
  const ids = (await t.call<ThreadSummary[]>('threads.list()')).map((x) => x.id);
  await t.call(`threads.delete(${JSON.stringify(s3.threadId)})`);
  await t.call(`threads.setCurrent(${JSON.stringify(s1.threadId)})`);
  check(
    '2a-5. 重新命名、刪除；刪掉目前的對話後變成新對話',
    renamed === '改過的名字' && /空白/.test(emptyName) && curAfter === null && !ids.includes(s4.threadId),
    { 名字: renamed, 刪除後目前的對話: curAfter },
  );

  // ── 第 1 階段：Agent 當掉、卡住、沒回覆、當掉太多次 ──
  const statuses: AgentStatus[] = [];
  const onStatus = (s: AgentStatus) => statuses.push(s);
  host.on('status', onStatus);
  const s5 = await t.send('請慢慢回答，這則進行中 Agent 會當掉', s1.threadId);
  await wait(500);
  const pid0 = host.pid;
  const t5 = Date.now();
  debug('debug.crash').catch(() => {});
  await t.untilStatus('restarting', 3_000);
  const back = await t.untilStatus('running', 10_000);
  const ev5 = await t.untilFinish(s5.runId);
  host.off('status', onStatus);
  check(
    '2a-7. Agent 當掉：重新啟動中 → 運作中；進行中的回答收尾成「中途斷掉」（畫面寫「沒回答完 · 重試」，全面檢查第二組 6），沒有錯誤事件',
    statuses.includes('restarting') &&
      back !== null &&
      host.pid !== pid0 &&
      !ev5.some((e) => e.type === 'error') &&
      fin(ev5) === 'interrupted' &&
      seqOk(ev5),
    { 恢復毫秒: Date.now() - t5 },
  );
  const s6 = await t.send('當掉後再問一次', s1.threadId);
  check('2a-7. 恢復後可以繼續對話', fin(await t.untilFinish(s6.runId)) === 'complete');

  const t6 = Date.now();
  let msg6 = '';
  await debug('debug.ignore').catch((e: Error) => (msg6 = e.message));
  const ms6 = Date.now() - t6;
  check('1-6. Agent 沒回覆：約 10 秒後「助理沒有回應」', msg6 === '助理沒有回應' && ms6 >= 9_900 && ms6 < 11_500, {
    毫秒: ms6,
  });

  const pid4 = host.pid;
  const t4 = Date.now();
  debug('debug.hang').catch(() => {});
  let t4done: number | null = null;
  while (Date.now() - t4 < 60_000) {
    if (host.pid !== pid4 && host.status === 'running') {
      t4done = Date.now() - t4;
      break;
    }
    await wait(200);
  }
  check('1-4. Agent 卡住：30～40 秒內發現並重啟', t4done !== null && t4done <= 45_000, { 毫秒: t4done });

  host.restart();
  await t.untilStatus('running', 10_000);
  for (let i = 0; i < 3; i++) {
    const p = host.pid;
    debug('debug.crash').catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000 && (host.pid === p || (host.status !== 'running' && host.status !== 'failed')))
      await wait(50);
  }
  const failed = host.status === 'failed';
  const sendErr = await t.callErr(`chat.send({ text: 'x' })`);
  // 畫面（這時停在設定精靈）：共用的那一行（AgentDown，跟對話頁、設定頁同一個）
  await wait(300);
  const line = await t.js<string>(`document.querySelector('.agst.on')?.textContent ?? ''`);
  await t.call('app.restartAgent()');
  const rec = await t.untilStatus('running', 10_000);
  check(
    '1-5. 1 分鐘內當掉 3 次：無法啟動，畫面寫「助理無法啟動。· 重新啟動 · 打開日誌資料夾」；按重新啟動恢復',
    failed && rec !== null && /無法使用/.test(sendErr) && line === '助理無法啟動。·重新啟動·打開日誌資料夾',
    { 送出: sendErr, 畫面: line },
  );

  await phase3a(ctx, t, check);
  await phaseAttach(ctx, t, check, llm);
  await phaseMemory(ctx, t, check, llm);
  // 主視窗到這裡一直停在設定精靈（前面的檢查都不靠畫面）：結束精靈、重新載入，
  // 之後要看對話頁的檢查（3b-4 MCP 的圖片、5-x 建立任務的卡片）才畫得出回答和卡片
  // 設定精靈完成前沒有懸浮球和系統匣，按了「開始使用」才出現（UI-37 ⑨）
  const shell = () => ({ 球: (ctx.ball as unknown) != null, 系統匣: (ctx.tray as unknown) != null });
  const beforeOnboard = shell();
  await t.call(`profiles.update(${JSON.stringify({ id: prof.id, nickname: '改之前' })})`);
  const ob = await openScreen(t, ctx.win);
  // 第二頁選已經設定的提供者：不用再填 Key，測試成功才能下一步；再回第一頁
  await ob.fill(ob.el('.ob input'), '第一次填的');
  await ob.click(ob.el('.ob .obf .btn', '下一步'));
  await ob.focus(ob.el('.pvin'));
  await ob.type('假伺服器');
  await ob.key('Enter');
  const canNext = () => ob.read<boolean>(`!${ob.el('.ob .obf .btn', '下一步')}.disabled`);
  const picked = {
    Key: await ob.read<string>(`${ob.inRow('API Key', '.val')}?.textContent`),
    測試前: await canNext(),
    測試後: false as boolean | null,
  };
  await ob.click(ob.el('.ob .btn', '測試連線'));
  await until(async () => !!(picked.測試後 = await canNext()));
  await ob.click(ob.el('.ob .obf .btn', '上一步'));
  await ob.fill(ob.el('.ob input'), '小明');
  await ob.click(ob.el('.ob .obf .btn', '稍後再設定'));
  const t0o = Date.now();
  while (!shell().球 && Date.now() - t0o < 5_000) await wait(100);
  const afterOnboard = shell();
  check(
    '1-6. 設定精靈完成前沒有懸浮球和系統匣；完成後才出現',
    !beforeOnboard.球 && !beforeOnboard.系統匣 && afterOnboard.球 && afterOnboard.系統匣,
    { 完成前: beforeOnboard, 完成後: afterOnboard },
  );
  const nickname = (await t.call<{ nickname: string }>('profiles.getCurrent()')).nickname;
  check(
    '41-1. 設定精靈：選已經設定的提供者不用再填 Key、測試成功才能下一步；第一頁填了稱呼按「稍後再設定」會存、進到對話頁',
    picked.Key === '已設定' &&
      picked.測試前 === false &&
      picked.測試後 === true &&
      nickname === '小明' &&
      (await ob.waitFor(ob.el('.composer'))),
    { 提供者: picked, 稱呼: nickname },
  );
  await ob.close();
  ctx.win.webContents.reload();
  await t.ready();
  await phaseMcp(ctx, t, check, llm);
  await phaseMcpOAuth(ctx, t, check, llm);
  await phaseMcpStepUp(t, check);
  await phaseProfiles(ctx, t, check);
  await phaseSettings(ctx, t, check);
  await phaseCards(ctx, t, check);
  await phaseTasks(ctx, t, check);
  await phaseBall(ctx, t, check);
  await phaseConfirm(ctx, t, check);

  // ── 日誌：有寫；沒有 Key、沒有對話內容（08 §3） ──
  await wait(1_000);
  const all = ['main.log', 'agent.log'].map((f) => fs.readFileSync(path.join(logsDir, f), 'utf8')).join('');
  check(
    '2a-6. 日誌：沒有 Key、沒有對話內容、沒有回答內容',
    /Agent 啟動/.test(all) &&
      /判定卡住/.test(all) &&
      !all.includes(KEY) &&
      !all.includes('SELFTEST-對話內容') &&
      !all.includes(FAKE_REPLY) &&
      !all.includes('wrong-key-XYZ'),
  );
}

/** 第二次啟動：上一次的資料、Key、設定都還在，而且能繼續聊 */
export async function phaseRestart(ctx: Ctx, t: Tools, check: Check, newUrl: string) {
  const plist =
    await t.call<{ id: string; hasKey: boolean; keyNeedsReentry: boolean; kind: string; name: string }[]>(
      'providers.list()',
    );
  const p = plist[0];
  check('2a-6. 重開後 Key 解得開（safeStorage 暖機）', !!p && p.hasKey && !p.keyNeedsReentry, plist);
  // 重開前寫壞的 mcp.json：原檔改名留著、內容不變，跳一則通知（08 §2）
  const kept = fs.readdirSync(ctx.userData).filter((f) => /^mcp\.壞掉-\d{8}-\d{6}\.json$/.test(f));
  const brokenNote = ctx.notes.find((n) => n.title === '設定檔讀不出來');
  check(
    '2a-10. 設定檔讀不出來：原檔改名留著、內容不變，用預設值開啟，跳一則通知',
    kept.length === 1 &&
      fs.readFileSync(path.join(ctx.userData, kept[0]!), 'utf8') === BROKEN_CONFIG &&
      !fs.existsSync(path.join(ctx.userData, 'mcp.json')) &&
      (await t.call<unknown[]>('mcp.list()')).length === 0 &&
      !!brokenNote?.body.includes(kept[0]!),
    { 留著的: kept, 通知: brokenNote?.body },
  );
  // 第一次跑留下的、還在等確認的回答（21-3 檢查），對話清單的檢查不算它
  const pending = JSON.parse(fs.readFileSync(path.join(ctx.userData, PENDING_FILE), 'utf8')) as {
    threadId: string;
    runId: string;
    path: string;
    taskId: string;
  };
  const list = (await t.call<ThreadSummary[]>('threads.list()')).filter((x) => x.id !== pending.threadId);
  const cur = await t.call<string | null>('threads.getCurrent()');
  const prof = await t.call<{ nickname: string; model: unknown }>('profiles.getCurrent()');
  const settings = await t.call<{ onboarded: boolean; maxSteps: number; appearance: string }>('app.getSettings()');
  const profs = await t.call<unknown[]>('profiles.list()');
  check(
    '2a-5. 重開後對話、標題、目前的對話、稱呼、選的模型、外觀、步數上限都還在',
    list.length === 1 &&
      list[0]?.title === FAKE_TITLE &&
      cur === list[0]?.id &&
      prof.nickname === '小明' &&
      !!prof.model &&
      settings.maxSteps === 25 &&
      settings.appearance === 'dark' &&
      profs.length === 1,
    { 對話數: list.length, 標題: list[0]?.title, 目前: cur === list[0]?.id },
  );
  // 21-3. App 重開後：等確認的回答還在（Main 補上提問、任務卡、暫停前做完的步驟和確認卡），允許後接著完成（09 §21 決定 ④）。
  // 畫面上看得到暫停前做完的那一步（原本只補等確認的那一步，2026-12-15）
  {
    const t0 = Date.now();
    let ask: ChatEvent | undefined;
    let sent: ChatSent | undefined;
    while (Date.now() - t0 < 20_000 && !ask) {
      const live = await t.call<{ sent?: ChatSent; events: ChatEvent[] }[]>('chat.live()');
      const mine = live.find((r) => r.events.some((e) => e.runId === pending.runId));
      ask = mine?.events.filter((e) => e.type === 'approvalRequired').at(-1);
      sent = mine?.sent;
      if (!ask) await wait(200);
    }
    await t.call(`threads.setCurrent(${JSON.stringify(pending.threadId)})`);
    await wait(500);
    // 畫面上這個回答的步驟名稱（列出檔案、建立資料夾都在）、最上面「執行任務：名稱」
    const shown = await t.js<{ steps: number; task: string | null }>(
      `({ steps: document.querySelectorAll('.tsteps .st').length, task: [...document.querySelectorAll('.think .th0 span')].map((x) => x.textContent).find((x) => x.startsWith('執行任務：')) ?? null })`,
    );
    if (ask?.type === 'approvalRequired')
      await t.call(`chat.respondApproval(${JSON.stringify(ask.toolCallId)}, 'allow')`);
    let done = false;
    for (let i = 0; i < 200 && !done; i++) {
      await wait(100);
      done =
        fs.existsSync(pending.path) &&
        !(await t.call<{ events: ChatEvent[] }[]>('chat.live()')).some((r) =>
          r.events.some((e) => e.runId === pending.runId),
        );
    }
    const before = sent?.stored?.parts
      .filter((p) => p.type === 'tool')
      .map((p) => (p as { toolName: string }).toolName);
    check(
      '21-3. App 重開後：等確認的回答還在（提問、任務卡、暫停前做完的步驟、確認卡補上），允許後接著完成',
      ask?.type === 'approvalRequired' &&
        !!sent?.text?.includes('mastra_workspace_mkdir') &&
        sent?.taskCard?.name === '重開測試' &&
        JSON.stringify(before) === JSON.stringify(['mastra_workspace_list_files']) &&
        shown.steps === 2 &&
        shown.task === '執行任務：重開測試' &&
        done,
      {
        確認卡: ask?.type,
        提問: sent?.text?.slice(0, 20),
        任務卡: sent?.taskCard?.name,
        前面的步驟: before,
        畫面: shown,
        完成: done,
      },
    );
    await t.call(`threads.delete(${JSON.stringify(pending.threadId)})`).catch(() => {});
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    ctx.tasks.remove(pending.taskId, pid);
  }
  // 第 5 階段：上一次關掉時還沒到點的提醒 → 錯過（09 §9）
  const missedNote = ctx.notes.find((n) => n.title.startsWith('錯過的任務：'));
  type TaskRow = { task: { id: string; status: string }; threadTitle?: string | null };
  const ml = await t.call<TaskRow[]>('tasks.list()');
  const plist2 = await t.call<{ hasMissed?: boolean }[]>('profiles.list()');
  missedNote?.click();
  await wait(500);
  const nav = await t.js<unknown[]>('window.__nav');
  if (ml[0]) await t.call(`tasks.ack(${JSON.stringify(ml[0].task.id)})`);
  const ml2 = await t.call<TaskRow[]>('tasks.list()');
  const plist3 = await t.call<{ hasMissed?: boolean }[]>('profiles.list()');
  check(
    '5-7. 重開後：App 關著時到點的提醒是「錯過」；一則通知「錯過的任務：1 個」、點了打開任務頁；紅點；「知道了」後移到已結束、紅點消失；對話刪掉了顯示「來自已刪除的對話」',
    missedNote?.title === '錯過的任務：1 個' &&
      ml.length === 1 &&
      ml[0]?.task.status === 'missed' &&
      ml[0]?.threadTitle === null &&
      plist2.some((p) => p.hasMissed) &&
      JSON.stringify(nav).includes('"tasks"') &&
      ml2.length === 1 &&
      ml2[0]?.task.status === 'ended' &&
      !plist3.some((p) => p.hasMissed),
    { 通知: ctx.notes.map((n) => n.title), 清單: ml, 換頁: nav },
  );
  if (ml[0]) await t.call(`tasks.remove(${JSON.stringify(ml[0].task.id)})`);
  // 6a：系統匣隱藏懸浮球，重開後還是隱藏（09 §10 決定 ⑤）
  await wait(500);
  const ballHidden = ctx.ball.hidden && !ctx.ball.state().visible;
  ctx.ball.setHidden(false);
  await wait(500);
  check(
    '6a-6. 重開後：隱藏的懸浮球還是隱藏；從系統匣顯示會出現',
    ballHidden && ctx.ball.state().visible,
    ctx.ball.state(),
  );
  // 假伺服器每次的網址不同：更新網址（Key 不動）後接著聊
  if (p) await t.call(`providers.save(${JSON.stringify({ id: p.id, kind: p.kind, name: p.name, url: newUrl })})`);
  const s = await t.send('重開後繼續聊', cur ?? undefined);
  const ev = await t.untilFinish(s.runId);
  const msgs = await t.call<unknown[]>(`threads.get(${JSON.stringify(s.threadId)})`);
  check('2a-5. 重開後在同一個對話繼續聊', fin(ev) === 'complete' && s.threadId === cur && msgs.length >= 8, {
    訊息數: msgs.length,
  });
}
