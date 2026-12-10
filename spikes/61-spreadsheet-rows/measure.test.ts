// 技術驗證 61：試算表每一列改成「每行一個欄位」，搜尋就看得到最後面的欄位
// 起因：技術驗證 60：試算表轉成 Markdown 表格時一列一行，常常超過 500 字；Mastra 的 grep 每一行只顯示前 500 字（寫死），
//   「結案否」、每月統計在每列最後面被切掉，助理一直換寫法搜同樣的東西。
// 做法：試算表從 officeparser 的 AST（工作表 → 列 → 儲存格）自己排：第一列當欄位名稱，之後每一列寫成
//   「## 第 N 列」＋每行「欄位名稱：值」（空的不寫），其他格式（docx、pptx）照舊。只在測試裡換（readFullText），App 沒改。
// 照使用者那次的流程（MastraService＋ChatQueue、附件流程、步數上限 20、整理長對話開著）：同一個對話先附檔問「幫我讀取內容，整理說明」，
//   再問「幫我算一下 2016 年的結案率是多少？」，看第二題（正確答案 62 張、結案 60 張、96.77%）
//   CUR：現在的格式（Markdown 表格）　ROWS：每行一個欄位
// 檔案是使用者的資料：路徑用環境變數 FILE 給，詳細紀錄只寫到 data/（不進版本控制），out.json 只有數字、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/61-spreadsheet-rows/vitest.config.ts
//   組別：$env:G='ROWS,CUR'；次數：$env:RUNS='2'（CUR 固定跑 1 次，技術驗證 60 已經看過）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

type Node = { type: string; text?: string; metadata?: { sheetName?: string; col?: number }; children?: Node[] };
const G = { format: 'CUR' as 'CUR' | 'ROWS' };

/** 試算表：每一列寫成多行，每行「欄位名稱：值」 */
async function rowsText(file: string): Promise<string> {
  const { parseOffice } = await import('officeparser');
  const ast = await parseOffice(file, { extractAttachments: false, ocr: false });
  const one = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
  const pages: string[] = [];
  for (const sheet of ast.content as Node[]) {
    const rows = (sheet.children ?? []).filter((r) => r.type === 'row');
    // 空的儲存格 AST 裡沒有：照儲存格自己的欄號（metadata.col）放
    const cells = (r: Node) => {
      const out: string[] = [];
      (r.children ?? []).forEach((c, i) => (out[c.metadata?.col ?? i] = one(String(c.text ?? ''))));
      return Array.from(out, (v) => v ?? '');
    };
    const headIdx = rows.findIndex((r) => cells(r).some(Boolean));
    if (headIdx < 0) continue;
    const head = cells(rows[headIdx]!);
    const out = [`## 工作表：${sheet.metadata?.sheetName ?? ''}`];
    rows.slice(headIdx + 1).forEach((r, i) => {
      const lines = cells(r).flatMap((v, c) => (v ? [`${head[c] || `第 ${c + 1} 欄`}：${v}`] : []));
      if (lines.length) out.push('', `### 第 ${headIdx + i + 2} 列`, ...lines);
    });
    pages.push(out.join('\n'));
  }
  return pages.map((t, i) => `--- 第 ${i + 1} 頁 ---\n${t}`).join('\n\n');
}

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    readFullText: async (file: string) =>
      G.format === 'ROWS' && file.toLowerCase().endsWith('.xlsx')
        ? { ok: true, text: await rowsText(file) }
        : m.readFullText(file),
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/61-spreadsheet-rows';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');
const RUNS = Number(process.env.RUNS ?? 2);
const GROUPS = (process.env.G ? process.env.G.split(',') : ['ROWS', 'CUR']) as ('CUR' | 'ROWS')[];
const FIRST = '幫我讀取內容，整理說明';
const ASK = '幫我算一下 2016 年的結案率是多少？';
const RIGHT = /96\.77|96\.8/;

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

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = Object.fromEntries(
    GROUPS.map((g) => {
      const r = rows.filter((x) => x.group === g);
      return [
        g,
        {
          答對: `${r.filter((x) => x.答對).length}/${r.length}`,
          平均秒: Math.round(r.reduce((a, x) => a + Number(x.秒), 0) / (r.length || 1)),
          平均工具次數: Math.round(r.reduce((a, x) => a + (x.工具 as unknown[]).length, 0) / (r.length || 1)),
        },
      ];
    }),
  );
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify({ 正確答案: '96.77%', 摘要: sum, 每次: rows }, null, 2));
});

it('同一個對話：先整理說明，再問結案率', async () => {
  if (!FILE || !fs.existsSync(FILE)) throw new Error('請用 $env:FILE 給試算表的路徑');
  fs.mkdirSync(DATA, { recursive: true });
  // 轉出來的樣子（只放 data/）
  fs.writeFileSync(path.join(DATA, 'rows.txt'), await rowsText(FILE));
  for (const group of GROUPS)
    for (let n = 1; n <= (group === 'CUR' ? 1 : RUNS); n++) {
      G.format = group;
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike61-'));
      const svc = new MastraService({ dataDir });
      const threadId = `t-${group.toLowerCase()}-${n}`;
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
          ...(attach ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] } : {}),
        } as AgentChatSendArgs);
        const mine = () => events.filter((e) => e.runId === r.runId);
        for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
          await new Promise((x) => setTimeout(x, 50));
        if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
        return { ev: mine(), sec: Math.round((Date.now() - t0) / 1000) };
      };
      const first = await ask(FIRST, true);
      const { ev, sec } = await ask(ASK, false);
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const tools = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
      const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
      fs.writeFileSync(
        path.join(DATA, `${threadId}.json`),
        JSON.stringify({ firstSec: first.sec, tools, answer, finish: fin }, null, 2),
      );
      const row = {
        group,
        n,
        第一題秒: first.sec,
        秒: sec,
        結束: fin?.reason ?? '沒結束',
        答對: RIGHT.test(answer),
        工具: tools.map((x) => x.name),
      };
      rows.push(row);
      console.log(group, n, `第一題 ${first.sec}s`, `第二題 ${sec}s`, row.結束, '答對', row.答對, '工具', tools.length);
    }
}, 3_600_000);
