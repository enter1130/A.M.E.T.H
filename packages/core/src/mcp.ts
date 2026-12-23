// MCP 伺服器（docs/07 §7）：Main 用 mcp.configure 給「所有個人檔案有啟用的」伺服器，Agent 連著；
// 每個伺服器在每個啟用它的個人檔案各一條連線（UI-36：/MCP輸出、登入都跟著個人檔案，Mastra 規定一個伺服器一個 provider）；
// 每次回答只把這個個人檔案的連線的工具交給模型，每個工具外面包一層我們的確認（允許／詢問；拒絕的不給）
// OAuth（09 §13）：Mastra 的 MCPOAuthClientProvider＋等瀏覽器回來的伺服器（createOAuthCallbackServer）＋MCP SDK 的 auth()，
// 一條登入的路（技術驗證 44）；「已登入」看 provider 有沒有 Token（hasValidTokens），不是有沒有連上
// 伺服器執行工具時要你填資料（elicitation，技術驗證 45）：Mastra 原生的 inputRequests，跳「填資料」的卡（工具執行中的卡，Mastra 的 suspend；tools 的 askUser）
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { noopLogger } from '@mastra/core/logger';
import { isStandardSchemaWithJSON, standardSchemaToJSONSchema } from '@mastra/core/schema';
import { createTool } from '@mastra/core/tools';
import {
  createOAuthCallbackServer,
  MCPClient,
  MCPOAuthClientProvider,
  type MCPInputRequest,
  type MCPInputRequestSuspendPayload,
  type OAuthStorage,
} from '@mastra/mcp';
import { auth, UnauthorizedError } from '@modelcontextprotocol/client';
import {
  errText,
  MCP_LOGGING_IN,
  MCP_TASK_MAX_WAIT_MIN,
  mcpMatches,
  mcpPermissionOf,
  mcpPreallowKey,
  mcpToolName,
  OAUTH_REDIRECT_URL,
  PRODUCT,
  type ApprovalShow,
  type McpServerConfig,
  type McpStatus,
  type McpTool,
  type SkillMcpMissing,
} from '@projecta/shared';
import { askUser, parkedCard, saidYes, toolCallIdOf, type Describe } from '@projecta/tools';
import { answerOf, formOf, type ElicitAnswer } from './elicit.js';
import { maskSecrets } from './errors.js';
import { mcpModelOutput, type ShrinkImage } from './tool-output.js';
import { MCP_MOUNT } from './workspace.js';

/** 這次回答給 MCP 工具用的環境（跟本機檔案工具同一套確認） */
export interface McpToolEnv {
  signal: AbortSignal;
  track<T>(toolCallId: string, p: Promise<T>): Promise<T>;
  /** 要等還在連線的伺服器時先說是哪幾台（名稱），等完再給空的：畫面寫「等…連線」，不是一直「思考中」（全面檢查 08D-34） */
  waiting?: (servers: string[]) => void;
}

/** OAuth 要 Main 代做的事（Agent → Main，03 §3.7 白名單）：保存登入資料（Main 加密）、用系統瀏覽器打開登入網址 */
interface McpAuthBridge {
  save(serverId: string, profileId: string, data: Record<string, string>): Promise<unknown>;
  open(url: string): Promise<unknown>;
}

type AnyTool = {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: unknown, ctx: unknown) => Promise<unknown>;
  /** Mastra 包好的工具有 outputSchema 時自己帶的（給模型看結構化資料的文字） */
  toModelOutput?: (output: unknown) => unknown;
};

/** 工具輸入說明（JSON Schema）裡每個參數的 title（MCP 伺服器給的；Mastra 存成 Standard Schema，原生的轉回 JSON Schema） */
function paramTitles(schema: unknown): Record<string, string> {
  if (!isStandardSchemaWithJSON(schema)) return {};
  try {
    const props = standardSchemaToJSONSchema(schema).properties ?? {};
    return Object.fromEntries(
      Object.entries(props).flatMap(([k, v]) =>
        typeof v === 'object' && typeof v.title === 'string' && v.title.trim() ? [[k, v.title.trim()]] : [],
      ),
    );
  } catch {
    return {};
  }
}

/**
 * MCP 工具確認卡上要送出的內容（UI-33、全面檢查 07-4）：一個參數一列，名稱用伺服器給的 title，沒有就用參數名稱；
 * 文字照原樣，其他的轉成 JSON。沒有參數就不放
 */
function mcpFields(tool: AnyTool | undefined, args: unknown): ApprovalShow | undefined {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const titles = paramTitles(tool?.inputSchema);
  const fields = Object.entries(a)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ({ label: titles[k] ?? k, value: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }));
  return fields.length ? { kind: 'fields', fields } : undefined;
}

/** 等瀏覽器登入最多多久 */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Mastra 的 OAuthStorage：放在記憶體，有變動就整份交給 Main 加密保存（Mastra 換到、更新 Token 時會寫） */
class AuthStorage implements OAuthStorage {
  private readonly data: Map<string, string>;
  private saving = false;
  constructor(
    initial: Record<string, string>,
    private readonly onChange: (data: Record<string, string>) => void,
  ) {
    this.data = new Map(Object.entries(initial));
  }
  get(key: string): string | undefined {
    return this.data.get(key);
  }
  set(key: string, value: string): void {
    this.data.set(key, value);
    this.flush();
  }
  delete(key: string): void {
    this.data.delete(key);
    this.flush();
  }
  /** 同一輪的多次寫入合成一次 */
  private flush(): void {
    if (this.saving) return;
    this.saving = true;
    queueMicrotask(() => {
      this.saving = false;
      this.onChange(Object.fromEntries(this.data));
    });
  }
}

/**
 * 動態註冊（RFC 7591，09 §13）：Mastra 的 MCPOAuthClientProvider 不做，MCP SDK 會做——provider 的 clientInformation()
 * 回傳 undefined、而且有 saveClientInformation() 時，SDK 自己向伺服器註冊。這裡繼承 Mastra 的 provider、只覆寫這兩個方法
 * （Mastra 也只透過 clientInformation() 讀用戶端身分；spikes/14 dcr.mjs）。
 * 註冊到的用戶端資料存在同一份 storage（跟 Token 一起交給 Main 加密保存），之後沿用、不重複註冊
 */
