// 技術驗證 50：依序啟動 Electron 五次（每次都是新的程序，像 App 重開），結果寫進 out.json
// 用法（專案根目錄）：node spikes/50-safestorage-async/run.cjs
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const electron = require('electron'); // 從 node 載入時是執行檔路徑

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike50-'));
const results = [];
for (const mode of ['sync-enc', 'async-dec', 'async-enc', 'sync-dec', 'async-bad']) {
  const r = spawnSync(electron, [path.join(__dirname, 'main.cjs'), dir, mode], { encoding: 'utf8', timeout: 60_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  results.push(line ? JSON.parse(line.slice(7)) : { mode, error: 'no result', stderr: (r.stderr || '').slice(-300) });
}
fs.rmSync(dir, { recursive: true, force: true });
fs.writeFileSync(path.join(__dirname, 'out.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
