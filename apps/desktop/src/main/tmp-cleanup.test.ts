// tmp/mcp 清理的測試：暫時資料夾
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '@projecta/shared';
import { cleanOldFiles } from './tmp-cleanup.js';

let dir: string;
const now = Date.now();
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmpclean-'));
});
/** 建檔案，修改時間是幾天前 */
const file = (rel: string, daysAgo: number) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'x');
  const t = new Date(now - daysAgo * DAY_MS);
  fs.utimesSync(p, t, t);
  return p;
};
const age = (rel: string, daysAgo: number) => {
  const t = new Date(now - daysAgo * DAY_MS);
  fs.utimesSync(path.join(dir, rel), t, t);
};
const exists = (rel: string) => fs.existsSync(path.join(dir, rel));

describe('tmp/mcp 清理', () => {
  it('超過 7 天的檔案刪掉（含點開頭的資料夾），新的留著', async () => {
    file('playwright/.playwright-mcp/page-old.png', 8);
    file('playwright/.playwright-mcp/page-new.yml', 1);
    file('playwright/old.png', 30);
    file('other/cache.db', 2);
    expect(await cleanOldFiles(dir, 7 * DAY_MS, now)).toBe(2);
    expect(exists('playwright/.playwright-mcp/page-old.png')).toBe(false);
    expect(exists('playwright/old.png')).toBe(false);
    expect(exists('playwright/.playwright-mcp/page-new.yml')).toBe(true);
    expect(exists('other/cache.db')).toBe(true);
  });

  it('舊的空資料夾刪掉；第一層（每個伺服器的工作資料夾）留著；剛建的空資料夾留著', async () => {
    file('playwright/Downloads/測試資料夾/a.png', 10);
    age('playwright/Downloads/測試資料夾', 10);
    age('playwright/Downloads', 10);
    fs.mkdirSync(path.join(dir, 'playwright', 'fresh'));
    age('playwright', 10);
    await cleanOldFiles(dir, 7 * DAY_MS, now);
    expect(exists('playwright/Downloads')).toBe(false);
    expect(exists('playwright/fresh')).toBe(true);
    expect(exists('playwright')).toBe(true);
  });

  it('還有新檔案的舊資料夾不刪', async () => {
    file('playwright/sub/old.png', 10);
    file('playwright/sub/new.png', 1);
    age('playwright/sub', 10);
    await cleanOldFiles(dir, 7 * DAY_MS, now);
    expect(exists('playwright/sub/new.png')).toBe(true);
    expect(exists('playwright/sub/old.png')).toBe(false);
  });

  it('資料夾不存在：不報錯、刪 0 個', async () => {
    expect(await cleanOldFiles(path.join(dir, 'nope'), 7 * DAY_MS, now)).toBe(0);
  });
});
