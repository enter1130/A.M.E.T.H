// MCP 連線和工具（07 §7）：本機的假 MCP 伺服器（testing/fake-mcp-server.ts，用 Node 直接跑）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpPreallowKey, type McpServerConfig, type McpStatus } from '@projecta/shared';
import { Confirmations } from './approval.js';
import { McpManager, type McpToolEnv } from './mcp.js';
import { memoryThreads } from './testing/memory-threads.js';
import { until } from './testing/kit.js';

const FAKE = path.join(import.meta.dirname, 'testing', 'fake-mcp-server.ts');
/** 啟用這些伺服器的個人檔案 */
const P = 'p1';
const server = (over: Partial<McpServerConfig> = {}): McpServerConfig => ({
  id: 'mcp-1',
  name: 'Fake',
  prefix: 'fake',
  type: 'local',
  command: process.execPath,
  args: [FAKE],
  env: { FAKE_TOKEN: 'tok-SECRET-9' },
  permissions: {},
  profiles: { [P]: {} },
  ...over,
});

let mgr: McpManager;
let statuses: McpStatus[];
const connected = (id = 'mcp-1') =>
  until(() => statuses.some((s) => s.serverId === id && s.state !== 'connecting'), '連線結束');
const env = () => {
  const e: McpToolEnv = { signal: new AbortController().signal, track: (_id, p) => p };
  return { e };
};
type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const ctx = { agent: { toolCallId: 'c1' } };

afterEach(async () => {
  await mgr?.closeAll();
});

