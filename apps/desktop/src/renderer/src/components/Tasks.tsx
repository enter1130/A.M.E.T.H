// 設定頁「任務」（10 §4.6、§8、UI-06）：目前個人檔案的任務——錯過的在最上面；重複的、手動的、讓助理做事的可以新增、編輯、
// 暫停 / 繼續、馬上執行一次、看最近執行（點了打開那次的對話）、刪除；單次提醒照第一版（取消 / 知道了）
import { useEffect, useState } from 'react';
import { fmtTaskTime, fmtTrigger, isReminder, type Task, type TaskInfo, type TaskRun } from '@projecta/shared';
import { api, type AppState } from '../state';
import { useErr } from './useErr';
import { IcBell, IcChev, IcPlay, IcTasks } from './icons';
import { PageHead, Switch } from './controls';
import { useTaskForm } from './TaskForm';
import { Confirm } from './Alert';

const iconOf = (t: Task) =>
  t.action.kind === 'remind' ? <IcBell /> : t.trigger.kind === 'manual' ? <IcPlay /> : <IcTasks />;

const RUN_TEXT: Record<TaskRun['status'], string> = {
  running: '執行中',
  waiting: '等你確認',
  done: '完成',
  failed: '失敗',
  stopped: '已停止',
  missed: '錯過了',
};

export function TasksPage({ s, onBack }: { s: AppState; onBack: () => void }) {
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
        <IcBell />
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
          <Switch
            on={!t.paused}
            label={t.paused ? '繼續' : '暫停'}
            title={t.paused ? '已暫停，按一下繼續' : '按一下暫停'}
            onChange={(on) => void api.tasks.setPaused(t.id, !on).catch(() => {})}
          />
        )}
        <IcChev />
      </div>
    );
  };
  return (
    <>
      <PageHead
        back="對話"
        onBack={onBack}
        title="任務"
        hint="時間到或手動執行。在對話中說「每週五下午 4 點幫我整理週報」也能建立。"
      />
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
  const isNew = !task;
  const title = isNew ? '新增任務' : (task.name ?? '');
  const form = useTaskForm(task ?? {}, title);
  const { err, run } = useErr();
  const [note, setNote] = useState('');
  const [askDel, setAskDel] = useState(false);
  const save = () => void run(() => api.tasks.save(form.draft(), task?.id)).then((ok) => ok && onDone());
  const runNow = () =>
    void run(() => api.tasks.runNow(task!.id)).then(
      (ok) => ok && setNote('已經開始執行，做完會通知你；結果在新的對話裡'),
    );
  const openRun = (r: TaskRun) => {
    if (!r.threadId) return;
    s.openThread(r.threadId);
    s.setView({ page: 'chat' });
  };
  const canRunNow = !!task && task.action.kind === 'run' && task.trigger.kind !== 'manual';
  // 點進了 MCP 伺服器（UI-22）：整頁換成那個伺服器的工具清單，左上返回這個任務
  if (form.sub) return form.el;
  return (
    <>
      <PageHead
        back="任務"
        onBack={onDone}
        title={title}
        hint={`屬於目前的個人檔案「${s.profile?.name ?? ''}」，用它的模型、授權資料夾和 MCP 執行。`}
      />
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
      {task && (
        <Confirm
          open={askDel}
          onClose={() => setAskDel(false)}
          title={`刪除「${task.name}」？`}
          text="之後不會再執行；已經執行過的對話會留著。"
          onConfirm={() => run(() => api.tasks.remove(task.id)).then((ok) => ok && onDone())}
        />
      )}
    </>
  );
}
