// 自動測試（--selftest）：跑一遍完成條件（docs/09 §5 第 1 階段、§6 第 2a 階段），開發模式和打包後都要通過
// 從畫面這端透過 window.<介面名稱> 操作，驗證「畫面 → preload → Main → Agent → Mastra → LLM → 事件回到畫面」整條路
// LLM 用本機的假伺服器（不連外部）。分兩次啟動：第一次（--selftest）清空測試資料夾後跑全部；
// 最後自己再開一次 App（--selftest-restart），檢查重開後對話、Key、設定都還在
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { PRODUCT, RENDERER_FUNCTIONS, type AgentStatus, type ChatEvent, type ThreadSummary } from '@projecta/shared';
import { FAKE_REPLY, FAKE_TITLE, startFakeLlm } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';

interface Ctx {
  host: AgentHost;
  win: BrowserWindow;
  logsDir: string;
  userData: string;
  debug: (fn: string) => Promise<unknown>;
}
interface Result {
  name: string;
  ok: boolean;
  detail?: unknown;
}

/** 測試用的 Key：故意不像 sk- 開頭，確認是「依值」遮掉 */
const KEY = 'corp-SELFTEST-KEY-77';
const SECRET_TEXT = 'SELFTEST-對話內容-不應該出現在日誌';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = `window[${JSON.stringify(PRODUCT.apiName)}]`;

export async function runSelftest(ctx: Ctx): Promise<boolean> {
  const restart = process.argv.includes('--selftest-restart');
  const R: Result[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => {
    R.push({ name, ok, detail });
    console.log(ok ? '✔' : '✘', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
  };
  const llm = await startFakeLlm({ key: KEY, models: ['fake-model', 'other-model'] });
  try {
    const t = tools(ctx);
    await t.ready();
    if (restart) await phaseRestart(t, check, llm.url);
    else await phaseMain(ctx, t, check, llm);
  } catch (err) {
    check('測試中斷', false, String((err as Error)?.stack ?? err));
  } finally {
    await llm.close();
  }

  const file = path.join(ctx.userData, restart ? 'selftest-restart.json' : 'selftest.json');
  fs.writeFileSync(
    file,
    JSON.stringify(
      { when: new Date().toISOString(), packaged: app.isPackaged, electron: process.versions.electron, results: R },
      null,
      2,
    ),
  );
  console.log('結果寫到', file);
  let ok = R.every((r) => r.ok);

  // 第一次跑完：停掉 Agent（關掉資料庫）後，自己再開一次 App 檢查「重開後還在」
  if (!restart) {
    ctx.host.stop();
    await wait(1_000);
    const args = [...process.argv.slice(1).filter((a) => a !== '--selftest'), '--selftest-restart'];
    console.log('── 重新開啟 App，檢查重開後還在 ──');
    const code = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, args, { stdio: 'inherit' });
      child.on('exit', (c) => resolve(c ?? 1));
    });
    ok = ok && code === 0;
  }
  return ok;
}

type Check = (name: string, ok: boolean, detail?: unknown) => void;

function tools({ host, win }: Ctx) {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const call = <T>(expr: string) => js<T>(`${API}.${expr}`);
  /** 呼叫失敗時回傳錯誤訊息；成功回傳空字串 */
  const callErr = (expr: string) =>
    call(expr).then(
      () => '',
      (e: Error) => e.message,
    );
  const untilStatus = async (s: AgentStatus, ms: number) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (host.status === s) return Date.now() - t0;
      await wait(50);
    }
    return null;
  };
  const eventsOf = (runId: string) => js<ChatEvent[]>(`window.__ev.filter(e => e.runId === ${JSON.stringify(runId)})`);
  const untilFinish = async (runId: string, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const ev = await eventsOf(runId);
      if (ev.some((e) => e.type === 'finish')) return ev;
      await wait(50);
    }
    return eventsOf(runId);
  };
  const send = (text: string, threadId?: string) =>
    call<{ runId: string; threadId: string }>(
      `chat.send(${JSON.stringify({ text, ...(threadId ? { threadId } : {}) })})`,
    );
  const ready = async () => {
    await new Promise<void>((r) =>
      win.webContents.isLoading() ? win.webContents.once('did-finish-load', () => r()) : r(),
    );
    await untilStatus('running', 20_000);
    await js(
      `window.__ev = []; window.__cur = []; ${API}.chat.onEvent(e => window.__ev.push(e)); ${API}.threads.onCurrentChanged(id => window.__cur.push(id)); true`,
    );
  };
  return { js, call, callErr, untilStatus, eventsOf, untilFinish, send, ready };
}
type Tools = ReturnType<typeof tools>;

