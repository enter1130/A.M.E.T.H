// 設定頁「任務」（10 §4.6、UI-03）：目前個人檔案的錯過和等待中；第一版只有提醒，只能在對話中建立
import { useEffect, useState } from 'react';
import { fmtTaskTime, type TaskInfo } from '@projecta/shared';
import { api, type AppState } from '../state';

const Bell = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />
  </svg>
);

export function TasksPage({ s }: { s: AppState }) {
  const [list, setList] = useState<TaskInfo[] | null>(null);
  useEffect(() => {
    const load = () => api.tasks.list().then(setList, () => {});
    void load();
    const off = api.tasks.onChanged(() => void load());
    return off;
  }, [s.profile?.id, s.status]);
  if (!list) return null;

  const missed = list.filter((t) => t.status === 'missed');
  const waiting = list.filter((t) => t.status === 'pending');
  /** 「來自「週報草稿」」；對話刪掉了是「來自已刪除的對話」（09 §9 決定 ⑤）；讀不到標題就不寫 */
  const from = (t: TaskInfo) =>
    t.threadTitle === undefined || !t.threadId
      ? ''
      : t.threadTitle === null
        ? ' · 來自已刪除的對話'
        : ` · 來自「${t.threadTitle}」`;
  const open = (t: TaskInfo) => {
    if (!t.threadId || !t.threadTitle) return;
    s.openThread(t.threadId);
    s.setView({ page: 'chat' });
  };
  const row = (t: TaskInfo) => {
    const canOpen = !!t.threadId && !!t.threadTitle;
    return (
      <div
        key={t.id}
        className={'gr cap' + (canOpen ? ' row' : '') + (t.status === 'missed' ? ' missed' : '')}
        title={canOpen ? `打開「${t.threadTitle}」` : undefined}
        onClick={() => open(t)}
      >
        <Bell />
        <span className="lbl">
          {t.text}
          <small>
            {t.status === 'missed' && (
              <>
                <span className="badt">錯過了</span> ·{' '}
              </>
            )}
            提醒 · {fmtTaskTime(t.at)}
            {from(t)}
          </small>
        </span>
        <button
          className={t.status === 'missed' ? 'lnk' : 'act'}
          onClick={(e) => {
            e.stopPropagation();
            void api.tasks.cancel(t.id).catch(() => {});
          }}
        >
          {t.status === 'missed' ? '知道了' : '取消'}
        </button>
      </div>
    );
  };
  return (
    <>
      {missed.length > 0 && <div className="group">{missed.map(row)}</div>}
      <div className="group">
        {waiting.length ? (
          waiting.map(row)
        ) : (
          <div className="gr">
            <span className="lbl val">沒有等待中的任務</span>
          </div>
        )}
      </div>
    </>
  );
}
