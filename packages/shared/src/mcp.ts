// MCP 伺服器（docs/07 §7、03 §2.3、§3.8）：畫面、Main、Agent 共用的型別
// 伺服器設定和工具權限所有個人檔案共用；每個個人檔案用開關決定啟用哪些；機密（環境變數、HTTP 標頭的值）只能寫入

/** 工具權限（07 §7.4）：允許＝直接執行、詢問＝每次先問（預設）、拒絕＝助理看不到 */
export type McpPermission = 'allow' | 'ask' | 'deny';
/** 權限表的「全部工具」那一列 */
export const MCP_ALL_TOOLS = '*';

export type McpServerType = 'local' | 'url';

/**
 * 驗證方式（09 §13、10 §4.4、UI-07）：不需要／API Key（環境變數或 HTTP 標頭，機密）／在瀏覽器登入（OAuth，只有網址類型；MCP 標準）
 * OAuth 的登入跟著個人檔案：伺服器設定共用，Token 一個「伺服器 × 個人檔案」一份
 */
export type McpAuth = 'none' | 'key' | 'oauth';

/** 新增或修改（mcp.save）；secrets 只能寫入：沒給＝不改，給了就整組換掉 */
export interface McpServerInput {
  id?: string;
  name: string;
  type: McpServerType;
  /** 本機程式 */
  command?: string;
  args?: string[];
  /** 網址 */
  url?: string;
  /** 本機程式是環境變數、網址是 HTTP 標頭（名稱 → 值） */
  secrets?: Record<string, string>;
  /** 沒給（貼上設定匯入的、修改時沒改驗證方式）：有機密是 key；修改時照原本的；都沒有是 none */
  auth?: McpAuth;
  /** OAuth：預先註冊的用戶端 ID（不是機密；沒填就用動態註冊，09 §13） */
  oauthClientId?: string;
  /** OAuth：用戶端密鑰（機密，只能寫入；沒給＝不改，空字串＝刪掉；登入服務要求時才填，例如 Google，2026-12-08） */
  oauthClientSecret?: string;
}

/** 連線狀態（設定頁每一列下方的小字） */
type McpState = 'connecting' | 'connected' | 'error' | 'off' | 'needsLogin';
export interface McpStatus {
  serverId: string;
  state: McpState;
  /** 錯誤原因（已遮掉機密） */
  error?: string;
  toolCount?: number;
  /** 模型看到的工具名稱前綴（「前綴_工具」），畫面用來顯示來源「GitHub · MCP」；連線開始就有（2026-12-08 起不限已連線：登入過期時也要認得出來） */
  prefix?: string;
  /** OAuth 伺服器：這個狀態屬於哪個個人檔案（登入跟著個人檔案） */
  profileId?: string;
  /** OAuth：正在等瀏覽器登入 */
  loggingIn?: boolean;
  /** OAuth：登入的帳號（Token 看得出來時才有，例如 Microsoft 的 upn） */
  account?: string;
}

/** mcp.list：不含機密，只有機密的欄位名稱 */
export interface McpServerInfo {
  id: string;
  name: string;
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
  status: McpStatus;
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

/** mcp.listTools：伺服器提供的工具和各自的權限 */
export interface McpToolInfo {
  name: string;
  description: string;
  permission: McpPermission;
}

/** Main 交給 Agent 的伺服器設定（mcp.configure；含解密後的機密，只在記憶體裡） */
export interface McpServerConfig {
  id: string;
  name: string;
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
   * OAuth（09 §13）：用戶端 ID，和「有啟用這個伺服器的個人檔案 → Mastra 存的登入資料」（解密後的，只在記憶體裡）。
   * 每個個人檔案一條連線、一份登入資料
   */
  oauth?: { clientId?: string; clientSecret?: string; profiles: Record<string, Record<string, string>> };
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
