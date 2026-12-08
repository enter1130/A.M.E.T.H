// 技術驗證 50：Electron 主程序，一次做一件事（由 run.cjs 用不同參數啟動好幾次，模擬 App 重開）
// 用法：electron main.cjs <資料夾> <模式>
//   sync-enc   同步版加密（現在 App 的寫法），存進 data.json 的 sync
//   async-dec  非同步版解密 sync 那筆（換版後第一次開 App）
//   async-enc  非同步版加密，存進 async
//   sync-dec   同步版解密 async 那筆（裝回舊版 App 時）
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const [dir, mode] = process.argv.slice(-2);
app.setPath('userData', path.join(dir, 'userData'));
const file = path.join(dir, 'data.json');
const SECRET = 'sk-test-機密-123';

app.whenReady().then(async () => {
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const out = { mode };
  try {
    if (mode === 'sync-enc') {
      out.available = safeStorage.isEncryptionAvailable();
      data.sync = safeStorage.encryptString(SECRET).toString('base64');
    } else if (mode === 'async-dec') {
      out.available = await safeStorage.isAsyncEncryptionAvailable();
      const r = await safeStorage.decryptStringAsync(Buffer.from(data.sync, 'base64'));
      out.ok = r.result === SECRET;
      out.shouldReEncrypt = r.shouldReEncrypt;
    } else if (mode === 'async-enc') {
      out.available = await safeStorage.isAsyncEncryptionAvailable();
      const buf = await safeStorage.encryptStringAsync(SECRET);
      data.async = buf.toString('base64');
      out.sameAsSyncPrefix = buf.subarray(0, 3).toString() === Buffer.from(data.sync, 'base64').subarray(0, 3).toString();
      out.prefix = buf.subarray(0, 3).toString();
    } else if (mode === 'sync-dec') {
      out.available = safeStorage.isEncryptionAvailable();
      out.ok = safeStorage.decryptString(Buffer.from(data.async, 'base64')) === SECRET;
    } else if (mode === 'async-bad') {
      // 壞掉的資料：非同步版會不會丟錯（App 靠丟錯判斷「永久解不開」）
      try {
        await safeStorage.decryptStringAsync(Buffer.from('v10' + 'x'.repeat(40)));
        out.threw = false;
      } catch (e) {
        out.threw = true;
        out.error = String(e.message).slice(0, 120);
      }
    }
  } catch (e) {
    out.error = String(e && e.message);
  }
  fs.writeFileSync(file, JSON.stringify(data));
  process.stdout.write('RESULT ' + JSON.stringify(out) + '\n');
  app.quit();
});
