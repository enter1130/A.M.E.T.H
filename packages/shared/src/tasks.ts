// 任務（07 §5、§5.9、09 §19）：什麼時候（單次、重複、手動）＋做什麼（只提醒、讓助理做事）。提醒就是「只提醒」的任務，只有這一種資料
import { NAME_MAX } from './models.js';
import { mcpMissingText, type SkillMcpMissing } from './skills.js';
import { TOOL_LABELS } from './tool-labels.js';
import { goneText, pad2, WEEK_NAMES, WEEK_ORDER } from './util.js';

/**
 * 狀態：等待中 / 錯過了（單次的提醒到點時 App 沒開，等使用者按「知道了」）/ 已結束（單次的到點了，或錯過的按了「知道了」；留 TASK_KEEP_DAYS 天）。
 * 重複和手動的任務一直是「等待中」（下一次的時間另外記）。刪除就是從檔案拿掉
 */
export type TaskStatus = 'pending' | 'missed' | 'ended';

/** 什麼時候（07 §5.9 ③）：單次、每天、工作日、每週（可多選星期，0 是星期日）、每月（沒有那一天就在最後一天）、手動（任務卡）；用電腦時區 */
export type TaskTrigger =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'monthly'; time: string; day: number }
  | { kind: 'manual' };

/** 做什麼：只提醒；讓助理做事（一段指令，可以指定 Skill；要給 Skill 的資料直接寫在指令裡） */
export type TaskAction = { kind: 'remind'; text: string } | { kind: 'run'; prompt: string; skill?: { id: string } };

/** 一次執行的紀錄（設定頁「最近執行」，點了打開那次的對話） */
export interface TaskRun {
  /** 開始的時間（排隊中：排進去的時間） */
  at: string;
  /** 那次開的對話（只提醒沒有） */
  threadId?: string;
  /** 那次的對話已經刪掉了（「最近執行」寫「對話已刪除」、點不進去，UI-43）；threadId 留著，task-runner 照樣找得到那一筆 */
  threadGone?: boolean;
  /** queued：排隊中（還沒開始）；incomplete：沒做完（步數上限、被截斷、沒寫出回答，對話裡可以按「繼續」） */
  status: 'queued' | 'running' | 'waiting' | 'done' | 'incomplete' | 'failed' | 'stopped' | 'missed';
  /** 錯過了、補做的那一次 */
  makeup?: boolean;
}

/**
 * 給助理看的一筆任務：listTasks 的每一筆（Main 的 tasks.list），tasks.get 另外加上 draft。
 * 工具的 outputSchema 照這個型別寫（packages/tools 的 tasks.ts）
 */
export interface TaskBrief {
  id: string;
  name: string;
  /** 什麼時候（「每天 08:30」「12/15（二）15:00」，暫停的加「（已暫停）」） */
  time: string;
  /** 提醒的內容或要助理做的事 */
  text: string;
  what: '只提醒' | '讓助理做事';
  status: '等待中' | '錯過了' | '已結束';
}

/** tasks.json 裡的一筆（Main 保存） */
export interface Task {
  id: string;
  profileId: string;
  /** 建立這個任務的對話 */
  threadId: string | null;
  name: string;
  trigger: TaskTrigger;
  action: TaskAction;
  /**
   * 你不在電腦前時不用問就可以做的工具（只能選需確認等級的，09 §19 決定 ③）：
   * 內建的存工具名稱（TASK_PREALLOW），MCP 的存 mcpPreallowKey（09 §34）
   */
  allow?: string[];
  /** 讓助理做事：做完要不要通知（失敗一律通知；預設要） */
  notify?: boolean;
  /** 暫停（重複的任務） */
  paused?: boolean;
  /** 重複的任務：下一次的時間（ISO）；單次看 trigger.at；手動、暫停沒有 */
  next?: string | null;
  /** 最近幾次的執行（新的在前，最多 TASK_RUNS_KEEP 次） */
  runs?: TaskRun[];
  createdAt: string;
  status: TaskStatus;
  /** 狀態最後改變的時間（已結束的從這裡算留幾天） */
  updatedAt: string;
}

/** 新增 / 修改任務的內容（設定頁、對話中的「新增任務」確認卡；Main 檢查後存） */
export interface TaskDraft {
  name: string;
  trigger: TaskTrigger;
  action: TaskAction;
  allow?: string[];
  notify?: boolean;
  /** 暫停（只有重複的；表單「什麼時候」那一組最後一列，UI-42） */
  paused?: boolean;
}

