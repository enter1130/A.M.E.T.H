// 系統匣（07 §5.7、提案-懸浮球 §5、09 §9 決定 ①④）：圖示是懸浮球角色的臉（白球；彩蛋開著時是小愛，09 §22）；左鍵打開主視窗，右鍵選單
// 選單：開啟主頁面、隱藏 / 顯示懸浮球、暫停通知 1 小時 / 恢復通知（剩 N 分）、設定、結束
import path from 'node:path';
import { Menu, nativeImage, Tray } from 'electron';
import { PRODUCT, type BallSkin } from '@projecta/shared';

export interface TrayDeps {
  /** 圖示資料夾（tray.png、tray@1.5x.png、tray@2x.png；其他造型的在跟角色同名的子資料夾） */
  iconDir: string;
  /** 啟動時懸浮球是哪個角色（09 §22）；之後換角色由呼叫的人 setImage(trayIcon(...)) */
  skin: () => BallSkin;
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

/**
 * 圖示讀不到（打包時漏了檔案）會是空的圖：系統匣上看不到，自動測試要抓得到。
 * 其他造型（09 §22 彩蛋）的圖示在跟角色同名的子資料夾（xiaoai/、halo/、halo-alt/），同樣三個檔名；那個資料夾不在就用白球的
 */
export function trayIcon(iconDir: string, skin: BallSkin = 'ball') {
  if (skin !== 'ball') {
    const img = nativeImage.createFromPath(path.join(iconDir, skin, 'tray.png'));
    if (!img.isEmpty()) return img;
  }
  return nativeImage.createFromPath(path.join(iconDir, 'tray.png'));
}

/** 某個造型自己的系統匣圖示讀得到嗎（自動測試用：打包時漏了造型的資料夾，trayIcon 會默默改用白球） */
export function skinTrayOk(iconDir: string, skin: Exclude<BallSkin, 'ball'>): boolean {
  return !nativeImage.createFromPath(path.join(iconDir, skin, 'tray.png')).isEmpty();
}

export function createTray(d: TrayDeps): Tray {
  const tray = new Tray(trayIcon(d.iconDir, d.skin()));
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
