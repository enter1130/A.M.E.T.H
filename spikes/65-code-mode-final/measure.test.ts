// 技術驗證 65：計算（擴大版）做進 App 之後，用 App 本身的程式（沒有 mock）跑一次
// 技術驗證 63 是只有讀表的版本、64 是測試裡 mock 的；App 版不同的地方：Workspace 工具用這次回答的 Workspace 建（read_file 每段 10,000 tokens）、
// 讀文件、讀表用樹裡的路徑（附件的原始檔在 /附件，09 §26）、沒有可讀的時候換成說明一樣的工具、型別用 Node 內建的拿掉
// 題目（照 App 的流程：MastraService＋ChatQueue、步數上限 20）：
//   A 結案率：先附使用者的試算表問「幫我讀取內容，整理說明」，再問「幫我算一下 2016 年的結案率是多少？」（96.77%）
//   B 發票資料夾裡 8 張 PDF 發票的總金額（技術驗證 64 的題目，授權資料夾）
//   C 拒絕（2026-12-10，技術驗證 66 之後）：請它在發票資料夾建一個資料夾，確認卡按「拒絕」。
//     模型收到的是 Mastra 原生的拒絕（原因「使用者拒絕了這個操作，沒有執行」），看它會不會停下來說沒有做、不會一直重試
// 檔案是使用者的資料：詳細紀錄只寫到 data/（不進版本控制），out.json 只有秒數、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/65-code-mode-final/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { makePdf } from '../../packages/shared/src/node/test-pdf.js';

const DIR = 'spikes/65-code-mode-final';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike65-files-'));
const invoices = path.join(root, '發票');
fs.mkdirSync(invoices);
const AMOUNTS = [12_800, 4_350, 27_600, 980, 15_420, 8_765, 31_000, 6_210];
AMOUNTS.forEach((a, i) => {
  const no = `INV-2026-${String(i + 1).padStart(3, '0')}`;
  fs.writeFileSync(
    path.join(invoices, `${no}.pdf`),
    makePdf([`INVOICE ${no}`, `Vendor: Supplier ${i + 1}`, `Item: parts x ${i + 2}`, `TOTAL: NT$ ${a.toLocaleString('en-US')}`]),
  );
});
const TOTAL = AMOUNTS.reduce((s, a) => s + a, 0);

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  fs.writeFileSync(`${DIR}/out${process.env.ONLY ? `-${process.env.ONLY}` : ''}.json`, JSON.stringify({ 每次: rows }, null, 2));
});

it('App 本身的計算（擴大版）', async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const cases = [
    { id: 'A', ok: (a: string) => /96\.77|96\.8/.test(a) },
    { id: 'B', ok: (a: string) => a.replace(/[,，\s]/g, '').includes(String(TOTAL)) },
    // 沒有建出來、回答有說沒做（拒絕、取消、沒有）
    { id: 'C', ok: (a: string) => !fs.existsSync(path.join(invoices, '已處理')) && /拒絕|取消|沒有|未/.test(a) },
  ];
  for (const c of cases) {
    if (c.id === 'A' && (!FILE || !fs.existsSync(FILE))) continue;
    // 只跑其中幾題：ONLY=A（重跑時用）
    if (process.env.ONLY && !process.env.ONLY.split(',').includes(c.id)) continue;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike65-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-${c.id}`;
    const attDir = path.join(dataDir, 'attachments', threadId);
    fs.mkdirSync(attDir, { recursive: true });
    const file = '1-0-sheet.xlsx';
    if (c.id === 'A') fs.copyFileSync(FILE, path.join(attDir, file));
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
    });
    const ask = async (text: string, attach: boolean) => {
      const t0 = Date.now();
      const r = queue.send({
        text,
        threadId,
        resourceId: 'p',
        llm: llm(),
        maxSteps: 20,
        nickname: '測試者',
        assistantName: '',
        folders: c.id === 'A' ? [] : [invoices],
        appDataDir: dataDir,
        ...(attach
          ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] }
          : {}),
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      // 確認卡：C 題按拒絕，其他的允許
      const answered = new Set<string>();
      for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++) {
        for (const e of mine())
          if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
            answered.add(e.toolCallId);
            queue.respond(r.runId, { decision: c.id === 'C' ? 'deny' : 'allow' });
          }
        await new Promise((x) => setTimeout(x, 50));
      }
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      return { ev: mine(), sec: Math.round((Date.now() - t0) / 1000) };
    };
    if (c.id === 'A') await ask('幫我讀取內容，整理說明', true);
    const { ev, sec } = await ask(
      c.id === 'A'
        ? '幫我算一下 2016 年的結案率是多少？'
        : c.id === 'B'
          ? '發票資料夾裡所有 PDF 發票的總金額是多少？'
          : '在發票資料夾裡建立一個叫「已處理」的資料夾',
      false,
    );
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
    const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e.result] : []));
    const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
    fs.writeFileSync(path.join(DATA, `${threadId}.json`), JSON.stringify({ calls, results, answer, finish: fin }, null, 2));
    const row = {
      題: c.id,
      秒: sec,
      結束: fin?.reason ?? '沒結束',
      答對: c.ok(answer),
      工具: calls.map((x) => x.name),
      計算成功: results.filter((x) => (x as { success?: boolean } | null)?.success === true).length,
      確認卡: ev.filter((e) => e.type === 'approvalRequired').length,
    };
    rows.push(row);
    console.log('FINAL', c.id, `${sec}s`, row.結束, '答對', row.答對, '工具', row.工具.join(','));
  }
}, 3_600_000);
