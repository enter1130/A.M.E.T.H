// MCP 伺服器（docs/07 §7、03 §2.3、§3.8）：畫面、Main、Agent 共用的型別
// 伺服器設定和工具權限所有個人檔案共用；每個個人檔案用開關決定啟用哪些；機密（環境變數、HTTP 標頭的值）只能寫入
import { NAME_MAX, nameProblem } from './models.js';

/** 工具權限（07 §7.4）：允許＝直接執行、詢問＝每次先問（預設）、拒絕＝助理看不到 */
export type McpPermission = 'allow' | 'ask' | 'deny';
/** 權限表的「全部工具」那一列 */
export const MCP_ALL_TOOLS = '*';

export type McpServerType = 'local' | 'url';

/**
 * 名稱、指令、網址的檢查（畫面在出問題的那一列下面顯示、「儲存」灰掉；Main 存之前再檢查一次，同一份，UI-35）。
 * taken：別的伺服器的名稱（同名分不出是哪一台，UI-36 ③）。沒問題回 null
 */
export function mcpFieldProblem(
  i: { name: string; type: McpServerType; command?: string; url?: string },
  taken: readonly string[],
): { field: 'name' | 'command' | 'url'; problem: string } | null {
  const name = nameProblem(i.name, taken, '伺服器');
  if (name) return { field: 'name', problem: name };
  if (i.type === 'local') return (i.command ?? '').trim() ? null : { field: 'command', problem: '要填指令' };
  const url = (i.url ?? '').trim();
  if (!url) return { field: 'url', problem: '要填網址' };
  try {
    if (/^https?:$/.test(new URL(url).protocol)) return null;
  } catch {
    // 下面一起回
  }
  return { field: 'url', problem: '要用 http:// 或 https:// 開頭' };
}

/**
 * 驗證方式（09 §13、10 §4.4、UI-07）：不需要／API Key（環境變數或 HTTP 標頭，機密）／在瀏覽器登入（OAuth，只有網址類型；MCP 標準）
 * OAuth 的登入跟著個人檔案：伺服器設定共用，Token 一個「伺服器 × 個人檔案」一份
 */
export type McpAuth = 'none' | 'key' | 'oauth';

/** 新增或修改（mcp.save、mcp.addMany） */
export interface McpServerInput {
  id?: string;
  name: string;
  type: McpServerType;
  /** 本機程式 */
  command?: string;
  args?: string[];
  /** 網址 */
  url?: string;
  /**
   * 本機程式是環境變數、網址是 HTTP 標頭，只能寫入（UI-36 ③）：名稱 → 新的值，null＝移除這一組；沒提到的照舊。
   * 新增、換了類型或驗證方式時沒有舊的可照
   */
  secrets?: Record<string, string | null>;
  /** 沒給（貼上設定匯入的）：有機密是 key，都沒有是 none */
  auth?: McpAuth;
  /** OAuth：預先註冊的用戶端 ID（不是機密；沒填就用動態註冊，09 §13） */
  oauthClientId?: string;
  /** OAuth：用戶端密鑰（機密，只能寫入；沒給＝不改，空字串＝刪掉；登入服務要求時才填，例如 Google，2026-12-08） */
  oauthClientSecret?: string;
}

/** 連線狀態（設定頁每一列下方的小字） */
type McpState = 'connecting' | 'connected' | 'error' | 'off' | 'needsLogin';
/** 一條連線的狀態：每個伺服器在每個啟用它的個人檔案各一條連線（UI-36：/MCP輸出、登入都跟著個人檔案） */
export interface McpStatus {
  serverId: string;
  profileId: string;
  state: McpState;
  /** 錯誤原因（已遮掉機密）；登入取消、逾時也寫在這裡 */
  error?: string;
  toolCount?: number;
  /** OAuth：正在等瀏覽器登入 */
  loggingIn?: boolean;
  /** OAuth：有登入資料（伺服器暫時連不上時也能登出，UI-36 ②） */
  signedIn?: boolean;
  /** OAuth：登入的帳號（Token 看得出來時才有，例如 Microsoft 的 upn） */
  account?: string;
}

