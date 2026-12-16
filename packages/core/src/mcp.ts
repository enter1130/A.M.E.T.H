// MCP 伺服器（docs/07 §7）：Main 用 mcp.configure 給「所有個人檔案有啟用的」伺服器，Agent 連著；
// 每次回答只把這個個人檔案啟用的伺服器的工具交給模型，每個工具外面包一層我們的確認（允許／詢問；拒絕的不給）
// OAuth（09 §13）：Mastra 的 MCPOAuthClientProvider＋等瀏覽器回來的伺服器（createOAuthCallbackServer）＋MCP SDK 的 auth()，
// 一條登入的路（技術驗證 44）；「已登入」看 provider 有沒有 Token（hasValidTokens），不是有沒有連上；
// 登入跟著個人檔案，所以 OAuth 伺服器是「伺服器 × 個人檔案」各一條連線、各一份登入資料（Mastra 規定一個伺服器一個 provider）
// 伺服器執行工具時要你填資料（elicitation，技術驗證 45）：Mastra 原生的 inputRequests，跳「填資料」的卡（工具執行中的卡，Mastra 的 suspend；tools 的 askUser）
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { noopLogger } from '@mastra/core/logger';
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
  mcpPermissionOf,
  mcpPreallowKey,
  PRODUCT,
  type McpServerConfig,
  type McpStatus,
  type McpToolInfo,
} from '@projecta/shared';
import { askUser, parkedCard, toolCallIdOf, type Describe } from '@projecta/tools';
import { answerOf, formOf, type ElicitAnswer } from './elicit.js';
import { maskSecrets } from './errors.js';
import { mcpModelOutput, type ShrinkImage } from './tool-output.js';
import { MCP_MOUNT } from './workspace.js';

/** 這次回答給 MCP 工具用的環境（跟本機檔案工具同一套確認） */
export interface McpToolEnv {
  signal: AbortSignal;
  track<T>(toolCallId: string, p: Promise<T>): Promise<T>;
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

/** 回呼網址（RFC 8252 loopback）：被佔用時 Mastra 會試下一個連接埠（spikes/14） */
const OAUTH_REDIRECT_URL = 'http://127.0.0.1:33418/oauth/callback';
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
    return (raw ? JSON.parse(raw) : undefined) as ReturnType<MCPOAuthClientProvider['clientInformation']>;
  }
  saveClientInformation(info: unknown): void {
    this.store.set(CLIENT_INFO_KEY, JSON.stringify(info));
  }
}

interface Conn {
  cfg: McpServerConfig;
  /** 連線參數（不含權限、不含登入資料）：改權限、Token 更新都不用重新連線 */
  key: string;
  /** 工具名稱的前綴：模型看到的是「前綴_工具」，只能英數字和底線；同一個伺服器的每條連線一樣 */
  prefix: string;
  /** 本機伺服器的工作資料夾（<workDir>/<前綴>，對話裡是 /MCP輸出/<前綴>） */
  cwd?: string;
  client?: MCPClient;
  status: McpStatus;
  tools: Record<string, AnyTool>;
  /** 每次連線一個編號：舊的連線晚回來時不要蓋掉新的 */
  attempt: number;
  /** OAuth：這條連線屬於哪個個人檔案、它的登入資料 */
  profileId?: string;
  storage?: AuthStorage;
  /** OAuth：Mastra 的 provider（「已登入」看它有沒有 Token，技術驗證 44） */
  provider?: MCPOAuthClientProvider;
  /** OAuth：登入時等瀏覽器回來的伺服器（取消、逾時、登出時關掉） */
  callback?: { close(): Promise<void> };
  /** OAuth：這次登入是我們停的（按取消、逾時、登出）：等瀏覽器的伺服器被關掉不算錯誤 */
  loginStopped?: boolean;
  /** OAuth：使用者按了「在瀏覽器登入…」（只有這時候才開瀏覽器；一般連線遇到 401，Mastra 也會要求開，spikes/14） */
  loggingIn?: boolean;
  /** 連線、取得工具做完（expire、toolsFor 等這個） */
  ready?: Promise<void>;
  /**
   * OAuth：登入過期才變成「需要登入」的（不是登出、不是剛開 App）：沿用過期前的工具，
   * 模型呼叫時跳出「需要驗證身分」的卡；暫停的回答接回時（取消也是）工具也還在（技術驗證 40）
   */
  expired?: boolean;
}

