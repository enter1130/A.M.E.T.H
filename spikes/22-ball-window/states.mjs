// 技術驗證 22：把 App 的球的狀態（fx.ts 的 STATES：class 和特效的 HTML）存成 states.json，給 measure.cjs 用
// 執行：在專案根目錄 node spikes/22-ball-window/states.mjs（Node 26 直接讀 TypeScript）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const m = await import(pathToFileURL(path.resolve('apps/desktop/src/renderer/src/ball/fx.ts')).href);
fs.writeFileSync(path.resolve('spikes/22-ball-window/states.json'), JSON.stringify(m.STATES));
console.log('states.json：', Object.keys(m.STATES).join('、'));