/**
 * 「不用問就可以做的操作」可以選的內建工具（09 §19 決定 ③）：只有需確認等級的（07 §3.2）；
 * 刪除是危險等級，一律會問，不能選。另外可以選 MCP 伺服器上權限是「詢問」的工具（mcpPreallowKey，09 §34）
 */
export const TASK_PREALLOW: readonly { tool: string; label: string }[] = [
  // 寫入、修改、建資料夾是 Mastra Workspace 的工具（09 §24）
  'mastra_workspace_write_file',
  'mastra_workspace_edit_file',
  'mastra_workspace_mkdir',
  'moveFiles',
  'copyFiles',
].map((tool) => ({ tool, label: TOOL_LABELS[tool] ?? tool }));

/**
 * MCP 工具在預先允許清單裡的名稱（09 §34）：用伺服器的 ID＋工具在伺服器上的名稱。
 * 不用 Agent 裡的工具名稱：那個前置詞會因為伺服器改名、名稱撞到而變
 */
export const mcpPreallowKey = (serverId: string, tool: string) => `mcp:${serverId}/${tool}`;

/** mcpPreallowKey 拆回伺服器 ID 和工具名稱；不是 MCP 的回 null */
export function parseMcpPreallowKey(key: string): { serverId: string; tool: string } | null {
  if (!key.startsWith('mcp:')) return null;
  const rest = key.slice(4);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  return { serverId: rest.slice(0, slash), tool: rest.slice(slash + 1) };
}

/** 對話中的 createTask 工具的參數（攤平，gemma 比較好填，技術驗證 20） */
export interface CreateTaskArgs {
  name: string;
  schedule: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'manual';
  time?: string;
  weekdays?: number[];
  monthDay?: number;
  action: 'remind' | 'run';
  text: string;
  skill?: string;
  notify?: boolean;
  /** 暫停、繼續（只有 updateTask 有這個欄位，技術驗證 108） */
  paused?: boolean;
}

/**
 * createTask 的參數 → 任務的內容（確認卡上可以改，按「新增」才存）。
 * 模型沒填的不補預設值（時間空白、星期沒選、幾號是 0）：卡片照樣跳，checkTaskDraft 說少了什麼，使用者填了才能按「新增」
 */
export function draftFromArgs(a: CreateTaskArgs): TaskDraft {
  const time = String(a.time ?? '');
  const trigger: TaskTrigger =
    a.schedule === 'once'
      ? { kind: 'once', at: time }
      : a.schedule === 'weekly'
        ? { kind: 'weekly', time, days: a.weekdays ?? [] }
        : a.schedule === 'monthly'
          ? { kind: 'monthly', time, day: a.monthDay ?? 0 }
          : a.schedule === 'manual'
            ? { kind: 'manual' }
            : { kind: a.schedule, time };
  const action: TaskAction =
    a.action === 'remind'
      ? { kind: 'remind', text: a.text }
      : { kind: 'run', prompt: a.text, ...(a.skill ? { skill: { id: a.skill } } : {}) };
  return { name: a.name, trigger, action, notify: a.notify !== false, ...(a.paused ? { paused: true } : {}) };
}

/** 任務的內容 → createTask 那種攤平的參數（對話中修改任務時，跟模型只填的要改的欄位合起來，09 §29） */
export function argsFromDraft(d: TaskDraft): CreateTaskArgs {
  const t = d.trigger;
  const sched: Pick<CreateTaskArgs, 'schedule' | 'time' | 'weekdays' | 'monthDay'> =
    t.kind === 'once'
      ? { schedule: 'once', time: t.at }
      : t.kind === 'manual'
        ? { schedule: 'manual' }
        : t.kind === 'weekly'
          ? { schedule: 'weekly', time: t.time, weekdays: t.days }
          : t.kind === 'monthly'
            ? { schedule: 'monthly', time: t.time, monthDay: t.day }
            : { schedule: t.kind, time: t.time };
  const a = d.action;
  return {
    name: d.name,
    ...sched,
    ...(a.kind === 'remind'
      ? { action: 'remind' as const, text: a.text }
      : { action: 'run' as const, text: a.prompt, ...(a.skill ? { skill: a.skill.id } : {}) }),
    notify: d.notify !== false,
    ...(d.paused ? { paused: true } : {}),
  };
}

/** 存好的任務的內容（修改時的「原本」：對話裡的修改卡、設定頁的表單都從這裡比） */
export const taskDraftOf = (t: Task): TaskDraft => ({
  name: t.name,
  trigger: t.trigger,
  action: t.action,
  ...(t.notify === undefined ? {} : { notify: t.notify }),
  ...(t.allow ? { allow: t.allow } : {}),
  ...(t.paused ? { paused: true } : {}),
});