const connKey = (c: McpServerConfig) =>
  JSON.stringify([
    c.type,
    c.command,
    c.args,
    c.url,
    c.env ?? {},
    c.headers ?? {},
    c.oauth ? [c.oauth.clientId ?? '', c.oauth.clientSecret ?? ''] : null,
  ]);
const connIdOf = (serverId: string, profileId?: string) => (profileId ? `${serverId}|${profileId}` : serverId);
const CONNECT_TIMEOUT_MS = 60_000;
/**
 * MCP 遠端工作（Tasks，SEP-2663，09 §15）：伺服器可以把一次工具呼叫變成工作，Mastra 自己查進度、完成才把結果交給模型。
 * 所有伺服器都宣告支援（不支援的照舊直接回結果）；最多等 30 分鐘，超過就取消遠端工作
 */
const TASK_MAX_WAIT_MS = 30 * 60_000;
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
   * 本機伺服器的工作資料夾（07 §7、技術驗證 27）：每個伺服器用 <workDir>/<前綴>（Mastra 原生的 cwd）。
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

  /** 依 Main 給的清單連線、斷線；連線在背景做，結果用狀態事件通知（Main 的請求不用等） */
  configure(servers: McpServerConfig[]): void {
    // 要連的：一般伺服器一條；OAuth 伺服器每個有啟用的個人檔案一條
    const want = new Map<string, { cfg: McpServerConfig; profileId?: string; data?: Record<string, string> }>();
    for (const cfg of servers) {
      if (cfg.oauth)
        for (const [pid, data] of Object.entries(cfg.oauth.profiles))
          want.set(connIdOf(cfg.id, pid), { cfg, profileId: pid, data });
      else want.set(cfg.id, { cfg });
    }
    for (const [cid, c] of this.conns)
      if (!want.has(cid)) {
        this.conns.delete(cid);
        void c.client?.disconnect().catch(() => {});
        this.onStatus({ serverId: c.cfg.id, state: 'off', ...(c.profileId ? { profileId: c.profileId } : {}) });
      }
    for (const [cid, w] of want) {
      const old = this.conns.get(cid);
      // 連線設定（網址、client ID、用戶端密鑰…）沒變：登入資料以 Agent 記憶體裡的為準
      const same = old && old.key === connKey(w.cfg) ? old : undefined;
      // 只改了名稱或權限：不用重新連線。
      // 但名稱改了、前綴跟著變時要重新連線：前綴在連線時決定（也是 Mastra MCPClient 裡伺服器的名稱），
      // 原本這裡只換 cfg，模型看到的還是舊名稱的工具，要刪掉重加才會變（2026-12-04 使用者回報）
      if (same && this.prefixFor(w.cfg) === same.prefix) {
        same.cfg = w.cfg;
        continue;
      }
      if (old) void old.client?.disconnect().catch(() => {});
      // 連線設定改了：用 Main 給的登入資料（網址、client ID、用戶端密鑰改了時 Main 已經清掉），
      // 不沿用記憶體裡的，不然舊伺服器的 Token 會送給新的伺服器（07 §7.2，2026-12-11）
      this.connect(
        w.cfg,
        old?.attempt ?? 0,
        w.profileId,
        same?.storage ?? this.newStorage(w.cfg.id, w.profileId, w.data),
      );
    }
  }

  reconnect(serverId: string): void {
    const list = this.connsOf(serverId);
    if (!list.length) throw new Error('這個伺服器沒有啟用');
    for (const c of list) {
      void c.client?.disconnect().catch(() => {});
      this.connect(c.cfg, c.attempt, c.profileId, c.storage);
    }
  }

  statuses(): McpStatus[] {
    return [...this.conns.values()].map((c) => c.status);
  }

  /** 工具清單（設定頁的權限）：同一個伺服器每條連線的工具一樣，拿已連線的那條 */
  listTools(serverId: string): McpToolInfo[] {
    const list = this.connsOf(serverId);
    const c = list.find((x) => x.status.state === 'connected') ?? list[0];
    if (!c) return [];
    return Object.entries(c.tools).map(([name, t]) => ({
      name,
      description: String(t.description ?? ''),
      permission: mcpPermissionOf(c.cfg.permissions, name),
    }));
  }

  // ---- OAuth（09 §13）：在某個個人檔案登入、取消、登出 ----

  /** 開始登入：打開瀏覽器後就回來，結果用狀態事件通知（等瀏覽器可能要好幾分鐘） */
  login(serverId: string, profileId: string): void {
    const c = this.oauthConn(serverId, profileId);
    const { client, provider } = c;
    if (!client || !provider) throw new Error(c.status.error ?? '這個伺服器還不能登入');
    if (c.loggingIn) return;
    c.loggingIn = true;
    c.loginStopped = false;
    this.emit(c, { ...c.status, loggingIn: true });
    // 等太久跟按取消一樣：由我們關掉等瀏覽器的伺服器
    const timer = setTimeout(() => void this.stopLogin(c), this.loginTimeoutMs);
    void this.authorize(c, provider)
      .then(async () => {
        await client.reconnectServer(c.prefix);
        c.loggingIn = false;
        return this.loadTools(c, client);
      })
      .catch(async (e: unknown) => {
        if (this.conns.get(connIdOf(serverId, profileId)) !== c) return;
        // 我們停的（取消、逾時）：回到「需要登入」，不顯示錯誤；其他錯誤顯示原因。
        // 「已登入」看有沒有 Token：Mastra 的 getServerAuthState 連上就算 authorized，
        // 沒登入也能連線的伺服器（Google）取消登入時會被當成已登入、顯示錯誤（2026-12-08 稽核發現）
        const stillNeeds = !(await provider.hasValidTokens().catch(() => false));
        const error = (await this.noRegistration(provider))
          ? '這個伺服器不支援自動註冊：請在進階設定填用戶端 ID'
          : this.clean(c, e);
        this.emit(
          c,
          stillNeeds && c.loginStopped
            ? { serverId, profileId, state: 'needsLogin' }
            : { serverId, profileId, state: stillNeeds ? 'needsLogin' : 'error', error },
        );
      })
      .finally(() => {
        clearTimeout(timer);
        c.loggingIn = false;
      });
  }

  async cancelLogin(serverId: string, profileId: string): Promise<void> {
    await this.stopLogin(this.oauthConn(serverId, profileId));
  }

  /**
   * 沒填用戶端 ID、登入伺服器又不支援動態註冊：MCP SDK 先存下找到的登入伺服器資料、才去註冊，
   * 資料裡沒有註冊的網址（registration_endpoint）就是這個情況（不比對 SDK 的錯誤文字）
   */
  private async noRegistration(provider: MCPOAuthClientProvider): Promise<boolean> {
    if (await provider.clientInformation()) return false;
    const meta = (await provider.discoveryState())?.authorizationServerMetadata;
    return !!meta && !meta.registration_endpoint;
  }

  /** 停下這次登入：關掉等瀏覽器的伺服器（等的那邊會收到錯誤，記下是我們停的） */
  private async stopLogin(c: Conn): Promise<void> {
    c.loginStopped = true;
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
      if (c.loginStopped) await cb.close();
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
    await this.stopLogin(c);
    await c.provider?.clear();
    void c.client?.disconnect().catch(() => {});
    this.connect(c.cfg, c.attempt, profileId, c.storage);
  }

  /**
   * 這次回答的 MCP 工具：只有這個個人檔案啟用、已連線（或登入過期）的伺服器；「拒絕」的不給，「詢問」的先跳確認卡。
   * 登入過期（技術驗證 40）：跳「需要驗證身分」的卡（Mastra 原生的 suspend），使用者在瀏覽器驗證完，Main 接回這次回答。
   * 還在連線的（剛開 App、改了設定重新連線）先等它連完再給，最久就是連線逾時（CONNECT_TIMEOUT_MS），按停止就不等：
   * 不等的話這次回答少了它的工具，App 重開後馬上按確認卡，Mastra 找不到要執行的工具（2026-12-15）
   */
  async toolsFor(serverIds: readonly string[], env: McpToolEnv, profileId?: string): Promise<Record<string, unknown>> {
    // OAuth 伺服器用這個個人檔案自己登入的那條連線
    const connOf = (id: string) =>
      (profileId ? this.conns.get(connIdOf(id, profileId)) : undefined) ?? this.conns.get(id);
    const connecting = serverIds.flatMap((id) => {
      const c = connOf(id);
      return c?.status.state === 'connecting' && c.ready ? [c.ready] : [];
    });
    if (connecting.length && !env.signal.aborted)
      await Promise.race([
        Promise.all(connecting),
        new Promise((r) => env.signal.addEventListener('abort', r, { once: true })),
      ]);
    const out: Record<string, unknown> = {};
    for (const id of serverIds) {
      const c = connOf(id);
      if (!c || !(c.status.state === 'connected' || (c.expired && c.status.state === 'needsLogin'))) continue;
      const cid = connIdOf(c.cfg.id, c.profileId);
      for (const [name, tool] of Object.entries(c.tools)) {
        const permission = mcpPermissionOf(c.cfg.permissions, name);
        if (permission === 'deny') continue;
        const full = `${c.prefix}_${name}`;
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
              if (!now?.client || !t?.execute) throw new Error('這個伺服器已經關閉，工作沒有做完');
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
                // 不帶原本的錯誤（cause）：裡面可能有機密、路徑，只給清過的訊息
                // eslint-disable-next-line preserve-caught-error
                throw new Error(`遠端工作沒有做完：${this.clean(now, e, true)}`);
              }
            }
            // 用當下的連線和工具（登入過期重新連線後，連線換了一條）
            const run = async (): Promise<unknown> => {
              const now = this.conns.get(cid);
              if (!now) throw new Error('這個伺服器已經關閉');
              if (now.status.state !== 'connected') return NEEDS_LOGIN;
              const t = now.tools[name];
              if (!t?.execute) throw new Error('這個工具沒辦法執行');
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
                // 不帶原本的錯誤（cause）：裡面可能有機密、路徑，只給清過的訊息
                // eslint-disable-next-line preserve-caught-error
                throw new Error(`執行失敗：${this.clean(now, e, true)}`);
              }
            };
            const first = await run();
            if (first !== NEEDS_LOGIN) return first;
            const login = await askUser(ctx, {
              toolName: full,
              args: input,
              level: 'login',
              reason: `${c.cfg.name} 需要重新驗證身分`,
              login: { serverId: c.cfg.id, ...(c.profileId ? { profileId: c.profileId } : {}), server: c.cfg.name },
            });
            // 卡片跳了，這次回答暫停
            if (!login) return undefined;
            if (login.decision === 'deny') return '使用者沒有驗證身分，這一步沒有執行';
            // 驗證完接回：再執行一次；一次呼叫最多跳一張卡
            const second = await run();
            if (second === NEEDS_LOGIN) throw new Error('驗證身分後還是沒有權限，這一步沒有執行');
            return second;
          },
        } as never);
      }
    }
    return out;
  }

  /**
   * 執行前要問的（07 §7.3）：權限是「詢問」的工具是需確認（Mastra 原生的執行前確認，approval.ts），「允許」的不問。
   * 只看設定（伺服器名稱、權限），不看連線：App 重開後連線還沒好也算得出確認卡
   */
  ask(profileId?: string): Describe {
    return (toolName) => {
      const nameIn = (c: Conn) => toolName.slice(c.prefix.length + 1);
      const hits = this.connsFor(toolName, profileId);
      const known = hits.filter((c) => nameIn(c) in c.tools);
      const asks = (known.length ? known : hits).find((c) => mcpPermissionOf(c.cfg.permissions, nameIn(c)) !== 'allow');
      // 任務的預先允許用伺服器 ID＋工具名稱比對（前綴會變，09 §34）
      return asks
        ? {
            level: 'confirm',
            reason: `${asks.cfg.name}：${nameIn(asks)}`,
            allowKey: mcpPreallowKey(asks.cfg.id, nameIn(asks)),
          }
        : undefined;
    };
  }

  /**
   * 工具名稱是「前綴_工具」，一個前綴可能是另一個的開頭（currency、currency_conversion）：符合的連線都看
   * （知道工具清單時只看真的有這個工具的），有一個不是「允許」就要問（寧可多問，不能漏問）；前綴長的優先
   */
  private connsFor(toolName: string, profileId?: string): Conn[] {
    return [...this.conns.values()]
      .filter((c) => (!c.profileId || c.profileId === profileId) && toolName.startsWith(`${c.prefix}_`))
      .sort((x, y) => y.prefix.length - x.prefix.length);
  }

  /** 這個工具是不是 MCP 伺服器的（結果是外部內容，UI-27：用過之後需確認的每次都問） */
  owns(toolName: string, profileId?: string): boolean {
    return this.connsFor(toolName, profileId).length > 0;
  }

  /**
   * 等「填資料」的卡時按了停止：伺服器上的遠端工作也取消（不然它一直等答案）。
   * card：那張卡暫停時存的（Mastra 的 suspendPayload）
   */
  cancelParked(card: unknown, profileId?: string): void {
    const p = (card ?? {}) as { toolName?: unknown; level?: unknown; keep?: unknown };
    const keep = p.level === 'input' ? (p.keep as InputKeep | undefined) : undefined;
    if (!keep?.taskId) return;
    // 前綴符合的連線都通知（工作 ID 是伺服器給的，不是它的工作它不認得）
    for (const c of this.conns.values()) {
      if (c.profileId && c.profileId !== profileId) continue;
      if (!String(p.toolName ?? '').startsWith(`${c.prefix}_`)) continue;
      void c.client?.tasks.cancel(c.prefix, keep.taskId).catch(() => {});
    }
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

  private connsOf(serverId: string): Conn[] {
    return [...this.conns.values()].filter((c) => c.cfg.id === serverId);
  }

  private oauthConn(serverId: string, profileId: string): Conn {
    const c = this.conns.get(connIdOf(serverId, profileId));
    if (!c || !c.cfg.oauth) throw new Error('這個個人檔案沒有啟用這個伺服器');
    return c;
  }

  private newStorage(serverId: string, profileId?: string, data?: Record<string, string>): AuthStorage | undefined {
    if (!profileId) return undefined;
    return new AuthStorage(data ?? {}, (d) => {
      // 交給 Main 加密保存；失敗只影響「重開 App 後要不要再登入」，不中斷這次的連線
      void this.auth?.save(serverId, profileId, d).catch(() => {});
    });
  }

  /** 狀態都帶工具前綴：連線時就決定了，跟有沒有連上無關（畫面靠它顯示「HR · MCP」；登入過期時也要認得出來） */
  private emit(c: Conn, s: McpStatus): void {
    c.status = { ...s, prefix: c.prefix };
    this.onStatus(c.status);
  }

  /** known：登入過期時沿用的工具（見 Conn.expired） */
  private connect(
    cfg: McpServerConfig,
    lastAttempt: number,
    profileId?: string,
    storage?: AuthStorage,
    known?: Record<string, AnyTool>,
  ): Conn {
    const attempt = lastAttempt + 1;
    const cid = connIdOf(cfg.id, profileId);
    const base = { serverId: cfg.id, ...(profileId ? { profileId } : {}) };
    const c: Conn = {
      cfg,
      key: connKey(cfg),
      prefix: this.prefixFor(cfg),
      status: { ...base, state: 'connecting' },
      tools: known ?? {},
      attempt,
      ...(known ? { expired: true } : {}),
      ...(profileId ? { profileId } : {}),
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
    const base = { serverId: c.cfg.id, ...(c.profileId ? { profileId: c.profileId } : {}) };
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
        // 登入過期（SDK 清掉了 Token）的保留 expired：模型呼叫時跳「需要驗證身分」的卡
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
      this.emit(c, { ...base, state: 'error', error: this.clean(c, e) });
      if (!c.loggingIn) void client.disconnect().catch(() => {});
      throw e;
    }
  }

  /** 本機伺服器的 cwd：<workDir>/<前綴>，先建好資料夾（建不了就不給，沿用原本的） */
  private cwdFor(c: Conn): { cwd?: string } {
    if (!this.workDir) return {};
    const cwd = path.join(this.workDir, c.prefix);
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

  /** 工具名稱前綴：伺服器名稱裡的英數字（例如 GitHub → github）；中文名稱或重複時用 mcp1、mcp2…；同一個伺服器的每條連線用同一個 */
  private prefixFor(cfg: McpServerConfig): string {
    const same = [...this.conns.values()].find((x) => x.cfg.id === cfg.id && x.cfg.name === cfg.name);
    if (same) return same.prefix;
    const used = new Set([...this.conns.values()].filter((x) => x.cfg.id !== cfg.id).map((x) => x.prefix));
    const base =
      cfg.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 20) || 'mcp';
    if (!used.has(base) && base !== 'mcp') return base;
    for (let i = 1; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
  }
}
