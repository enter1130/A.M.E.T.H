// 技術驗證 39：掃描版 PDF 每頁轉成圖片交給模型（2026-12-07）
// 起因：使用者試附影印機掃描的出差報告、捷運乘車證明，App 讀不到（沒有文字層），gemma 還假裝看得到、編內容。
//   技術驗證 31：PDF 原檔交給 gemma 整則失敗（SGLang 400），同一張圖當圖片交給它讀得到 → 每頁轉成圖片
// 做法：App 讀 PDF 用的 unpdf 本身有 renderPageAsImage（用已經裝好的 @napi-rs/canvas 畫），不用新套件
// 測：
//   1 自己做一份「影印機掃描」的兩頁中文 PDF（報銷單＋出差報告，整頁是 JPEG、沒有文字層、微傾斜加雜點）
//   2 不連 LLM：App 現在讀它 → 讀不到；renderPageAsImage 在幾種解析度下畫多久、圖多大
//   3 gemma（App 實際的流程：MastraService、ChatQueue、createModel；每頁圖片當成圖片附件，跟之後 App 要做的一樣放進訊息）：
//     兩種解析度各 2 次，問散在兩頁的 3 個資料（總金額、出差期間、延期原因）
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/39-scanned-pdf-images/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { renderPageAsImage } from 'unpdf';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '../../packages/shared/src/index.js';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { readFullText } from '../../packages/tools/src/read.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const llm: LlmConfig = {
  kind: 'openai-compatible',
  providerName: 'gemma',
  model: env.MODEL_ID!.replace(/^custom\//, ''),
  url: env.MODEL_URL,
  apiKey: env.API_KEY,
  vision: true,
  reasoning: false,
};

const HERE = 'spikes/39-scanned-pdf-images';
const OUT = `${HERE}/out.json`;
const out: Record<string, unknown> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

