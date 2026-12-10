// 工具在畫面上怎麼顯示（10 §2）：名稱、一行說明、結果、確認卡的項目清單
// 工具名稱跟 packages/tools 一致（畫面在沙盒裡，不 import Node 的套件）；確認卡的等級由事件帶來（2026-12-08）

export const TOOL_LABELS: Record<string, string> = {
  updateWorkingMemory: '更新記憶',
  // 本機檔案和附件（07 §3、09 §24）：Mastra Workspace 原生的工具，加上 App 的搬移、複製、刪除、讀文件
  mastra_workspace_list_files: '列出資料夾',
  mastra_workspace_read_file: '讀取檔案',
  mastra_workspace_grep: '搜尋內容',
  mastra_workspace_file_stat: '檔案資訊',
  mastra_workspace_write_file: '寫入檔案',
  mastra_workspace_edit_file: '修改檔案',
  mastra_workspace_mkdir: '建立資料夾',
  moveFiles: '搬移',
  copyFiles: '複製',
  deleteFiles: '刪除',
  readDocument: '讀文件',
  // 計算（Code mode，技術驗證 62）：模型寫的程式讀試算表、算數
  execute_typescript: '計算',
  createReminder: '建立提醒',
  listReminders: '查看提醒和任務',
  cancelReminder: '取消提醒',
  ping: '測試工具',
  // MCP 工具很多時（09 §14）：Mastra 的工具搜尋，模型先搜尋、載入才使用
  search_tools: '搜尋工具',
  load_tool: '載入工具',
  // Skill（第二版，09 §17）：Mastra 原生的三個工具
  skill: '使用 Skill',
  skill_read: '讀 Skill 的參考檔',
  skill_search: '搜尋 Skill',
  // 從對話存成 Skill（09 §17 步驟 6）
  skill_create: '新增 Skill',
  // 對話中建立任務（09 §19 步驟 4）
  createTask: '建立任務',
};
/** 結果超過 5,000 字只顯示前面（04 §7 規則 6） */
const RESULT_MAX = 5_000;

const base = (p: unknown) => {
  const s = String(p ?? '');
  return s.split(/[\\/]/).filter(Boolean).pop() ?? s;
};
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {});
/**
 * Workspace 路徑顯示的名稱：最後一層。/附件 裡的是附件轉好的文字或圖片，換回使用者附的檔名
 * （拿掉複本的「時間-序號-」、PDF 和 Office 檔讀出文字加的 .txt，07 §4.9）
 */
const fileName = (p: unknown) =>
  /^\/附件\//.test(String(p ?? ''))
    ? base(p)
        .replace(/^\d+-\d+-/, '')
        .replace(/(\.(?:pdf|docx|xlsx|pptx))\.txt$/i, '$1')
    : base(p);

/** MCP 工具（10 §2）：模型看到的是「前綴_工具」；畫面顯示原本的工具名稱，旁邊標來源「GitHub · MCP」 */
let mcpServers: { id: string; prefix: string; name: string }[] = [];
export function setMcpServers(list: { id: string; prefix: string; name: string }[]): void {
  // 長的前綴先比對，避免 mcp1 吃掉 mcp10
  mcpServers = [...list].sort((a, b) => b.prefix.length - a.prefix.length);
}
const mcpOf = (name: string) => mcpServers.find((m) => name.startsWith(m.prefix + '_'));

/** Skill 的中文名稱（模型看到的是內部名稱 skill-7f3a） */
let skillNames = new Map<string, string>();
export function setSkillNames(list: { id: string; name: string }[]): void {
  skillNames = new Map(list.map((x) => [x.id, x.name]));
}
const skillName = (id: unknown) => skillNames.get(String(id ?? '')) ?? String(id ?? '');
/** Skill 的中文名稱（「使用了 Skill：名稱」那一行用） */
export const skillLabel = (id: string): string => skillName(id);
/** skill 工具的參數 → 內部名稱（模型可能給名稱，也可能給 SKILL.md 的路徑） */
export const skillIdOf = (v: unknown): string | null => /skill-[0-9a-f]{4,8}/.exec(String(v ?? ''))?.[0] ?? null;