const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);
const seqOk = (ev: ChatEvent[]) => ev.every((e, i) => e.seq === i + 1);
const fin = (ev: ChatEvent[]) => {
  const f = ev.at(-1);
  return f?.type === 'finish' ? f.reason : null;
};

async function phaseMain(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const { host, logsDir, debug } = ctx;

  // ── 第 1 階段：畫面隔離 ──
  const iso = await t.js<{ require: string; process: string; keys: string[] }>(
    `({ require: typeof require, process: typeof process, keys: Object.entries(${API}).flatMap(([g, o]) => Object.keys(o).map(k => g + '.' + k)).sort() })`,
  );
  const expectKeys = [...RENDERER_FUNCTIONS, 'chat.onEvent', 'threads.onCurrentChanged', 'app.onAgentStatus'].sort();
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
  const pid = await t.call<string>(
    `providers.save(${JSON.stringify({ kind: 'openai-compatible', name: '假伺服器', url: llm.url })})`,
  );
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, ${JSON.stringify(KEY)})`);
  const plist = await t.call<unknown[]>('providers.list()');
  const test = await t.call<{ ok: boolean; models?: string[] }>(`providers.test(${JSON.stringify(pid)})`);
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
  check(
    '2a. Main 附上 Key、現在時間、稱呼給 LLM',
    chatReq?.auth === `Bearer ${KEY}` && sys.includes('現在時間') && sys.includes('小明'),
  );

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
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, 'wrong-key-XYZ')`);
  const s4 = await t.send('這則會出錯');
  const ev4 = await t.untilFinish(s4.runId);
  const err4 = ev4.find((e) => e.type === 'error');
  await t.call(`providers.setApiKey(${JSON.stringify(pid)}, ${JSON.stringify(KEY)})`);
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
  const err5 = ev5.find((e) => e.type === 'error');
  host.off('status', onStatus);
  check(
    '2a-7. Agent 當掉：重新啟動中 → 運作中；進行中的回答收到「發生內部錯誤」可以重試',
    statuses.includes('restarting') &&
      back !== null &&
      host.pid !== pid0 &&
      err5?.type === 'error' &&
      err5.category === 'internal' &&
      err5.retryable &&
      fin(ev5) === 'error' &&
      seqOk(ev5),
    { 恢復毫秒: Date.now() - t5 },
  );
  const s6 = await t.send('當掉後再問一次', s1.threadId);
  check('2a-7. 恢復後可以繼續對話', fin(await t.untilFinish(s6.runId)) === 'complete');

  const t6 = Date.now();
  let msg6 = '';
  await debug('debug.ignore').catch((e: Error) => (msg6 = e.message));
  const ms6 = Date.now() - t6;
  check('1-6. Agent 沒回覆：約 10 秒後「Agent 沒有回應」', msg6 === 'Agent 沒有回應' && ms6 >= 9_900 && ms6 < 11_500, {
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
  await t.call('app.restartAgent()');
  const rec = await t.untilStatus('running', 10_000);
  check('1-5. 1 分鐘內當掉 3 次：無法啟動；按重新啟動恢復', failed && rec !== null && /無法使用/.test(sendErr), {
    送出: sendErr,
  });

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
async function phaseRestart(t: Tools, check: Check, newUrl: string) {
  const plist =
    await t.call<{ id: string; hasKey: boolean; keyNeedsReentry: boolean; kind: string; name: string }[]>(
      'providers.list()',
    );
  const p = plist[0];
  check('2a-6. 重開後 Key 解得開（safeStorage 暖機）', !!p && p.hasKey && !p.keyNeedsReentry, plist);
  const list = await t.call<ThreadSummary[]>('threads.list()');
  const cur = await t.call<string | null>('threads.getCurrent()');
  const prof = await t.call<{ nickname: string; model: unknown }>('profiles.getCurrent()');
  const settings = await t.call<{ onboarded: boolean; maxSteps: number }>('app.getSettings()');
  check(
    '2a-5. 重開後對話、標題、目前的對話、稱呼、選的模型都還在',
    list.length === 1 &&
      list[0]?.title === FAKE_TITLE &&
      cur === list[0]?.id &&
      prof.nickname === '小明' &&
      !!prof.model &&
      settings.maxSteps === 20,
    { 對話數: list.length, 標題: list[0]?.title, 目前: cur === list[0]?.id },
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
