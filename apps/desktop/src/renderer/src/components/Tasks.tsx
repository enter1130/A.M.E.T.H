// 設定頁「任務」（10 §4.6、§8、UI-06、UI-32）：目前個人檔案的任務，三組——錯過的（知道了）、等待中的、已結束的（單次的到點之後，留 30 天）。
// 每一列是名稱＋「狀態 · 時間 · 做什麼」；點了編輯（錯過的點了打開建立它的對話）。編輯頁可以暫停 / 繼續、馬上執行一次、
// 看最近執行（點了打開那次的對話）、刪除；已結束的改成之後的時間再儲存，會再排一次
// 說明照 UI-35：最上面一句說怎麼執行、怎麼建立；「已結束」標題下面紅字「保留 30 天。」（使用者指定紅字，10 §8）。
// 錯誤照 UI-35：清單讀不到是一列「讀不到任務」＋「重試」；暫停、知道了、馬上執行一次失敗在那一列下面；按「儲存」沒成功在按鈕左邊
import { useEffect, useRef, useState } from 'react';
import {
  fmtTaskTime,
  fmtTrigger,
  isRecurring,
  taskDraftOf,
  taskSkillId,
  type Task,
  type TaskInfo,
  type TaskRun,
} from '@projecta/shared';
import { api, type AppState } from '../state';
import { useErr, useRowErrs } from './useErr';
import { IcBell, IcChev, IcPlay, IcTasks } from './icons';
import { FormActions, Lbl, LoadFailRow, PAGE_HINT, PageHead, Switch } from './controls';
import { useTaskForm } from './TaskForm';
import { useSkills } from './useSkills';
import { Confirm } from './Alert';
import { leave, useEditing } from './leave';

const iconOf = (t: Task) =>
  t.action.kind === 'remind' ? <IcBell /> : t.trigger.kind === 'manual' ? <IcPlay /> : <IcTasks />;

const RUN_TEXT: Record<TaskRun['status'], string> = {
  queued: '排隊中',
  running: '執行中',
  waiting: '等你確認',
  done: '完成',
  incomplete: '沒做完',
  failed: '失敗',
  stopped: '已停止',
  missed: '錯過了',
};
const BAD_RUN: readonly TaskRun['status'][] = ['failed', 'incomplete'];
const whatOf = (t: Task) => (t.action.kind === 'remind' ? '只提醒' : '讓助理做事');
/** 已結束的那一次：錯過了（按過「知道了」；提醒、超過 24 小時沒補做的讓助理做事）、提醒發出去了、讓助理做事 */
const endedHow = (t: Task): 'reminded' | 'missed' | 'ran' =>
  t.runs?.[0]?.status === 'missed' ? 'missed' : t.action.kind === 'run' ? 'ran' : 'reminded';
/** 清單上那一列的狀態字：讓助理做事的寫最近一次執行的結果 */
const endedText = (t: Task): string => {
  const how = endedHow(t);
  const last = t.runs?.[0]?.status;
  return how === 'reminded' ? '已提醒' : how === 'missed' ? RUN_TEXT.missed : last ? RUN_TEXT[last] : '已結束';
};
/** 編輯頁標題下面那一行 */
const ENDED_HOW = { reminded: '提醒過了', missed: '錯過了', ran: '執行過了' };

