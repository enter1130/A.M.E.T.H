// 任務（07 §5、§5.9）：第一版只有提醒（單次定時＋只提醒）；第二版（09 §19）加上重複、手動、讓助理做事
import { pad2, WEEK_NAMES, WEEK_ORDER } from './util.js';

/**
 * 狀態：等待中 / 已提醒（單次的到點了）/ 錯過（App 沒開時到點的單次提醒）/ 已取消（含錯過的按「知道了」）。
 * 重複和手動的任務一直是「等待中」（下一次的時間另外記），刪除才拿掉
 */
type TaskStatus = 'pending' | 'notified' | 'missed' | 'cancelled';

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
  /** 開始的時間 */
  at: string;
  /** 那次開的對話（只提醒沒有） */
  threadId?: string;
  status: 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'missed';
  /** 錯過了、補做的那一次 */
  makeup?: boolean;
  /** 任務卡在對話裡跑的那一次（09 §19 決定 ⑤；你在電腦前，不發完成通知） */
  card?: boolean;
}

/** tasks.json 裡的一筆（Main 保存） */
export interface Task {
  id: string;
  profileId: string;
  /** 建立這個任務的對話 */
  threadId: string | null;
  /** 任務名稱（重複的、讓助理做事的才有；單次提醒用提醒內容） */
  name?: string;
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
  /** 狀態最後改變的時間（清掉 30 天前的已提醒、已取消用） */
  updatedAt: string;
}

/** 新增 / 修改任務的內容（設定頁、對話中的「建立任務」確認卡；Main 檢查後存） */
export interface TaskDraft {
  name: string;
  trigger: TaskTrigger;
  action: TaskAction;
  allow?: string[];
  notify?: boolean;
}

/**
 * 「不用問就可以做的操作」可以選的內建工具（09 §19 決定 ③）：只有需確認等級的（07 §3.2）；
 * 刪除是危險等級，一律會問，不能選。另外可以選 MCP 伺服器上權限是「詢問」的工具（mcpPreallowKey，09 §34）
 */
export const TASK_PREALLOW: readonly { tool: string; label: string }[] = [
  // 寫入、修改、建資料夾是 Mastra Workspace 的工具（09 §24）
  { tool: 'mastra_workspace_write_file', label: '寫入檔案' },
  { tool: 'mastra_workspace_edit_file', label: '修改檔案' },
  { tool: 'mastra_workspace_mkdir', label: '建立資料夾' },
  { tool: 'moveFiles', label: '搬移 / 改名' },
  { tool: 'copyFiles', label: '複製' },
];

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
}

/** createTask 的參數 → 任務的內容（確認卡上可以改，按「建立」才存） */
export function draftFromArgs(a: CreateTaskArgs): TaskDraft {
  const time = String(a.time ?? '');
  const trigger: TaskTrigger =
    a.schedule === 'once'
      ? { kind: 'once', at: time }
      : a.schedule === 'weekly'
        ? { kind: 'weekly', time, days: a.weekdays ?? [] }
        : a.schedule === 'monthly'
          ? { kind: 'monthly', time, day: a.monthDay ?? 1 }
          : a.schedule === 'manual'
            ? { kind: 'manual' }
            : { kind: a.schedule, time };
  const action: TaskAction =
    a.action === 'remind'
      ? { kind: 'remind', text: a.text }
      : { kind: 'run', prompt: a.text, ...(a.skill ? { skill: { id: a.skill } } : {}) };
  return { name: a.name, trigger, action, notify: a.notify !== false };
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
  };
}

/** 最近執行留幾次 */
export const TASK_RUNS_KEEP = 10;
/** 任務名稱最多幾個字 */
export const TASK_NAME_MAX = 30;
/** 讓助理做事的指令最多幾個字 */
export const TASK_PROMPT_MAX = 2_000;

/** 單次提醒（第一版就有的；對話中的 createReminder 建立這種） */
export type Reminder = Task & { trigger: { kind: 'once'; at: string }; action: { kind: 'remind'; text: string } };
export const isReminder = (t: Task): t is Reminder => t.trigger.kind === 'once' && t.action.kind === 'remind';

/** 任務的名稱：有名稱用名稱，單次提醒用提醒內容 */
export const taskName = (t: Pick<Task, 'name' | 'action'>): string =>
  t.name || (t.action.kind === 'remind' ? t.action.text : t.action.prompt.slice(0, TASK_NAME_MAX));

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
  const m = /^(\d{1,2}):(\d{2})$/.exec(trigger.time);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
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
      return `每週${WEEK_ORDER.filter((d) => t.days.includes(d))
        .map((d) => WEEK_NAMES[d])
        .join('、')} ${t.time}`;
    case 'monthly':
      return `每月 ${t.day} 號 ${t.time}`;
    case 'manual':
      return '手動';
  }
}

/**
 * 使用者在「建立任務」「修改任務」卡上改了哪些（filled：助理填的，saved：按「建立」「儲存變更」存的）。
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
  return out;
}

/** 設定頁「任務」的一列（目前個人檔案的錯過和等待中，10 §4.6） */
export interface TaskInfo {
  id: string;
  text: string;
  at: string;
  status: 'pending' | 'missed';
  threadId: string | null;
  /** 建立它的對話的標題；對話刪掉了是 null（「來自已刪除的對話」，09 §9 決定 ⑤）；讀不到（Agent 重新啟動中）時沒有 */
  threadTitle?: string | null;
  /** 完整的任務（第二版：重複、手動、讓助理做事；設定頁清單和編輯用，09 §19 步驟 5） */
  task: Task;
}

/** 提醒內容最多幾個字 */
export const TASK_TEXT_MAX = 200;
/** 一天的毫秒數 */
export const DAY_MS = 24 * 60 * 60_000;
/** 已提醒、已取消的保留幾天 */
export const TASK_KEEP_DAYS = 30;

/** 介面上的時間：11/28（五）17:00（任務、對話清單、回答的時間都用這個） */
export function fmtTaskTime(iso: string | number | Date): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK_NAMES[d.getDay()]}）${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