/** 修改時，任務在打開之後又被別的地方改過（全面檢查 08A-15、08C-12）：不存，不然會蓋掉那邊的修改 */
export const TASK_CHANGED = '這個任務剛在別的地方改過，為了不蓋掉那邊的修改，這次沒有存';

/** 最近執行留幾次 */
export const TASK_RUNS_KEEP = 10;
/** 讓助理做事的指令最多幾個字 */
export const TASK_PROMPT_MAX = 2_000;

/** 重複的（每天、工作日、每週、每月）：只有這種可以暫停 */
export const isRecurring = (t: TaskTrigger): boolean => t.kind !== 'once' && t.kind !== 'manual';

/** 找不到（不是這個個人檔案的、已經刪掉的）：Main 和助理的工具同一句 */
export const TASK_NOT_FOUND = goneText('任務');

/** 任務指定的 Skill（讓助理做事才有） */
export const taskSkillId = (d: Partial<Pick<TaskDraft, 'action'>> | undefined): string | undefined =>
  d?.action?.kind === 'run' ? d.action.skill?.id : undefined;

/**
 * 任務指定的 Skill 對不對（全面檢查 ⑧⑨，UI-40）：表單、Main 存檔同一份。沒指定 Skill 的不用檢查。
 * had：存著的那個任務原本指定的 Skill。原本就指定它、現在不在了才說「已刪除」；
 * 其他對不到的（例如助理填了中文名稱，技術驗證 55）和沒在這個個人檔案啟用的說「沒有啟用」。
 * mcpOff：這個 Skill 需要、這個個人檔案沒啟用的 MCP 伺服器（全面檢查 08A-13：原本存得進去，到點才失敗）；
 * 需要登入、連不上是一時的，存的時候不擋（執行時照樣檢查）
 */
export function taskSkillProblem(
  d: Partial<Pick<TaskDraft, 'action'>>,
  c: {
    exists: (id: string) => boolean;
    enabled: (id: string) => boolean;
    mcpOff: (id: string) => readonly SkillMcpMissing[];
    had?: string | undefined;
  },
): string | null {
  const id = taskSkillId(d);
  if (!id) return null;
  if (!c.exists(id) && id === c.had) return '指定的 Skill 已刪除，請重新選擇 Skill，或選「不使用」';
  if (!c.enabled(id)) return '指定的 Skill 沒有啟用，請重新選擇 Skill，或選「不使用」';
  const off = c.mcpOff(id);
  if (off.length) return `指定的 Skill 需要的 MCP 伺服器用不了：${mcpMissingText(off)}。請先啟用，或重新選擇 Skill`;
  return null;
}
/** 執行時指定的 Skill 已經刪掉了（任務記失敗、通知的原因） */
export const SKILL_DELETED = '指定的 Skill 已刪除';

/** 時間「16:00」「9:05」→「16:00」「09:05」；不是時間回 null（時間格式只在這裡判斷） */
export function parseTime(v: unknown): string | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? '').trim());
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null;
}

/** 任務表單出問題的那一欄（原因顯示在那一列的標籤下面，UI-35） */
export type TaskField = 'name' | 'mode' | 'at' | 'time' | 'days' | 'day' | 'kind' | 'text';
type Bad = { problem: string; field: TaskField };

/**
 * 檢查任務的內容（只有這一份：設定頁的表單、對話裡的卡片用它擋「儲存」「新增」，Main 存之前再用它檢查一次）。
 * 可以存：回整理好的內容（名稱去頭尾空白、時間統一成 HH:mm、單次的時間統一成 ISO）；不能存：回原因（給使用者看的一句話）和哪一欄。
 * 預先允許的工具不在這裡檢查（要看 MCP 的權限，在 Main 的 TaskStore）
 */
export function checkTaskDraft(d: Partial<TaskDraft> | undefined, now: number): { draft: TaskDraft } | Bad {
  const name = String(d?.name ?? '').trim();
  if (!name) return { problem: '請填任務名稱', field: 'name' };
  if (name.length > NAME_MAX) return { problem: `名稱最多 ${NAME_MAX} 個字`, field: 'name' };
  const trigger = checkTrigger(d?.trigger, now);
  if ('problem' in trigger) return trigger;
  const action = checkAction(d?.action);
  if ('problem' in action) return action;
  if (trigger.kind === 'manual' && action.kind !== 'run') return { problem: '手動的任務只能讓助理做事', field: 'kind' };
  // 做完通知、預先允許只有讓助理做事的有；暫停只有重複的有
  const run = action.kind === 'run';
  return {
    draft: {
      name,
      trigger,
      action,
      ...(run ? { notify: d?.notify !== false } : {}),
      ...(run && Array.isArray(d?.allow) ? { allow: d.allow } : {}),
      ...(d?.paused === true && isRecurring(trigger) ? { paused: true } : {}),
    },
  };
}

