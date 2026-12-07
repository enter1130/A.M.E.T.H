// 技術驗證 34：圖片也放進 /附件，用 Mastra 的 processLLMRequest 把工具結果裡的圖片搬到使用者訊息（2026-12-07）
// 起因：技術驗證 33：read_file 讀到的圖片放在工具結果裡，OpenAI 相容格式的工具結果只能是文字，
//   AI SDK 把它轉成 JSON 文字，gemma 看不到圖、默默答錯。Mastra 沒有現成的解法。
// 做法：Mastra 官方擴充點 processLLMRequest（只改這一次送出的內容，不存進對話紀錄；文件列的用途之一
//   「Adapting tool result formats」）：工具結果裡的圖片換成一句文字，圖片放進緊接在後的一則使用者訊息
// 測（公司的 gemma，2 次）：圖片放 /附件，訊息只有標記，問圖上的數字（73915）
//   處理器找不到圖片就 abort（不送第二個請求，不浪費伺服器）
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/34-tool-image/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import type { Processor } from '@mastra/core/processors';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { afterAll, describe, it } from 'vitest';
import { DEFAULT_PERSONA } from '../../packages/shared/src/models.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID!.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/34-tool-image/out.json', JSON.stringify(out, null, 2)));

/** JSON 化時把圖片資料縮成長度 */
const brief = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x) =>
      x instanceof Uint8Array ? `<${x.length} bytes>` : typeof x === 'string' && x.length > 200 ? `<${x.length} 字>` : x,
    ),
  );

// ---------- 記下實際送出的請求 ----------
const calls: { status?: number; contentTypes: string[]; body?: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('http')) return realFetch(input, init);
  let contentTypes: string[] = [];
  try {
    const b = JSON.parse(String(init?.body ?? '{}'));
    contentTypes = (b.messages ?? []).flatMap((m: { role: string; content: unknown }) =>
      Array.isArray(m.content)
        ? m.content.map((p: { type: string }) => `${m.role}:${p.type}`)
        : [`${m.role}:${typeof m.content}(${String(m.content).length})`],
    );
  } catch {
    /* 不是 JSON */
  }
  const c: (typeof calls)[number] = { contentTypes };
  calls.push(c);
  const res = await realFetch(input, init);
  c.status = res.status;
  if (!res.ok) c.body = (await res.clone().text()).slice(0, 600);
  return res;
};

// ---------- 搬圖片的處理器 ----------
type Part = { type: string; [k: string]: unknown };
type Msg = { role: string; content: string | Part[] };
const seen: unknown[] = [];

/** 工具結果裡的圖片：{type:'content', value:[…{type:'media'|'image-data', data, mediaType}]} */
function takeImages(output: { type?: string; value?: unknown } | undefined) {
  const images: { data: unknown; mediaType: string }[] = [];
  if (output?.type !== 'content' || !Array.isArray(output.value)) return { output, images };
  const value = (output.value as Part[]).map((p) => {
    const mediaType = String(p.mediaType ?? '');
    if ((p.type === 'media' || p.type === 'image-data') && mediaType.startsWith('image/')) {
      images.push({ data: p.data, mediaType });
      return { type: 'text', text: '（圖片放在下一則訊息）' };
    }
    return p;
  });
  return { output: { ...output, value }, images };
}

const moveToolImages: Processor = {
  id: 'move-tool-images',
  processLLMRequest({ prompt, abort, stepNumber }) {
    const msgs = prompt as unknown as Msg[];
    seen.push({ stepNumber, tool: brief(msgs.filter((m) => m.role === 'tool')) });
    const next: Msg[] = [];
    let moved = 0;
    for (const m of msgs) {
      if (m.role !== 'tool' || !Array.isArray(m.content)) {
        next.push(m);
        continue;
      }
      const images: { data: unknown; mediaType: string }[] = [];
      const content = m.content.map((p) => {
        if (p.type !== 'tool-result') return p;
        const r = takeImages(p.output as { type?: string; value?: unknown });
        images.push(...r.images);
        return { ...p, output: r.output };
      });
      next.push({ ...m, content });
      if (images.length) {
        moved += images.length;
        next.push({
          role: 'user',
          content: [
            { type: 'text', text: '上面工具讀到的圖片：' },
            ...images.map((i) => ({ type: 'file', data: i.data, mediaType: i.mediaType })),
          ],
        });
      }
    }
    const hasTool = msgs.some((m) => m.role === 'tool');
    if (hasTool && !moved) abort('工具結果裡找不到圖片（看 out.json 的 seen 調整寫法）');
    return { prompt: next as never };
  },
};

// ---------- /附件 和 Agent（同技術驗證 33） ----------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike34-'));
const mountDir = path.join(root, 'fulltext');
fs.mkdirSync(mountDir, { recursive: true });
fs.copyFileSync('spikes/31-scanned-pdf/files/掃描.png', path.join(mountDir, '1-0-數字.png'));

const ws = new Workspace({
  id: 'files',
  name: '檔案',
  mounts: { '/附件': new LocalFilesystem({ basePath: mountDir, readOnly: true, instructions: '' }) },
  tools: {
    [WORKSPACE_TOOLS.FILESYSTEM.DELETE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.AST_EDIT]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: { mediaTypes: ['image/*'], maxOutputTokens: 10_000 } as never,
  },
});
const agent = new Agent({
  id: 's34',
  name: 's34',
  instructions: DEFAULT_PERSONA,
  model: model as never,
  workspace: ws,
  inputProcessors: [moveToolImages],
});
agent.__setLogger(noopLogger);

const MARK = `<附件 name="數字.png" kind="image" 說明="圖片在 /附件/1-0-數字.png，用讀檔的工具看"/>\n`;

async function ask(question: string) {
  const before = calls.length;
  const t0 = Date.now();
  const tools: string[] = [];
  const errors: string[] = [];
  let text = '';
  let tripwire: unknown;
  const stream = await agent.stream([{ role: 'user', content: [{ type: 'text', text: MARK + question }] }] as never, {
    maxSteps: 6,
  });
  for await (const c of stream.fullStream as AsyncIterable<{ type: string; payload?: Record<string, unknown> }>) {
    const p = c.payload ?? {};
    if (c.type === 'text-delta') text += String(p.text ?? '');
    if (c.type === 'tool-call') tools.push(`${p.toolName} ${JSON.stringify(p.args)}`);
    if (c.type === 'error') errors.push(String((p.error as Error)?.message ?? p.error));
    if (c.type === 'tripwire') tripwire = p;
  }
  return { answer: text.trim(), ms: Date.now() - t0, tools, errors, tripwire, requests: calls.slice(before) };
}

describe('技術驗證 34：工具讀到的圖片搬到使用者訊息', { timeout: 300_000 }, () => {
  it('圖片放 /附件，gemma 用 read_file 看', async () => {
    const r1 = await ask('圖上的數字是多少？只回數字');
    out.run1 = r1;
    out.seen = seen.slice();
    if (r1.tripwire) return; // 搬不到：不跑第二次
    out.run2 = await ask('圖上的數字是多少？只回數字');
  });
});
