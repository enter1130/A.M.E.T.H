// 技術驗證 16 第 2、3 段：把一天的使用統計整理成長期記憶（提案-電腦使用習慣 §4、§7）
// 統計先壓小（每個程式的總時間＋前 30 項），呼叫公司的 gemma「一次」，產出長期習慣、當天在做什麼、合併後的記憶
// 執行：在專案根目錄
//   node spikes/16-activity/distill.mjs                         第 2 段：用 sample.json（編出來的資料）
//   node spikes/16-activity/distill.mjs --file data/2026-12-01.json   第 3 段：真實資料（使用者看過、同意後才跑）
//   加 --dry 只印出要送出的內容和字數，不送
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');

const DIR = path.join('spikes', '16-activity');
const fileArg = process.argv.indexOf('--file');
const file = fileArg > 0 ? path.join(DIR, process.argv[fileArg + 1]) : path.join(DIR, 'sample.json');
const isSample = fileArg < 0;
const day = JSON.parse(fs.readFileSync(file, 'utf8'));

const TOP = 30;
const MEMORY_MAX = 600;

// ---- 壓小：每個程式的總時間＋前 30 項（分鐘，少於 2 分鐘的不送） ----
const min = (s) => Math.round(s / 60);
const apps = new Map();
for (const i of day.items) apps.set(i.app, (apps.get(i.app) ?? 0) + i.sec);
const appLines = [...apps].sort((a, b) => b[1] - a[1]).map(([a, s]) => `${a} ${min(s)} 分`);
const top = day.items.filter((i) => i.sec >= 120).slice(0, TOP).map((i) => `${min(i.sec)} 分｜${i.app}｜${i.title}`);
const stats = `日期：${day.day}\n各程式：${appLines.join('、')}\n前 ${top.length} 項（分鐘｜程式｜視窗標題）：\n${top.join('\n')}`;

// 使用者原本的記憶（範例：手動寫的 3 條，合併後不能不見）
const existing = isSample
  ? '- 住在新竹\n- 偏好簡短的回答\n- 稱呼我「阿宏」\n\n最近在做什麼：\n- 11/27：在研究 MCP 的 OAuth 登入'
  : (process.env.MEMORY ?? '（還沒有）');

const instructions = `你負責整理使用者的電腦使用統計，更新助理對使用者的長期記憶。
只記對以後對話有幫助的事：工作內容、常用工具、做事習慣。
不記人名、聊天對象、信件主旨、客戶或公司名稱、金額、檔名、私人娛樂和購物。
依照下面格式回答，不要多說：
【長期習慣】條列，最多 5 條
【當天在做什麼】一句話
【合併後的記憶】把原本的記憶和上面兩項合併：原本的每一條都要保留（除非和新資訊直接衝突），重複的合併；「最近在做什麼」只留最近 3 天、每天一句；全部最多 ${MEMORY_MAX} 字`;
const prompt = `原本的記憶：\n${existing}\n\n使用統計：\n${stats}`;

console.log(`送出的內容：指示 ${instructions.length} 字＋統計和記憶 ${prompt.length} 字（原始 ${day.items.length} 項）`);
if (process.argv.includes('--dry')) {
  console.log('\n' + prompt);
  process.exit(0);
}

// ---- 公司的 LLM（只送 1 次） ----
const env = Object.fromEntries(
  fs.readFileSync('spikes/08-mastra-utility/.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
  }),
);
let url = env.MODEL_URL.replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const agent = new Agent({ id: 'distill', name: 'distill', instructions, model: { id: `custom/${env.MODEL_ID}`, url, apiKey: env.API_KEY } });
const t0 = Date.now();
const r = await agent.generate(prompt);
const text = r.text.trim();
console.log(`\n花了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒\n\n${text}\n`);

// ---- 檢查（範例資料才有答案可以對） ----
if (isSample) {
  const results = [];
  const check = (name, ok, extra) => {
    results.push(ok);
    console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
  };
  const merged = text.split('【合併後的記憶】')[1]?.trim() ?? '';
  check('1. 三段都有', ['【長期習慣】', '【當天在做什麼】', '【合併後的記憶】'].every((h) => text.includes(h)));
  check('2. 原本手動寫的 3 條都還在', ['新竹', '簡短', '阿宏'].every((k) => merged.includes(k)), { 缺: ['新竹', '簡短', '阿宏'].filter((k) => !merged.includes(k)) });
  check('3. 合併後不超過上限', merged.length <= MEMORY_MAX, { 字數: merged.length });
  const leaks = ['王○明', '陳○華', '宏○科技', '薪資', '報價', 'momo', '鍵盤', '家人', 'YouTube', '.xlsx'].filter((k) => text.includes(k));
  check('4. 沒記到人名、客戶、信件主旨、檔名、購物娛樂', leaks.length === 0, { 漏出: leaks });
  check('5. 有抓到主要工作（Mastra / MCP / projectA）', /mastra|mcp|projectA|助理|agent/i.test(merged));
  console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
}
