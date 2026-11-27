// 系統匣（07 §5.7、提案-懸浮球 §5、09 §9 決定 ①④）：圖示是懸浮球角色的臉；左鍵打開主視窗，右鍵選單
// 選單：開啟主頁面、隱藏 / 顯示懸浮球、暫停通知 1 小時 / 恢復通知（剩 N 分）、設定、結束
import path from 'node:path';
import { Menu, nativeImage, Tray } from 'electron';
import { PRODUCT } from '@projecta/shared';

export interface TrayDeps {
  /** 圖示資料夾（tray.png、tray@1.5x.png、tray@2x.png） */
  iconDir: string;
  openMain: () => void;
  openSettings: () => void;
  paused: () => boolean;
  pauseLeftMinutes: () => number;
  pause: () => void;
  resume: () => void;
  quit: () => void;
  /** 懸浮球隱藏了嗎；隱藏 / 顯示（提案-懸浮球 §5，重開後還記得） */
  ballHidden: () => boolean;
  setBallHidden: (hidden: boolean) => void;
}

/** 圖示讀不到（打包時漏了檔案）會是空的圖：系統匣上看不到，自動測試要抓得到 */
export function trayIcon(iconDir: string) {
  return nativeImage.createFromPath(path.join(iconDir, 'tray.png'));
}

export function createTray(d: TrayDeps): Tray {
  const tray = new Tray(trayIcon(d.iconDir));
  tray.setToolTip(PRODUCT.name);
  // 每次打開選單時重新做：暫停剩幾分鐘要是最新的
  const menu = () =>
    Menu.buildFromTemplate([
      { label: '開啟主頁面', click: d.openMain },
      d.ballHidden()
        ? { label: '顯示懸浮球', click: () => d.setBallHidden(false) }
        : { label: '隱藏懸浮球', click: () => d.setBallHidden(true) },
      d.paused()
        ? { label: `恢復通知（剩 ${d.pauseLeftMinutes()} 分）`, click: d.resume }
        : { label: '暫停通知 1 小時', click: d.pause },
      { label: '設定', click: d.openSettings },
      { type: 'separator' },
      { label: '結束', click: d.quit },
    ]);
  tray.on('click', d.openMain);
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  // macOS 沒有右鍵的習慣：選單列圖示點一下就是選單
  if (process.platform === 'darwin') {
    tray.removeAllListeners('click');
    tray.on('click', () => tray.popUpContextMenu(menu()));
  }
  return tray;
}