function checkTrigger(t: TaskTrigger | undefined, now: number): TaskTrigger | Bad {
  if (t?.kind === 'manual') return { kind: 'manual' };
  if (t?.kind === 'once') {
    const at = new Date(String(t.at ?? ''));
    if (Number.isNaN(at.getTime())) return { problem: '請填日期和時間', field: 'at' };
    if (at.getTime() <= now) return { problem: `這個時間已經過了：${fmtTaskTime(at)}`, field: 'at' };
    return { kind: 'once', at: at.toISOString() };
  }
  if (t?.kind !== 'daily' && t?.kind !== 'weekdays' && t?.kind !== 'weekly' && t?.kind !== 'monthly')
    return { problem: '請選什麼時候：單次、重複或手動', field: 'mode' };
  const time = parseTime(t.time);
  if (!time) return { problem: '請填時間，例如 16:00', field: 'time' };
  if (t.kind === 'weekly') {
    const days = [...new Set((Array.isArray(t.days) ? t.days : []).map(Number))].filter(
      (x) => Number.isInteger(x) && x >= 0 && x <= 6,
    );
    if (!days.length) return { problem: '每週要選至少一天', field: 'days' };
    return { kind: 'weekly', time, days: days.sort((a, b) => a - b) };
  }
  if (t.kind === 'monthly') {
    const day = Number(t.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) return { problem: '每月要選 1～31 號', field: 'day' };
    return { kind: 'monthly', time, day };
  }
  return { kind: t.kind, time };
}

function checkAction(a: TaskAction | undefined): TaskAction | Bad {
  if (a?.kind === 'remind') {
    const text = String(a.text ?? '').trim();
    if (!text) return { problem: '請填提醒內容', field: 'text' };
    if (text.length > TASK_TEXT_MAX) return { problem: `提醒內容最多 ${TASK_TEXT_MAX} 個字`, field: 'text' };
    return { kind: 'remind', text };
  }
  if (a?.kind === 'run') {
    const prompt = String(a.prompt ?? '').trim();
    const id = typeof a.skill?.id === 'string' ? a.skill.id : '';
    // 指定了 Skill：指令是選填的補充說明（照 Skill 的做法做就好）
    if (!prompt && !id) return { problem: '請填要助理做的事，或選一個 Skill', field: 'text' };
    if (prompt.length > TASK_PROMPT_MAX)
      return { problem: `要助理做的事最多 ${TASK_PROMPT_MAX.toLocaleString()} 個字`, field: 'text' };
    return { kind: 'run', prompt, ...(id ? { skill: { id } } : {}) };
  }
  return { problem: '請選做什麼：只提醒，或讓助理做事', field: 'kind' };
}

/**
 * 執行任務時送給助理的提問（時間到、馬上執行一次、打 / 選的都是這一句，技術驗證 103、104）：任務的指令；
 * 只指定 Skill、沒寫指令的是「請照指定的 Skill 做」（跟打 / 選 Skill 沒寫字一樣，10 §8）；打 / 選時補充的話換行接在後面
 */
export function taskPrompt(t: Pick<Task, 'action'>, extra = ''): string {
  if (t.action.kind !== 'run') return '';
  const prompt = t.action.prompt || (t.action.skill ? '請照指定的 Skill 做' : '');
  return extra.trim() ? `${prompt}\n${extra.trim()}` : prompt;
}
/** 什麼時候到（計時用）：單次是設定的時間，重複的是下一次；手動、暫停是 null */
export function dueAt(t: Pick<Task, 'trigger' | 'next' | 'paused'>): string | null {
  if (t.trigger.kind === 'manual' || t.paused) return null;
  return t.trigger.kind === 'once' ? t.trigger.at : (t.next ?? null);
}

/**
 * 重複的任務：after 之後（不含）的下一次，電腦時區（09 §19 決定 ④）。
 * 每月沒有那一天（例如 31 號）就在那個月的最後一天；單次、手動回傳 null
 */
