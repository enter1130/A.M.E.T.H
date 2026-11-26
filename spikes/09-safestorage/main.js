// 技術驗證 #9：safeStorage 加密、解密 API Key
// 用法（都會把結果印出來並寫到使用者資料夾的 selftest-<階段>.json）：
//   electron . --phase=write              加密幾組測試字串，存成 secrets.bin
//   electron . --phase=read               重新啟動後讀 secrets.bin 解密，比對內容
//   electron . --phase=foreign            換一個使用者資料夾（模擬別的電腦或帳號的 App），解同一個檔案
//   electron . --phase=tamper             檔案內容被改壞時，解密要失敗但程式不能當掉
const { app, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const arg = (k) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1];
const PHASE = arg('phase') || 'write';
// 共用的測試檔放在固定位置（模擬「把 secrets.bin 複製到別處」）
const SHARED = path.join(app.getPath('temp'), 'projecta-spike09-secrets.bin');
if (PHASE === 'foreign') app.setPath('userData', path.join(app.getPath('appData'), 'spike09-別的使用者'));

// 測試字串：一般 Key、很長的 Key、中文、空字串
const SAMPLES = {
  anthropic: 'sk-ant-api03-' + 'x'.repeat(95) + '-AbC',
  long: 'k'.repeat(4096),
  chinese: '測試用的密碼：個人專案 🔑',
  empty: '',
};

app.whenReady().then(() => {
  const R = [];
  const check = (name, ok, detail) => { R.push({ name, ok, detail }); console.log(ok ? '✔' : '✘', name, detail === undefined ? '' : JSON.stringify(detail)); };
  try {
    check('isEncryptionAvailable() 為 true', safeStorage.isEncryptionAvailable());

    if (PHASE === 'write') {
      const enc = {};
      for (const [k, v] of Object.entries(SAMPLES)) enc[k] = safeStorage.encryptString(v).toString('base64');
      const plainLeak = Object.values(enc).some((b64) => Buffer.from(b64, 'base64').toString('latin1').includes('sk-ant-api03'));
      check('加密後的內容看不到原文', !plainLeak);
      fs.writeFileSync(SHARED, JSON.stringify(enc));
      const back = Object.fromEntries(Object.entries(enc).map(([k, b]) => [k, safeStorage.decryptString(Buffer.from(b, 'base64'))]));
      check('同一次執行裡加密再解密，內容一樣', Object.keys(SAMPLES).every((k) => back[k] === SAMPLES[k]));
      check('存成檔案', fs.existsSync(SHARED), { file: SHARED, bytes: fs.statSync(SHARED).size });
    }

    if (PHASE === 'read' || PHASE === 'foreign') {
      const enc = JSON.parse(fs.readFileSync(SHARED, 'utf8'));
      const res = {};
      for (const [k, b] of Object.entries(enc)) {
        try { res[k] = safeStorage.decryptString(Buffer.from(b, 'base64')) === SAMPLES[k] ? '一樣' : '不一樣'; }
        catch (e) { res[k] = '解不開：' + String(e.message || e).slice(0, 80); }
      }
      const allSame = Object.values(res).every((x) => x === '一樣');
      if (PHASE === 'read') check('重新啟動後解密，內容一樣', allSame, res);
      else check('換一個使用者資料夾解密（記錄結果，不論成功或失敗程式都沒當掉）', true, { userData: app.getPath('userData'), 結果: res, 解得開: allSame });
    }

    if (PHASE === 'tamper') {
      const enc = JSON.parse(fs.readFileSync(SHARED, 'utf8'));
      const buf = Buffer.from(enc.anthropic, 'base64');
      buf[buf.length - 5] ^= 0xff; // 改壞一個位元組
      let r;
      try { r = '解得開：' + (safeStorage.decryptString(buf) === SAMPLES.anthropic); } catch (e) { r = '解不開（有丟出錯誤，可以接住）：' + String(e.message || e).slice(0, 80); }
      check('檔案被改壞時解密失敗，而且程式沒有當掉', r.startsWith('解不開'), r);
      let r2;
      try { safeStorage.decryptString(Buffer.from('這不是加密過的內容')); r2 = '沒有錯誤'; } catch (e) { r2 = '解不開：' + String(e.message || e).slice(0, 80); }
      check('亂寫的內容解密失敗，而且程式沒有當掉', r2.startsWith('解不開'), r2);
    }
  } catch (err) {
    check('測試中斷', false, String(err.stack || err));
  }
  const out = { phase: PHASE, when: new Date().toISOString(), packaged: app.isPackaged, electron: process.versions.electron, userData: app.getPath('userData'), results: R };
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(path.join(app.getPath('userData'), 'selftest-' + PHASE + '.json'), JSON.stringify(out, null, 2));
  // 結束方式：--exit=quit 正常結束（預設）；--exit=force 用 app.exit() 強制結束（模擬當掉）；--wait=秒數 先等再結束
  const code = R.every((x) => x.ok) ? 0 : 1;
  const wait = Number(arg('wait') || 0) * 1000;
  if (arg('exit') === 'sync') app.exit(code);
  setTimeout(() => { if (arg('exit') === 'force') app.exit(code); else { process.exitCode = code; app.quit(); } }, wait);
});