export function toolLabel(name: string): string {
  const m = mcpOf(name);
  return m ? name.slice(m.prefix.length + 1) : (TOOL_LABELS[name] ?? name);
}

/** MCP 工具的來源標籤；內建工具是 null */
export function toolSource(name: string): string | null {
  const m = mcpOf(name);
  return m ? `${m.name} · MCP` : null;
}

/** 這些工具用到了哪些 MCP 伺服器（從對話存成 Skill 時預先選好，07 §5.9 ⑤）；不重複、照第一次出現的順序 */
export function mcpServersUsed(toolNames: readonly string[]): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const t of toolNames) {
    const m = mcpOf(t);
    if (m && !out.some((o) => o.id === m.id)) out.push({ id: m.id, name: m.name });
  }
  return out;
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
      return `${items.length} 個項目 → ${base(items[0]?.to)}${failed}`;
    case 'deleteFiles':
      return `${Array.isArray(a.paths) ? a.paths.length : 0} 個項目${failed}`;
    case 'createReminder':
    case 'cancelReminder':
      return typeof r.text === 'string' ? `${r.text} · ${String(r.time ?? '')}` : '';
    case 'listReminders':
      return Array.isArray(r.reminders) ? `${r.reminders.length} 個等待中` : '';
    case 'skill':
      return skillName(a.name);
    case 'skill_read':
      return `${skillName(a.skillName)}：${base(a.path)}`;
    case 'skill_search':
      return `「${String(a.query ?? '')}」`;
    case 'createTask':
    case 'skill_create':
      return String(a.name ?? '');
    case 'search_tools':
      return `「${String(a.query ?? '')}」${Array.isArray(r.results) ? ` · 找到 ${r.results.length} 個` : ''}`;
    case 'load_tool': {
      const names = (Array.isArray(a.toolNames) ? a.toolNames : [a.toolName]).filter(Boolean).map(String);
      return names.map((n) => toolLabel(n) + (toolSource(n) ? `（${toolSource(n)}）` : '')).join('、');
    }
    default:
      return '';
  }
}

/**
 * 點開那一步看到的結果（純文字）；超過 5,000 字截斷。
 * 回答中的結果 Agent 已經把太長的文字欄位截好了（04 §7 規則 6），原本的長度在 truncated；重開對話時拿到的是完整的，在這裡截
 */
export function stepResult(
  name: string,
  result: unknown,
  truncated?: { originalLength: number },
): { text: string; cut?: string } | null {
  if (result === undefined || result === null) return null;
  const r = obj(result);
  let text: string;
  if (name === 'readDocument' && typeof r.content === 'string') text = r.content;
  else text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  const total = Math.max(text.length, truncated?.originalLength ?? 0);
  if (total > RESULT_MAX)
    return {
      text: text.slice(0, RESULT_MAX),
      cut: `已截斷：只顯示前 ${RESULT_MAX.toLocaleString()} 字（共 ${total.toLocaleString()} 字）`,
    };
  return { text };
}

/** 確認卡的項目清單：[名稱, 所在的資料夾] */
export function approvalItems(args: unknown): [string, string][] {
  const a = obj(args);
  const dir = (p: unknown) => {
    const parts = String(p ?? '')
      .split(/[\\/]/)
      .filter(Boolean);
    return parts.length > 1 ? (parts[parts.length - 2] ?? '') : '';
  };
  if (Array.isArray(a.items)) return (a.items as Obj[]).map((x) => [base(x.from), dir(x.from)]);
  if (Array.isArray(a.paths)) return (a.paths as unknown[]).map((p) => [base(p), dir(p)]);
  if (a.path) return [[base(a.path), dir(a.path)]];
  return [];
}

/**
 * 助理用「寫入檔案」存好的檔案（回答裡顯示檔案標籤，10 §6.3）：真實路徑。
 * Mastra 的 write_file 回傳「Wrote N bytes to /下載/x (resolved to C:\…\x)」，取括號裡的
 */
export function savedFile(name: string, result: unknown): string | null {
  if (name !== 'mastra_workspace_write_file' || typeof result !== 'string') return null;
  return / \(resolved to (.+)\)$/m.exec(result.split('\n')[0] ?? '')?.[1] ?? null;
}
