// 任務的表單（09 §19、10 §8、UI-06 任務編輯）：設定頁的新增 / 編輯、對話中的「建立任務」確認卡共用；版面是 Apple 設定頁的分組列
// 什麼時候：單次 / 重複 / 手動（重複再分每天 / 工作日 / 每週 / 每月）；做什麼：只提醒 / 讓助理做事（手動只能讓助理做事）；
// 讓助理做事：指令、使用 Skill（Skill 要的資料寫在補充說明裡；欄位 2026-12-08 拿掉，技術驗證 47）、不用問就可以做的操作、做完通知
import { useEffect, useState, type ReactNode } from 'react';
import { TASK_PREALLOW, type SkillSummary, type TaskAction, type TaskDraft, type TaskTrigger } from '@projecta/shared';
import { api } from '../state';
import { DateField, DayField, TimeField } from './Pickers';

type Mode = 'once' | 'repeat' | 'manual';
type Rep = 'daily' | 'weekdays' | 'weekly' | 'monthly';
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
/** 單次：日期和時間分開選，合在一起放（「日期T時間」，沒選的那半邊是空的） */
const dateOf = (at: string) => at.split('T')[0] ?? '';
const timeOf = (at: string) => at.split('T')[1] ?? '';
const joinAt = (d: string, t: string) => (d || t ? `${d}T${t}` : '');
/** 日期和時間都選了 */
const fullAt = (at: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at);
/** ISO → 本地時間「YYYY-MM-DDTHH:mm」 */
const toLocal = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** 分段控制（Apple 風格，跟設定頁其他地方同一種） */
function Seg<T extends string>(p: { label: string; value: T; items: [T, string, boolean?][]; onPick: (v: T) => void }) {
  return (
    <div className="seg" role="group" aria-label={p.label}>
      {p.items.map(([k, l, off]) => (
        <button
          key={k}
          type="button"
          disabled={off}
          className={p.value === k ? 'on' : ''}
          aria-pressed={p.value === k}
          onClick={() => p.onPick(k)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

export function useTaskForm(init: Partial<TaskDraft>): {
  el: ReactNode;
  draft: () => TaskDraft;
  /** 還不能建立的原因（沒填時間、Skill 對不到啟用中的等）；可以建立是 null */
  problem: string | null;
} {
  const t0 = init.trigger ?? ({ kind: 'daily', time: '09:00' } as TaskTrigger);
  const a0 = init.action ?? ({ kind: 'remind', text: '' } as TaskAction);
  const [name, setName] = useState(String(init.name ?? ''));
  const [mode, setMode] = useState<Mode>(t0.kind === 'once' ? 'once' : t0.kind === 'manual' ? 'manual' : 'repeat');
  const [rep, setRep] = useState<Rep>(t0.kind === 'once' || t0.kind === 'manual' ? 'daily' : t0.kind);
  const [at, setAt] = useState(t0.kind === 'once' ? toLocal(t0.at) : '');
  const [time, setTime] = useState('time' in t0 ? t0.time : '09:00');
  const [days, setDays] = useState<number[]>(t0.kind === 'weekly' ? t0.days : [1]);
  const [day, setDay] = useState(t0.kind === 'monthly' ? t0.day : 1);
  const [what, setWhat] = useState<TaskAction['kind']>(a0.kind);
  const [text, setText] = useState(a0.kind === 'remind' ? a0.text : a0.prompt);
  const [skill, setSkill] = useState(a0.kind === 'run' ? (a0.skill?.id ?? '') : '');
  const [notify, setNotify] = useState(init.notify !== false);
  const [allow, setAllow] = useState<string[]>(init.allow ?? []);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  /** 啟用中的 Skill 讀到了沒（讀不到就不判斷 Skill 對不對） */
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void api.skills.list().then(
      (l) => {
        setSkills(l.filter((x) => x.enabled));
        setLoaded(true);
      },
      () => {},
    );
  }, []);
  // 手動的任務只能讓助理做事（任務卡，07 §5.9 ④）
  const kind: TaskAction['kind'] = mode === 'manual' ? 'run' : what;
  const sk = skills.find((x) => x.id === skill);
  // 填的 Skill 對不到啟用中的（例如模型填了中文名稱，技術驗證 55）：確認卡擋住「建立」，請使用者重選
  const skillMissing = loaded && kind === 'run' && !!skill && !sk;
  // 確認卡擋住「建立」的原因（助理沒填時間等；存檔時 Main 也會擋，這裡先擋，不用存失敗再跳一次卡，2026-12-09）
  const problem =
    mode === 'once' && !fullAt(at)
      ? '還沒填日期和時間。'
      : mode === 'repeat' && !/^\d{1,2}:\d{2}$/.test(time)
        ? '還沒填時間。'
        : mode === 'repeat' && rep === 'weekly' && !days.length
          ? '每週要選至少一天。'
          : skillMissing
            ? '指定的 Skill 沒有啟用，請重新選擇 Skill，或選「不使用」。'
            : null;

  const draft = (): TaskDraft => {
    const trigger: TaskTrigger =
      mode === 'once'
        ? { kind: 'once', at: fullAt(at) ? new Date(at).toISOString() : '' }
        : mode === 'manual'
          ? { kind: 'manual' }
          : rep === 'weekly'
            ? { kind: 'weekly', time, days }
            : rep === 'monthly'
              ? { kind: 'monthly', time, day }
              : { kind: rep, time };
    const action: TaskAction =
      kind === 'remind'
        ? { kind: 'remind', text }
        : { kind: 'run', prompt: text, ...(skill ? { skill: { id: skill } } : {}) };
    return { name, trigger, action, ...(kind === 'run' ? { notify, allow } : {}) };
  };

  // 版面照 UI-06（Apple 設定頁的分組列）：一組一張圓角卡，每一列左邊標題、右邊控制項；開關用 switch
  const el = (
    <div className="tkform">
      <div className="group">
        <div className="gr">
          <span className="lbl">名稱</span>
          <input
            type="text"
            className="wide"
            value={name}
            maxLength={30}
            placeholder="例如：週報草稿"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">什麼時候</span>
          <Seg
            label="什麼時候"
            value={mode}
            items={[
              ['once', '單次'],
              ['repeat', '重複'],
              ['manual', '手動'],
            ]}
            onPick={setMode}
          />
        </div>
        {mode === 'once' && (
          // 日期、時間各一列，跟重複的「時間」同一個位置（2026-12-09 使用者決定）
          <>
            <div className="gr">
              <span className="lbl">日期</span>
              <DateField value={dateOf(at)} onChange={(d) => setAt(joinAt(d, timeOf(at)))} />
            </div>
            <div className="gr">
              <span className="lbl">時間</span>
              <TimeField value={timeOf(at)} onChange={(x) => setAt(joinAt(dateOf(at), x))} />
            </div>
          </>
        )}
        {mode === 'repeat' && (
          <>
            <div className="gr">
              <span className="lbl">重複</span>
              <Seg
                label="重複"
                value={rep}
                items={[
                  ['daily', '每天'],
                  ['weekdays', '工作日'],
                  ['weekly', '每週'],
                  ['monthly', '每月'],
                ]}
                onPick={setRep}
              />
            </div>
            {rep === 'weekly' && (
              <div className="gr">
                <span className="lbl">
                  星期<small>可以多選</small>
                </span>
                <div className="days" role="group" aria-label="星期幾">
                  {WEEK.map(([d, l]) => (
                    <button
                      key={d}
                      type="button"
                      className={days.includes(d) ? 'on' : ''}
                      aria-pressed={days.includes(d)}
                      // 至少留一天
                      onClick={() =>
                        setDays(
                          days.includes(d) ? (days.length > 1 ? days.filter((x) => x !== d) : days) : [...days, d],
                        )
                      }
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {rep === 'monthly' && (
              <div className="gr">
                <span className="lbl">
                  日期<small>那個月沒有這一天時，在最後一天執行</small>
                </span>
                <DayField value={day} onChange={setDay} />
              </div>
            )}
            <div className="gr">
              <span className="lbl">時間</span>
              <TimeField value={time} onChange={setTime} />
            </div>
          </>
        )}
        {mode === 'manual' && (
          <div className="gr">
            <span className="lbl val">在輸入欄打 / 選這個任務來執行，會在目前的對話裡跑</span>
          </div>
        )}
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">做什麼</span>
          <Seg
            label="做什麼"
            value={kind}
            items={
              mode === 'manual'
                ? [['run', '讓助理做事']]
                : [
                    ['remind', '只提醒'],
                    ['run', '讓助理做事'],
                  ]
            }
            onPick={setWhat}
          />
        </div>
        {kind === 'remind' ? (
          <div className="gr">
            <span className="lbl">提醒內容</span>
            <input
              type="text"
              className="wide"
              value={text}
              placeholder="例如：交電費"
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        ) : (
          <>
            {/* 先選「怎麼做」（Skill）再寫「這次要做什麼」，跟對話裡打 / 選 Skill 再補充同一個順序；選了 Skill 指令就是選填的補充 */}
            <div className="gr">
              <span className="lbl">
                使用 Skill<small>選填；指定了就一定照它的做法</small>
              </span>
              <select className="sm" value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="使用 Skill">
                <option value="">不使用</option>
                {skills.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
                {skillMissing && <option value={skill}>（這個 Skill 沒有啟用）</option>}
              </select>
            </div>
            <div className="gr col">
              <span>{skill ? '補充說明（選填）' : '指令'}</span>
              <textarea
                className="sm"
                value={text}
                placeholder={skill ? '這個 Skill 要用的資料、要特別注意的事' : '例如：把今天的對話重點整理成三點'}
                onChange={(e) => setText(e.target.value)}
                aria-label={skill ? '補充說明' : '指令'}
              />
            </div>
          </>
        )}
      </div>
      {kind === 'run' && (
        <>
          <div className="group">
            <div className="gr col">
              <span>不用問就可以做的操作</span>
              <small>你不在電腦前時，沒勾的操作會暫停等你確認，24 小時沒回應就停止。</small>
            </div>
            {TASK_PREALLOW.map((x) => (
              <div key={x.tool} className="gr">
                <label className="chk">
                  <input
                    type="checkbox"
                    checked={allow.includes(x.tool)}
                    onChange={(e) =>
                      setAllow(e.target.checked ? [...allow, x.tool] : allow.filter((y) => y !== x.tool))
                    }
                  />
                  {x.label}
                </label>
              </div>
            ))}
            <div className="gr dis">
              <label className="chk">
                <input type="checkbox" disabled />
                刪除（移到資源回收筒）
              </label>
              <span className="sp" />
              <small className="act2">危險操作一律會問</small>
            </div>
          </div>
          <div className="group">
            <div className="gr">
              <span className="lbl">
                做完通知<small>失敗時一律通知</small>
              </span>
              <button
                type="button"
                className={'switch' + (notify ? ' on' : '')}
                aria-label="做完通知"
                aria-pressed={notify}
                onClick={() => setNotify(!notify)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
  return { el, draft, problem };
}
