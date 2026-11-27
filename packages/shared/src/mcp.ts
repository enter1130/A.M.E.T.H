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
  /** 沒給：有機密是 key、沒有是 none（舊的呼叫方式照舊） */
  auth?: McpAuth;
  /** OAuth：預先註冊的用戶端 ID（不是機密；第一版必填，09 §13 決定 ①） */
  oauthClientId?: string;
}

/** 連線狀態（設定頁每一列下方的小字） */
export type McpState = 'connecting' | 'connected' | 'error' | 'off' | 'needsLogin';
export interface McpStatus {
  serverId: string;
  state: McpState;
  /** 錯誤原因（已遮掉機密） */
  error?: string;
  toolCount?: number;
  /** 已連線時：模型看到的工具名稱前綴（「前綴_工具」），畫面用來顯示來源「GitHub · MCP」 */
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
  /** 目前的個人檔案有沒有啟用 */
  enabled: boolean;
  status: McpStatus;
}

/** mcp.parseJson 解析到的一個伺服器（機密只有名稱） */
export interface McpParsedServer {
  name: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  secretNames: string[];
}
export type McpParseResult = { ok: true; servers: McpParsedServer[] } | { ok: false; reason: string };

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
  oauth?: { clientId?: string; profiles: Record<string, Record<string, string>> };
}

/** 某個工具的權限：個別設定 → 「全部工具」→ 預設「詢問」 */
export const mcpPermissionOf = (perms: Record<string, McpPermission>, tool: string): McpPermission =>
  perms[tool] ?? perms[MCP_ALL_TOOLS] ?? 'ask';

/**
 * 「貼上 JSON」（07 §7.2）：接受 {"mcpServers": {...}}（Claude Desktop、Cursor 等 App 用的）、
 * 只有伺服器那一層 {"名稱": {...}}、或單一伺服器 {"command": ...}；env、headers 的值是機密。
 * Main 的 mcp.parseJson 只把名稱回給畫面顯示；按「新增」時畫面用同一個函式取出值，透過 mcp.save 寫入（只能寫入）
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
  const isServer = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && ('command' in v || 'url' in v || 'serverUrl' in v);
  let entries: [string, Record<string, unknown>][] = [];
  if (isServer(data)) entries = [['MCP 伺服器', data]];
  else if (data && typeof data === 'object') {
    const root = data as Record<string, unknown>;
    const map = (root.mcpServers ?? root.servers ?? root) as Record<string, unknown>;
    if (map && typeof map === 'object')
      entries = Object.entries(map).filter((e): e is [string, Record<string, unknown>] => isServer(e[1]));
  }
  if (!entries.length) return { ok: false, reason: '找不到伺服器設定（需要 command 或 url）' };
  const values = (v: unknown) =>
    Object.fromEntries(
      Object.entries((v as Record<string, unknown> | undefined) ?? {}).map(([k, x]) => [k, String(x)]),
    );
  return {
    ok: true,
    servers: entries.map(([name, v]) => {
      const url = String(v.url ?? v.serverUrl ?? '');
      const secrets = values(url ? v.headers : v.env);
      return url
        ? { name, type: 'url' as const, url, secretNames: Object.keys(secrets), secrets }
        : {
            name,
            type: 'local' as const,
            command: String(v.command ?? ''),
            args: Array.isArray(v.args) ? v.args.map(String) : [],
            secretNames: Object.keys(secrets),
            secrets,
          };
    }),
  };
}

/** mcp.parseJson：同上，但只回機密的名稱（給畫面顯示） */
export function parseMcpJson(text: string): McpParseResult {
  const r = parseMcpConfig(text);
  return r.ok ? { ok: true, servers: r.servers.map(({ secrets: _drop, ...s }) => s) } : r;
}
