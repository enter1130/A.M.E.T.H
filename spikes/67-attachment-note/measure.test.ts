// 技術驗證 67：附件的說明要不要寫出原始檔的路徑
// 起因（技術驗證 65、使用者試用）：問試算表的統計，模型有時候繞路（先寫 require、先列 /附件 確認檔名），
//   有一次完全沒用讀表、自己切文字檔（426 秒、算錯）。現在附件的說明只寫文字檔（.xlsx.txt）的路徑。
// 比較（App 本身的流程：MastraService＋ChatQueue；App 的程式不改，說明用 vi.mock 換掉）：
//   CUR  現在的說明
//   ORIG 說明多一句原始檔的路徑
// 題目跟技術驗證 61～65 一樣：先附試算表問「幫我讀取內容，整理說明」，再問「幫我算一下 2016 年的結案率是多少？」（96.77%）
// 檔案是使用者的資料：詳細紀錄只寫到 data/（不進版本控制），out.json 只有秒數、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; $env:RUNS='3'; npx vitest run -c spikes/67-attachment-note/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { buildUserInput } from '../../packages/core/src/attachments.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const arm = { name: 'CUR' };
vi.mock('../../packages/core/src/workspace.js', async (orig) => {
  const real = await orig<typeof import('../../packages/core/src/workspace.js')>();
  return {
    ...real,
    documentNote: (chars: number, pages: number | undefined, name: string, partial: boolean) => {
      const note = real.documentNote(chars, pages, name, partial);
      // PDF、Office 檔（文字檔名是原始檔名＋.txt）：多一句原始檔的路徑
      return arm.name === 'ORIG' && /\.(pdf|docx|xlsx|pptx)\.txt$/i.test(name)
        ? `原始檔在 ${real.ATTACHMENTS_MOUNT}/${name.replace(/\.txt$/, '')}；${note}`
        : note;
    },
  };
});

const DIR = 'spikes/67-attachment-note';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');
const RUNS = Number(process.env.RUNS ?? 3);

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

const rows: Record<string, unknown>[] = [];
const save = () => fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify({ 每次: rows }, null, 2)}\n`);

it('附件的說明：現在的、多一句原始檔的路徑', async () => {
  if (!FILE || !fs.existsSync(FILE)) throw new Error('要給 FILE（試算表的路徑）');
  fs.mkdirSync(DATA, { recursive: true });
  // 先確認說明真的換掉了（不呼叫模型）
  for (const name of ['CUR', 'ORIG']) {
    arm.name = name;
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'spike67-check-'));
    fs.copyFileSync(FILE, path.join(d, '1-0-sheet.xlsx'));
    const input = JSON.stringify(
      await buildUserInput('x', [
        { path: path.join(d, '1-0-sheet.xlsx'), name: 'sheet.xlsx', kind: 'office', file: '1-0-sheet.xlsx' },
      ] as never),
    );
    const has = input.includes('原始檔在 /附件/1-0-sheet.xlsx；');
    console.log('CHECK', name, has);
    if (has !== (name === 'ORIG')) throw new Error(`說明沒有照 ${name} 換`);
  }
  if (process.env.CHECK_ONLY) return;
  for (let n = 1; n <= RUNS; n++)
    for (const name of ['CUR', 'ORIG']) {
      arm.name = name;
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike67-'));
      const svc = new MastraService({ dataDir });
      const threadId = `t-${name}-${n}`;
      const attDir = path.join(dataDir, 'attachments', threadId);
      fs.mkdirSync(attDir, { recursive: true });
      const file = '1-0-sheet.xlsx';
      fs.copyFileSync(FILE, path.join(attDir, file));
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
          folders: [],
          appDataDir: dataDir,
          ...(attach
            ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] }
            : {}),
        } as AgentChatSendArgs);
        const mine = () => events.filter((e) => e.runId === r.runId);
        for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
          await new Promise((x) => setTimeout(x, 50));
        if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
        return { ev: mine(), sec: Math.round((Date.now() - t0) / 1000) };
      };
      const first = await ask('幫我讀取內容，整理說明', true);
      const { ev, sec } = await ask('幫我算一下 2016 年的結案率是多少？', false);
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
      const results = ev.flatMap((e) => (e.type === 'toolResult' ? [{ result: e.result, isError: e.isError }] : []));
      const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
      fs.writeFileSync(
        path.join(DATA, `${threadId}.json`),
        JSON.stringify({ calls, results, answer, finish: fin }, null, 2),
      );
      const code = calls.map((c) => JSON.stringify(c.args));
      const usesTable = code.map((c) => /readTable/.test(c));
      const ok = results.map((r) => !r.isError && (r.result as { success?: boolean } | null)?.success !== false);
      const row = {
        組: name,
        次: n,
        第一題秒: first.sec,
        秒: sec,
        結束: fin?.reason ?? '沒結束',
        答對: /96\.77|96\.8/.test(answer),
        工具: calls.map((x) => x.name),
        失敗的步驟: ok.filter((x) => !x).length,
        用了讀表: usesTable.some(Boolean),
        第一步就用讀表: usesTable[0] === true,
        // 第一次用讀表讀到原始檔（.xlsx，不是 .txt）之前走了幾步
        讀表前的步驟: code.findIndex((c, i) => /readTable/.test(c) && /sheet\.xlsx(?!\.txt)/.test(c) && ok[i]),
      };
      rows.push(row);
      save();
      console.log('FINAL', JSON.stringify(row));
    }
}, 3_600_000);
