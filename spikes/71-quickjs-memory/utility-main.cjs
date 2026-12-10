// 技術驗證 71：在 Electron 的 utilityProcess（App 的 Agent 程序就是這一種）裡跑 shape.mjs
// 跑法：node_modules\electron\dist\electron.exe spikes\71-quickjs-memory\utility-main.cjs
// 資料夾用暫存的，不碰 App 的資料。
const { app, utilityProcess } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'spike71-'));
app.setPath('userData', temp);
app.disableHardwareAcceleration();

// [記憶體 MB（0 = 預設）, 項目, 數量]
const cases = [
  [0, 'idle', 0],
  [512, 'idle', 0],
  [0, 'rows', 2000],
  [0, 'rows', 5000],
  [0, 'rows', 20000],
  [512, 'rows', 2000],
  [512, 'rows', 20000],
  [512, 'rows', 100000],
  [512, 'rows', 300000],
  [512, 'flat', 100],
  [512, 'flat', 200],
];

app.whenReady().then(async () => {
  const out = { electron: process.versions.electron, node: process.versions.node, 項目: [] };
  for (const [mem, what, n] of cases) {
    const item = await new Promise((resolve) => {
      let text = '';
      const child = utilityProcess.fork(path.join(__dirname, 'shape.mjs'), [mem, what, n].map(String), { stdio: 'pipe' });
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      const timer = setTimeout(() => child.kill(), 120000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        const line = text.split('\n').find((l) => l.startsWith('RESULT '));
        resolve({
          記憶體: mem ? `固定 ${mem} MB` : '預設（會長大）',
          項目: what === 'rows' ? `工具回傳 ${n} 列物件` : what === 'flat' ? `程式配置 ${n} MB` : '只建立模組',
          ...(line ? JSON.parse(line.slice(7)) : { 程序: `結束碼 ${code}`, 輸出: text.slice(0, 200) }),
        });
      });
    });
    out.項目.push(item);
    console.log(JSON.stringify(item));
  }
  fs.writeFileSync(path.join(__dirname, 'out-utility.json'), JSON.stringify(out, null, 2) + '\n');
  app.quit();
});
// Electron 結束後才刪得掉自己的資料夾
app.on('quit', () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