/** pick：一打開就選好這個任務（點通知到任務頁，UI-37 ⑤）；找不到就停在清單 */
export function TasksPage({ s, onBack, pick }: { s: AppState; onBack: () => void; pick?: string | undefined }) {
  const [list, setList] = useState<TaskInfo[] | null>(null);
  const [edit, setEdit] = useState<Task | 'new' | null>(null);
  const picked = useRef(false);
  useEffect(() => {
    if (!list || !pick || picked.current) return;
    picked.current = true;
    const t = list.find((x) => x.task.id === pick)?.task;
    if (t) setEdit(t);
  }, [list, pick]);
  const rows = useRowErrs();
  // 指定的 Skill 刪掉了（UI-40）：那一列前面紅字「Skill 已刪除」；Skill 清單還沒讀到就不判斷
  const skills = useSkills([s.profile?.id]).list;
  const skillGone = (t: Task) => {
    const id = t.action.kind === 'run' ? t.action.skill?.id : undefined;
    return !!skills && !!id && !skills.some((x) => x.id === id);
  };
  const load = () => void rows.run('list', async () => setList(await api.tasks.list()));
  useEffect(() => {
    load();
    return api.tasks.onChanged(load);
  }, [s.profile?.id, s.status]);
  const head = <PageHead back="對話" onBack={onBack} title="任務" hint={PAGE_HINT.tasks} />;
  if (!list)
    return (
      <>
        {head}
        {rows.of('list') && (
          <div className="group">
            <LoadFailRow what="任務" err={rows.of('list')} onRetry={load} />
          </div>
        )}
      </>
    );

  if (edit)
    return (
      <TaskEditor
        key={edit === 'new' ? 'new' : edit.id}
        s={s}
        task={edit === 'new' ? null : (list.find((x) => x.task.id === edit.id)?.task ?? edit)}
        onDone={() => setEdit(null)}
      />
    );

  const of = (st: Task['status']) => list.filter((x) => x.task.status === st);
  const missed = of('missed');
  const ended = of('ended');
  /** 「來自「週報草稿」」；對話刪掉了是「來自已刪除的對話」（09 §9 決定 ⑤）；讀不到標題就不寫 */
  const from = (i: TaskInfo) =>
    i.threadTitle === undefined || !i.task.threadId
      ? ''
      : i.threadTitle === null
        ? ' · 來自已刪除的對話'
        : ` · 來自「${i.threadTitle}」`;
  // 錯過的：點了打開建立它的對話；知道了（移到已結束）
  const missedRow = (i: TaskInfo) => {
    const t = i.task;
    const canOpen = !!t.threadId && !!i.threadTitle;
    return (
      <div
        key={t.id}
        className={'gr cap' + (canOpen ? ' row' : '')}
        title={canOpen ? `打開「${i.threadTitle}」` : undefined}
        onClick={() => {
          if (!canOpen) return;
          s.openThread(t.threadId!);
          s.setView({ page: 'chat' });
        }}
      >
        {iconOf(t)}
        <span className="lbl">
          {t.name}
          {rows.of(t.id) ? (
            <small className="err">{rows.of(t.id)}</small>
          ) : (
            <small>
              <span className="badt">錯過了</span> · {fmtTrigger(t.trigger)} · {whatOf(t)}
              {from(i)}
            </small>
          )}
        </span>
        <button
          className="lnk"
          onClick={(e) => {
            e.stopPropagation();
            void rows.run(t.id, () => api.tasks.ack(t.id));
          }}
        >
          知道了
        </button>
      </div>
    );
  };
  // 等待中的：名稱＋「什麼時候 · 做什麼 · 做完通知 · 來自「對話」」；重複的有暫停 / 繼續開關；點了編輯
  const taskRow = (i: TaskInfo) => {
    const t = i.task;
    const sub = [
      fmtTrigger(t.trigger),
      whatOf(t),
      ...(t.action.kind === 'run' && t.notify !== false ? ['做完通知'] : []),
      ...(t.paused ? ['已暫停'] : []),
    ].join(' · ');
    return (
      <div key={t.id} className="gr row cap" onClick={() => setEdit(t)}>
        {iconOf(t)}
        <span className="lbl">
          {t.name}
          {rows.of(t.id) ? (
            <small className="err">{rows.of(t.id)}</small>
          ) : (
            <small className="one">
              {skillGone(t) && (
                <>
                  <span className="badt">Skill 已刪除</span> ·{' '}
                </>
              )}
              {sub}
              {/* 在對話裡建立的：跟錯過的一樣寫來自哪段對話（全面檢查 08A-12） */}
              {from(i)}
            </small>
          )}
        </span>
        {isRecurring(t.trigger) && (
          <Switch
            on={!t.paused}
            label={t.paused ? '繼續' : '暫停'}
            title={t.paused ? '已暫停，按一下繼續' : '按一下暫停'}
            onChange={(on) => void rows.run(t.id, () => api.tasks.setPaused(t.id, !on))}
          />
        )}
        <IcChev />
      </div>
    );
  };
  // 已結束的：「怎麼結束的 · 時間 · 做什麼」；點了編輯
  const endedRow = ({ task: t }: TaskInfo) => {
    const last = t.runs?.[0]?.status;
    return (
      <div key={t.id} className="gr row cap" onClick={() => setEdit(t)}>
        {iconOf(t)}
        <span className="lbl">
          {t.name}
          <small className="one">
            <span className={last && BAD_RUN.includes(last) ? 'badt' : undefined}>{endedText(t)}</span> ·{' '}
            {fmtTrigger(t.trigger)} · {whatOf(t)}
          </small>
        </span>
        <IcChev />
      </div>
    );
  };
  return (
    <>
      {head}
      {missed.length > 0 && <div className="group">{missed.map(missedRow)}</div>}
      <div className="group">
        {list.length === 0 && (
          <div className="gr">
            <span className="lbl val">還沒有任務</span>
          </div>
        )}
        {of('pending').map(taskRow)}
        <div className="gr link" onClick={() => setEdit('new')}>
          新增任務…
        </div>
      </div>
      {ended.length > 0 && (
        <>
          <div className="gtitle">已結束</div>
          <p className="gnote attn">保留 30 天。</p>
          <div className="group">{ended.map(endedRow)}</div>
        </>
      )}
    </>
  );
}

