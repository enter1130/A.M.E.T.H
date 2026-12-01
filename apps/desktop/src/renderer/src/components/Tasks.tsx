// 設定頁「任務」（10 §4.6、§8、UI-06）：目前個人檔案的任務——錯過的在最上面；重複的、手動的、讓助理做事的可以新增、編輯、
// 暫停 / 繼續、馬上執行一次、看最近執行（點了打開那次的對話）、刪除；單次提醒照第一版（取消 / 知道了）
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fmtTaskTime, fmtTrigger, isReminder, type Task, type TaskInfo, type TaskRun } from '@projecta/shared';
import { api, type AppState } from '../state';
import { IcBack, IcChev, IcTasks } from './icons';
import { useTaskForm } from './TaskForm';

const svg = (d: ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {d}
  </svg>
);
const Bell = () => svg(<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />);
/** 手動的任務（任務卡）：▶ */
const Play = () => svg(<path d="M8 5.5v13l10-6.5z" />);
const iconOf = (t: Task) =>
  t.action.kind === 'remind' ? <Bell /> : t.trigger.kind === 'manual' ? <Play /> : <IcTasks />;

const RUN_TEXT: Record<TaskRun['status'], string> = {
  running: '執行中',
  waiting: '等你確認',
  done: '完成',
  failed: '失敗',
  stopped: '已停止',
  missed: '錯過了',
};

export function TasksPage({ s, back }: { s: AppState; back: ReactNode }) {
  const [list, setList] = useState<TaskInfo[] | null>(null);
  const [edit, setEdit] = useState<Task | 'new' | null>(null);
  const load = () => void api.tasks.list().then(setList, () => {});
  useEffect(() => {
    load();
    return api.tasks.onChanged(load);
  }, [s.profile?.id, s.status]);
  if (!list) return null;

  if (edit)
    return (
      <TaskEditor
        key={edit === 'new' ? 'new' : edit.id}
        s={s}
        task={edit === 'new' ? null : (list.find((x) => x.id === edit.id)?.task ?? edit)}
        onDone={() => setEdit(null)}
      />
    );

  const missed = list.filter((t) => t.status === 'missed');
  const reminders = list.filter((t) => t.status === 'pending' && isReminder(t.task));
  const tasks = list.filter((t) => t.status === 'pending' && !isReminder(t.task));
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
  // 單次提醒（第一版）：點了打開建立它的對話；取消 / 知道了
  const reminderRow = (t: TaskInfo) => {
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
  // 任務（第二版）：名稱＋「什麼時候 · 做什麼 · 做完通知」；定時的有暫停 / 繼續開關；點了編輯
  const taskRow = (i: TaskInfo) => {
    const t = i.task;
    const timed = t.trigger.kind !== 'manual';
    const sub = [
      fmtTrigger(t.trigger),
      t.action.kind === 'remind' ? '只提醒' : '讓助理做事',
      ...(t.action.kind === 'run' && t.notify !== false ? ['做完通知'] : []),
      ...(t.paused ? ['已暫停'] : []),
    ].join(' · ');
    return (
      <div key={t.id} className="gr row cap" onClick={() => setEdit(t)}>
        {iconOf(t)}
        <span className="lbl">
          {i.text}
          <small className="one">{sub}</small>
        </span>
        {timed && (
          <button
            className={'switch' + (t.paused ? '' : ' on')}
            aria-label={t.paused ? '繼續' : '暫停'}
            title={t.paused ? '已暫停，按一下繼續' : '按一下暫停'}
            aria-pressed={!t.paused}
            onClick={(e) => {
              e.stopPropagation();
              void api.tasks.setPaused(t.id, !t.paused).catch(() => {});
            }}
          />
        )}
        <IcChev />
      </div>
    );
  };
  return (
    <>
      {back}
      <h3>任務</h3>
      <p className="hint">時間到或手動執行。在對話中說「每週五下午 4 點幫我整理週報」也能建立。</p>
      {missed.length > 0 && <div className="group">{missed.map(reminderRow)}</div>}
      <div className="group">
        {tasks.map(taskRow)}
        {reminders.map(reminderRow)}
        <div className="gr link" onClick={() => setEdit('new')}>
          新增任務…
        </div>
      </div>
      <p className="gnote">手動的任務（任務卡）在輸入欄打 / 選；定時的任務也可以在這裡「馬上執行一次」。</p>
    </>
  );
}

function TaskEditor({ s, task, onDone }: { s: AppState; task: Task | null; onDone: () => void }) {
  const form = useTaskForm(task ?? {});
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [askDel, setAskDel] = useState(false);
  const isNew = !task;
  const save = () =>
    void api.tasks.save(form.draft(), task?.id).then(
      () => onDone(),
      (e: Error) => setErr(e.message),
    );
  const runNow = () =>
    void api.tasks.runNow(task!.id).then(
      () => setNote('已經開始執行，做完會通知你；結果在新的對話裡'),
      (e: Error) => setErr(e.message),
    );
  const openRun = (r: TaskRun) => {
    if (!r.threadId) return;
    s.openThread(r.threadId);
    s.setView({ page: 'chat' });
  };
  const canRunNow = !!task && task.action.kind === 'run' && task.trigger.kind !== 'manual';
  return (
    <>
      <button className="back" onClick={onDone}>
        <IcBack />
        任務
      </button>
      <h3>{isNew ? '新增任務' : task.name}</h3>
      <p className="hint">屬於目前的個人檔案「{s.profile?.name ?? ''}」，用它的模型、授權資料夾和 MCP 執行。</p>
      {form.el}
      {canRunNow && (
        <div className="group">
          <div className="gr link" onClick={runNow}>
            <span className="lbl">
              馬上執行一次<small>不影響原本的排程；結果在新的對話裡</small>
            </span>
          </div>
        </div>
      )}
      {!!task?.runs?.length && (
        <>
          <div className="gtitle">最近執行</div>
          <div className="group">
            {task.runs.map((r) => (
              <div
                key={r.at}
                className={'gr cap' + (r.threadId ? ' row' : '')}
                onClick={() => openRun(r)}
                title={r.threadId ? '打開那次的對話' : undefined}
              >
                <span className="lbl">
                  {fmtTaskTime(r.at)}
                  {r.makeup ? '（補做）' : ''}
                </span>
                <span className={'val' + (r.status === 'failed' ? ' badt' : '')}>{RUN_TEXT[r.status]}</span>
                {r.threadId && <IcChev />}
              </div>
            ))}
          </div>
        </>
      )}
      {note && <p className="gnote">{note}</p>}
      {err && <p className="gnote err">{err}</p>}
      <div className="frm">
        {!isNew && (
          <button className="btn txt del" onClick={() => setAskDel(true)}>
            刪除這個任務…
          </button>
        )}
        <button className="btn" onClick={onDone}>
          取消
        </button>
        <button className="btn pri" onClick={save}>
          {isNew ? '新增' : '儲存'}
        </button>
      </div>
      {task &&
        createPortal(
          <div className={'alert-bg' + (askDel ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskDel(false)}>
            <div className="alert" role="alertdialog">
              <b>刪除「{task.name}」？</b>
              <p>之後不會再執行；已經執行過的對話會留著。</p>
              <div className="row">
                <button autoFocus onClick={() => setAskDel(false)}>
                  取消
                </button>
                <button
                  className="del"
                  onClick={() => {
                    setAskDel(false);
                    void api.tasks.remove(task.id).then(onDone, (e: Error) => setErr(e.message));
                  }}
                >
                  刪除
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
