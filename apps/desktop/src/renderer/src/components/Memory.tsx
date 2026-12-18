// 設定頁「長期記憶」（10 §4.5、UI-03、UI-35）：顯示、就地編輯（按「儲存」才存，改過沒存就離開先問）、清除；作用在目前的個人檔案（07 §6.2）
// 讀不到（助理沒有在運作）是清單裡一列「讀不到長期記憶」＋「重試」；清除不了的原因在那一列下面；存不進去在按鈕左邊
import { useEffect, useState } from 'react';
import { MEMORY_MAX_CHARS } from '@projecta/shared';
import { api, type AppState } from '../state';
import { useErr, useRowErrs } from './useErr';
import { Confirm, DangerRow } from './Alert';
import { Count, FormActions, LoadFailRow } from './controls';
import { useEditing } from './leave';

export function MemoryPage({ s }: { s: AppState }) {
  const [mem, setMem] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState('');
  const saving = useErr();
  const rows = useRowErrs();
  const [askClear, setAskClear] = useState(false);
  useEditing(edit && draft.trim() !== (mem ?? ''), '長期記憶');

  // Agent 運作中才讀得到；換個人檔案時這頁整個重建（Settings 用個人檔案當 key）
  const running = s.status === 'running';
  const load = () => void rows.run('load', async () => setMem(await api.memory.get()));
  useEffect(() => {
    if (running) load();
  }, [running]);

  if (mem === null)
    return !running || rows.of('load') ? (
      <div className="group">
        <LoadFailRow what="長期記憶" err={rows.of('load') || '助理沒有在運作'} onRetry={load} />
      </div>
    ) : null;

  const save = () =>
    void saving
      .run(() => api.memory.update(draft))
      .then((ok) => {
        if (!ok) return;
        setMem(draft.trim());
        setEdit(false);
      });
  const startEdit = () => {
    setDraft(mem);
    setEdit(true);
  };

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
                maxLength={MEMORY_MAX_CHARS}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)}
              />
              <Count n={draft.length} max={MEMORY_MAX_CHARS}>
                <small>助理之後的對話都會參考這段內容。</small>
              </Count>
            </div>
          </div>
          <FormActions err={saving.err} busy={saving.busy} can onCancel={() => setEdit(false)} onSave={save} />
        </>
      ) : mem ? (
        <>
          <div className="group">
            <div className="gr memtxt">{mem}</div>
            <div className="gr link" onClick={startEdit}>
              編輯…
            </div>
          </div>
          <div className="group">
            <DangerRow label="清除記憶…" err={rows.of('clear')} onClick={() => setAskClear(true)} />
          </div>
        </>
      ) : (
        <div className="group">
          <div className="gr">
            <span className="lbl val">
              助理還沒記住任何事。對話中提到你的資訊（例如住哪裡、偏好）時，它會自動記下來。
            </span>
          </div>
          <div className="gr link" onClick={startEdit}>
            編輯…
          </div>
        </div>
      )}
      <Confirm
        open={askClear}
        onClose={() => setAskClear(false)}
        title={`清除「${s.profile?.name}」的記憶？`}
        text="助理會忘記所有記住的事，無法復原。"
        action="清除"
        onConfirm={() => rows.run('clear', () => api.memory.update('')).then((ok) => ok && setMem(''))}
      />
    </>
  );
}