describe('MCP（假伺服器）', () => {
  it('連線：連線中 → 已連線、3 個工具；工具名稱加上伺服器前綴', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server()]);
    await connected();
    expect(statuses.map((s) => s.state)).toEqual(['connecting', 'connected']);
    expect(statuses.at(-1)?.toolCount).toBe(3);
    expect(mgr.listTools('mcp-1', P).map((t) => t.name)).toEqual(['echo', 'add', 'slow']);
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toEqual(['fake_echo', 'fake_add', 'fake_slow']);
  });

  it('還在連線時先說在等哪一台，連完再說一次空的；已經連上的不說（全面檢查 08D-34）', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server()]);
    const waits: string[][] = [];
    const e: McpToolEnv = { ...env().e, waiting: (s) => waits.push(s) };
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], e, P))).toEqual(['fake_echo', 'fake_add', 'fake_slow']);
    expect(waits).toEqual([['Fake'], []]);
    await mgr.toolsFor(['mcp-1'], e, P);
    expect(waits).toHaveLength(2);
  });

  it('跟內建檔案工具重複的（write_file）預設拒絕、不交給模型；「全部工具」允許也一樣；個別改回就給（UI-24）', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    const files = (permissions: McpServerConfig['permissions']) =>
      server({ env: { FAKE_TOKEN: 'tok-SECRET-9', FAKE_FILE_TOOL: '1' }, permissions });
    mgr.configure([files({ '*': 'allow' })]);
    await connected();
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toEqual(['fake_echo', 'fake_add', 'fake_slow']);
    mgr.configure([files({ '*': 'allow', write_file: 'ask' })]);
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toContain('fake_write_file');
  });

  it('權限：詢問的先問、允許的不問、拒絕的不給；沒啟用的伺服器不給', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server({ permissions: { add: 'allow', echo: 'ask' } })]);
    await connected();
    const { e } = env();
    const tools = (await mgr.toolsFor(['mcp-1'], e, P)) as Record<string, Exec>;
    const echo = await tools.fake_echo!.execute({ text: '你好' }, ctx);
    const add = await tools.fake_add!.execute({ a: 2, b: 3 }, ctx);
    expect(JSON.stringify(echo)).toContain('echo: 你好');
    expect(JSON.stringify(add)).toContain('5');
    // 執行前要不要問（Mastra 那一層問，approval.ts）：詢問的是需確認，確認卡的標題是「伺服器：工具」；允許的、不是 MCP 的不問
    const ask = mgr.ask(P);
    // 任務的預先允許用伺服器 ID＋工具名稱（allowKey，09 §34），前綴會變；
    // 卡上一個參數一列（UI-33）：名稱用伺服器給的 title，沒有就用參數名稱
    expect(ask('fake_echo', { text: '你好' })).toEqual({
      level: 'confirm',
      reason: 'Fake：echo',
      allowKey: 'mcp:mcp-1/echo',
      show: { kind: 'fields', fields: [{ label: '文字', value: '你好' }] },
    });
    mgr.configure([server({ permissions: { '*': 'ask' } })]);
    expect(mgr.ask(P)('fake_add', { a: 2, b: { c: 3 } })).toMatchObject({
      show: {
        kind: 'fields',
        fields: [
          { label: 'a', value: '2' },
          { label: 'b', value: '{\n  "c": 3\n}' },
        ],
      },
    });
    mgr.configure([server({ permissions: { add: 'allow', echo: 'ask' } })]);
    expect(ask('fake_add', { a: 2, b: 3 })).toBeUndefined();
    expect(ask('moveFiles', {})).toBeUndefined();
    // 結果是外部內容的工具（UI-27）：MCP 伺服器的，不管權限；不是 MCP 的不算
    expect([mgr.owns('fake_echo', P), mgr.owns('fake_add', P), mgr.owns('moveFiles', P)]).toEqual([true, true, false]);
    // 畫面存的（伺服器 ID＋工具清單上的名稱）在執行前的確認對得到：預先允許了就不問
    const key = mcpPreallowKey('mcp-1', mgr.listTools('mcp-1', P)[0]!.name);
    const confirmations = new Confirmations(memoryThreads());
    expect(await confirmations.gate('t', [key], ask)({ toolName: 'fake_echo', args: {} })).toBe(false);
    expect(await confirmations.gate('t', [], ask)({ toolName: 'fake_echo', args: {} })).toBe(true);
    // 只看設定，不用等連線；一個前綴是另一個的開頭時，符合的都看，有一個要問就問（不能漏問）
    const m2 = new McpManager(() => {});
    m2.configure([
      server({ id: 'a', name: 'Currency', prefix: 'currency', permissions: { '*': 'allow' } }),
      server({ id: 'b', name: 'Currency Conversion', prefix: 'currency_conversion', permissions: { '*': 'ask' } }),
    ]);
    expect(m2.ask(P)('currency_conversion_convert', {})).toEqual({
      level: 'confirm',
      reason: 'Currency Conversion：convert',
      allowKey: 'mcp:b/convert',
    });
    expect(m2.ask(P)('currency_rates', {})).toBeUndefined();
    await m2.closeAll();
    // 權限「拒絕」：不交給模型；只改權限不用重新連線
    mgr.configure([server({ permissions: { add: 'deny' } })]);
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], e, P))).toEqual(['fake_echo', 'fake_slow']);
    expect(statuses.filter((s) => s.state === 'connecting').length).toBe(1);
    // 這個個人檔案沒啟用
    expect(await mgr.toolsFor([], e, P)).toEqual({});
  });

  it('還在連線：拿工具時等它連完再給（App 重開後馬上按確認卡，2026-12-15）；按了停止就不等', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server()]);
    expect(statuses.at(-1)?.state).toBe('connecting');
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toEqual(['fake_echo', 'fake_add', 'fake_slow']);
    expect(statuses.at(-1)?.state).toBe('connected');
    mgr.configure([server({ name: 'Files', prefix: 'files' })]);
    expect(statuses.at(-1)?.state).toBe('connecting');
    const ac = new AbortController();
    ac.abort();
    expect(await mgr.toolsFor(['mcp-1'], { signal: ac.signal, track: (_id, p) => p }, P)).toEqual({});
  });

  it('改名時 Main 換了前綴：重新連線、模型看到新的工具名稱；前綴沒變的改名不重新連線（2026-12-04 使用者回報）', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server()]);
    await connected();
    mgr.configure([server({ name: 'Files', prefix: 'files' })]);
    expect(statuses.at(-1)?.state).toBe('connecting');
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toEqual(['files_echo', 'files_add', 'files_slow']);
    // 前綴沒變：不用重新連線
    const n = statuses.filter((s) => s.state === 'connecting').length;
    mgr.configure([server({ name: 'FILES', prefix: 'files' })]);
    expect(statuses.filter((s) => s.state === 'connecting').length).toBe(n);
    expect(Object.keys(await mgr.toolsFor(['mcp-1'], env().e, P))).toEqual(['files_echo', 'files_add', 'files_slow']);
  });

  it('連不上：狀態「錯誤」，原因裡沒有機密；移除後狀態「關」', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server({ id: 'mcp-bad', name: '壞掉的', command: 'no-such-command-tok-SECRET-9', args: [] })]);
    await connected('mcp-bad');
    const bad = statuses.at(-1)!;
    expect(bad.state).toBe('error');
    expect(bad.error).toMatch(/^伺服器程式沒有啟動或馬上結束了/);
    expect(bad.error).not.toContain('tok-SECRET-9');
    mgr.configure([]);
    expect(statuses.at(-1)).toEqual({ serverId: 'mcp-bad', profileId: P, state: 'off' });
  });

  it('網址的連線錯誤看 Mastra 給的代碼：連不到、401、500 各自看得懂', async () => {
    const http = await import('node:http');
    const srv = http.createServer((r, res) => {
      res.writeHead(r.url === '/401' ? 401 : 500);
      res.end();
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    const url = (id: string, u: string): McpServerConfig => ({
      id,
      name: id,
      prefix: id,
      profiles: { [P]: {} },
      type: 'url',
      url: u,
      headers: { Authorization: 'Bearer tok-SECRET-9' },
      permissions: {},
    });
    mgr.configure([url('u1', 'http://127.0.0.1:1/mcp'), url('u2', `${base}/401`), url('u3', `${base}/500`)]);
    const errorOf = (id: string) => statuses.find((s) => s.serverId === id && s.state === 'error')?.error;
    await until(() => ['u1', 'u2', 'u3'].every((id) => errorOf(id)), '三個都有錯誤');
    expect(errorOf('u1')).toBe('連不上這個網址');
    expect(mgr.unavailable(['u1'], P)).toMatchObject([{ why: 'error' }]);
    expect(errorOf('u2')).toBe('驗證失敗：請確認 Token 或 HTTP 標頭');
    expect(errorOf('u3')).toBe('伺服器回應錯誤（HTTP 500）');
    await new Promise((ok) => srv.close(ok));
  });
});

