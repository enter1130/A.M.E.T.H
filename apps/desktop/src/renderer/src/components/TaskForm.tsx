// 任務的表單（09 §19、10 §8、UI-06 任務編輯）：設定頁的新增 / 編輯、對話中的「建立任務」確認卡共用；版面是 Apple 設定頁的分組列
// 什麼時候：單次 / 重複 / 手動（重複再分每天 / 工作日 / 每週 / 每月）；做什麼：只提醒 / 讓助理做事（手動只能讓助理做事）；
// 讓助理做事：指令、使用 Skill（Skill 要的資料寫在補充說明裡；欄位 2026-12-08 拿掉，技術驗證 47）、做完通知（指令下面，UI-25）、不用問就可以做的操作
// 不用問就可以做的操作（UI-22、09 §34）：內建的用開關；MCP 工具每個伺服器一列，點進去（設定頁整頁、對話裡整張卡換成那個伺服器的工具清單）選
import { useState, type ReactNode } from 'react';
import {
  checkTaskDraft,
  taskSkillProblem,
  fmtWeekdays,
  mcpPreallowKey,
  NAME_MAX,
  pad2,
  TASK_PREALLOW,
  TASK_PROMPT_MAX,
  TASK_TEXT_MAX,
  WEEK_NAMES,
  WEEK_ORDER,
  ymd,
  type TaskAction,
  type TaskDraft,
  type TaskField,
  type TaskTrigger,
} from '@projecta/shared';
import { useField, type CardDraft } from './cardDraft';
import { DateField, DayField, TimeField } from './Pickers';
import { Count, PageHead, Seg, Switch } from './controls';
import { IcChev, IcMcp } from './icons';
import { useMcpAsk } from './useMcpAsk';
import { useSkills } from './useSkills';

type Mode = 'once' | 'repeat' | 'manual';
type Rep = 'daily' | 'weekdays' | 'weekly' | 'monthly';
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
  return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** 任務內容 → 表單各欄的值（初始值；修改時也用來算「原本」的值） */
function fieldsOf(init: Partial<TaskDraft>) {
  const t0 = init.trigger ?? ({ kind: 'daily', time: '09:00' } as TaskTrigger);
  const a0 = init.action ?? ({ kind: 'remind', text: '' } as TaskAction);
  return {
    name: String(init.name ?? ''),
    mode: (t0.kind === 'once' ? 'once' : t0.kind === 'manual' ? 'manual' : 'repeat') as Mode,
    rep: (t0.kind === 'once' || t0.kind === 'manual' ? 'daily' : t0.kind) as Rep,
    at: t0.kind === 'once' ? toLocal(t0.at) : '',
    time: 'time' in t0 ? t0.time : '09:00',
    days: t0.kind === 'weekly' ? t0.days : [1],
    day: t0.kind === 'monthly' ? t0.day : 1,
    what: a0.kind,
    text: a0.kind === 'remind' ? a0.text : a0.prompt,
    skill: a0.kind === 'run' ? (a0.skill?.id ?? '') : '',
    notify: init.notify !== false,
    allow: init.allow ?? [],
    paused: init.paused === true,
  };
}
const MODE_L: Record<Mode, string> = { once: '單次', repeat: '重複', manual: '手動' };
const REP_L: Record<Rep, string> = { daily: '每天', weekdays: '工作日', weekly: '每週', monthly: '每月' };
const KIND_L: Record<TaskAction['kind'], string> = { remind: '只提醒', run: '讓助理做事' };
/** 「原本」後面的值：太長的文字截短 */
const short = (s: string) => (s.length > 12 ? `${s.slice(0, 12)}…` : s || '空白');

/**
 * back：點進 MCP 伺服器後，左上返回鍵的文字（回到這個表單，例如任務名稱、「建立任務」）。
 * before：對話中「修改任務」卡（09 §29、UI-06「修改任務」）傳原本的任務內容；
 * 跟原本不一樣的欄位標藍框，旁邊小字「原本 X」
 */