/** MCP 遠端工作最多等幾分鐘（09 §15）：Agent 程序超過就取消；畫面的「遠端工作進行中」寫出來（UI-36 ⑦） */
export const MCP_TASK_MAX_WAIT_MIN = 30;

/** 在瀏覽器登入的回呼網址（RFC 8252 loopback）：連線用，也顯示在連線設定給要自己註冊用戶端的人（UI-36 ②） */
export const OAUTH_REDIRECT_URL = 'http://127.0.0.1:33418/oauth/callback';

/**
 * 登入資料屬於「網址＋用戶端 ID＋用戶端密鑰」這一組（07 §7.2）：在瀏覽器登入、而且這三個都沒變才留著，
 * 不然每個個人檔案都要重新登入。Main 存檔時、表單提醒時用同一個判斷
 */
export const mcpLoginKept = (
  old: { auth: McpAuth; url?: string; clientId?: string } | undefined,
  next: { auth: McpAuth; url?: string; clientId?: string; secretChanged: boolean },
): boolean =>
  next.auth === 'oauth' &&
  old?.auth === 'oauth' &&
  (old.url ?? '') === (next.url ?? '') &&
  (old.clientId ?? '') === (next.clientId ?? '') &&
  !next.secretChanged;

/** mcp.list：不含機密，只有機密的欄位名稱 */
export interface McpServerInfo {
  id: string;
  name: string;
  /** 模型看到的工具名稱前綴（「前綴_工具」）：畫面用來顯示來源「GitHub · MCP」 */
  prefix: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  secretNames: string[];
  auth: McpAuth;
  oauthClientId?: string;
  /** OAuth：有沒有設定用戶端密鑰（值看不到） */
  oauthClientSecretSet?: boolean;
  /** 目前的個人檔案有沒有啟用 */
  enabled: boolean;
  /** 目前的個人檔案那條連線的狀態（沒啟用、助理沒在運作時沒有） */
  status?: McpStatus;
}

/** 「貼上 JSON」的檢查結果裡的一個伺服器（機密只有名稱，給畫面顯示） */
export interface McpParsedServer {
  name: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  secretNames: string[];
}
type McpParseResult = { ok: true; servers: McpParsedServer[] } | { ok: false; reason: string };

/** 伺服器提供的工具（連上時讀到的，Main 存起來：沒連上也看得到、設得到權限，UI-36 ①） */
export interface McpTool {
  name: string;
  description: string;
}
/** mcp.listTools：上次連上時讀到的工具和各自的權限 */
export interface McpToolInfo extends McpTool {
  permission: McpPermission;
}

/** Main 交給 Agent 的伺服器設定（mcp.configure；含解密後的機密，只在記憶體裡） */
export interface McpServerConfig {
  id: string;
  name: string;
  /** 工具名稱的前綴（Main 存著的，新增、改名時才決定） */
  prefix: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  /** 本機程式的環境變數 */
  env?: Record<string, string>;
  /** 網址的 HTTP 標頭 */
  headers?: Record<string, string>;
  /** 工具名稱（或 MCP_ALL_TOOLS）→ 權限；沒列到的是「詢問」 */
  permissions: Record<string, McpPermission>;
  /**
   * 有啟用這個伺服器的個人檔案 → 它的登入資料（OAuth 才有內容；Mastra 存的，解密後的，只在記憶體裡）。
   * 每個個人檔案一條連線：登入、/MCP輸出 都跟著個人檔案
   */
  profiles: Record<string, Record<string, string>>;
  /** OAuth（09 §13）：用戶端 ID、用戶端密鑰 */
  oauth?: { clientId?: string; clientSecret?: string };
}

/**
 * 跟內建檔案工具做一樣事情的 MCP 工具名稱（官方檔案 MCP、Desktop Commander、mark3labs 檔案 MCP 的說明，2026-12-16 查）：
 * 開著的話模型會改用它們，檔案存到授權資料夾以外（技術驗證 90），所以預設拒絕（UI-24）。只能比對名稱
 */
