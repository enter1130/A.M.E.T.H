// 檔案和圖片（回答裡的檔案標籤、檔案連結、工具產生的圖片，10 §6.3）：點一下開啟，右鍵是同一套選單（UI-38 ⑨）：
// 「開啟、在資料夾中顯示」，圖片多「另存新檔…、複製圖片」；沒成功的原因寫在輸入膠囊上方（UI-38 ⑧）
import type { MouseEvent, ReactNode } from 'react';
import { api } from '../state';
import { Menu, useMenu } from './Menu';
import { runChat, setChatDone } from './chatErr';
import { closedSystemDialog, openingSystemDialog } from './systemDialog';

/** 右鍵選單的一項：名稱、要做的事、沒成功時怎麼說（「打不開 報價單.pdf：原因」）；null 是分隔線 */
export type FileAction = [label: string, act: (path: string) => Promise<unknown>, fail: string];

const OPEN: FileAction = ['開啟', (p) => api.app.openPath(p), '打不開'];
const SHOW: FileAction = ['在資料夾中顯示', (p) => api.app.showInFolder(p), '顯示不了'];
export const FILE_ACTIONS: readonly (FileAction | null)[] = [OPEN, SHOW];
export const IMAGE_ACTIONS: readonly (FileAction | null)[] = [
  OPEN,
  SHOW,
  null,
  [
    '另存新檔…',
    async (p) => {
      openingSystemDialog();
      const name = await api.app.saveCopyAs(p).finally(closedSystemDialog);
      // 存好了寫存成什麼名字（取消就不寫），跟沒成功的原因同一行（全面檢查 08E-15）
      if (name) setChatDone(`已另存成「${name}」`);
    },
    '存不了',
  ],
  [
    '複製圖片',
    async (p) => {
      await api.app.copyImage(p);
      setChatDone('已複製圖片');
    },
    '複製不了',
  ],
];

/** 點一下做第一項、右鍵打開選單：檔案標籤、圖片用 FileButton，回答裡的連結自己畫 <a> 再用這個 */
export function useFileMenu(path: string, name: string, actions: readonly (FileAction | null)[]) {
  const menu = useMenu();
  const act = ([, f, fail]: FileAction) => {
    menu.close();
    void runChat(() => f(path), `${fail} ${name}`);
  };
  return {
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      if (actions[0]) act(actions[0]);
    },
    onContextMenu: menu.openAt,
    menu: (
      <Menu m={menu} className="menu cmenu">
        {actions.map((a, i) =>
          a ? (
            <div key={a[0]} className="mi" onClick={() => act(a)}>
              {a[0]}
            </div>
          ) : (
            <div key={i} className="msep" />
          ),
        )}
      </Menu>
    ),
  };
}

export function FileButton(p: {
  path: string;
  /** 沒成功時說的檔名 */
  name: string;
  className: string;
  title: string;
  actions: readonly (FileAction | null)[];
  children: ReactNode;
}) {
  const f = useFileMenu(p.path, p.name, p.actions);
  return (
    <>
      <button className={p.className} title={p.title} onClick={f.onClick} onContextMenu={f.onContextMenu}>
        {p.children}
      </button>
      {f.menu}
    </>
  );
}
