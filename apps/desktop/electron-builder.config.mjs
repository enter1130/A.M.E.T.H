// 打包設定：名稱和 App ID 從產品設定讀，不寫死
import { readFileSync } from 'node:fs';

const product = JSON.parse(readFileSync(new URL('../../packages/shared/src/product.json', import.meta.url), 'utf8'));

/** @type {import('electron-builder').Configuration} */
export default {
  appId: product.appId,
  productName: product.name,
  directories: { output: 'release' },
  files: ['out/**', 'package.json'],
  asar: true,
  // pdf.js 的 CMap 檔：字型沒內嵌的中文 PDF 要用（spikes/12）；Main 用 process.resourcesPath/pdf-cmaps 交給 Agent
  extraResources: [{ from: '../../node_modules/pdfjs-dist/cmaps', to: 'pdf-cmaps' }],
  win: { target: ['nsis'] },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
  mac: { target: ['dmg'], category: 'public.app-category.productivity' },
};