export function useTaskForm(
  init: Partial<TaskDraft>,
  back: string,
  before?: Partial<TaskDraft>,
  /** 存著的那個任務原本指定的 Skill（修改時）：它不在了才說「已刪除」（UI-40） */
  had?: string,
  /** 對話裡的確認卡：欄位放在 Main（主視窗和小面板同一份）；設定頁沒有 */
  card?: CardDraft,
): {
  el: ReactNode;
  /** 點進了 MCP 伺服器（el 是那個伺服器的工具清單）：外面只放 el，其他的（標題、按鈕）先收起來 */
  sub: boolean;
  draft: () => TaskDraft;
  /** 還不能建立、儲存的原因（沒填名稱或時間、時間已經過了、Skill 對不到啟用中的等；表單在那一欄下面顯示，UI-35）；可以是 null */
  problem: string | null;
} {
  const f0 = fieldsOf(init);
  const [name, setName] = useField(card, 'name', f0.name);
  const [mode, setMode] = useField<Mode>(card, 'mode', f0.mode);
  const [rep, setRep] = useField<Rep>(card, 'rep', f0.rep);
  const [at, setAt] = useField(card, 'at', f0.at);
  const [time, setTime] = useField(card, 'time', f0.time);
  const [days, setDays] = useField<number[]>(card, 'days', f0.days);
  const [day, setDay] = useField(card, 'day', f0.day);
  const [what, setWhat] = useField<TaskAction['kind']>(card, 'what', f0.what);
  const [text, setText] = useField(card, 'text', f0.text);
  const [skill, setSkill] = useField(card, 'skill', f0.skill);
  const [notify, setNotify] = useField(card, 'notify', f0.notify);
  const [allow, setAllow] = useField<string[]>(card, 'allow', f0.allow);
  const [paused, setPaused] = useField(card, 'paused', f0.paused);
  /** 點進去的 MCP 伺服器 */
  const [srvId, setSrvId] = useState<string | null>(null);
  const mcp = useMcpAsk();
  // 伺服器全部列（UI-36 ⑥）：有「詢問」工具的才點得進去，其他的寫原因
  const srv = mcp.find((m) => m.id === srvId && m.tools.length);
  // 點進去後斷線、權限改掉（沒有工具可選了）：回到表單，重新連上時不會又跑進去（React 在畫面算的時候調整狀態的做法）
  if (srvId && !srv) setSrvId(null);
  const keysOf = (id: string, tools: string[]) => tools.map((t) => mcpPreallowKey(id, t));
  const toggle = (key: string, on: boolean) => setAllow(on ? [...allow, key] : allow.filter((x) => x !== key));
  const all = useSkills().list;
  const skills = all?.filter((x) => x.enabled) ?? [];
  /** 啟用中的 Skill 讀到了沒（讀不到就不判斷 Skill 對不對） */
  const loaded = !!all;
  // 手動的任務只能讓助理做事（任務卡，07 §5.9 ④）
  const kind: TaskAction['kind'] = mode === 'manual' ? 'run' : what;
  const sk = skills.find((x) => x.id === skill);
  // 填的 Skill 對不到啟用中的（例如模型填了中文名稱，技術驗證 55；或已經刪掉，UI-40）：擋住「建立」「儲存」，請使用者重選
  const skillMissing = loaded && kind === 'run' && !!skill && !sk;
  /** 原本就指定它、現在不在了＝刪掉了（UI-40）；其他對不到的照舊說沒有啟用 */
  const skillGone = skillMissing && skill === had && !all?.some((x) => x.id === skill);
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
    return {
      name,
      trigger,
      action,
      ...(kind === 'run' ? { notify, allow } : {}),
      ...(mode === 'repeat' && paused ? { paused: true } : {}),
    };
  };

  // 擋住「建立」「儲存」的原因：跟 Main 存之前是同一份（checkTaskDraft、taskSkillProblem；時間已過、沒填的、
  // Skill 刪掉、沒啟用、需要的 MCP 伺服器沒開啟都在這裡先擋，確認卡不用存失敗再跳一次）
  const check = checkTaskDraft(draft(), Date.now());
  const skillBad = loaded
    ? taskSkillProblem(draft(), {
        exists: (id) => !!all?.some((x) => x.id === id),
        enabled: (id) => skills.some((x) => x.id === id),
        mcpOff: (id) => all?.find((x) => x.id === id)?.missingMcp.filter((m) => m.why === 'off') ?? [],
        had,
      })
    : null;
  const bad: { field: TaskField | 'skill'; problem: string } | null =
    'problem' in check ? check : skillBad ? { field: 'skill', problem: skillBad } : null;
  const problem = bad?.problem ?? null;
  /** 出問題的那一欄：標籤下面紅字（取代原本的說明） */
  const errOf = (f: TaskField | 'skill', note?: string) =>
    bad?.field === f ? <small className="err">{bad.problem}</small> : note ? <small>{note}</small> : null;

  // 修改任務：跟原本不一樣的列加 chg（控制項藍框），「原本 X」放在控制項前面
  const b = before ? fieldsOf(before) : null;
  const bKind: TaskAction['kind'] | undefined = b ? (b.mode === 'manual' ? 'run' : b.what) : undefined;
  const skillName = (id: string) => (id ? (all?.find((x) => x.id === id)?.name ?? id) : '不使用');
  const was = (changed: boolean, old: string) =>
    changed ? { cls: 'gr chg', note: <span className="was">原本 {old}</span> } : { cls: 'gr', note: null };
  const c = {
    name: was(!!b && b.name !== name, short(b?.name ?? '')),
    mode: was(!!b && b.mode !== mode, b ? MODE_L[b.mode] : ''),
    rep: was(!!b && b.mode === 'repeat' && b.rep !== rep, b ? REP_L[b.rep] : ''),
    date: was(!!b && b.mode === 'once' && dateOf(b.at) !== dateOf(at), b ? dateOf(b.at) : ''),
    otime: was(!!b && b.mode === 'once' && timeOf(b.at) !== timeOf(at), b ? timeOf(b.at) : ''),
    days: was(!!b && b.rep === 'weekly' && fmtWeekdays(b.days) !== fmtWeekdays(days), b ? fmtWeekdays(b.days) : ''),
    day: was(!!b && b.rep === 'monthly' && b.day !== day, b ? `${b.day} 號` : ''),
    time: was(!!b && b.mode === 'repeat' && b.time !== time, b?.time ?? ''),
    paused: was(!!b && b.mode === 'repeat' && b.paused !== paused, b?.paused ? '開' : '關'),
    kind: was(!!b && bKind !== kind, bKind ? KIND_L[bKind] : ''),
    text: was(!!b && bKind === kind && b.text !== text, short(b?.text ?? '')),
    skill: was(!!b && bKind === 'run' && b.skill !== skill, skillName(b?.skill ?? '')),
    notify: was(!!b && bKind === 'run' && b.notify !== notify, b?.notify ? '開' : '關'),
  };

  // 版面照 UI-06（Apple 設定頁的分組列）：一組一張圓角卡，每一列左邊標題、右邊控制項；開關用 switch
  const el = (
    <div className="dform">
      <div className="group">
        <div className={c.name.cls}>
          <span className="lbl">名稱{errOf('name')}</span>
          {c.name.note}
          <input
            type="text"
            className="wide"
            value={name}
            maxLength={NAME_MAX}
            placeholder="例如：週報草稿"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <div className="group">
        <div className={c.mode.cls}>
          <span className="lbl">什麼時候{errOf('mode')}</span>
          {c.mode.note}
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
            <div className={c.date.cls}>
              <span className="lbl">日期{errOf('at')}</span>
              {c.date.note}
              <DateField value={dateOf(at)} onChange={(d) => setAt(joinAt(d, timeOf(at)))} />
            </div>
            <div className={c.otime.cls}>
              <span className="lbl">時間</span>
              {c.otime.note}
              <TimeField value={timeOf(at)} onChange={(x) => setAt(joinAt(dateOf(at), x))} />
            </div>
          </>
        )}
        {mode === 'repeat' && (
          <>
            <div className={c.rep.cls}>
              <span className="lbl">重複</span>
              {c.rep.note}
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
              <div className={c.days.cls}>
                <span className="lbl">星期{errOf('days', '可以多選')}</span>
                {c.days.note}
                <div className="days" role="group" aria-label="星期幾">
                  {WEEK_ORDER.map((d) => (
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
                      {WEEK_NAMES[d]}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {rep === 'monthly' && (
              <div className={c.day.cls}>
                <span className="lbl">日期{errOf('day', '那個月沒有這一天時，在最後一天執行')}</span>
                {c.day.note}
                <DayField value={day} onChange={setDay} />
              </div>
            )}
            <div className={c.time.cls}>
              <span className="lbl">時間{errOf('time')}</span>
              {c.time.note}
              <TimeField value={time} onChange={setTime} />
            </div>
            {/* 暫停（UI-42）：設定頁編輯、對話的修改任務卡同一列；清單上的開關照舊 */}
            <div className={c.paused.cls}>
              <span className="lbl">暫停</span>
              {c.paused.note}
              <Switch on={paused} label="暫停" onChange={setPaused} />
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
        <div className={c.kind.cls}>
          <span className="lbl">做什麼{errOf('kind')}</span>
          {c.kind.note}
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
          <div className={c.text.cls}>
            <span className="lbl">提醒內容{errOf('text')}</span>
            {c.text.note}
            <input
              type="text"
              className="wide"
              value={text}
              maxLength={TASK_TEXT_MAX}
              placeholder="例如：交電費"
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        ) : (
          <>
            {/* 先選「怎麼做」（Skill）再寫「這次要做什麼」，跟對話裡打 / 選 Skill 再補充同一個順序；選了 Skill 指令就是選填的補充 */}
            <div className={c.skill.cls}>
              <span className="lbl">使用 Skill{errOf('skill', '選填；指定了就一定照它的做法')}</span>
              {c.skill.note}
              <select className="sm" value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="使用 Skill">
                <option value="">不使用</option>
                {skills.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
                {skillMissing && (
                  <option value={skill}>{skillGone ? '（這個 Skill 已刪除）' : '（這個 Skill 沒有啟用）'}</option>
                )}
              </select>
            </div>
            <div className={`${c.text.cls} col`}>
              <span>
                {skill ? '補充說明（選填）' : '指令'}
                {errOf('text')}
                {c.text.note}
              </span>
              <textarea
                className="ta"
                value={text}
                maxLength={TASK_PROMPT_MAX}
                placeholder={skill ? '這個 Skill 要用的資料、要特別注意的事' : '例如：把今天的對話重點整理成三點'}
                onChange={(e) => setText(e.target.value)}
                aria-label={skill ? '補充說明' : '指令'}
              />
              <Count n={text.length} max={TASK_PROMPT_MAX} />
            </div>
            {/* 做完要不要通知跟「做什麼」放在一起，權限的兩組留在最後（UI-25） */}
            <div className={c.notify.cls}>
              <span className="lbl">做完通知</span>
              {c.notify.note}
              <Switch on={notify} label="做完通知" onChange={setNotify} />
            </div>
          </>
        )}
      </div>
      {kind === 'run' && (
        <>
          <div className="gtitle">不用問就可以做的操作</div>
          <div className="group">
            {TASK_PREALLOW.map((x) => (
              <div key={x.tool} className="gr">
                <span className="lbl">{x.label}</span>
                <Switch on={allow.includes(x.tool)} label={x.label} onChange={(on) => toggle(x.tool, on)} />
              </div>
            ))}
          </div>
          {!!mcp.length && (
            <>
              <div className="gtitle">MCP 工具</div>
              <p className="gnote">打開的工具，執行這個任務時不用先問你。</p>
              <div className="group">
                {mcp.map((m) => {
                  const open = m.tools.length > 0;
                  const n = keysOf(m.id, m.tools).filter((k) => allow.includes(k)).length;
                  return (
                    <div
                      key={m.id}
                      className={'gr cap' + (open ? ' row' : '')}
                      onClick={open ? () => setSrvId(m.id) : undefined}
                    >
                      <IcMcp />
                      <span className="lbl">
                        {m.name}
                        {m.note ? (
                          <small className={m.note.err ? 'err' : undefined}>{m.note.text}</small>
                        ) : (
                          <small>打開了 {n} 個工具</small>
                        )}
                      </span>
                      {open && <IcChev />}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
  if (srv) {
    const keys = keysOf(srv.id, srv.tools);
    const allOn = keys.every((k) => allow.includes(k));
    return {
      el: (
        <div className="dform">
          <PageHead
            back={back}
            onBack={() => setSrvId(null)}
            title={srv.name}
            hint="打開的工具，執行這個任務時不用先問你。"
          />
          <div className="ghead">
            <span className="gtitle">工具</span>
            <button
              type="button"
              className="tbtn"
              onClick={() =>
                setAllow(allOn ? allow.filter((x) => !keys.includes(x)) : [...new Set([...allow, ...keys])])
              }
            >
              {allOn ? '全部關閉' : '全部打開'}
            </button>
          </div>
          <div className="group">
            {srv.tools.map((t, i) => (
              <div key={t} className="gr">
                <span className="lbl">{t}</span>
                <Switch on={allow.includes(keys[i]!)} label={t} onChange={(on) => toggle(keys[i]!, on)} />
              </div>
            ))}
          </div>
        </div>
      ),
      sub: true,
      draft,
      problem,
    };
  }
  return { el, sub: false, draft, problem };
}