// ---------- 1 掃描檔：150 dpi 的 A4，兩頁 ----------
GlobalFonts.registerFromPath('C:/Windows/Fonts/msjh.ttc', 'JhengHei');
const W = 1240;
const H = 1754;
const PAGES: { size: number; lines: [number, number, string][] }[] = [
  {
    size: 22,
    lines: [
      [380, 120, '優良精密股份有限公司　應付憑單列印 - 報銷/零用金'],
      [80, 200, '製表日期：26/11/20　09:09:51　　　　　　　　　　　　　　　　　頁次：1/2'],
      [80, 250, '帳款編號：5136-26050060　　幣別：NTD　　帳款類別：621400B 管-國外旅費交通費'],
      [80, 290, '帳款日期：2026/11/18　　　付款方式：零用金付款　　報銷：38,420'],
      [80, 330, '廠商簡稱：王小明　　　　　帳款部門：37156020 資訊課'],
      [80, 370, '事由：赴日本參加年度技術發表會　　　　　　　　　應付：38,420　未付：38,420'],
      [80, 440, '項次　員工代號　部門名稱　　科目名稱　　　　　摘要　　　　　　　　　本幣金額'],
      [80, 480, '1　　 30001234　資訊課　　　管-國外旅費交通　 赴日本參加技術發表會　　38,420'],
      [80, 1600, '核准：＿＿＿＿＿　　　主管：＿＿＿＿＿　　　經辦人：王小明'],
    ],
  },
  {
    size: 22,
    lines: [
      [420, 120, '優良精密（股）公司報告　　Date：2026-11-20'],
      [80, 200, '主旨：赴日本總部參加年度技術發表會出差報告'],
      [80, 280, '一、出差基本資料'],
      [110, 330, '● 出差人員：王小明'],
      [110, 370, '● 出差地點：日本神奈川縣茅崎市'],
      [110, 410, '● 出差期間：2026 年 11 月 12 日（四）至 11 月 17 日（二），共計 6 日'],
      [80, 490, '二、每日行程'],
      [110, 540, '● 11/13（五）：發表前彩排、展示環境確認'],
      [110, 580, '● 11/16（一）：正式發表與系統展示'],
      [80, 660, '三、其他事項'],
      [110, 710, '● 原訂 12 月的海鷗計畫延期，原因是供應商的真空幫浦交期延到明年三月。'],
      [480, 1650, '第 1 頁／共 4 頁'],
    ],
  },
];
/** 畫成掃描的樣子：微傾斜、灰階雜點，存成 JPEG */
function scanPage(p: (typeof PAGES)[number]): Buffer {
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#fbfbf8';
  g.fillRect(0, 0, W, H);
  g.translate(W / 2, H / 2);
  g.rotate((0.4 * Math.PI) / 180);
  g.translate(-W / 2, -H / 2);
  g.fillStyle = '#222';
  g.font = `${p.size}px JhengHei`;
  for (const [x, y, t] of p.lines) g.fillText(t, x, y);
  g.setTransform(1, 0, 0, 1, 0, 0);
  let s = 39;
  for (let i = 0; i < 6000; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    g.fillStyle = `rgba(0,0,0,${(s % 30) / 100})`;
    g.fillRect(s % W, (s >> 8) % H, 1, 1);
  }
  return c.toBuffer('image/jpeg', 80);
}
/** 只有圖片、沒有文字層的 PDF（每頁一張 JPEG，DCTDecode），跟影印機掃描的一樣 */
function imagePdf(jpegs: Buffer[]): Buffer {
  const objs: Buffer[] = [];
  const kids = jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  objs.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'));
  objs.push(Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${jpegs.length} >>`));
  jpegs.forEach((j, i) => {
    const page = 3 + i * 3;
    const content = 'q 595 0 0 842 0 0 cm /Im1 Do Q';
    objs.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ${page + 1} 0 R >> >> /Contents ${page + 2} 0 R >>`,
      ),
    );
    objs.push(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${j.length} >>\nstream\n`,
          'latin1',
        ),
        j,
        Buffer.from('\nendstream'),
      ]),
    );
    objs.push(Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  });
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  let len = chunks[0]!.length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
    chunks.push(b);
    len += b.length;
  });
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  tail += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}

fs.mkdirSync(`${HERE}/files`, { recursive: true });
const PDF_PATH = `${HERE}/files/掃描報銷單.pdf`;
fs.writeFileSync(PDF_PATH, imagePdf(PAGES.map(scanPage)));
const pdf = () => new Uint8Array(fs.readFileSync(PDF_PATH));
const render = (page: number, scale: number) =>
  renderPageAsImage(pdf(), page, { canvasImport: () => import('@napi-rs/canvas'), scale }) as Promise<Uint8Array>;

// ---------- App 的流程 ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's39-'));
afterAll(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 資料庫還開著（Windows）：留給系統清 */
  }
});
const svc = new MastraService({ dataDir: dir });
const calls: { status?: number; body?: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('http')) return realFetch(input, init);
  const c: (typeof calls)[number] = {};
  calls.push(c);
  const res = await realFetch(input, init);
  c.status = res.status;
  if (!res.ok) c.body = (await res.clone().text()).slice(0, 600);
  return res;
};
const events: ChatEvent[] = [];
const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
  runner: svc.runner,
  resumer: svc.resumer,
  describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
});
async function send(threadId: string, text: string, attachments: AgentChatSendArgs['attachments']) {
  const before = calls.length;
  const r = q.send({
    text,
    threadId,
    resourceId: 'me',
    llm,
    maxSteps: 6,
    nickname: '小明',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    attachments,
  } as AgentChatSendArgs);
  for (let i = 0; i < 2400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const ev = events.filter((e) => e.runId === r.runId) as (ChatEvent & { text?: string; toolName?: string })[];
  return {
    answer: ev
      .filter((e) => e.type === 'text')
      .map((e) => e.text ?? '')
      .join('')
      .trim(),
    tools: ev.filter((e) => e.type === 'toolCall').map((e) => e.toolName),
    errors: ev.filter((e) => e.type === 'error'),
    requests: calls.slice(before),
  };
}

const QUESTION = '這份掃描檔的總金額是多少？出差期間是哪幾天？海鷗計畫為什麼延期？';
const EXPECT = ['38,420', '11 月 12 日', '17', '真空幫浦'];

describe('技術驗證 39：掃描版 PDF 每頁轉成圖片', { timeout: 600_000 }, () => {
  it('2 不連 LLM：現在讀不到；每頁畫成圖片的時間和大小', async () => {
    const now = await readFullText(PDF_PATH);
    expect(now.ok).toBe(false);
    const sizes: Record<string, unknown> = {};
    for (const scale of [1, 1.5, 2]) {
      const t = Date.now();
      const imgs = [await render(1, scale), await render(2, scale)];
      sizes[`scale ${scale}`] = {
        ms: Date.now() - t,
        px: `${Math.round(595 * scale)}×${Math.round(842 * scale)}`,
        kb: imgs.map((b) => Math.round(b.length / 1024)),
      };
      if (scale === 1.5) fs.writeFileSync(`${HERE}/files/第1頁-scale1.5.png`, imgs[0]!);
    }
    out.local = { appRead: now, sizes };
    console.log(JSON.stringify(out.local, null, 1));
  });

  for (const scale of [1.5, 2])
    for (const n of [1, 2])
      it(`3 gemma：scale ${scale}，第 ${n} 次`, async () => {
        const threadId = `s39-${scale}-${n}-${Date.now()}`;
        const d = path.join(dir, 'attachments', threadId);
        fs.mkdirSync(d, { recursive: true });
        const attachments = [];
        for (const p of [1, 2]) {
          const file = `1-${p - 1}-掃描報銷單-第${p}頁.png`;
          fs.writeFileSync(path.join(d, file), await render(p, scale));
          attachments.push({ path: path.join(d, file), name: `掃描報銷單.pdf 第 ${p} 頁`, kind: 'image' as const, file });
        }
        const r = await send(threadId, QUESTION, attachments);
        const hits = EXPECT.filter((e) => r.answer.replace(/\s+/g, ' ').includes(e));
        out[`scale${scale}-${n}`] = { ...r, hits: `${hits.length}/${EXPECT.length}`, missed: EXPECT.filter((e) => !hits.includes(e)) };
        console.log(JSON.stringify(out[`scale${scale}-${n}`], null, 1));
      });
});
