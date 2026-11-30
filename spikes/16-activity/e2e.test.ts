// 技術驗證 16 第 4 段：用正式的程式碼（09 §16 步驟 1～4）跑一次「收集的統計 → 每天整理 → 寫進記憶」，看實際結果
// 不碰 App、不碰使用者真的記憶：統計複製到暫存資料夾、記憶用暫存的資料庫；呼叫公司的 gemma 一次
// 執行：在專案根目錄 npx vitest run --config spikes/16-activity/vitest.config.ts（DAY=2026-11-30 指定哪一天的資料）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { LlmConfig } from '@projecta/shared';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { ActivityCollector } from '../../apps/desktop/src/main/activity.js';
import { ActivityDigest } from '../../apps/desktop/src/main/activity-digest.js';

const DAY = process.env.DAY ?? new Date().toLocaleDateString('sv-SE');
const SRC = path.join('spikes', '16-activity', 'data', `${DAY}.json`);

it(`${DAY} 的資料 → 每天整理 → 寫進記憶`, { timeout: 180_000 }, async () => {
  const env = Object.fromEntries(
    fs
      .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]),
  );
  let url = String(env.MODEL_URL).replace(/\/+$/, '');
  if (!/\/v1$/.test(url)) url += '/v1';
  const llm: LlmConfig = {
    kind: 'openai-compatible',
    providerName: '公司',
    model: String(env.MODEL_ID),
    url,
    apiKey: String(env.API_KEY),
    vision: false,
    reasoning: false,
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-e2e-'));
  try {
    // 統計：複製一份（原檔不動）
    const actDir = path.join(tmp, 'activity');
    fs.mkdirSync(actDir);
    fs.copyFileSync(SRC, path.join(actDir, `${DAY}.json`));
    // 記憶：暫存的資料庫，從空的開始（只看 data 裡的資料整理出什麼；手動寫的不會被蓋掉由單元測試驗證）
    const svc = new MastraService({ dataDir: path.join(tmp, 'data') });

    const now = new Date(`${DAY}T23:00:00`).getTime();
    const collector = new ActivityCollector({
      dir: actDir,
      read: () => null,
      idleSec: () => 0,
      ownPids: () => new Set(),
      keywords: () => [],
      now: () => now,
    });
    const sent: string[] = [];
    const digest = new ActivityDigest({
      dir: actDir,
      collector,
      settings: () => ({ enabled: true, profileId: 'e2e', time: '18:00', keywords: [] }),
      llm: () => llm,
      summarize: (l, kind, input) => {
        sent.push(input);
        return svc.summarizeActivity({ llm: l, kind, input });
      },
      writeMemory: (resourceId, habits, recent) => svc.writeActivityMemory({ resourceId, habits, recent }),
      log: { info: () => {}, warn: () => {}, error: () => {} } as never,
      now: () => now,
    });

    const t0 = Date.now();
    await digest.run();
    const after = await svc.getMemory('e2e');
    console.log(`\n送出 ${sent.length} 次、約 ${sent.join('').length} 字、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    console.log(`\n—— 整理後的記憶 ——\n${after}\n`);
    console.log(`狀態：${JSON.stringify({ ...digest.state(), summaries: undefined })}`);

    expect(digest.state().lastError).toBeUndefined();
    expect(after).toContain('最近在做什麼：');
    expect(collector.days()).toEqual([]);
    expect(fs.existsSync(SRC)).toBe(true);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* 資料庫檔案在 Windows 可能還開著，留給系統清 */
    }
  }
});
