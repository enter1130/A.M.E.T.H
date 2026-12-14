// 檔案和圖片的按鈕（回答裡的檔案標籤、工具產生的圖片共用，10 §6.3）：點一下開啟，右鍵是選單；失敗的原因放在 title
import type { ReactNode } from 'react';
import { api } from '../state';
import { Menu, useMenu } from './Menu';
import { useErr } from './useErr';

/** 右鍵選單的一項：名稱和要做的事 */
export type FileAction = [label: string, act: (path: string) => Promise<unknown>];
export const OPEN: FileAction = ['開啟', (p) => api.app.openPath(p)];

export function FileButton(p: {
  path: string;
  className: string;
  /** 沒有錯誤時的提示 */
  title: string;
  actions: readonly FileAction[];
  children: ReactNode;
}) {
  const menu = useMenu();
  const { err, run } = useErr();
  const act = (f: FileAction[1]) => {
    menu.close();
    void run(() => f(p.path));
  };
  return (
    <>
      <button className={p.className} title={err || p.title} onClick={() => act(OPEN[1])} onContextMenu={menu.openAt}>
        {p.children}
      </button>
      <Menu m={menu} className="menu cmenu">
        {p.actions.map(([label, f]) => (
          <div key={label} className="mi" onClick={() => act(f)}>
            {label}
          </div>
        ))}
      </Menu>
    </>
  );
}