const BUILTIN_FILE_DUPLICATES = new Set([
  'read_file',
  'read_text_file',
  'read_media_file',
  'read_multiple_files',
  'write_file',
  'append_file',
  'edit_file',
  'edit_block',
  'modify_file',
  'create_directory',
  'list_directory',
  'list_directory_with_sizes',
  'directory_tree',
  'tree',
  'move_file',
  'copy_file',
  'delete_file',
  'search_files',
  'search_within_files',
  'get_file_info',
]);
export const isBuiltinFileDuplicate = (tool: string): boolean => BUILTIN_FILE_DUPLICATES.has(tool);

/** 某個工具的權限：個別設定 → 跟內建檔案工具重複的「拒絕」→ 「全部工具」→ 預設「詢問」 */
export const mcpPermissionOf = (perms: Record<string, McpPermission>, tool: string): McpPermission =>
  perms[tool] ?? (isBuiltinFileDuplicate(tool) ? 'deny' : undefined) ?? perms[MCP_ALL_TOOLS] ?? 'ask';

/**
 * 前綴不能用的：內建工具的名稱是「這個_…」（Mastra 的 mastra_workspace_*、skill_*、execute_typescript、
 * 工具搜尋的 search_*、load_*），MCP 工具跟它們同名會蓋掉內建的，也會被當成 MCP 工具（全面檢查 01-4）
 */
const RESERVED_PREFIXES = new Set(['mastra', 'mastra_workspace', 'skill', 'execute', 'search', 'load']);

/**
 * 新伺服器（或改名）的前綴：名稱裡的英數字，中間的空白、符號換成底線（GitHub → github、Finance Data → finance_data）；
 * 中文名稱用 mcp1、mcp2…；跟別台一樣、或是內建工具的開頭時加數字。
 * 一個是另一個加「_…」（finance、finance_data）可以：「前綴_工具」是哪一台由 mcpMatches 分
 */
export function mcpPrefixFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20) || 'mcp';
  const clash = (p: string) => RESERVED_PREFIXES.has(p) || taken.includes(p);
  if (base !== 'mcp' && !clash(base)) return base;
  for (let i = 1; ; i++) if (!clash(`${base}${i}`)) return `${base}${i}`;
}

/**
 * 等瀏覽器登入時不能重新連線、不能存連線設定（全面檢查 08D-4）：新連線不知道在登入，瀏覽器那邊登入成功也接不上。
 * Agent（重新連線）和 Main（存伺服器）同一句
 */
export const MCP_LOGGING_IN = '正在等你在瀏覽器登入，登入好了或取消登入後再試';

/** 模型看到的 MCP 工具名稱是「前綴_工具」（07 §7）：組名稱只在這裡 */
export const mcpToolName = (prefix: string, tool: string): string => `${prefix}_${tool}`;

/**
 * 「前綴_工具」是哪些伺服器的（拆名稱只在這裡）：一個前綴可能是另一個的開頭（currency、currency_conversion），
 * 符合的都回、前綴長的在前；tool 是去掉前綴的工具名稱
 */
export function mcpMatches<T extends { prefix: string }>(
  toolName: string,
  servers: Iterable<T>,
): { server: T; tool: string }[] {
  return [...servers]
    .filter((s) => toolName.startsWith(mcpToolName(s.prefix, '')))
    .sort((x, y) => y.prefix.length - x.prefix.length)
    .map((server) => ({ server, tool: toolName.slice(server.prefix.length + 1) }));
}

/** 本機程式、網址各自可以有的欄位（照 mcpServers 的寫法；type 可以不寫） */
const LOCAL_KEYS = ['type', 'command', 'args', 'env'];
const URL_KEYS = ['type', 'url', 'headers'];
const MCP_FORMAT = '格式要是 {"mcpServers": {"名稱": {…}}}';

/**
 * 「貼上 JSON」（07 §7.2）：只接受 {"mcpServers": {"名稱": 伺服器}}（Claude Desktop、Cursor、Claude Code 用的寫法），
 * 每個伺服器嚴格檢查，有一個不對就整份不收，不猜、不補預設值（2026-12-03 使用者決定）：
 * 本機程式 command（必填）、args（文字陣列）、env（名稱 → 文字）、type 只能 "stdio"；
 * 網址 url（必填，http/https）、headers（名稱 → 文字）、type 只能 "http" 或 "sse"；其他欄位都不收。
 * env、headers 的值是機密：「檢查」只顯示名稱（parseMcpJson）；按「新增」時畫面用這個函式取出值，透過 mcp.save 寫入 Main（只能寫入）
 */
