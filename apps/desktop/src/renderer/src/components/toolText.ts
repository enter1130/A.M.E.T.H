// 工具在畫面上怎麼顯示（10 §2）：名稱、一行說明、結果、確認卡的項目清單
// 工具的中文名稱在 shared 的 TOOL_LABELS（任務的預先允許也用同一張）；確認卡的等級由事件帶來（2026-12-08）
import { attachmentShownName, mcpContent, mcpMatches, TOOL_LABELS } from '@projecta/shared';
import { basename, obj, type Obj } from '../util';
import type { LiveStep } from '../state';

/** 等你的那一步怎麼稱呼（回答裡那一組步驟的標題、側欄那段對話的小字同一句，全面檢查） */
export const waitingText = (a: LiveStep['approval']) =>
  a?.login ? '等待你登入' : a?.input ? '等待你回答' : '等待你確認';

/** 結果超過 5,000 字只顯示前面（04 §7 規則 6） */
const RESULT_MAX = 5_000;

/** Workspace 路徑顯示的名稱：最後一層。/附件 裡的換回使用者附的檔名（07 §4.9） */
const fileName = (p: unknown) => (/^\/附件\//.test(String(p ?? '')) ? attachmentShownName(basename(p)) : basename(p));

/** MCP 工具（10 §2）：模型看到的是「前綴_工具」；畫面顯示原本的工具名稱，旁邊標來源「GitHub · MCP」 */
let mcpServers: { id: string; prefix: string; name: string }[] = [];
export function setMcpServers(list: { id: string; prefix: string; name: string }[]): void {
  mcpServers = list;
}
/** 畫面不知道各伺服器的工具清單，前綴撞名時取前綴最長的（01-4） */
const mcpOf = (name: string) => mcpMatches(name, mcpServers)[0];

/** Skill 的中文名稱（模型看到的是內部名稱 skill-7f3a） */
let skillNames = new Map<string, string>();
let skillNamesLoaded = false;
export function setSkillNames(list: { id: string; name: string }[]): void {
  skillNames = new Map(list.map((x) => [x.id, x.name]));
  skillNamesLoaded = true;
}
/**
 * Skill 的中文名稱：步驟說明、「使用了 Skill：名稱」那一行都用這個。
 * 清單是全部的 Skill（各個人檔案共用），讀好了還找不到的內部名稱就是刪掉了（全面檢查 08B-33）；不像內部名稱的照原樣（模型填的名稱）
 */
export const skillName = (id: unknown): string => {
  const s = String(id ?? '');
  const name = skillNames.get(s);
  if (name) return name;
  return skillNamesLoaded && /^skill-[0-9a-f]{4,8}$/.test(s) ? '已刪除的 Skill' : s;
};
/** 任務的名稱（目前個人檔案的任務；模型看到的是 ID） */
let taskNames = new Map<string, string>();
export function setTaskNames(list: { id: string; name: string }[]): void {
  taskNames = new Map(list.map((x) => [x.id, x.name]));
}
/** 修改、刪除任務那一步是哪一筆（拒絕、失敗的沒有工具回的名稱，全面檢查）：任務已經不在了就不寫 */
const taskName = (id: unknown): string => taskNames.get(String(id ?? '')) ?? '';

/** skill 工具的參數 → 內部名稱（模型可能給名稱，也可能給 SKILL.md 的路徑） */
export const skillIdOf = (v: unknown): string | null => /skill-[0-9a-f]{4,8}/.exec(String(v ?? ''))?.[0] ?? null;

export function toolLabel(name: string): string {
  return mcpOf(name)?.tool ?? TOOL_LABELS[name] ?? name;
}

/** MCP 工具的來源標籤；內建工具是 null */
export function toolSource(name: string): string | null {
  const m = mcpOf(name)?.server;
  return m ? `${m.name} · MCP` : null;
}

/** 這些工具用到了哪些 MCP 伺服器（從對話存成 Skill 時預先選好，07 §5.9 ⑤）；不重複、照第一次出現的順序 */
export function mcpServersUsed(toolNames: readonly string[]): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const t of toolNames) {
    const m = mcpOf(t)?.server;
    if (m && !out.some((o) => o.id === m.id)) out.push({ id: m.id, name: m.name });
  }
  return out;
}

/**
 * 計算失敗的原因（全面檢查 08E-13）：Mastra 的 code mode 失敗時不丟錯，回 success: false 和英文的 error（逾時、沒有回傳結果）；
 * 這兩種寫中文，其他的是程式本身的錯（JavaScript 的錯誤訊息），照原文
 */
function codeFailText(e: Obj): string {
  if (e.name === 'TimeoutError') return '計算超過時間上限，停下來了';
  if (e.name === 'NoResultError') return '程式沒有回傳結果';
  return `程式出錯：${String(e.message ?? '')}`.slice(0, 200);
}

/**
 * 時間軸上那一步的一行說明。失敗的那一步（bad）直接顯示原因：工具丟錯時結果就是原因那句話
 * （Mastra 標準，App 的工具和 Workspace 的都一樣，技術驗證 66）
 */
