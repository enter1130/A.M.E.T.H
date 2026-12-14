// 技術驗證 74：長合約的 PDF。officeparser 轉 PDF 要另外裝 puppeteer（或 pdf-lib 沒有中文字型），
// 改用專案本來就有的 Electron 印成 PDF（系統字型，不另外下載）。
// 執行（專案根目錄）：npx electron spikes/74-attachment-originals/make-pdf.cjs <契約.md> <輸出.pdf>
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

const [md, out] = process.argv.slice(-2);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html =
  '<meta charset="utf-8"><style>body{font-family:"Microsoft JhengHei",sans-serif;font-size:11pt;line-height:1.6}</style>' +
  fs
    .readFileSync(md, 'utf8')
    .split(/\n/)
    .map((l) => (l.startsWith('# ') ? `<h1>${esc(l.slice(2))}</h1>` : l.startsWith('## ') ? `<h2>${esc(l.slice(3))}</h2>` : l ? `<p>${esc(l)}</p>` : ''))
    .join('');

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  fs.writeFileSync(out, await w.webContents.printToPDF({ pageSize: 'A4' }));
  app.quit();
});
