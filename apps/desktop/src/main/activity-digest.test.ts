// 電腦使用習慣：每天、每週整理（09 §16 決定 ①④⑤）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ActivitySettings, LlmConfig } from '@projecta/shared';
import { ActivityCollector, type Foreground } from './activity.js';
import { ActivityDigest } from './activity-digest.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const at = (s: string) => new Date(s).getTime();
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;

function setup(o: { llmError?: string; failSummarize?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
  dirs.push(dir);
  const clock = { now: at('2026-11-30T09:00:00') };
  const fg: { w: Foreground | null } = { w: { app: 'Code', title: 'mcp.ts - projectA - Visual Studio Code', pid: 1 } };
  const collector = new ActivityCollector({
    dir,
    read: () => fg.w,
    idleSec: () => 0,
    ownPids: () => new Set(),
    keywords: () => [],
    now: () => clock.now,
  });
  const settings: ActivitySettings = { enabled: true, profileId: 'p1', time: '18:00', keywords: [] };
  const calls: { kind: string; input: string }[] = [];
  const memory: { habits: string[]; recent: string[] }[] = [];
  const digest = new ActivityDigest({
    dir,
    collector,
    settings: () => settings,
    llm: () => {
      if (o.llmError) throw new Error(o.llmError);
      return { model: 'm' } as LlmConfig;
    },
    summarize: async (_l, kind, input) => {
      calls.push({ kind, input });
      if (o.failSummarize) throw new Error('伺服器沒有回應');
      return kind === 'day' ? `做了第 ${calls.length} 件事` : '- 常用 VS Code\n- 用 Teams 開會\n說明文字';
    },
    writeMemory: async (_r, habits, recent) => {
      memory.push({ habits, recent });
    },
    log,
    now: () => clock.now,
  });
  const work = (ticks = 50) => {
    for (let i = 0; i < ticks; i++) collector.tick();
    collector.flush();
  };
  return { digest, collector, clock, calls, memory, settings, work };
}

describe('電腦使用習慣：每天整理', () => {
  it('到了整理時間才整理今天的；整理完刪掉統計，寫進「最近在做什麼」', async () => {
    const t = setup();
    t.work();
    expect(t.digest.isDue()).toBe(false);
    t.clock.now = at('2026-11-30T18:00:30');
    expect(t.digest.isDue()).toBe(true);
    await t.digest.run();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.input).toContain('mcp.ts - projectA');
    expect(t.collector.days()).toEqual([]);
    expect(t.memory.at(-1)).toEqual({ habits: [], recent: ['11/30：做了第 1 件事'] });
    expect(t.digest.isDue()).toBe(false);
    expect(t.digest.state().lastOk).toBe(t.clock.now);
  });

  it('整理之後收集到的：下次整理時附上「這天稍早的摘要」，合併成整天的，不會蓋掉', async () => {
    const t = setup();
    t.work();
    t.clock.now = at('2026-11-30T18:00:30');
    await t.digest.run();
    t.clock.now = at('2026-11-30T20:00:00');
    t.work();
    t.clock.now = at('2026-12-01T18:01:00');
    await t.digest.run();
    expect(t.calls[1]!.input).toContain('這天稍早已經整理過：做了第 1 件事');
    expect(t.memory.at(-1)!.recent).toEqual(['11/30：做了第 2 件事']);
  });

  it('電腦沒開錯過了：開機時補整理前幾天的，最多 3 天，更早的直接刪掉（決定 ④）', async () => {
    const t = setup();
    for (const d of ['2026-11-24', '2026-11-28', '2026-11-29']) {
      t.clock.now = at(`${d}T10:00:00`);
      t.work(5);
    }
    t.clock.now = at('2026-11-30T09:00:00');
    expect(t.digest.isDue()).toBe(true);
    await t.digest.run();
    expect(t.calls.map((c) => c.input.slice(0, 13))).toEqual(['日期：2026-11-28', '日期：2026-11-29']);
    expect(t.collector.days()).toEqual([]);
  });

  it('沒有設定模型、模型出錯：統計留著，狀態記下原因（決定 ⑤）', async () => {
    const a = setup({ llmError: '還沒設定 LLM' });
    a.work();
    a.clock.now = at('2026-11-30T18:01:00');
    await a.digest.run();
    expect(a.collector.days()).toEqual(['2026-11-30']);
    expect(a.digest.state().lastError?.message).toBe('還沒設定 LLM');

    const b = setup({ failSummarize: true });
    b.work();
    b.clock.now = at('2026-11-30T18:01:00');
    await b.digest.run();
    expect(b.collector.days()).toEqual(['2026-11-30']);
    expect(b.digest.state().lastError?.message).toBe('伺服器沒有回應');
    expect(b.memory).toEqual([]);
  });

  it('關掉開關：不整理', async () => {
    const t = setup();
    t.work();
    t.settings.enabled = false;
    t.clock.now = at('2026-11-30T18:01:00');
    expect(t.digest.isDue()).toBe(false);
    await t.digest.run();
    expect(t.calls).toEqual([]);
  });
});

describe('電腦使用習慣：每週整理長期習慣（決定 ①）', () => {
  it('滿 5 天的摘要才整理；只取條列、最多 5 條；寫進「電腦使用習慣」；一週內不再整理', async () => {
    const t = setup();
    for (let i = 0; i < 6; i++) {
      const day = `2026-12-0${i + 1}`;
      t.clock.now = at(`${day}T10:00:00`);
      t.work(5);
      t.clock.now = at(`${day}T18:01:00`);
      await t.digest.run();
    }
    const weekly = t.calls.filter((c) => c.kind === 'week');
    expect(weekly).toHaveLength(1);
    expect(weekly[0]!.input.split('\n')).toHaveLength(5);
    expect(t.memory.at(-1)!.habits).toEqual(['常用 VS Code', '用 Teams 開會']);
    expect(t.memory.at(-1)!.recent).toHaveLength(3);
  });
});