describe('MCP 的工作資料夾和錯誤（技術驗證 27）', () => {
  it('本機伺服器的工作資料夾是 <workDir>/<個人檔案>/<前綴>；工具的錯誤保留完整訊息、遮掉機密', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpwd-'));
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.workDir = workDir;
    mgr.configure([
      server({ env: { FAKE_TOKEN: 'tok-SECRET-9', FAKE_EXTRA: '1' }, permissions: { cwd: 'allow', fail: 'allow' } }),
    ]);
    await connected();
    const tools = (await mgr.toolsFor(['mcp-1'], env().e, P)) as Record<string, Exec>;
    const cwd = (await tools.fake_cwd!.execute({}, ctx)) as { content: { text: string }[] };
    const real = (p: string) => fs.realpathSync.native(p);
    expect(real(cwd.content[0]!.text)).toBe(real(path.join(workDir, P, 'fake')));
    // 失敗就丟錯（Mastra 標準，技術驗證 66）
    const e = (await tools.fake_fail!.execute({}, ctx).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toContain('### Error');
    expect(e.message).toContain('找不到檔案 ./a.png');
  });

  it('工具存了檔案：結果後面標出對話裡的實際位置（含點開頭的）；沒存檔案的不標（技術驗證 29）', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpwd-'));
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.workDir = workDir;
    mgr.configure([server({ env: { FAKE_EXTRA: '1' }, permissions: { cwd: 'allow', save: 'allow' } })]);
    await connected();
    const tools = (await mgr.toolsFor(['mcp-1'], env().e, P)) as Record<string, Exec>;
    type R = { content: { type: string; text: string }[] };
    const saved = (await tools.fake_save!.execute({ filename: 'Downloads/測試資料夾/weather.png' }, ctx)) as R;
    expect(saved.content[0]!.text).toContain('存好了');
    expect(saved.content.at(-1)).toEqual({
      type: 'text',
      text: '檔案實際位置：/MCP輸出/fake/Downloads/測試資料夾/weather.png',
    });
    const hidden = (await tools.fake_save!.execute({ filename: '.out/page.png' }, ctx)) as R;
    expect(hidden.content.at(-1)!.text).toBe('檔案實際位置：/MCP輸出/fake/.out/page.png');
    const none = (await tools.fake_cwd!.execute({}, ctx)) as R;
    expect(none.content).toHaveLength(1);
  });
});

describe('MCP 工具執行中按停止（05）', () => {
  it('停止訊號傳給伺服器：5 秒的工具馬上結束', async () => {
    statuses = [];
    mgr = new McpManager((s) => statuses.push(s));
    mgr.configure([server({ permissions: { slow: 'allow' } })]);
    await connected();
    const ac = new AbortController();
    const e: McpToolEnv = { signal: ac.signal, track: (_id, p) => p };
    const slow = ((await mgr.toolsFor(['mcp-1'], e, P)) as Record<string, Exec>).fake_slow!;
    const t0 = Date.now();
    const p = slow.execute({}, ctx);
    setTimeout(() => ac.abort(), 300);
    const r = await p.catch((x: unknown) => String(x));
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(JSON.stringify(r)).not.toContain('"done"');
  });
});