export function parseMcpConfig(
  text: string,
): { ok: true; servers: (McpParsedServer & { secrets: Record<string, string> })[] } | { ok: false; reason: string } {
  let data: unknown;
  try {
    data = JSON.parse(String(text ?? ''));
  } catch {
    return { ok: false, reason: '不是正確的 JSON' };
  }
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const isStrMap = (v: unknown): v is Record<string, string> =>
    isObj(v) && Object.values(v).every((x) => typeof x === 'string');
  if (!isObj(data) || !isObj(data.mcpServers)) return { ok: false, reason: MCP_FORMAT };
  const extraTop = Object.keys(data).filter((k) => k !== 'mcpServers');
  if (extraTop.length) return { ok: false, reason: `${MCP_FORMAT}；不認得最外層的 ${extraTop.join('、')}` };
  const entries = Object.entries(data.mcpServers);
  if (!entries.length) return { ok: false, reason: 'mcpServers 裡沒有伺服器' };

  const errors: string[] = [];
  const servers: (McpParsedServer & { secrets: Record<string, string> })[] = [];
  for (const [rawName, v] of entries) {
    const name = rawName.trim();
    if (!name) {
      errors.push('伺服器名稱不能空白');
      continue;
    }
    const bad = (msg: string) => errors.push(`「${name}」：${msg}`);
    if (name.length > NAME_MAX) {
      bad(`名稱最多 ${NAME_MAX} 個字，請改短`);
      continue;
    }
    if (!isObj(v)) {
      bad('要是 {…}');
      continue;
    }
    const isUrl = 'url' in v;
    if (isUrl === 'command' in v) {
      bad('要有 command（本機程式）或 url（網址），而且只能有一個');
      continue;
    }
    const extra = Object.keys(v).filter((k) => !(isUrl ? URL_KEYS : LOCAL_KEYS).includes(k));
    if (extra.length) {
      bad(`不認得的欄位 ${extra.join('、')}`);
      continue;
    }
    if (isUrl) {
      if (v.type !== undefined && v.type !== 'http' && v.type !== 'sse') bad('type 只能是 "http" 或 "sse"');
      else if (typeof v.url !== 'string' || !/^https?:\/\/\S+$/i.test(v.url.trim()))
        bad('url 要是 http:// 或 https:// 開頭的網址');
      else if (v.headers !== undefined && !isStrMap(v.headers)) bad('headers 要是 {"名稱": "值"}');
      else {
        const secrets = { ...(v.headers as Record<string, string> | undefined) };
        servers.push({ name, type: 'url', url: v.url.trim(), secretNames: Object.keys(secrets), secrets });
      }
    } else {
      if (v.type !== undefined && v.type !== 'stdio') bad('type 只能是 "stdio"');
      else if (typeof v.command !== 'string' || !v.command.trim()) bad('command 要是文字');
      else if (v.args !== undefined && !(Array.isArray(v.args) && v.args.every((a) => typeof a === 'string')))
        bad('args 要是文字的陣列，例如 ["-y", "套件名稱"]');
      else if (v.env !== undefined && !isStrMap(v.env)) bad('env 要是 {"名稱": "值"}');
      else {
        const secrets = { ...(v.env as Record<string, string> | undefined) };
        servers.push({
          name,
          type: 'local',
          command: v.command.trim(),
          args: (v.args as string[] | undefined) ?? [],
          secretNames: Object.keys(secrets),
          secrets,
        });
      }
    }
  }
  if (errors.length) return { ok: false, reason: errors.join('；') };
  return { ok: true, servers };
}

/** 「檢查」用：同一個解析，去掉機密的值 */
export function parseMcpJson(text: string): McpParseResult {
  const r = parseMcpConfig(text);
  return r.ok ? { ok: true, servers: r.servers.map(({ secrets: _drop, ...s }) => s) } : r;
}
