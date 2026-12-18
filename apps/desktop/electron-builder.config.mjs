// 打包設定：名稱和 App ID 從產品設定讀，不寫死
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const product = JSON.parse(readFileSync(new URL('../../packages/shared/src/product.json', import.meta.url), 'utf8'));

// 解除安裝時問要不要刪資料（09 §11、08 §2）：資料夾是我們自己指定的（product.json 的 dataDir），
// 打包工具內建的「刪資料」刪的是另一個名字的資料夾，所以自己寫一段 NSIS。
// 預設「否」；更新版本（安裝新版時在背景移除舊版）和安靜解除安裝不問、不刪。
// 資料夾名稱從 product.json 帶進去，所以每次打包時產生（放在 out/，不進版本控制）
const uninstallNsh = new URL('./out/uninstall.nsh', import.meta.url);
mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
writeFileSync(
  uninstallNsh,
  '\ufeff' +
    [
      '!macro customUnInstall',
      '  ${ifNot} ${isUpdated}',
      '  ${AndIfNot} ${Silent}',
      `    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "要一併刪除對話、設定、API Key 和助理的資料夾（助理存的檔案）嗎？$\\r$\\n$\\r$\\n刪除後無法復原。選「否」會保留在：$\\r$\\n$APPDATA\\${product.dataDir}" /SD IDNO IDNO keepUserData`,
      `      RMDir /r "$APPDATA\\${product.dataDir}"`,
      '    keepUserData:',
      '  ${endIf}',
      '!macroend',
      '',
    ].join('\r\n'),
);

// Visual C++ 執行階段（09 §11，2026-12-07 Sandbox 實測）：libsql 的原生檔要 vcruntime140.dll，
// Electron 沒附、全新的 Windows 也沒有，少了 Agent 一啟動就結束。照微軟的 app-local 部署放在 Ameth.exe 旁邊和 libsql 的原生檔旁邊（見下面 extraFiles）。
// 打包時從這台電腦的系統資料夾複製（微軟簽章的檔案），不放進版本控制
const vcruntimeDir = new URL('./out/vcruntime/', import.meta.url);
if (process.platform === 'win32') {
  const src = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'vcruntime140.dll');
  if (!existsSync(src)) throw new Error(`找不到 ${src}：請先安裝 Visual C++ 可轉散發套件（x64）再打包`);
  mkdirSync(vcruntimeDir, { recursive: true });
  copyFileSync(src, new URL('vcruntime140.dll', vcruntimeDir));
}

/** @type {import('electron-builder').Configuration} */
export default {
  appId: product.appId,
  productName: product.name,
  directories: { output: 'release' },
  files: [
    'out/**',
    'package.json',
    '!out/uninstall.nsh',
    '!out/vcruntime/**',
    // officeparser（Office 檔轉文字，技術驗證 59）用不到的：OCR（tesseract.js，App 不開 ocr，用到才載入）和瀏覽器版的打包檔，約 80 MB
    '!**/node_modules/tesseract.js/**',
    '!**/node_modules/tesseract.js-core/**',
    '!**/node_modules/officeparser/dist/*browser*',
    // 計算（Code mode，@mastra/quickjs，技術驗證 62）：只用 release-sync 版的 QuickJS；其他版的 wasm 用到才載入（約 9 MB）。
    // 拿掉型別用 Node 內建的（packages/tools 的 table.ts），預設的 ts-blank-space 和它帶的 TypeScript 用不到（約 23 MB）
    '!**/node_modules/@jitl/quickjs-wasmfile-debug-*/dist/*.wasm',
    '!**/node_modules/@jitl/quickjs-wasmfile-release-asyncify/dist/*.wasm',
    '!**/node_modules/ts-blank-space/**',
  ],
  asar: true,
  // 原生檔要放在 asar 外面才載得進來：
  // libsql 照技術驗證 #8；koffi（全螢幕偵測）的原生檔不在 koffi 套件裡，在選用套件 @koromix/koffi-<平台> 裡（2026-11-27 查到）
  asarUnpack: ['**/*.node', '**/node_modules/@koromix/**'],
  // pdf.js 的 CMap 檔：字型沒內嵌的中文 PDF 要用（spikes/12）；Main 用 process.resourcesPath/pdf-cmaps 交給 Agent
  // 系統匣圖示（09 §9 決定 ④）：Main 用 process.resourcesPath/tray 讀
  // 圖示都由 scripts/make-icons.mjs 產生（09 §11 決定 ④、mockup UI-09）
  extraResources: [
    { from: '../../node_modules/pdfjs-dist/cmaps', to: 'pdf-cmaps' },
    { from: 'resources', to: 'tray', filter: ['tray*.png'] },
    // 內建的造型包（09 §22）：Main 用 process.resourcesPath/skins 讀（icon.png 是參考用的大圖，不用帶）
    { from: 'skins', to: 'skins', filter: ['**/*', '!**/icon.png', '!**/icon*.svg', '!README.md'] },
  ],
  win: {
    target: ['nsis'],
    icon: 'resources/icon.ico',
    // 2026-12-09 Sandbox 實測 0.1.1：只放在 Ameth.exe 旁邊，Agent 載 libsql 的原生檔時找不到（The specified module could not be found；
    // 0.1.0 沒有這個問題，之間 libsql 沒換版本、Electron 45.5 → 45.6，原因沒查到底）；也放在原生檔旁邊（Windows 載入原生檔時會先找它自己的資料夾），Sandbox 的 --selftest 全過
    extraFiles: [
      { from: 'out/vcruntime', to: '.', filter: ['vcruntime140.dll'] },
      {
        from: 'out/vcruntime',
        to: 'resources/app.asar.unpacked/node_modules/@libsql/win32-x64-msvc',
        filter: ['vcruntime140.dll'],
      },
    ],
  },
  nsis: {
    // 檔名不放空格：GitHub Release 上傳時會把空格換成點（Ameth.Setup.0.1.0.exe）
    artifactName: '${productName}-Setup-${version}.${ext}',
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    include: 'out/uninstall.nsh',
  },
  mac: { target: ['dmg'], category: 'public.app-category.productivity', icon: 'resources/icon.png' },
};