function TaskEditor({ s, task, onDone }: { s: AppState; task: Task | null; onDone: () => void }) {
  const isNew = !task;
  const title = isNew ? '新增任務' : task.name;
  const form = useTaskForm(task ?? {}, title, undefined, taskSkillId(task ?? undefined));
  const saving = useErr();
  const running = useErr();
  /** 馬上執行一次的結果（那一列下面） */
  const [note, setNote] = useState('');
  const [askDel, setAskDel] = useState(false);
  const first = useRef(JSON.stringify(form.draft())).current;
  useEditing(JSON.stringify(form.draft()) !== first, title);
  // 修改：帶打開時的內容（打開時記下；清單之後重讀、task 換成新的也不變），對話裡的修改卡同時改過就不存（全面檢查 08A-15）
  const base = useRef(task ? taskDraftOf(task) : undefined).current;
  const save = () => void saving.run(() => api.tasks.save(form.draft(), task?.id, base)).then((ok) => ok && onDone());
  const runNow = () =>
    void running.run(async () => {
      setNote('');
      const r = await api.tasks.runNow(task!.id);
      const done = task?.notify !== false ? '，做完會通知你' : '';
      setNote(`${r === 'started' ? '已經開始執行' : '已經排進去，輪到時開始'}${done}；結果在新的對話裡`);
    });
  const openRun = (r: TaskRun) => {
    if (!r.threadId || r.threadGone) return;
    s.openThread(r.threadId);
    s.setView({ page: 'chat' });
  };
  const canRunNow =
    task?.status === 'pending' && task.action.kind === 'run' && task.trigger.kind !== 'manual' && !task.paused;
  const hint =
    task?.status === 'ended'
      ? `已結束：${fmtTrigger(task.trigger)} ${ENDED_HOW[endedHow(task)]}。改成之後的時間再儲存，會再排一次。`
      : form.draft().action.kind === 'remind'
        ? `屬於目前的個人檔案「${s.profile?.name ?? ''}」。`
        : `屬於目前的個人檔案「${s.profile?.name ?? ''}」，用它的模型、授權資料夾和 MCP 執行。`;
  // 點進了 MCP 伺服器（UI-22）：整頁換成那個伺服器的工具清單，左上返回這個任務
  if (form.sub) return form.el;
  return (
    <>
      <PageHead back="任務" onBack={() => leave(onDone)} title={title} hint={hint} />
      {form.el}
      {canRunNow && (
        <div className="group">
          <div className="gr link" onClick={runNow}>
            {note ? (
              <span className="lbl">
                馬上執行一次<small className="okt">{note}</small>
              </span>
            ) : (
              <Lbl err={running.err} note="不影響原本的排程；結果在新的對話裡">
                馬上執行一次
              </Lbl>
            )}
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
                className={'gr cap' + (r.threadId && !r.threadGone ? ' row' : '')}
                onClick={() => openRun(r)}
                title={r.threadId && !r.threadGone ? '打開那次的對話' : undefined}
              >
                <span className="lbl">
                  {fmtTaskTime(r.at)}
                  {r.makeup ? '（補做）' : ''}
                </span>
                <span className="val">
                  <span className={BAD_RUN.includes(r.status) ? 'badt' : undefined}>{RUN_TEXT[r.status]}</span>
                  {r.threadGone && ' · 對話已刪除'}
                </span>
                {r.threadId && !r.threadGone && <IcChev />}
              </div>
            ))}
          </div>
        </>
      )}
      <FormActions
        {...(isNew ? {} : { del: { label: '刪除這個任務…', onClick: () => setAskDel(true) } })}
        err={saving.err}
        busy={saving.busy}
        can={!form.problem}
        save={isNew ? '新增' : '儲存'}
        onCancel={onDone}
        onSave={save}
      />
      {task && (
        <Confirm
          open={askDel}
          onClose={() => setAskDel(false)}
          title={`刪除「${task.name}」？`}
          text="不會再提醒或執行，已經執行過的對話會留著；無法復原。"
          onConfirm={() => saving.run(() => api.tasks.remove(task.id)).then((ok) => ok && onDone())}
        />
      )}
    </>
  );
}
