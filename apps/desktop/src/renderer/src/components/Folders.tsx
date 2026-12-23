// 授權資料夾頁（07 §3.3、10 §4.3、UI-03、UI-34）：最上面是助理的資料夾（實際位置、藍字「打開」，不能移除）；
// 下面是你授權的資料夾，每列右邊「移除」（紅字，不先問：檔案不會刪，可以再加回來）；最後一列「加入資料夾…」（藍字）。
// 讀不到、打不開、移除不了、不能加的原因都在那一列下面（UI-35）；資料夾找不到（改名、刪掉、隨身碟拔掉）時那一列是橘字（UI-36）
import { useEffect, useState } from 'react';
import type { FolderEntry } from '@projecta/shared';
import { api } from '../state';
import { IcFolder } from './icons';
import { basename } from '../util';
import { useRowErrs } from './useErr';
import { Lbl, LoadFailRow } from './controls';

export function FolderList() {
  const [own, setOwn] = useState('');
  /** 還沒讀到是 null */
  const [folders, setFolders] = useState<FolderEntry[] | null>(null);
  const rows = useRowErrs();
  const load = () =>
    rows.run('list', async () => {
      const [o, list] = await Promise.all([api.folders.own(), api.folders.list()]);
      setOwn(o);
      setFolders(list);
    });
  useEffect(() => {
    void load();
  }, []);
  if (!folders) return rows.of('list') ? <LoadFailRow what="授權資料夾" err={rows.of('list')} onRetry={load} /> : null;
  return (
    <>
      <p className="gtitle">助理的資料夾</p>
      <p className="gnote">沒說存哪裡時，助理把檔案存在這裡。</p>
      <div className="group">
        <div className="gr cap fd">
          <IcFolder />
          <Lbl err={rows.of('own')} note={own}>
            助理的資料夾
          </Lbl>
          <button className="act open" onClick={() => void rows.run('own', api.folders.openOwn)}>
            打開
          </button>
        </div>
      </div>
      <p className="gtitle">你授權的資料夾</p>
      <FolderRows
        folders={folders}
        errOf={rows.of}
        onRemove={(p) => void rows.run(p, () => api.folders.remove(p)).then((ok) => ok && load())}
        onAdd={() =>
          void rows
            .run('add', async () => {
              const r = await api.folders.add();
              if (r.reason) throw new Error(r.reason);
            })
            .then(load)
        }
      />
    </>
  );
}

/** 「你授權的資料夾」那一組（授權資料夾頁、新增個人檔案的表單共用，UI-39）：每列右邊「移除」，最後一列「加入資料夾…」；原因在那一列下面 */
export function FolderRows(p: {
  folders: FolderEntry[];
  errOf: (key: string) => string;
  onRemove: (folder: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="group">
      {p.folders.length ? (
        p.folders.map(({ path: f, missing }) => (
          <div key={f} className="gr cap fd">
            <IcFolder />
            <Lbl err={p.errOf(f)} note={f} {...(missing ? { warn: `找不到這個資料夾（${f}），助理用不到它` } : {})}>
              {basename(f)}
            </Lbl>
            <button className="act" onClick={() => p.onRemove(f)}>
              移除
            </button>
          </div>
        ))
      ) : (
        <div className="gr">
          <span className="lbl val">還沒有授權資料夾，助理碰不到你的檔案</span>
        </div>
      )}
      <div className="gr link" onClick={p.onAdd}>
        <Lbl err={p.errOf('add')}>加入資料夾…</Lbl>
      </div>
    </div>
  );
}
