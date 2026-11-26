// 自動測試（--selftest）：跑一遍第 1 階段的完成條件（docs/09 §5），開發模式和打包後都要通過
// 從畫面這端透過 window.<介面名稱> 操作，驗證「畫面 → preload → Main → Agent → 事件回到畫面」整條路
import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { PRODUCT, type AgentStatus, type ChatEvent } from '@projecta/shared';
import type { AgentHost } from './agent-host.js';

interface Ctx {
  host: AgentHost;
  win: BrowserWindow;
  logsDir: string;
  debug: (fn: string) => Promise<unknown>;
}
interface Result {
  name: string;
  ok: boolean;
  detail?: unknown;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = `window[${JSON.stringify(PRODUCT.apiName)}]`;

export async function runSelftest({ host, win, logsDir, debug }: Ctx): Promise<boolean> {
  const R: Result[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => {
    R.push({ name, ok, detail });
    console.log(ok ? '✔' : '✘', name, detail === undefined ? '' : JSON.stringify(detail));
  };
  const js = <T>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const untilStatus = async (s: AgentStatus, ms: number) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (host.status === s) return Date.now() - t0;
      await wait(50);
    }
    return null;
  };
  const eventsOf = (runId: string) => js<ChatEvent[]>(`window.__ev.filter(e => e.runId === ${JSON.stringify(runId)})`);
  const untilFinish = async (runId: string, ms = 10_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const ev = await eventsOf(runId);
      if (ev.some((e) => e.type === 'finish')) return ev;
      await wait(50);
    }
    return eventsOf(runId);
  };
  const seqOk = (ev: ChatEvent[]) => ev.every((e, i) => e.seq === i + 1);
  const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);

  try {
    // 等頁面載入、Agent 運作中
    await new Promise<void>((r) =>
      win.webContents.isLoading() ? win.webContents.once('did-finish-load', () => r()) : r(),
    );
    await untilStatus('running', 15_000);
    await js(`window.__ev = []; ${API}.chat.onEvent(e => window.__ev.push(e)); true`);

    // 8. 畫面碰不到 Node 和 Electron；介面只有第 1 階段的功能
    const iso = await js<{ require: string; process: string; keys: string[] }>(
      `({ require: typeof require, process: typeof process, keys: Object.entries(${API}).flatMap(([g, o]) => Object.keys(o).map(k => g + '.' + k)).sort() })`,
    );
    const expectKeys = [
      'app.info',
      'app.onAgentStatus',
      'app.openLogsFolder',
      'app.restartAgent',
      'chat.onEvent',
      'chat.send',
      'chat.stop',
    ];
    check(
      '8. 畫面碰不到 Node 和 Electron，介面只有第 1 階段的功能',
      iso.require === 'undefined' &&
        iso.process === 'undefined' &&
        JSON.stringify(iso.keys) === JSON.stringify(expectKeys),
      iso,
    );
    const info = await js<{ name: string }>(`${API}.app.info()`);
    check('   app.info 回傳產品名稱', info.name === PRODUCT.name, info);
    // 測試畫面真的有畫出來（CSP 擋掉腳本的話這裡會失敗）
    await wait(500);
    const page = await js<{ h1: string; badge: string }>(
      `({ h1: document.querySelector('h1')?.textContent ?? '', badge: document.querySelector('.badge')?.textContent ?? '' })`,
    );
    check(
      '   測試畫面有畫出來，顯示 Agent 狀態',
      page.h1.includes(PRODUCT.name) && page.badge.includes('運作中'),
      page,
    );

    // 2. 送出訊息：事件依序、流水號連續
    const s1 = await js<{ runId: string; threadId: string }>(
      `${API}.chat.send({ text: '你好，SELFTEST-對話內容-不應該出現在日誌' })`,
    );
    const ev1 = await untilFinish(s1.runId);
    const l1 = ev1.map(label);
    check(
      '2-a. 送出訊息：事件依序顯示、流水號連續',
      seqOk(ev1) &&
        l1[0] === 'start' &&
        l1[1] === 'state:thinking' &&
        l1.at(-2) === 'state:done' &&
        l1.at(-1) === 'finish' &&
        l1.filter((x) => x === 'text').length > 3,
      { 事件數: ev1.length, 開頭: l1.slice(0, 2), 結尾: l1.slice(-2) },
    );

    // 2. 停止
    const s2 = await js<{ runId: string }>(`${API}.chat.send({ text: '這則會被停止' })`);
    await wait(200);
    await js(`${API}.chat.stop(${JSON.stringify(s2.runId)})`);
    const ev2 = await untilFinish(s2.runId);
    const fin2 = ev2.at(-1);
    check(
      '2-b. 按停止：狀態改變已停止 → 結束（已停止）',
      seqOk(ev2) && ev2.at(-2)?.type === 'state' && fin2?.type === 'finish' && fin2.reason === 'stopped',
      { 結尾: ev2.slice(-2).map(label) },
    );

    // 3. Agent 當掉：重新啟動中 → 約 1 秒內運作中；進行中的回答顯示「App 內部錯誤，可以重試」
    const statuses: AgentStatus[] = [];
    const onStatus = (s: AgentStatus) => statuses.push(s);
    host.on('status', onStatus);
    const s3 = await js<{ runId: string }>(`${API}.chat.send({ text: '這則進行中 Agent 會當掉' })`);
    await wait(200);
    const pid0 = host.pid;
    const t3 = Date.now();
    debug('debug.crash').catch(() => {});
    await untilStatus('restarting', 3_000);
    const back = await untilStatus('running', 5_000);
    const ev3 = await untilFinish(s3.runId);
    const err3 = ev3.find((e) => e.type === 'error');
    check(
      '3. Agent 當掉：重新啟動中 → 約 1 秒內運作中；進行中的回答收到「發生內部錯誤」可以重試',
      statuses.includes('restarting') &&
        back !== null &&
        Date.now() - t3 < 3_000 &&
        host.pid !== pid0 &&
        err3?.type === 'error' &&
        err3.category === 'internal' &&
        err3.retryable &&
        ev3.at(-1)?.type === 'finish' &&
        seqOk(ev3),
      { 狀態: statuses, 恢復毫秒: Date.now() - t3, 錯誤: err3, 結尾: ev3.slice(-3).map(label) },
    );
    host.off('status', onStatus);

    // 6. Agent 沒回覆：10 秒後「Agent 沒有回應」
    const t6 = Date.now();
    let msg6 = '';
    await debug('debug.ignore').catch((e: Error) => (msg6 = e.message));
    const ms6 = Date.now() - t6;
    check(
      '6. Agent 沒回覆：約 10 秒後回覆「Agent 沒有回應」',
      msg6 === 'Agent 沒有回應' && ms6 >= 9_900 && ms6 < 11_500,
      { 毫秒: ms6, 訊息: msg6 },
    );

    // 4. Agent 卡住：約 30 秒內發現並重啟
    const pid4 = host.pid;
    const t4 = Date.now();
    debug('debug.hang').catch(() => {});
    const t4done = await (async () => {
      while (Date.now() - t4 < 60_000) {
        if (host.pid !== pid4 && host.status === 'running') return Date.now() - t4;
        await wait(200);
      }
      return null;
    })();
    check('4. Agent 卡住：約 30 秒內發現並重啟（心跳每 10 秒，連續 3 次沒回應）', t4done !== null && t4done <= 45_000, {
      毫秒: t4done,
    });

    // 5. 1 分鐘內當掉 3 次：無法啟動；按重新啟動恢復
    host.restart(); // 先清掉前面的當掉紀錄（手動重新啟動不算當掉）
    await untilStatus('running', 5_000);
    for (let i = 0; i < 3; i++) {
      const p = host.pid;
      debug('debug.crash').catch(() => {});
      const t0 = Date.now();
      while (Date.now() - t0 < 5_000 && (host.pid === p || (host.status !== 'running' && host.status !== 'failed')))
        await wait(50);
    }
    const failed = host.status === 'failed';
    let sendErr = '';
    await js(`${API}.chat.send({ text: 'x' })`).catch((e: Error) => (sendErr = e.message));
    await js(`${API}.app.restartAgent()`);
    const rec = await untilStatus('running', 5_000);
    check('5. 1 分鐘內當掉 3 次：顯示無法啟動；按重新啟動恢復', failed && rec !== null && /無法使用/.test(sendErr), {
      當掉三次後: failed ? 'failed' : host.status,
      這時送出: sendErr,
      恢復毫秒: rec,
    });

    // 7. 日誌：有寫、Key 被遮掉、沒有對話內容
    await js(`${API}.chat.send({ text: '測試遮罩 sk-ant-api03-LEAKTESTLEAKTESTLEAK' })`).catch(() => {});
    await wait(1_500);
    const mainLog = fs.readFileSync(path.join(logsDir, 'main.log'), 'utf8');
    const agentLog = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8');
    const all = mainLog + agentLog;
    check(
      '7. 日誌：main.log、agent.log 都有寫；沒有對話內容、沒有 Key',
      /Agent 啟動/.test(mainLog) &&
        /Agent 啟動/.test(agentLog) &&
        /判定卡住/.test(mainLog) &&
        !all.includes('SELFTEST-對話內容') &&
        !all.includes('LEAKTEST'),
      { mainLog行數: mainLog.trim().split('\n').length, agentLog行數: agentLog.trim().split('\n').length },
    );
  } catch (err) {
    check('測試中斷', false, String((err as Error)?.stack ?? err));
  }

  const out = {
    when: new Date().toISOString(),
    packaged: app.isPackaged,
    electron: process.versions.electron,
    results: R,
  };
  fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.json'), JSON.stringify(out, null, 2));
  console.log('結果寫到', path.join(app.getPath('userData'), 'selftest.json'));
  return R.every((r) => r.ok);
}