const CLIENT_INFO_KEY = 'client_info';
class DynamicOAuthProvider extends MCPOAuthClientProvider {
  constructor(
    opts: Omit<ConstructorParameters<typeof MCPOAuthClientProvider>[0], 'clientInformation' | 'clientMetadataUrl'>,
    private readonly store: AuthStorage,
  ) {
    // Mastra 的建構子一定要有用戶端身分；真正用的由 clientInformation() 決定
    super({ ...opts, clientInformation: { client_id: '__dynamic__' } });
  }
  override clientInformation() {
    const raw = this.store.get(CLIENT_INFO_KEY);
    // 存的用戶端資料壞掉：當作沒有，重新註冊（不讓連線直接丟錯，全面檢查 01-24）
    let info: unknown;
    try {
      info = raw ? JSON.parse(raw) : undefined;
    } catch {
      info = undefined;
    }
    return info as ReturnType<MCPOAuthClientProvider['clientInformation']>;
  }
  saveClientInformation(info: unknown): void {
    this.store.set(CLIENT_INFO_KEY, JSON.stringify(info));
  }
}

interface Conn {
  cfg: McpServerConfig;
  /** 連線參數（不含權限、不含登入資料）：改權限、Token 更新都不用重新連線 */
  key: string;
  /** 工具名稱的前綴（Main 存著的 cfg.prefix）：模型看到的是「前綴_工具」，只能英數字和底線 */
  prefix: string;
  /** 本機伺服器的工作資料夾（<workDir>/<個人檔案>/<前綴>，對話裡是 /MCP輸出/<前綴>） */
  cwd?: string;
  client?: MCPClient;
  status: McpStatus;
  tools: Record<string, AnyTool>;
  /** 每次連線一個編號：舊的連線晚回來時不要蓋掉新的 */
  attempt: number;
  /** 這條連線屬於哪個個人檔案 */
  profileId: string;
  /** OAuth：這個個人檔案的登入資料 */
  storage?: AuthStorage;
  /** OAuth：Mastra 的 provider（「已登入」看它有沒有 Token，技術驗證 44） */
  provider?: MCPOAuthClientProvider;
  /** OAuth：登入時等瀏覽器回來的伺服器（取消、逾時、登出時關掉） */
  callback?: { close(): Promise<void> };
  /** OAuth：這次登入是我們停的（使用者取消、等太久）：等瀏覽器的伺服器被關掉不算錯誤 */
  loginStopped?: 'cancel' | 'timeout';
  /** OAuth：使用者按了「在瀏覽器登入…」（只有這時候才開瀏覽器；一般連線遇到 401，Mastra 也會要求開，spikes/14） */
  loggingIn?: boolean;
  /** 連線、取得工具做完（expire、toolsFor 等這個） */
  ready?: Promise<void>;
  /**
   * OAuth：登入過期才變成「需要登入」的（不是登出、不是剛開 App）：沿用過期前的工具，
   * 模型呼叫時跳出「需要登入」的卡；暫停的回答接回時（取消也是）工具也還在（技術驗證 40）
   */
  expired?: boolean;
}

/** 連線參數：前綴也算（改名時 Main 換了前綴，要重新連線模型才看得到新的工具名稱，2026-12-04） */
const connKey = (c: McpServerConfig) =>
  JSON.stringify([
    c.prefix,
    c.type,
    c.command,
    c.args,
    c.url,
    c.env ?? {},
    c.headers ?? {},
    c.oauth ? [c.oauth.clientId ?? '', c.oauth.clientSecret ?? ''] : null,
  ]);
const connIdOf = (serverId: string, profileId: string) => `${serverId}|${profileId}`;
const CONNECT_TIMEOUT_MS = 60_000;
/**
 * MCP 遠端工作（Tasks，SEP-2663，09 §15）：伺服器可以把一次工具呼叫變成工作，Mastra 自己查進度、完成才把結果交給模型。
 * 所有伺服器都宣告支援（不支援的照舊直接回結果）；最多等 MCP_TASK_MAX_WAIT_MIN 分鐘，超過就取消遠端工作
 */
