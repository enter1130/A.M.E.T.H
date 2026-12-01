// 對話中建立任務的確認卡（09 §19 步驟 4、10 §8、UI-06「建立任務」）：藍色標籤「建立任務」，名稱、什麼時候、做什麼、
// 使用 Skill（有欄位就先填好）、做完通知、不用問就可以做的操作都可以改；按「建立」走設定頁同一條 tasks.save，存好才回覆允許
// 主視窗和懸浮球小面板共用（Steps 裡用）
import { useEffect, useState } from 'react';
import {
  draftFromArgs,
  TASK_PREALLOW,
  type CreateTaskArgs,
  type SkillSummary,
  type TaskAction,
  type TaskDraft,
  type TaskTrigger,
} from '@projecta/shared';
import { api } from '../state';

type Kind = TaskTrigger['kind'];
const KINDS: [Kind, string][] = [
  ['once', '單次'],
  ['daily', '每天'],
  ['weekdays', '工作日'],
  ['weekly', '每週'],
  ['monthly', '每月'],
  ['manual', '手動'],
];
/** 星期一排在最前面 */
const WEEK: [number, string][] = [
  [1, '一'],
  [2, '二'],
  [3, '三'],
  [4, '四'],
  [5, '五'],
  [6, '六'],
  [0, '日'],
];
const pad = (n: number) => String(n).padStart(2, '0');
/** ISO → <input type="datetime-local"> 用的本地時間 */
const toLocal = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function TaskDraftCard(props: { args: unknown; onDone: (decision: 'allow' | 'deny') => void }) {
  // 確認機制送來的是轉好的任務內容；舊的（或直接拿到工具的原始參數）是攤平的 createTask 參數，也轉成任務內容
  const raw = (props.args ?? {}) as Record<string, unknown>;
  const a = (
    typeof raw.schedule === 'string' ? draftFromArgs(raw as unknown as CreateTaskArgs) : raw
  ) as Partial<TaskDraft>;
  const t0 = a.trigger ?? ({ kind: 'daily', time: '09:00' } as TaskTrigger);
  const act0 = a.action ?? ({ kind: 'remind', text: '' } as TaskAction);
  const [name, setName] = useState(String(a.name ?? ''));
  const [kind, setKind] = useState<Kind>(t0.kind);
  const [at, setAt] = useState(t0.kind === 'once' ? toLocal(t0.at) : '');
  const [time, setTime] = useState('time' in t0 ? t0.time : '09:00');
  const [days, setDays] = useState<number[]>(t0.kind === 'weekly' ? t0.days : [1]);
  const [day, setDay] = useState(t0.kind === 'monthly' ? t0.day : 1);
  const [what, setWhat] = useState<TaskAction['kind']>(act0.kind);
  const [text, setText] = useState(act0.kind === 'remind' ? act0.text : act0.prompt);
  const [skill, setSkill] = useState(act0.kind === 'run' ? (act0.skill?.id ?? '') : '');
  const [values, setValues] = useState<Record<string, string>>(act0.kind === 'run' ? (act0.skill?.values ?? {}) : {});
  const [notify, setNotify] = useState(a.notify !== false);
  const [allow, setAllow] = useState<string[]>(a.allow ?? []);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.skills.list().then(
      (l) => setSkills(l.filter((x) => x.enabled)),
      () => {},
    );
  }, []);
  const sk = skills.find((x) => x.id === skill);

  const draft = (): TaskDraft => {
    const trigger: TaskTrigger =
      kind === 'once'
        ? { kind, at: at ? new Date(at).toISOString() : '' }
        : kind === 'weekly'
          ? { kind, time, days }
          : kind === 'monthly'
            ? { kind, time, day }
            : kind === 'manual'
              ? { kind }
              : { kind, time };
    const action: TaskAction =
      what === 'remind'
        ? { kind: 'remind', text }
        : { kind: 'run', prompt: text, ...(skill ? { skill: { id: skill, values } } : {}) };
    return { name, trigger, action, ...(what === 'run' ? { notify, allow } : {}) };
  };

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.tasks.save(draft());
      props.onDone('allow');
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="card skdraft tkdraft">
      <span className="k info">建立任務</span>
      <b>確認要建立的任務，可以直接改</b>
      <label className="skfld">
        <span>名稱</span>
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="skfld">
        <span>什麼時候</span>
        <div className="tkrow">
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="什麼時候">
            {KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          {kind === 'once' && (
            <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} aria-label="日期和時間" />
          )}
          {kind === 'monthly' && (
            <select value={day} onChange={(e) => setDay(Number(e.target.value))} aria-label="每月幾號">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d} 號
                </option>
              ))}
            </select>
          )}
          {kind !== 'once' && kind !== 'manual' && (
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="時間" />
          )}
        </div>
        {kind === 'weekly' && (
          <div className="tkdays" role="group" aria-label="星期幾">
            {WEEK.map(([d, l]) => (
              <button
                key={d}
                type="button"
                className={days.includes(d) ? 'on' : ''}
                aria-pressed={days.includes(d)}
                onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}
              >
                {l}
              </button>
            ))}
          </div>
        )}
        {kind === 'monthly' && day > 28 && <small className="tknote">沒有 {day} 號的月份在最後一天執行</small>}
      </div>
      <div className="skfld">
        <span>做什麼</span>
        {/* 兩個選項：分段控制（Apple 風格，跟設定頁「類型」同一種） */}
        <div className="seg tkseg" role="group" aria-label="做什麼">
          {(
            [
              ['remind', '只提醒'],
              ['run', '讓助理做事'],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              className={what === k ? 'on' : ''}
              aria-pressed={what === k}
              onClick={() => setWhat(k)}
            >
              {l}
            </button>
          ))}
        </div>
        <textarea
          className="sm"
          value={text}
          placeholder={what === 'remind' ? '提醒的內容' : '要助理做的事，例如：把今天的對話重點整理成三點'}
          onChange={(e) => setText(e.target.value)}
          aria-label={what === 'remind' ? '提醒的內容' : '要助理做的事'}
        />
      </div>
      {what === 'run' && (
        <>
          <label className="skfld">
            <span>使用 Skill</span>
            <select value={skill} onChange={(e) => setSkill(e.target.value)}>
              <option value="">不使用</option>
              {skills.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
              {skill && !sk && skills.length > 0 && <option value={skill}>（這個 Skill 沒有啟用）</option>}
            </select>
          </label>
          {/* Skill 有欄位：建立任務就先填好，執行時不問（07 §5.9 ③） */}
          {sk?.fields.map((f) => (
            <label key={f.label} className="skfld">
              <span>
                {f.label}
                {f.required ? '' : '（選填）'}
              </span>
              {f.type === 'select' ? (
                <select
                  value={values[f.label] ?? ''}
                  onChange={(e) => setValues({ ...values, [f.label]: e.target.value })}
                >
                  <option value="">請選擇</option>
                  {(f.options ?? []).map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.type === 'date' ? 'date' : 'text'}
                  value={values[f.label] ?? ''}
                  onChange={(e) => setValues({ ...values, [f.label]: e.target.value })}
                />
              )}
            </label>
          ))}
          <label className="tkchk">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            做完通知
          </label>
          <div className="skfld">
            <span>不用問就可以做的操作（你不在電腦前時）</span>
            <div className="tkallow">
              {TASK_PREALLOW.map((x) => (
                <label key={x.tool} className="tkchk">
                  <input
                    type="checkbox"
                    checked={allow.includes(x.tool)}
                    onChange={(e) =>
                      setAllow(e.target.checked ? [...allow, x.tool] : allow.filter((y) => y !== x.tool))
                    }
                  />
                  {x.label}
                </label>
              ))}
            </div>
          </div>
          <p>沒勾的操作會暫停等你確認，刪除一律會問；之後可以在設定的「任務」修改。</p>
        </>
      )}
      {err && <small className="skerr">{err}</small>}
      <div className="acts">
        <button className="btn" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy} onClick={() => void create()}>
          建立
        </button>
      </div>
    </div>
  );
}
