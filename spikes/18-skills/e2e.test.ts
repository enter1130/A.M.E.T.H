// 技術驗證 18 第 3 段：用正式程式碼（09 §17 步驟 2～3）跑一次「存好的 Skill → 送出 → gemma 用 Skill」
// 不碰 App：Skill 存在暫存資料夾（Main 的 SkillStore）、對話用暫存的資料庫（Agent 的 MastraService）；公司的 gemma 2 次
// 執行：在專案根目錄 npx vitest run --config spikes/18-skills/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { SkillStore } from '../../apps/desktop/src/main/store/skills.js';

it('存好的 Skill → gemma 自己挑、打 / 指定', { timeout: 240_000 }, async () => {
  const env = Object.fromEntries(
    fs
      .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]),
  );
  let url = String(env.MODEL_URL).replace(/\/+$/, '');
  if (!/\/v1$/.test(url)) url += '/v1';
  const llm: LlmConfig = { kind: 'openai-compatible', providerName: '公司', model: String(env.MODEL_ID), url, apiKey: String(env.API_KEY), vision: false, reasoning: false };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-e2e-'));
  try {
    // Main：用正式的存放存兩個 Skill
    const store = new SkillStore(path.join(tmp, 'skills'));
    const weekly = store.save({
      name: '整理週報',
      description: '使用者要寫週報、整理這週做了什麼時使用',
      instructions: '1. 依「本週完成」「進行中」「下週計畫」三段整理，每段用條列。\n2. 格式照參考檔 範本.md。',
      fields: [],
      references: [{ file: '範本.md', text: '## 本週完成\n- …\n## 進行中\n- …\n## 下週計畫\n- …\n需要協助：…' }],
    });
    const quote = store.save({
      name: '報價單計算',
      description: '使用者要算報價單的總金額、稅額時使用',
      instructions: '小計加總後加 5% 營業稅，四捨五入到整數，用 NT$ 表示。',
      fields: [],
      references: [],
    });
    const paths = store.paths([weekly, quote]);

    // Agent：正式的 MastraService，跟 App 一樣經過 ChatQueue
    const svc = new MastraService({ dataDir: path.join(tmp, 'data') });
    const events: ChatEvent[] = [];
    const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), { runner: svc.runner, describe: () => ({ provider: 'x', model: 'x' }) });
    const send = async (text: string, over: Partial<AgentChatSendArgs> = {}) => {
      const r = q.send({ text, resourceId: 'e2e', llm, maxSteps: 6, nickname: '', folders: [], appDataDir: tmp, skills: paths, ...over } as AgentChatSendArgs);
      for (let i = 0; i < 2400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
      const ev = events.filter((e) => e.runId === r.runId);
      const tools = ev.flatMap((e) => (e.type === 'toolCall' ? [`${e.toolName}(${JSON.stringify(e.args).slice(0, 40)})`] : []));
      const answer = ev.map((e) => (e.type === 'text' ? e.text : '')).join('').replace(/\s+/g, ' ');
      console.log(`\n問：${text}${over.skill ? `（指定 ${over.skill.name}）` : ''}\n  工具：${tools.join(' → ') || '（沒有）'}\n  回答：${answer.slice(0, 180)}`);
      return { tools, answer };
    };

    const a = await send('幫我整理這週的週報：完成了報價系統上線、修了兩個登入的 bug；還在做客戶 B 的需求；下週要準備展示會。');
    const b = await send('品項 A 12,000、品項 B 3,500、運費 800', { skill: { id: quote, name: '報價單計算' } });

    expect(a.tools.some((t) => t.startsWith(`skill(`) && t.includes(weekly))).toBe(true);
    expect(b.tools.some((t) => t.startsWith(`skill(`) && t.includes(quote))).toBe(true);
    expect(b.answer).toMatch(/17,?115/);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* 資料庫檔案在 Windows 可能還開著，留給系統清 */
    }
  }
});
