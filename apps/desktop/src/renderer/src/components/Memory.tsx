// 設定頁「長期記憶」（10 §4.5、UI-03、UI-35）：顯示、就地編輯（按「儲存」才存，改過沒存就離開先問）、清除；作用在目前的個人檔案（07 §6.2）
// 讀不到（助理沒在運作）是清單裡一列「讀不到長期記憶」＋「重試」；清除不了的原因在那一列下面；存不進去在按鈕左邊
// 你改的時候助理又記了新的事（UI-40）：不存，「儲存」換成「載入最新的」，按了框裡換成最新的再改
import { useEffect, useState } from 'react';
import { MEMORY_MAX_CHARS } from '@projecta/shared';
import { AGENT_DOWN, api, type AppState } from '../state';
import { useErr, useRowErrs } from './useErr';
import { Confirm, DangerRow } from './Alert';
import { Count, FormActions, LoadFailRow } from './controls';
import { useEditing } from './leave';

export function MemoryPage({ s }: { s: AppState }) {
  const [mem, setMem] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState('');
  /** 助理在你改的時候記了新的事，這次沒存（按鈕換成「載入最新的」） */
  const [stale, setStale] = useState(false);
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
        <LoadFailRow what="長期記憶" err={rows.of('load') || AGENT_DOWN} onRetry={load} />
      </div>
    ) : null;

  // 存的時候帶開始編輯時的內容（mem）：這中間助理改過就不存
  const save = () =>
    void saving
      .run(async () => {
        if ((await api.memory.update(draft, mem)) === 'changed') {
          setStale(true);
          throw new Error('沒存：你改的時候，助理又記了新的事');
        }
      })
      .then((ok) => {
        if (!ok) return;
        setMem(draft.trim());
        setEdit(false);
      });
  // 按「編輯…」、「載入最新的」都先讀一次最新的，框裡是最新的內容
  const startEdit = () =>
    void rows.run('edit', async () => {
      const m = await api.memory.get();
      setMem(m);
      setDraft(m);
      setStale(false);
      saving.setErr('');
      setEdit(true);
    });
  const reload = () =>
    void saving.run(async () => {
      const m = await api.memory.get();
      setMem(m);
      setDraft(m);
      setStale(false);
    });
  // 「編輯…」：讀不到最新的時原因在這一列下面（UI-35）
  const editRow = (
    <div className="gr link" onClick={startEdit}>
      {rows.of('edit') ? (
        <span className="lbl">
          編輯…<small className="err">{rows.of('edit')}</small>
        </span>
      ) : (
        '編輯…'
      )}
    </div>
  );
  const cancel = () => {
    setEdit(false);
    saving.setErr('');
    if (stale) load();
    setStale(false);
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
          <FormActions
            err={saving.err}
            busy={saving.busy}
            can
            {...(stale ? { save: '載入最新的', busyText: '載入中…' } : {})}
            onCancel={cancel}
            onSave={stale ? reload : save}
          />
        </>
      ) : mem ? (
        <>
          <div className="group">
            <div className="gr memtxt">{mem}</div>
            {editRow}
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
          {editRow}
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
