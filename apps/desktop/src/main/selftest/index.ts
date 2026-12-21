// 自動測試（--selftest）：跑一遍完成條件（docs/09 §5 第 1 階段、§6 第 2a 階段），開發模式和打包後都要通過
// 從畫面這端透過 window.<介面名稱> 操作，驗證「畫面 → preload → Main → Agent → Mastra → LLM → 事件回到畫面」整條路
// LLM 用本機的假伺服器（不連外部）。分兩次啟動：第一次（--selftest）清空測試資料夾後跑全部；
// 最後自己再開一次 App（--selftest-restart），檢查重開後對話、Key、設定都還在
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { type Ctx, KEY, wait, BROKEN_CONFIG, tools } from './common.js';
import { phaseMain, phaseRestart } from './chat.js';
import { startFakeLlm } from '@projecta/shared/testing';

interface Result {
  name: string;
  ok: boolean;
  detail?: unknown;
}

export async function runSelftest(ctx: Ctx): Promise<boolean> {
  const restart = process.argv.includes('--selftest-restart');
  const R: Result[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => {
    R.push({ name, ok, detail });
    console.log(ok ? '✔' : '✘', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
  };
  const llm = await startFakeLlm({ key: KEY, models: ['fake-model', 'other-model'] });
  try {
    const t = tools(ctx);
    await t.ready();
    if (restart) await phaseRestart(ctx, t, check, llm.url);
    else await phaseMain(ctx, t, check, llm);
  } catch (err) {
    check('測試中斷', false, String((err as Error)?.stack ?? err));
  } finally {
    await llm.close();
  }

  const file = path.join(ctx.userData, restart ? 'selftest-restart.json' : 'selftest.json');
  fs.writeFileSync(
    file,
    JSON.stringify(
      { when: new Date().toISOString(), packaged: app.isPackaged, electron: process.versions.electron, results: R },
      null,
      2,
    ),
  );
  console.log('結果寫到', file);
  let ok = R.every((r) => r.ok);

  // 第一次跑完：停掉 Agent（關掉資料庫）後，自己再開一次 App 檢查「重開後還在」
  if (!restart) {
    ctx.host.stop();
    await wait(1_000);
    // 設定檔讀不出來（08 §2）：重開前把 MCP 的設定檔寫壞，重開後檢查原檔改名留著、跳通知（重開後的其他檢查用不到 MCP）
    fs.writeFileSync(path.join(ctx.userData, 'mcp.json'), BROKEN_CONFIG);
    const args = [...process.argv.slice(1).filter((a) => a !== '--selftest'), '--selftest-restart'];
    console.log('── 重新開啟 App，檢查重開後還在 ──');
    const code = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, args, { stdio: 'inherit' });
      child.on('exit', (c) => resolve(c ?? 1));
    });
    ok = ok && code === 0;
  }
  return ok;
}
