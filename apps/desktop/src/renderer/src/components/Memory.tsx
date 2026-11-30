// 設定頁「長期記憶」（10 §4.5、UI-03）：顯示、就地編輯、清除；作用在目前的個人檔案（07 §6.2）
import { useEffect, useState } from 'react';
import { api, type AppState } from '../state';
import { ActivityGroup } from './Activity';

export function MemoryPage({ s, onActivity }: { s: AppState; onActivity: () => void }) {
  const [mem, setMem] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');
  const [askClear, setAskClear] = useState(false);

  // Agent 運作中才讀得到；換個人檔案時重讀
  useEffect(() => {
    if (s.status !== 'running') return;
    api.memory
      .get()
      .then((m) => {
        setMem(m);
        setErr('');
      })
      .catch((e: Error) => setErr(e.message));
  }, [s.status, s.profile?.id]);

  const save = async (text: string) => {
    try {
      await api.memory.update(text);
      setMem(text.trim());
      setEdit(false);
      setSaved(!!text.trim());
      setErr('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (mem === null) return err ? <p className="gnote">{err}</p> : null;

  return (
    <>
      {edit ? (
        <>
          <div className="group">
            <div className="gr col">
              <textarea
                className="memta"
                spellCheck={false}
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)}
              />
              <small>助理之後的對話都會參考這段內容。</small>
            </div>
          </div>
          <div className="frm">
            <button className="btn" onClick={() => setEdit(false)}>
              取消
            </button>
            <button className="btn pri" onClick={() => void save(draft)}>
              儲存
            </button>
          </div>
        </>
      ) : mem ? (
        <>
          <div className="group">
            <div className="gr memtxt">{mem}</div>
            <div
              className="gr link"
              onClick={() => {
                setDraft(mem);
                setSaved(false);
                setEdit(true);
              }}
            >
              編輯…
            </div>
          </div>
          {/* 電腦使用習慣（09 §16、UI-08）：在記憶內容和「清除記憶…」中間 */}
          <ActivityGroup s={s} onOpen={onActivity} />
          <div className="group">
            <div className="gr danger" onClick={() => setAskClear(true)}>
              清除記憶…
            </div>
          </div>
        </>
      ) : (
        <div className="group">
          <div className="gr">
            <span className="lbl val">
              助理還沒記住任何事。對話中提到你的資訊（例如住哪裡、偏好）時，它會自動記下來。
            </span>
          </div>
          <div
            className="gr link"
            onClick={() => {
              setDraft('');
              setEdit(true);
            }}
          >
            編輯…
          </div>
        </div>
      )}
      {!mem && !edit && <ActivityGroup s={s} onOpen={onActivity} />}
      {saved && !edit && <p className="gnote okt">已儲存</p>}
      {err && <p className="gnote">{err}</p>}
      <div className={'alert-bg' + (askClear ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskClear(false)}>
        <div className="alert" role="alertdialog">
          <b>清除「{s.profile?.name}」的記憶？</b>
          <p>助理會忘記所有記住的事，無法復原。</p>
          <div className="row">
            <button autoFocus onClick={() => setAskClear(false)}>
              取消
            </button>
            <button
              className="del"
              onClick={async () => {
                setAskClear(false);
                setSaved(false);
                await save('');
              }}
            >
              清除
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