export function stepDesc(name: string, args: unknown, result: unknown, bad = false): string {
  const a = obj(args);
  const r = obj(result);
  if (bad && typeof result === 'string') return result.split('\n')[0]!.slice(0, 200);
  if (typeof r.note === 'string' && r.stopped) return r.note;
  const items = Array.isArray(a.items) ? (a.items as Obj[]) : [];
  /** 多個項目的工具：部分失敗時加上失敗幾個（全部失敗時是 error） */
  const failed = Array.isArray(r.errors) && r.errors.length ? ` · ${r.errors.length} 個失敗` : '';
  switch (name) {
    case 'mastra_workspace_list_files':
      return [a.path ? String(a.path) : '/', a.pattern ? `「${String(a.pattern)}」` : ''].filter(Boolean).join(' ');
    case 'mastra_workspace_read_file': {
      const from = Number(a.offset) || 1;
      const lines = a.limit ? `第 ${from}～${from + Number(a.limit) - 1} 行` : a.offset ? `第 ${from} 行起` : '';
      return [fileName(a.path), lines].filter(Boolean).join(' ');
    }
    case 'mastra_workspace_grep':
      return `「${String(a.pattern ?? '')}」`;
    case 'mastra_workspace_file_stat':
    case 'mastra_workspace_write_file':
    case 'mastra_workspace_edit_file':
    case 'mastra_workspace_mkdir':
    case 'readDocument':
      return fileName(a.path);
    case 'moveFiles':
    case 'copyFiles':
      return `${items.length} 個項目 → ${basename(items[0]?.to)}${failed}`;
    case 'deleteFiles':
      return `${Array.isArray(a.paths) ? a.paths.length : 0} 個項目${failed}`;
    // 計算：寫了幾行程式；更新長期記憶：記憶現在幾字（全面檢查 39c，原本空白）
    case 'execute_typescript':
      if (r.success === false) return codeFailText(obj(r.error));
      return typeof a.code === 'string' ? `${a.code.split('\n').length} 行程式` : '';
    case 'updateWorkingMemory':
      return typeof a.memory === 'string' ? `${a.memory.length.toLocaleString()} 字` : '';
    // 建立、修改、刪除（09 §29）：結果帶存好的名稱和時間；還沒做成（拒絕、失敗）的，建立寫模型填的名稱，修改、刪除寫是哪一筆
    case 'createTask':
      return typeof r.name === 'string' ? `${r.name} · ${String(r.time ?? '')}` : String(a.name ?? '');
    case 'updateTask':
    case 'deleteTask':
      return typeof r.name === 'string' ? `${r.name} · ${String(r.time ?? '')}` : taskName(a.id);
    case 'listTasks':
      return Array.isArray(r.tasks) ? `${r.tasks.length} 個` : '';
    case 'skill':
      return skillName(a.name);
    case 'skill_read':
      return `${skillName(a.skillName)}：${basename(a.path)}`;
    case 'skill_search':
      return `「${String(a.query ?? '')}」`;
    case 'skill_list':
      return Array.isArray(r.skills) ? `${r.skills.length} 個` : '';
    // 存好的名稱（卡片上可能改過），還沒存好的用模型填的（全面檢查 39a）
    case 'skill_create':
      return typeof r.name === 'string' ? r.name : String(a.name ?? '');
    case 'skill_update':
    case 'skill_delete':
      return typeof r.name === 'string' ? r.name : skillName(a.id);
    case 'search_tools':
      return `「${String(a.query ?? '')}」${Array.isArray(r.results) ? ` · 找到 ${r.results.length} 個` : ''}`;
    case 'load_tool': {
      const names = (Array.isArray(a.toolNames) ? a.toolNames : [a.toolName]).filter(Boolean).map(String);
      return names.map((n) => toolLabel(n) + (toolSource(n) ? `（${toolSource(n)}）` : '')).join('、');
    }
    default: {
      // MCP 工具：第一個參數（「repo: projectA」，UI-36 ⑦）；回傳的圖片（UI-20）：「N 張圖片」
      const first = mcpOf(name) ? Object.entries(a)[0] : undefined;
      const arg = first ? `${first[0]}: ${typeof first[1] === 'string' ? first[1] : JSON.stringify(first[1])}` : '';
      const pics = (mcpContent(r) ?? []).filter((i) => i.type === 'image').length;
      return [arg.slice(0, 80), pics ? `${pics} 張圖片` : ''].filter(Boolean).join(' · ');
    }
  }
}

/**
 * 點開那一步看到的結果（純文字）；超過 5,000 字截斷（04 §7 規則 6）。
 * 工具結果只在這裡截：回答中和重開對話拿到的都是同一份完整結果（圖片本身 Agent 已經拿掉）
 */
export function stepResult(name: string, result: unknown): { text: string; cut?: string } | null {
  if (result === undefined || result === null) return null;
  const r = obj(result);
  let text: string;
  if (name === 'readDocument' && typeof r.content === 'string') text = r.content;
  else text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  if (text.length > RESULT_MAX)
    return {
      text: text.slice(0, RESULT_MAX),
      cut: `已截斷：只顯示前 ${RESULT_MAX.toLocaleString()} 字（共 ${text.length.toLocaleString()} 字）`,
    };
  return { text };
}

/**
 * 卡片按了「允許」「新增」「儲存」「送出」、驗證完之後，那一步下面的結果小字（10 §2、UI-31）：
 * 一般確認卡寫的是你的決定，按了就寫；其他的寫的是做成了什麼，那一步做成了（ok）才寫，沒做成回 null（只有失敗那一行）
 */
export function allowedText(toolName: string, card: 'confirm' | 'login' | 'input', ok: boolean): string | null {
  const done =
    card === 'login'
      ? '已重新登入'
      : card === 'input'
        ? '已回答'
        : toolName === 'skill_update' || toolName === 'updateTask'
          ? '已儲存'
          : toolName === 'skill_create' || toolName === 'createTask'
            ? '已新增'
            : null;
  if (!done) return '已允許這一次';
  return ok ? done : null;
}
