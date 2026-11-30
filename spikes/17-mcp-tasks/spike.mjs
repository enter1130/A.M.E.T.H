// 技術驗證 17：MCP 長時間工作（Tasks，SEP-2663）＋ Mastra MCPClient 的 tasks 選項（09 §15）
// 假 LLM（不連外）＋ 假的 rba 伺服器（server.mjs，Mastra MCPServer 打開 Tasks）
// 確認：1 同一次回答拿到結果；2 串流看得到工作狀態；3 按停止會取消遠端工作；4 不支援 Tasks 的伺服器照舊；5 超過 maxWaitMs 會取消
// 執行：在專案根目錄 node spikes/17-mcp-tasks/spike.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { MCPClient } = await load('@mastra/mcp');
const { startFakeLlm } = await import(pathToFileURL(process.cwd() + '/packages/shared/src/node/fake-llm.ts').href);

const SERVER = path.resolve('spikes/17-mcp-tasks/server.mjs');
const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};

const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
const model = { id: 'custom/fake-model', url: llm.url, apiKey: 'k' };
const script = JSON.stringify([{ name: 'rba_slow_compare', args: { n: 149 } }]);

/** 連一個假的 rba 伺服器、用假 LLM 跑一次回答 */
async function run({ tasks, env = {}, abortAfterMs } = {}) {
  const logFile = path.join(os.tmpdir(), `spike17-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
  const client = new MCPClient({
    id: 'spike17-' + Math.random(),
    servers: {
      rba: {
        command: process.execPath,
        args: [SERVER],
        env: { ...env, LOG: logFile },
        cwd: process.cwd(),
        ...(tasks !== undefined ? { tasks } : {}),
      },
    },
    timeout: 60_000,
  });
  const tools = await client.listTools();
  const agent = new Agent({ id: 'a', name: 'a', instructions: '你是助理。', model, tools });
  const ac = new AbortController();
  if (abortAfterMs) setTimeout(() => ac.abort(), abortAfterMs);
  const t0 = Date.now();
  const types = new Map();
  const taskStatus = [];
  let text = '';
  let toolResult;
  try {
    const s = await agent.stream(`TOOLCALLS ${script}`, { maxSteps: 4, abortSignal: ac.signal });
    for await (const c of s.fullStream) {
      types.set(c.type, (types.get(c.type) ?? 0) + 1);
      if (c.type === 'text-delta') text += c.payload.text;
      if (c.type === 'tool-result') toolResult = c.payload.result;
      if (c.type === 'tool-output') {
        const o = c.payload?.output;
        if (o?.type === 'mcp-task') taskStatus.push(o.status);
      }
    }
  } catch (e) {
    text += ` [錯誤] ${e.message}`;
  }
  const sec = (Date.now() - t0) / 1000;
  await new Promise((r) => setTimeout(r, 800)); // 讓伺服器把取消寫進記錄
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n') : [];
  await client.disconnect();
  fs.rmSync(logFile, { force: true });
  return { sec, text, toolResult, types: Object.fromEntries(types), taskStatus, log };
}

try {
  // 1、2：開 Tasks，同一次回答拿到結果；串流看得到工作狀態
  const a = await run({ tasks: { maxWaitMs: 30 * 60_000, pollIntervalMs: 500 } });
  check('1. 開 Tasks：同一次回答就拿到最終結果（約 6 秒）', /比對完成/.test(a.text) && a.sec >= 5, { 秒: a.sec, 回答: a.text.slice(0, 80) });
  check('2. 串流看得到工作狀態（tool-output 的 mcp-task）', a.taskStatus.length > 0, { 狀態: a.taskStatus, 事件種類: a.types });

  // 3：按停止 → 遠端工作被取消
  const b = await run({ tasks: { maxWaitMs: 30 * 60_000, pollIntervalMs: 500 }, abortAfterMs: 2000 });
  check('3. 按停止：遠端工作被取消', b.log.includes('cancelled') && !b.log.includes('done'), { 秒: b.sec, 伺服器記錄: b.log });

  // 4：伺服器不支援 Tasks：照舊直接回結果
  const c = await run({ tasks: { maxWaitMs: 30 * 60_000 }, env: { TASKS: 'off', SLOW_MS: '1500' } });
  check('4. 伺服器不支援 Tasks：照舊直接回結果', /比對完成/.test(c.text) && c.taskStatus.length === 0, { 秒: c.sec, 狀態: c.taskStatus });

  // 5：超過 maxWaitMs → 取消遠端工作，工具回錯誤
  const d = await run({ tasks: { maxWaitMs: 2000, pollIntervalMs: 500 } });
  check('5. 超過 maxWaitMs：取消遠端工作、不拿到結果', !/比對完成：149/.test(d.text) && d.log.includes('cancelled'), {
    秒: d.sec,
    伺服器記錄: d.log,
    工具結果: JSON.stringify(d.toolResult ?? '').slice(0, 160),
    回答: d.text.slice(0, 120),
  });
} finally {
  await llm.close?.();
}
console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