export function nextRun(trigger: TaskTrigger, after: Date): Date | null {
  if (trigger.kind === 'once' || trigger.kind === 'manual') return null;
  const time = parseTime(trigger.time);
  if (!time) return null;
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const at = (y: number, mo: number, d: number) => new Date(y, mo, d, hh, mm, 0, 0);
  // 從 after 那一天開始往後找（最多一年多一點，一定找得到）
  for (let i = 0; i <= 400; i++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i);
    const y = day.getFullYear();
    const mo = day.getMonth();
    const d = day.getDate();
    const wd = day.getDay();
    const hit =
      trigger.kind === 'daily' ||
      (trigger.kind === 'weekdays' && wd >= 1 && wd <= 5) ||
      (trigger.kind === 'weekly' && trigger.days.includes(wd)) ||
      (trigger.kind === 'monthly' && d === Math.min(trigger.day, new Date(y, mo + 1, 0).getDate()));
    if (!hit) continue;
    const t = at(y, mo, d);
    if (t.getTime() > after.getTime()) return t;
  }
  return null;
}

/** 星期幾排成「一、三、五」（照一到日的順序） */
export const fmtWeekdays = (days: readonly number[]): string =>
  WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => WEEK_NAMES[d])
    .join('、');

/** 介面上的「什麼時候」：每週五 16:00、工作日 09:00、每月 31 號 09:00、手動 */
export function fmtTrigger(t: TaskTrigger): string {
  switch (t.kind) {
    case 'once':
      return fmtTaskTime(t.at);
    case 'daily':
      return `每天 ${t.time}`;
    case 'weekdays':
      return `工作日 ${t.time}`;
    case 'weekly':
      return `每週${fmtWeekdays(t.days)} ${t.time}`;
    case 'monthly':
      return `每月 ${t.day} 號 ${t.time}`;
    case 'manual':
      return '手動';
  }
}

/**
 * 使用者在「新增任務」「修改任務」卡上改了哪些（filled：助理填的，saved：按「新增」「儲存」存的）。
 * 工具照這個告訴模型，模型才不會照自己原本填的說（技術驗證 96：沒寫改了哪些時，卡片上 08:30 改成 09:30，5/5 還是說 08:30）
 */
export function taskDraftChanges(filled: TaskDraft, saved: TaskDraft): string[] {
  const out: string[] = [];
  if (filled.name.trim() !== saved.name.trim()) out.push(`名稱「${filled.name.trim()}」→「${saved.name.trim()}」`);
  const t0 = fmtTrigger(filled.trigger);
  const t1 = fmtTrigger(saved.trigger);
  if (t0 !== t1) out.push(`時間 ${t0} → ${t1}`);
  const a0 = filled.action;
  const a1 = saved.action;
  if (a0.kind !== a1.kind) out.push(a1.kind === 'remind' ? '改成只提醒' : '改成讓助理做事');
  const text = (a: TaskAction) => (a.kind === 'remind' ? a.text : a.prompt).trim();
  if (text(a0) !== text(a1)) out.push(`${a1.kind === 'remind' ? '提醒的內容' : '指令'}改成「${text(a1)}」`);
  const skill = (a: TaskAction) => (a.kind === 'run' ? (a.skill?.id ?? '') : '');
  if (skill(a0) !== skill(a1)) out.push(skill(a1) ? '換了 Skill' : '不使用 Skill');
  if ((filled.notify ?? true) !== (saved.notify ?? true))
    out.push(saved.notify === false ? '做完不通知' : '做完要通知');
  const allow = (d: TaskDraft) => [...(d.allow ?? [])].sort().join();
  if (allow(filled) !== allow(saved)) out.push('不用問就可以做的操作改了');
  if (!!filled.paused !== !!saved.paused) out.push(saved.paused ? '暫停' : '不暫停');
  return out;
}

/** 設定頁「任務」的一列（目前個人檔案的錯過、等待中、已結束，10 §4.6） */
export interface TaskInfo {
  task: Task;
  /** 建立它的對話的標題；對話刪掉了是 null（「來自已刪除的對話」，09 §9 決定 ⑤）；讀不到（Agent 重新啟動中）時沒有 */
  threadTitle?: string | null;
}

/** 提醒內容最多幾個字 */
export const TASK_TEXT_MAX = 200;
/** 一天的毫秒數 */
export const DAY_MS = 24 * 60 * 60_000;
/** 已結束的保留幾天 */
export const TASK_KEEP_DAYS = 30;

/** 介面上的時間：11/28（五）17:00（任務、對話清單、回答的時間都用這個） */
export function fmtTaskTime(iso: string | number | Date): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK_NAMES[d.getDay()]}）${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