const TASK_MAX_WAIT_MS = MCP_TASK_MAX_WAIT_MIN * 60_000;
/** 連線錯誤代碼（MCP SDK 的 SdkErrorCode、Mastra 的、Node 網路的；Mastra 的 errorDetails 取最裡面那層的 code，mcp.test 實測） */
const TIMEOUT_CODES = new Set(['REQUEST_TIMEOUT', 'MCP_DISCOVERY_TIMEOUT', 'ETIMEDOUT']);
const UNREACHABLE_CODES = new Set([
  'ERA_NEGOTIATION_FAILED',
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);
const waitText = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} 分鐘` : `${Math.round(ms / 1000)} 秒`);

/** 資料夾裡每個檔案（含點開頭的）的修改時間和大小，key 是相對路徑（斜線） */
async function fileStamps(dir: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
  } catch {
    return m;
  }
  await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e) => {
        const full = path.join(e.parentPath, e.name);
        try {
          const s = await fs.promises.stat(full);
          m.set(path.relative(dir, full).split(path.sep).join('/'), `${s.mtimeMs}:${s.size}`);
        } catch {
          /* 剛被刪掉 */
        }
      }),
  );
  return m;
}
/** MCP 工具執行時：這條連線要重新登入（toolsFor 裡用） */
const NEEDS_LOGIN = Symbol('needsLogin');
const NO_REGISTRATION = '這個伺服器不支援自動註冊：請在進階設定填用戶端 ID';
/** 一次最多列幾個新檔案 */
const NEW_FILES_SHOWN = 5;

/**
 * 一次 MCP 工具呼叫（伺服器要你填資料時，handler 用它找到是哪一次呼叫、在那次呼叫跳卡）。
 * 新版協定和遠端工作的 handler 在呼叫裡面被叫（AsyncLocalStorage 拿得到）；舊版協定的請求從連線進來，
 * 只有這條連線剛好一個呼叫在跑時才知道是哪一次（技術驗證 45 之二）
 */
interface McpCall {
  ctx: unknown;
  /** 模型看到的工具名稱（前綴_工具） */
  toolName: string;
  args: unknown;
  server: string;
  /** 跳了填資料的卡（這次執行要結束、回答暫停） */
  paused: boolean;
  /** 遠端工作（Tasks）：Mastra 寫給 writer 的工作 ID、建立時間（要填資料時存進卡裡，接回同一個工作） */
  task?: { taskId: string; createdAt: string };
}
/** 填資料的卡暫停時存的（CardRequest.keep）：遠端工作要接回同一個工作（不能再執行一次，會多開一個工作） */
interface InputKeep {
  taskId: string;
  createdAt: string;
  key: string;
  params: unknown;
}
/** handler 丟出去讓這次工具呼叫結束（不是錯誤：卡片已經跳了） */
const PARK = '等使用者填資料';

/** 登入的帳號：Token 是 JWT 時讀出來顯示（例如 Microsoft 的 upn）；看不出來就不顯示。只是顯示用，不驗證 */
function accountOf(storage?: AuthStorage): string | undefined {
  try {
    const tokens = JSON.parse(storage?.get('tokens') ?? 'null') as { access_token?: string; id_token?: string } | null;
    for (const t of [tokens?.id_token, tokens?.access_token]) {
      const part = t?.split('.')[1];
      if (!part) continue;
      const c = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
      const v = c.preferred_username ?? c.upn ?? c.email ?? c.unique_name ?? c.name;
      if (typeof v === 'string' && v) return v.slice(0, 100);
    }
  } catch {
    /* 不是 JWT */
  }
  return undefined;
}

export class McpManager {
  private conns = new Map<string, Conn>();
  /** 正在執行的工具呼叫：這次呼叫（AsyncLocalStorage）、每條連線上的（舊版協定用） */
  private readonly call = new AsyncLocalStorage<McpCall>();
  private readonly calls = new Map<string, Set<McpCall>>();
  /**
   * 本機伺服器的工作資料夾（07 §7、技術驗證 27）：每條連線用 <workDir>/<個人檔案>/<前綴>（Mastra 原生的 cwd）；
   * 一個個人檔案的 /MCP輸出 是 <workDir>/<個人檔案>（outputDir）。
   * 沒設定時沿用 App 的資料夾（MCP 存的檔案會跑進 App 裡，2026-12-04 使用者實測的截圖就是這樣）
   */
  workDir?: string;
  /** 工具回傳的圖片超過上限時請 Main 縮小（Agent 那邊沒有 nativeImage，技術驗證 80）；沒設定時照原樣（太大的不送） */
  shrinkImage?: ShrinkImage;

  constructor(
    private readonly onStatus: (s: McpStatus) => void,
    private readonly auth?: McpAuthBridge,
    /** 測試用：遠端工作最多等多久（預設 30 分鐘） */
    private readonly taskMaxWaitMs = TASK_MAX_WAIT_MS,
    /** 測試用：等瀏覽器登入最多多久（預設 5 分鐘） */
    private readonly loginTimeoutMs = LOGIN_TIMEOUT_MS,
  ) {}

  /** 一個個人檔案的 /MCP輸出（它的本機伺服器的工作資料夾都在這裡面） */
  outputDir(profileId: string): string | undefined {
    return this.workDir ? path.join(this.workDir, profileId) : undefined;
  }

  /** 依 Main 給的清單連線、斷線；連線在背景做，結果用狀態事件通知（Main 的請求不用等） */
  configure(servers: McpServerConfig[]): void {
    // 要連的：每個伺服器在每個有啟用它的個人檔案一條
    const want = new Map<string, { cfg: McpServerConfig; profileId: string; data: Record<string, string> }>();
    for (const cfg of servers)
      for (const [pid, data] of Object.entries(cfg.profiles))
        want.set(connIdOf(cfg.id, pid), { cfg, profileId: pid, data });
    for (const [cid, c] of this.conns)
      if (!want.has(cid)) {
        this.conns.delete(cid);
        void c.client?.disconnect().catch(() => {});
        this.onStatus({ serverId: c.cfg.id, profileId: c.profileId, state: 'off' });
      }
    for (const [cid, w] of want) {
      const old = this.conns.get(cid);
      // 連線設定（前綴、網址、client ID、用戶端密鑰…）沒變：只改了名稱或權限，不用重新連線；登入資料以 Agent 記憶體裡的為準
      if (old && old.key === connKey(w.cfg)) {
        old.cfg = w.cfg;
        continue;
      }
      if (old) void old.client?.disconnect().catch(() => {});
      // 連線設定改了：用 Main 給的登入資料（網址、client ID、用戶端密鑰改了時 Main 已經清掉），
      // 不沿用記憶體裡的，不然舊伺服器的 Token 會送給新的伺服器（07 §7.2，2026-12-11）
      this.connect(w.cfg, old?.attempt ?? 0, w.profileId, this.newStorage(w.cfg, w.profileId, w.data));
    }
  }

  /** 設定頁的「重新連線」：這個個人檔案那條。等瀏覽器登入時不行（新連線不知道在登入，登入會白做，全面檢查 08D-4） */
  reconnect(serverId: string, profileId: string): void {
    const c = this.conns.get(connIdOf(serverId, profileId));
    if (!c) throw new Error('這個個人檔案沒有啟用這個伺服器');
    if (c.loggingIn) throw new Error(MCP_LOGGING_IN);
    void c.client?.disconnect().catch(() => {});
    this.connect(c.cfg, c.attempt, c.profileId, c.storage);
  }

  statuses(): McpStatus[] {
    return [...this.conns.values()].map((c) => c.status);
  }

  /** 這條連線讀到的工具（連上時 Main 拿去存，設定頁、任務表單用存著的，UI-36 ①） */
  listTools(serverId: string, profileId: string): McpTool[] {
    const c = this.conns.get(connIdOf(serverId, profileId));
    return Object.entries(c?.tools ?? {}).map(([name, t]) => ({ name, description: String(t.description ?? '') }));
  }

  // ---- OAuth（09 §13）：在某個個人檔案登入、取消、登出 ----

  /** 開始登入：打開瀏覽器後就回來，結果用狀態事件通知（等瀏覽器可能要好幾分鐘） */
  login(serverId: string, profileId: string): void {
    const c = this.oauthConn(serverId, profileId);
    const { client, provider } = c;
    if (!client || !provider) throw new Error(c.status.error ?? '這個伺服器還不能登入');
    if (c.loggingIn) return;
    c.loggingIn = true;
    c.loginStopped = undefined;
    this.emit(c, { ...c.status, loggingIn: true });
    // 等太久跟按取消一樣由我們關掉等瀏覽器的伺服器，只差在回到「需要登入」時說一句等太久了
    const timer = setTimeout(() => void this.stopLogin(c, 'timeout'), this.loginTimeoutMs);
    void this.authorize(c, provider)
      .then(async () => {
        await client.reconnectServer(c.prefix);
        c.loggingIn = false;
        return this.loadTools(c, client);
      })
      .catch(async (e: unknown) => {
        if (this.conns.get(connIdOf(serverId, profileId)) !== c) return;
        // 我們停的：回到「需要登入」，說是取消了還是等太久了（UI-36 ②）；其他錯誤顯示原因。
        // 「已登入」看有沒有 Token：Mastra 的 getServerAuthState 連上就算 authorized，
        // 沒登入也能連線的伺服器（Google）取消登入時會被當成已登入、顯示錯誤（2026-12-08 稽核發現）
        const stillNeeds = !(await provider.hasValidTokens().catch(() => false));
        const error = (await this.noRegistration(c)) ? NO_REGISTRATION : this.clean(c, e);
        this.emit(
          c,
          stillNeeds && c.loginStopped
            ? {
                serverId,
                profileId,
                state: 'needsLogin',
                error:
                  c.loginStopped === 'timeout'
                    ? `${Math.round(this.loginTimeoutMs / 60_000)} 分鐘內沒有完成登入`
                    : '登入取消了',
              }
            : { serverId, profileId, state: stillNeeds ? 'needsLogin' : 'error', error },
        );
      })
      .finally(() => {
        clearTimeout(timer);
        c.loggingIn = false;
      });
  }

  async cancelLogin(serverId: string, profileId: string): Promise<void> {
    await this.stopLogin(this.oauthConn(serverId, profileId), 'cancel');
  }

  /**
   * 沒填用戶端 ID、登入伺服器又不支援動態註冊：MCP SDK 先存下找到的登入伺服器資料、才去註冊，
   * 資料裡沒有註冊的網址（registration_endpoint）就是這個情況（不比對 SDK 的錯誤文字）
   */
  private async noRegistration(c: Conn): Promise<boolean> {
    if (!c.provider || (await c.provider.clientInformation())) return false;
    const meta = (await c.provider.discoveryState())?.authorizationServerMetadata;
    return !!meta && !meta.registration_endpoint;
  }

  /** 停下這次登入：關掉等瀏覽器的伺服器（等的那邊會收到錯誤，記下是我們停的） */
  private async stopLogin(c: Conn, why: 'cancel' | 'timeout'): Promise<void> {
    c.loginStopped = why;
    await c.callback?.close().catch(() => {});
  }

  /**
   * 登入（技術驗證 44）：用 Mastra 和 MCP SDK 公開的零件（Mastra 的說明：authenticate() 處理不了的情況，直接用
   * MCPOAuthClientProvider）。一般伺服器、沒登入也能連線的伺服器（Google）都走這裡；找登入伺服器時 SDK 會用連線時
   * 401 留下的位置（只寫在 401 標頭裡的伺服器也找得到，mcp-oauth.test）。
   * auth() 回 REDIRECT 時 provider 開瀏覽器，等瀏覽器帶 code 回來再換 Token；被我們停下時丟錯
   */
  private async authorize(c: Conn, provider: MCPOAuthClientProvider): Promise<void> {
    const serverUrl = String(c.cfg.url);
    const state = await provider.beginAuthorizationSession();
    let cb: Awaited<ReturnType<typeof createOAuthCallbackServer>> | undefined;
    try {
      cb = await createOAuthCallbackServer({ redirectUrl: OAUTH_REDIRECT_URL, state });
      c.callback = cb;
      // 等瀏覽器的伺服器開好之前就按了取消：不往下走（不開瀏覽器），login 的 catch 照「登入取消了」處理（全面檢查 01-20）
      if (c.loginStopped) throw new Error('登入取消了');
      provider.applyResolvedRedirectUrl(cb.url);
      if ((await auth(provider, { serverUrl })) === 'AUTHORIZED') return;
      // Mastra 這裡一定有自己的逾時：設得比我們的長，時間到一定是我們先停（login 的計時）
      const { code, iss } = await cb.waitForCode({ timeoutMs: this.loginTimeoutMs + 60_000 });
      await auth(provider, { serverUrl, authorizationCode: code, ...(iss ? { iss } : {}) });
    } finally {
      provider.endAuthorizationSession();
      c.callback = undefined;
      await cb?.close().catch(() => {});
    }
  }

  /**
   * 登入過期（技術驗證 40）：Mastra 的狀態還是「已登入」、authenticate() 也什麼都不做，要先斷線再連線（不清登入資料）才會是「需要登入」。
   * 等重新連線做完，回傳新的狀態；同時好幾個工具過期，只重新連線一次
   */
  private async expire(c: Conn): Promise<McpStatus['state'] | undefined> {
    const cid = connIdOf(c.cfg.id, c.profileId);
    let now = this.conns.get(cid);
    if (now === c) {
      void c.client?.disconnect().catch(() => {});
      now = this.connect(c.cfg, c.attempt, c.profileId, c.storage, c.tools);
    }
    await now?.ready;
    return this.conns.get(cid)?.status.state;
  }

  /**
   * 登出：Mastra provider 原生的 clear()（Token、驗證碼、找登入伺服器的資料都清掉；動態註冊到的用戶端身分留著，下次登入不用再註冊），
   * 清完的資料照常交給 Main 保存；重新連線 → 需要登入
   */
  async logout(serverId: string, profileId: string): Promise<void> {
    const c = this.oauthConn(serverId, profileId);
    await this.stopLogin(c, 'cancel');
    await c.provider?.clear();
    void c.client?.disconnect().catch(() => {});
    this.connect(c.cfg, c.attempt, profileId, c.storage);
  }

  /**
   * 這個個人檔案啟用、但現在用不了的伺服器（要登入、連不上），toolsFor 等完連線之後看：附給助理，問到時說得出原因（技術驗證 112）。
   * 登入過期的不算：工具還在，呼叫時跳「需要登入」的卡
   */
  unavailable(serverIds: readonly string[], profileId: string): SkillMcpMissing[] {
    return serverIds.flatMap((id): SkillMcpMissing[] => {
      const c = this.conns.get(connIdOf(id, profileId));
      if (c?.status.state === 'error') return [{ name: c.cfg.name, why: 'error' }];
      return c?.status.state === 'needsLogin' && !c.expired ? [{ name: c.cfg.name, why: 'login' }] : [];
    });
  }

  /**
   * 這次回答的 MCP 工具：只有這個個人檔案啟用、已連線（或登入過期）的伺服器；「拒絕」的不給，「詢問」的先跳確認卡。
   * 登入過期（技術驗證 40）：跳「需要登入」的卡（Mastra 原生的 suspend），使用者在瀏覽器登入完，Main 接回這次回答。
   * 還在連線的（剛開 App、改了設定重新連線）先等它連完再給，最久就是連線逾時（CONNECT_TIMEOUT_MS），按停止就不等：
   * 不等的話這次回答少了它的工具，App 重開後馬上按確認卡，Mastra 找不到要執行的工具（2026-12-15）
   */
  async toolsFor(serverIds: readonly string[], env: McpToolEnv, profileId: string): Promise<Record<string, unknown>> {
    const connOf = (id: string) => this.conns.get(connIdOf(id, profileId));
    const connecting = serverIds.flatMap((id) => {
      const c = connOf(id);
      return c?.status.state === 'connecting' && c.ready ? [c] : [];
    });
    if (connecting.length && !env.signal.aborted) {
      env.waiting?.(connecting.map((c) => c.cfg.name));
      await Promise.race([
        Promise.all(connecting.map((c) => c.ready)),
        new Promise((r) => env.signal.addEventListener('abort', r, { once: true })),
      ]);
      env.waiting?.([]);
    }
    const out: Record<string, unknown> = {};
    for (const id of serverIds) {
      const c = connOf(id);
      if (!c || !(c.status.state === 'connected' || (c.expired && c.status.state === 'needsLogin'))) continue;
      const cid = connIdOf(c.cfg.id, c.profileId);
      for (const [name, tool] of Object.entries(c.tools)) {
        const permission = mcpPermissionOf(c.cfg.permissions, name);
        if (permission === 'deny') continue;
        const full = mcpToolName(c.prefix, name);
        out[full] = createTool({
          id: full,
          description: String(tool.description ?? ''),
          inputSchema: tool.inputSchema as never,
          // 給模型看的樣子（Mastra 原生，算一次就存起來，技術驗證 80）：有 outputSchema 的照 Mastra 原本的；
          // 其他的只有圖片太大時換成縮過的
          toModelOutput: tool.toModelOutput ?? ((r: unknown) => mcpModelOutput(r, this.shrinkImage)),
          execute: async (input: unknown, ctx: unknown) => {
            const toolCallId = toolCallIdOf(ctx);
            // 接回「填資料」的卡、而且是遠端工作：把答案交給同一個工作（Mastra 原生的接回格式），不再執行一次
            const parked = (ctx as { agent?: object })?.agent;
            const parkedPayload = parkedCard(ctx);
            const keep = parkedPayload?.level === 'input' ? (parkedPayload.keep as InputKeep | undefined) : undefined;
            const me: McpCall = {
              ctx,
              toolName: full,
              args: input,
              server: c.cfg.name,
              paused: false,
            };
            if (keep && parkedPayload?.input) {
              const r = await askUser(ctx, {
                toolName: full,
                args: input,
                level: 'input',
                reason: parkedPayload.reason ?? '',
                input: parkedPayload.input,
              });
              if (!r) return undefined;
              const resume: MCPInputRequestSuspendPayload = {
                type: 'mcp-input-request',
                serverName: c.prefix,
                toolName: name,
                taskId: keep.taskId,
                createdAt: keep.createdAt,
                requestedAt: keep.createdAt,
                requests: { [keep.key]: { method: 'elicitation/create', params: keep.params } as never },
              };
              const answer = answerOf(r, parkedPayload.input.fields);
              const now = this.conns.get(cid);
              const t = now?.tools[name];
              if (!now?.client || !t?.execute) throw new Error('遠端工作沒有做完：這個伺服器已經關閉');
              try {
                return await this.track(now, me, env, toolCallId, (writer) =>
                  t.execute!(input, {
                    ...(ctx as object),
                    writer,
                    agent: {
                      ...parked,
                      suspendPayload: resume,
                      resumeData: { inputResponses: { [keep.key]: answer } },
                    },
                    abortSignal: env.signal,
                  }),
                );
              } catch (e) {
                if (me.paused) return undefined;
                throw this.toolError('遠端工作沒有做完', now, e);
              }
            }
            // 用當下的連線和工具（登入過期重新連線後，連線換了一條）
            const run = async (): Promise<unknown> => {
              const now = this.conns.get(cid);
              if (!now) throw new Error('執行失敗：這個伺服器已經關閉');
              if (now.status.state !== 'connected') return NEEDS_LOGIN;
              const t = now.tools[name];
              if (!t?.execute) throw new Error('執行失敗：這個伺服器沒有這個工具了');
              try {
                const before = now.cwd ? await fileStamps(now.cwd) : undefined;
                // 按停止時帶著這次回答的停止訊號：MCP 的 SDK 會通知伺服器取消（05「正在執行 MCP 工具」）
                const result = await this.track(now, me, env, toolCallId, (writer) =>
                  t.execute!(input, { ...(ctx as object), writer, abortSignal: env.signal }),
                );
                // 跳了填資料的卡：伺服器（舊版協定）可能照常回一個結果，不給模型
                if (me.paused) return undefined;
                return before ? await this.withNewFiles(now, before, result) : result;
              } catch (e) {
                if (me.paused) return undefined;
                // 登入過期（SDK 的錯誤類別，用它原生的判斷）：重新連線，變成「需要登入」才跳卡；
                // 重新連線後還是已連線（例如權限不夠的 403，設計 1）就照一般錯誤回給模型，不跳卡
                if (now.cfg.oauth && UnauthorizedError.isInstance(e) && (await this.expire(now)) === 'needsLogin')
                  return NEEDS_LOGIN;
                throw this.toolError('執行失敗', now, e);
              }
            };
            const first = await run();
            if (first !== NEEDS_LOGIN) return first;
            const login = await askUser(ctx, {
              toolName: full,
              args: input,
              level: 'login',
              reason: `${c.cfg.name} 需要重新登入`,
              login: { serverId: c.cfg.id, profileId: c.profileId, server: c.cfg.name },
            });
            // 卡片跳了，這次回答暫停
            if (!login) return undefined;
            if (!saidYes(login)) return '使用者沒有登入，這一步沒有執行';
            // 登入完接回：再執行一次；一次呼叫最多跳一張卡
            const second = await run();
            if (second === NEEDS_LOGIN) throw new Error('登入後還是沒有權限，這一步沒有執行');
            return second;
          },
        } as never);
      }
    }
    return out;
  }

  /**
   * 執行前要問的（07 §7.3）：權限是「詢問」的工具是需確認（Mastra 原生的執行前確認，approval.ts），「允許」的不問。
   * 只看設定（伺服器名稱、權限），不看連線：App 重開後連線還沒好也算得出確認卡（參數的名稱要連上、拿到工具說明才有，沒有就用參數名稱）
   */
  ask(profileId: string): Describe {
    return (toolName, args) => {
      const hits = this.connsFor(toolName, profileId);
      const known = hits.filter((h) => h.tool in h.server.tools);
      const asks = (known.length ? known : hits).find(
        (h) => mcpPermissionOf(h.server.cfg.permissions, h.tool) !== 'allow',
      );
      // 任務的預先允許用伺服器 ID＋工具名稱比對（前綴會變，09 §34）
      if (!asks) return undefined;
      const show = mcpFields(asks.server.tools[asks.tool], args);
      return {
        level: 'confirm',
        reason: `${asks.server.cfg.name}：${asks.tool}`,
        allowKey: mcpPreallowKey(asks.server.cfg.id, asks.tool),
        ...(show ? { show } : {}),
      };
    };
  }

  /**
   * 這個個人檔案裡，工具名稱符合的連線（mcpMatches：前綴可能撞，符合的都回）。
   * ask 都看（知道工具清單時只看真的有這個工具的），有一個不是「允許」就要問（寧可多問，不能漏問）
   */
  private connsFor(toolName: string, profileId: string): { server: Conn; tool: string }[] {
    return mcpMatches(
      toolName,
      [...this.conns.values()].filter((c) => c.profileId === profileId),
    );
  }

  /** 這個工具是不是 MCP 伺服器的（結果是外部內容，UI-27：用過之後需確認的每次都問） */
  owns(toolName: string, profileId: string): boolean {
    return this.connsFor(toolName, profileId).length > 0;
  }

  /**
   * 等「填資料」的卡時按了停止：伺服器上的遠端工作也取消（不然它一直等答案）。
   * card：那張卡暫停時存的（Mastra 的 suspendPayload）
   */
  cancelParked(card: unknown, profileId: string): void {
    const p = (card ?? {}) as { toolName?: unknown; level?: unknown; keep?: unknown };
    const keep = p.level === 'input' ? (p.keep as InputKeep | undefined) : undefined;
    if (!keep?.taskId) return;
    // 前綴符合的連線都通知（工作 ID 是伺服器給的，不是它的工作它不認得）
    for (const { server: c } of this.connsFor(String(p.toolName ?? ''), profileId))
      void c.client?.tasks.cancel(c.prefix, keep.taskId).catch(() => {});
  }

  /**
   * 執行工具：記下這次呼叫（填資料的 handler 找得到）；遠端工作的 ID 從 Mastra 寫給 writer 的 mcp-task 拿
   * （Mastra 的 MCP 工具只用 writer.write）
   */
  private async track<T>(
    c: Conn,
    me: McpCall,
    env: McpToolEnv,
    toolCallId: string,
    run: (writer: { write(x: unknown): Promise<void> }) => Promise<T>,
  ): Promise<T> {
    const cid = connIdOf(c.cfg.id, c.profileId);
    const set = this.calls.get(cid) ?? new Set<McpCall>();
    this.calls.set(cid, set);
    set.add(me);
    const writer = (me.ctx as { writer?: { write(x: unknown): Promise<void> } })?.writer;
    const tap = {
      write: async (x: unknown) => {
        const o = x as { type?: string; taskId?: string; createdAt?: string };
        if (o?.type === 'mcp-task' && o.taskId) me.task = { taskId: o.taskId, createdAt: String(o.createdAt ?? '') };
        return writer?.write(x);
      },
    };
    try {
      return await env.track(
        toolCallId,
        this.call.run(me, () => run(tap)),
      );
    } finally {
      set.delete(me);
    }
  }

  /**
   * 伺服器要你填資料（Mastra 的 inputRequests handler）：找到是哪一次工具呼叫，在那次呼叫跳「填資料」的卡（askUser）。
   * 卡片跳了（還沒有答案）就丟錯讓這次執行結束，回答暫停；使用者回覆後 Mastra 再執行一次工具，這次 askUser 回答案
   * （遠端工作不再執行一次，接回同一個工作，見 toolsFor）。找不到是哪一次、表單不支援：拒絕，不猜
   */
  private async answer(cid: string, r: MCPInputRequest): Promise<ElicitAnswer> {
    const inflight = [...(this.calls.get(cid) ?? [])];
    const me = this.call.getStore() ?? (inflight.length === 1 ? inflight[0] : undefined);
    const form = formOf(r.params);
    if (!me || !form) return { action: 'decline' };
    // 同一輪問了好幾題：第一題跳卡，其他的跟著結束
    if (me.paused) throw new Error(PARK);
    const input = { server: me.server, message: form.message, fields: form.fields };
    const keep: InputKeep | undefined = me.task ? { ...me.task, key: r.key, params: r.params } : undefined;
    const reply = await askUser(me.ctx, {
      toolName: me.toolName,
      args: me.args,
      level: 'input',
      reason: `${me.server} 需要你回答`,
      input,
      ...(keep ? { keep } : {}),
    });
    if (!reply) {
      me.paused = true;
      throw new Error(PARK);
    }
    return answerOf(reply, form.fields);
  }

  /** 關掉所有連線。目前只有測試用（App 結束時 Agent 直接結束，沒有呼叫這個） */
  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.conns.values()].map((c) => c.client?.disconnect()));
    this.conns.clear();
  }

  private oauthConn(serverId: string, profileId: string): Conn {
    const c = this.conns.get(connIdOf(serverId, profileId));
    if (!c) throw new Error('這個個人檔案沒有啟用這個伺服器');
    // 跟 Main 同一句（全面檢查 23）
    if (!c.cfg.oauth) throw new Error('這個伺服器不是用瀏覽器登入');
    return c;
  }

  /** OAuth 伺服器的登入資料（Main 給的）：有變動就交給 Main 加密保存 */
  private newStorage(cfg: McpServerConfig, profileId: string, data: Record<string, string>): AuthStorage | undefined {
    if (!cfg.oauth) return undefined;
    return new AuthStorage(data, (d) => {
      // 交給 Main 加密保存；失敗只影響「重開 App 後要不要再登入」，不中斷這次的連線
      void this.auth?.save(cfg.id, profileId, d).catch(() => {});
    });
  }

  /** OAuth 的狀態帶「有沒有登入資料」：伺服器暫時連不上時也能登出（UI-36 ②） */
  private emit(c: Conn, s: McpStatus): void {
    c.status = c.cfg.oauth ? { ...s, signedIn: !!c.storage?.get('tokens') } : s;
    this.onStatus(c.status);
  }

  /** known：登入過期時沿用的工具（見 Conn.expired） */
  private connect(
    cfg: McpServerConfig,
    lastAttempt: number,
    profileId: string,
    storage?: AuthStorage,
    known?: Record<string, AnyTool>,
  ): Conn {
    const attempt = lastAttempt + 1;
    const cid = connIdOf(cfg.id, profileId);
    const c: Conn = {
      cfg,
      key: connKey(cfg),
      prefix: cfg.prefix,
      status: { serverId: cfg.id, profileId, state: 'connecting' },
      tools: known ?? {},
      attempt,
      profileId,
      ...(known ? { expired: true } : {}),
      ...(storage ? { storage } : {}),
    };
    this.conns.set(cid, c);
    this.emit(c, c.status);
    // OAuth：有填用戶端 ID 用 Mastra 的 provider；沒填就用動態註冊（DynamicOAuthProvider，09 §13、spikes/14 dcr.mjs）
    const opts = cfg.oauth
      ? {
          redirectUrl: OAUTH_REDIRECT_URL,
          clientMetadata: {
            redirect_uris: [OAUTH_REDIRECT_URL],
            client_name: PRODUCT.name,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          },
          storage: storage!,
          // 只有使用者按了「在瀏覽器登入…」才開瀏覽器
          onRedirectToAuthorization: async (url: URL) => {
            if (c.loggingIn) await this.auth?.open(url.href);
          },
        }
      : undefined;
    const authProvider = !opts
      ? undefined
      : cfg.oauth?.clientId
        ? new MCPOAuthClientProvider({
            ...opts,
            // 用戶端密鑰：Mastra 原生的 clientInformation 帶 client_secret，換 Token 時由 MCP SDK 照伺服器支援的方式送（例如 Google）
            clientInformation: {
              client_id: cfg.oauth.clientId,
              ...(cfg.oauth.clientSecret ? { client_secret: cfg.oauth.clientSecret } : {}),
            },
          })
        : new DynamicOAuthProvider(opts, storage!);
    if (authProvider) c.provider = authProvider;
    const server =
      cfg.type === 'local'
        ? {
            command: String(cfg.command),
            args: cfg.args ?? [],
            env: cfg.env ?? {},
            ...this.cwdFor(c),
            stderr: 'pipe' as const,
            logger: () => {},
            tasks: { maxWaitMs: this.taskMaxWaitMs },
            inputRequests: (r: MCPInputRequest) => this.answer(cid, r),
          }
        : {
            url: new URL(String(cfg.url)),
            requestInit: { headers: cfg.headers ?? {} },
            ...(authProvider ? { authProvider } : {}),
            logger: () => {},
            tasks: { maxWaitMs: this.taskMaxWaitMs },
            inputRequests: (r: MCPInputRequest) => this.answer(cid, r),
          };
    const client = new MCPClient({
      id: `projecta-${cid}-${attempt}`,
      servers: { [c.prefix]: server as never },
      timeout: CONNECT_TIMEOUT_MS,
    });
    // Mastra 的 MCP 會把錯誤細節（完整路徑、可能有機密）印到主控台，關掉（跟 Agent 一樣，spikes/10）
    client.__setLogger(noopLogger);
    c.client = client;
    c.ready = this.loadTools(c, client).catch(() => {});
    return c;
  }

  /** 連線、取得工具；OAuth 伺服器回 401 時是「需要登入」 */
  private async loadTools(c: Conn, client: MCPClient): Promise<void> {
    const cid = connIdOf(c.cfg.id, c.profileId);
    const base = { serverId: c.cfg.id, profileId: c.profileId };
    try {
      // listToolsets 連不上時不會丟錯（只印出來、回傳空的），所以用會回傳錯誤的版本
      const { toolsets, errors, errorDetails } = await client.listToolsetsWithErrors();
      if (this.conns.get(cid) !== c) return void client.disconnect().catch(() => {});
      // 錯誤細節（Mastra 從錯誤裡取出的 code、httpStatus）：clean 用它判斷是哪種錯
      if (errors[c.prefix]) throw errorDetails[c.prefix] ?? new Error(errors[c.prefix]);
      c.tools = ((toolsets as Record<string, unknown>)[c.prefix] ?? {}) as Record<string, AnyTool>;
      // 要登入的伺服器：連上了不代表登入了（Google 沒登入也能列工具，技術驗證 44）。沒 Token 就是「需要登入」、不給工具
      // （工具留著給設定頁設權限；toolsFor 只給已連線的）
      if (c.provider && !(await c.provider.hasValidTokens())) {
        if (this.conns.get(cid) !== c) return;
        // 登入過期（SDK 清掉了 Token）的保留 expired：模型呼叫時跳「需要登入」的卡
        this.emit(c, { ...base, state: 'needsLogin', ...(c.loggingIn ? { loggingIn: true } : {}) });
        if (!c.loggingIn) void client.disconnect().catch(() => {});
        return;
      }
      c.expired = false;
      // 伺服器說工具清單變了（MCP 的 notifications/tools/list_changed，Mastra 原生的 tools.onListChanged）：重新取得工具。
      // 同一個 client 再註冊只是換掉原本的（重新登入後會再走到這裡）
      void client.tools
        .onListChanged(c.prefix, () => {
          if (this.conns.get(cid) === c && c.status.state === 'connected')
            void this.loadTools(c, client).catch(() => {});
        })
        .catch(() => {});
      const account = c.cfg.oauth ? accountOf(c.storage) : undefined;
      this.emit(c, {
        ...base,
        state: 'connected',
        toolCount: Object.keys(c.tools).length,
        ...(c.loggingIn ? { loggingIn: true } : {}),
        ...(account ? { account } : {}),
      });
    } catch (e) {
      if (this.conns.get(cid) !== c) return;
      if (c.cfg.oauth && client.getServerAuthState(c.prefix) === 'needs-auth') {
        this.emit(c, { ...base, state: 'needsLogin', ...(c.loggingIn ? { loggingIn: true } : {}) });
        if (!c.loggingIn) void client.disconnect().catch(() => {});
        return;
      }
      // 沒填用戶端 ID、又不能自動註冊：連線時就會失敗，跟按了登入才失敗同一個狀態、同一句。
      // 有錯誤代碼、HTTP 狀態的是別的原因（連不上、逾時），照 clean
      const known = e as { code?: unknown; httpStatus?: unknown };
      if (known.code === undefined && known.httpStatus === undefined && (await this.noRegistration(c))) {
        if (this.conns.get(cid) !== c) return;
        this.emit(c, { ...base, state: 'needsLogin', error: NO_REGISTRATION });
      } else this.emit(c, { ...base, state: 'error', error: this.clean(c, e) });
      if (!c.loggingIn) void client.disconnect().catch(() => {});
      throw e;
    }
  }

  /** 本機伺服器的 cwd：<workDir>/<個人檔案>/<前綴>，先建好資料夾（建不了就不給，沿用原本的） */
  private cwdFor(c: Conn): { cwd?: string } {
    const out = this.outputDir(c.profileId);
    if (!out) return {};
    const cwd = path.join(out, c.prefix);
    try {
      fs.mkdirSync(cwd, { recursive: true });
      c.cwd = cwd;
      return { cwd };
    } catch {
      return {};
    }
  }

  /**
   * 工具執行後工作資料夾多了（或改了）檔案：用對話裡的路徑標在結果後面（技術驗證 29）。
   * MCP 工具看不懂對話裡的路徑：模型給 Downloads/a.png，playwright 存進自己的工作資料夾、回「存好了」，
   * 模型就以為存進了下載資料夾（2026-12-04 使用者實測）。照實標出位置，模型看得出要自己搬；點開頭的也標（沒給檔名的截圖在那裡）
   */
  private async withNewFiles(c: Conn, before: Map<string, string>, result: unknown): Promise<unknown> {
    const content = (result as { content?: unknown })?.content;
    if (!c.cwd || !Array.isArray(content)) return result;
    const changed = [...(await fileStamps(c.cwd))]
      .filter(([k, v]) => before.get(k) !== v)
      .map(([k]) => `${MCP_MOUNT}/${c.prefix}/${k}`);
    if (!changed.length) return result;
    const shown =
      changed.slice(0, NEW_FILES_SHOWN).join('、') +
      (changed.length > NEW_FILES_SHOWN ? ` 等 ${changed.length} 個` : '');
    return { ...(result as object), content: [...content, { type: 'text', text: `檔案實際位置：${shown}` }] };
  }

  /**
   * 工具失敗給模型的錯誤：只放清過的訊息，不帶原本的錯誤（cause），裡面可能有機密、路徑。
   * 開頭一律「執行失敗：」，接回遠端工作的是「遠端工作沒有做完：」（伺服器關掉、工具不見也一樣，全面檢查 01-40）
   */
  private toolError(what: string, c: Conn, e: unknown): Error {
    return new Error(`${what}：${this.clean(c, e, true)}`);
  }

  /**
   * 錯誤訊息：遮掉這個伺服器的機密（環境變數、HTTP 標頭的值）。
   * 連線錯誤：看 Mastra、MCP SDK 給的錯誤代碼（code）和 HTTP 狀態（httpStatus），常見的換成看得懂的話；
   * 沒有代碼的照原文（只看第一行）。
   * 工具執行錯誤：保留完整訊息給模型（例如 playwright 第一行是「### Error」，原因在下一行，2026-12-04 使用者實測）
   */
  private clean(c: Conn, e: unknown, tool = false): string {
    const err = (e ?? {}) as {
      message?: unknown;
      id?: unknown;
      code?: unknown;
      httpStatus?: unknown;
      status?: unknown;
    };
    const full = errText(e);
    const secrets = [...Object.values(c.cfg.env ?? {}), ...Object.values(c.cfg.headers ?? {})];
    // 遠端工作等太久：Mastra 一定帶這個錯誤代碼丟出（spikes/17）
    if (err.id === 'MCP_CLIENT_TOOL_TASK_TIMEOUT') return `工作超過 ${waitText(this.taskMaxWaitMs)}沒完成，已取消`;
    if (tool) return maskSecrets(full.trim(), secrets).slice(0, 2000);
    const http = typeof err.httpStatus === 'number' ? err.httpStatus : typeof err.status === 'number' ? err.status : 0;
    const code = typeof err.code === 'string' ? err.code : '';
    const msg =
      http === 401 || http === 403
        ? c.cfg.oauth
          ? '登入失敗：請重新登入，或確認用戶端 ID'
          : '驗證失敗：請確認 Token 或 HTTP 標頭'
        : http
          ? `伺服器回應錯誤（HTTP ${http}）`
          : code === 'CONNECTION_CLOSED'
            ? c.cfg.type === 'local'
              ? '伺服器程式沒有啟動或馬上結束了：請確認指令正確，以及需要的 Node.js、Python 已經安裝'
              : '連不上這個網址'
            : TIMEOUT_CODES.has(code)
              ? '連線逾時'
              : c.cfg.type === 'url' && UNREACHABLE_CODES.has(code)
                ? '連不上這個網址'
                : (full.split('\n')[0] ?? '').replace(/^.*Failed to connect to MCP server [^:]*:\s*/, '');
    return maskSecrets(msg, secrets).slice(0, 300);
  }
}
