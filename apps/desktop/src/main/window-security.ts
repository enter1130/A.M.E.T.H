// 視窗安全（08 §1）：所有視窗（主視窗、懸浮球、小面板）只走這裡
// - 建視窗用 secureWebPreferences()：沙盒、隔離、不開 Node，畫面只能用 preload 開放的 window.ameth
// - 頁面不跳到別的網址、不開新視窗：用 Electron 安全清單建議的 app 'web-contents-created'，之後新增的視窗也自動套用
import path from 'node:path';
import { app } from 'electron';

export const secureWebPreferences = () => ({
  preload: path.join(import.meta.dirname, '../preload/index.cjs'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
});

export function lockDownWebContents(): void {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (ev) => ev.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}
