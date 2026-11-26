// 授權資料夾清單（07 §3.3、10 §4.3、UI-03）：每列右邊「移除」（紅字）；最後一列「加入資料夾…」（藍字），不能加的原因用紅字顯示
import { useEffect, useState } from 'react';
import { api } from '../state';
import { IcFolder } from './icons';

const nameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export function FolderList({ onChange }: { onChange?: (folders: string[]) => void }) {
  const [folders, setFolders] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const load = async () => {
    const f = await api.folders.list();
    setFolders(f);
    onChange?.(f);
  };
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="group">
      {folders.length ? (
        folders.map((p) => (
          <div key={p} className="gr cap fd">
            <IcFolder />
            <span className="lbl">
              {nameOf(p)}
              <small>{p}</small>
            </span>
            <button className="act" onClick={() => void api.folders.remove(p).then(load)}>
              移除
            </button>
          </div>
        ))
      ) : (
        <div className="gr">
          <span className="lbl val">還沒有授權任何資料夾，助理不能讀寫你的檔案</span>
        </div>
      )}
      <div
        className="gr link"
        onClick={async () => {
          setErr('');
          const r = await api.folders.add();
          if (r.reason) setErr(r.reason);
          await load();
        }}
      >
        <span className="lbl">加入資料夾…{err && <small className="ferr">{err}</small>}</span>
      </div>
    </div>
  );
}
