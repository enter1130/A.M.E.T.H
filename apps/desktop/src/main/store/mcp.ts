// MCP 伺服器設定（docs/07 §7.2、08 §2）：mcp.json 不含機密；環境變數、HTTP 標頭的值加密存在 SecretStore
// 伺服器和工具權限所有個人檔案共用；每個個人檔案啟用哪些記在 profiles.json（ConfigStore）
import path from 'node:path';
import {
  isBuiltinFileDuplicate,
  MCP_ALL_TOOLS,
  mcpFieldProblem,
  mcpLoginKept,
  mcpPermissionOf,
  mcpPrefixFor,
  type McpAuth,
  type McpPermission,
  type McpServerConfig,
  type McpServerInput,
  type McpServerType,
  type McpTool,
  type McpToolInfo,
  goneText,
  UserError,
} from '@projecta/shared';
import { newId } from './config.js';
import { hasList, JsonFile, readJson } from './json-file.js';
import type { SecretStore } from './secrets.js';

interface StoredServer {
  id: string;
  name: string;
  /** 工具名稱的前綴（模型看到「前綴_工具」）：新增、改名時決定，之後不會因為別台停用、重開 App 而變（全面檢查 08D-19） */
  prefix: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  /** 機密的欄位名稱（值在 SecretStore） */
  secretNames: string[];
  permissions: Record<string, McpPermission>;
  /** 在瀏覽器登入（OAuth，09 §13）；沒有這個欄位＝不需要或 API Key（看有沒有機密） */
  auth?: 'oauth';
  /** OAuth：預先註冊的用戶端 ID（不是機密） */
  oauthClientId?: string;
  /** OAuth：有用戶端密鑰（值在 SecretStore） */
  oauthClientSecret?: true;
  /** 上次連上時讀到的工具：沒連上也看得到、設得到權限（UI-36 ①） */
  tools?: McpTool[];
}

/** 一次存檔要做的事：先算好、檢查完，再寫（貼上 JSON 一次新增好幾個時，有一個不行就都不寫） */
interface Plan {
  next: StoredServer;
  /** 機密存成這樣（undefined＝不動） */
  secrets?: Record<string, string>;
  /** 用戶端密鑰：給值就換、null 刪掉、undefined 不動 */
  clientSecret?: string | null;
  /** 登入資料作廢（每個個人檔案都要重新登入） */
  resetLogin: boolean;
}

const secretKey = (id: string) => `mcp:${id}:secrets`;
/** OAuth 的登入資料（Mastra 存的 Token 等）：一個「伺服器 × 個人檔案」一筆，加密保存（09 §13 步驟 2） */
const authKey = (id: string, profileId: string) => `mcp:${id}:oauth:${profileId}`;
const authPrefix = (id: string) => `mcp:${id}:oauth:`;
/** OAuth 的用戶端密鑰（2026-12-08）：伺服器設定共用，一個伺服器一筆 */
const clientSecretKey = (id: string) => `mcp:${id}:client-secret`;
export const authOf = (s: { auth?: 'oauth'; secretNames: string[] }): McpAuth =>
  s.auth === 'oauth' ? 'oauth' : s.secretNames.length ? 'key' : 'none';
const PERMISSIONS: McpPermission[] = ['allow', 'ask', 'deny'];

export class McpStore {
  private readonly file: JsonFile<{ servers: StoredServer[] }>;

  constructor(
    dir: string,
    private readonly secrets: SecretStore,
  ) {
    const file = path.join(dir, 'mcp.json');
    this.file = new JsonFile(file, readJson<{ servers: StoredServer[] }>(file, { servers: [] }, hasList('servers')));
    // 2026-12-18 以前存的沒有前綴：照現在的規則補上、存起來（之後就不變）
    if (this.servers.some((s) => !s.prefix)) {
      this.file.edit(({ servers }) => {
        for (const s of servers)
          if (!s.prefix)
            s.prefix = mcpPrefixFor(
              s.name,
              servers.flatMap((x) => (x.prefix ? [x.prefix] : [])),
            );
      });
    }
  }

  private get servers(): StoredServer[] {
    return this.file.data.servers;
  }

  list(): StoredServer[] {
    return this.servers.map(
      (s) => ({ ...s, args: s.args ? [...s.args] : undefined, permissions: { ...s.permissions } }) as StoredServer,
    );
  }

  has(id: string): boolean {
    return this.servers.some((s) => s.id === id);
  }

  /** 新增或修改；回傳伺服器 ID */
  async save(input: McpServerInput): Promise<string> {
    const plan = this.plan(input, this.servers);
    await this.apply([plan]);
    return plan.next.id;
  }

  /**
   * 貼上 JSON 一次新增好幾個（UI-36 ④）：全部先檢查（名稱跟已有的、跟同一批的都不能重複），
   * 有一個存不進去就一個都不新增
   */
  async addMany(inputs: McpServerInput[]): Promise<string[]> {
    if (!inputs.length) throw new UserError('沒有要新增的伺服器');
    const plans: Plan[] = [];
    for (const input of inputs) {
      if (input.id) throw new UserError('這裡只能新增');
      try {
        plans.push(this.plan(input, [...this.servers, ...plans.map((p) => p.next)]));
      } catch (e) {
        throw new UserError(`「${String(input.name ?? '').trim()}」：${(e as Error).message}`);
      }
    }
    try {
      await this.apply(plans);
    } catch (e) {
      throw new UserError(`${(e as Error).message}。這次都沒有新增`);
    }
    return plans.map((p) => p.next.id);
  }

  /** 檢查、算出存檔後的樣子（還不寫）；all：現在的伺服器（加上同一批先算好的） */
  private plan(input: McpServerInput, all: readonly StoredServer[]): Plan {
    const name = String(input?.name ?? '').trim();
    if (input.type !== 'local' && input.type !== 'url') throw new UserError('類型不正確');
    const command = String(input.command ?? '').trim();
    const url = String(input.url ?? '').trim();
    const old = input.id ? all.find((s) => s.id === input.id) : undefined;
    if (input.id && !old) throw new UserError(goneText('伺服器'));
    const others = all.filter((s) => s !== old);
    // 名稱、指令、網址：跟畫面同一份檢查（UI-35）；同名分不出是哪一台（UI-36 ③）
    const bad = mcpFieldProblem(
      { name, type: input.type, command, url },
      others.map((s) => s.name),
    );
    if (bad) throw new UserError(bad.problem);
    if (input.secrets !== undefined && (typeof input.secrets !== 'object' || input.secrets === null))
      throw new UserError('機密資料的格式不正確');
    if (input.auth !== undefined && !['none', 'key', 'oauth'].includes(input.auth))
      throw new UserError('驗證方式不正確');
    if (input.auth === 'oauth' && input.type !== 'url') throw new UserError('在瀏覽器登入只適用於「網址」類型的伺服器');
    if (input.args !== undefined && !(Array.isArray(input.args) && input.args.every((a) => typeof a === 'string')))
      throw new UserError('參數的格式不正確');
    const id = old?.id ?? newId('mcp');
    // 可以照舊的舊設定：類型換了（本機程式 ↔ 網址）就沒有。驗證方式、機密、登入資料都不沿用：
    // 環境變數和 HTTP 標頭不是同一種東西，沿用的話舊的機密會送到新的地方
    const kept = old?.type === input.type ? old : undefined;
    const given = Object.entries(input.secrets ?? {}).map(([k, v]) => [String(k).trim(), v] as const);
    // 驗證方式：沒給（貼上 JSON）就看有沒有機密，修改時照原本的
    const auth: McpAuth = input.auth ?? (given.some(([, v]) => v !== null) ? 'key' : kept ? authOf(kept) : 'none');
    // 機密（UI-36 ③）：照舊的（同一種類型、原本也是 API Key）再一組一組改，null 移除；不是 API Key 就清空
    let secrets: Record<string, string> | undefined;
    if (auth !== 'key') secrets = old?.secretNames.length ? {} : undefined;
    else if (given.length || !(kept && authOf(kept) === 'key')) {
      const base = kept && authOf(kept) === 'key' ? this.secretsOf(id) : {};
      for (const [k, v] of given) {
        if (!k) throw new UserError('機密要填名稱');
        if (v === null) delete base[k];
        else if (!String(v)) throw new UserError(`「${k}」要填值`);
        else base[k] = String(v);
      }
      if (!Object.keys(base).length) throw new UserError('要填至少一組名稱和值');
      secrets = base;
    }
    // 用戶端密鑰：離開 oauth 時刪掉；給了值就換、空字串刪掉、沒給照舊
    const given2 = input.oauthClientSecret === undefined ? undefined : String(input.oauthClientSecret);
    const oldSecret = kept?.oauthClientSecret ? (this.secrets.get(clientSecretKey(id)) ?? '') : '';
    const clientSecret =
      auth !== 'oauth'
        ? old?.oauthClientSecret
          ? null
          : undefined
        : given2 === undefined
          ? undefined
          : given2 || null;
    const clientId = String(input.oauthClientId ?? (auth === 'oauth' ? (kept?.oauthClientId ?? '') : '')).trim();
    const resetLogin = !mcpLoginKept(kept && { auth: authOf(kept), url: kept.url, clientId: kept.oauthClientId }, {
      auth,
      url,
      clientId,
      secretChanged: given2 !== undefined && given2 !== oldSecret,
    });
    const hasClientSecret =
      auth === 'oauth' && (clientSecret === undefined ? !!kept?.oauthClientSecret : clientSecret !== null);
    const next: StoredServer = {
      id,
      name,
      // 改名才重新取前綴（2026-12-04：模型要看到新名稱）；別台的變動不影響它
      prefix:
        old && old.name === name
          ? old.prefix
          : mcpPrefixFor(
              name,
              others.map((s) => s.prefix),
            ),
      type: input.type,
      ...(input.type === 'local' ? { command, args: (input.args ?? []).map(String) } : { url }),
      secretNames: secrets ? Object.keys(secrets) : (kept?.secretNames ?? []),
      permissions: old?.permissions ?? {},
      ...(auth === 'oauth'
        ? {
            auth: 'oauth' as const,
            ...(clientId ? { oauthClientId: clientId } : {}),
            ...(hasClientSecret ? { oauthClientSecret: true as const } : {}),
          }
        : {}),
      ...(old?.tools ? { tools: old.tools } : {}),
    };
    return {
      next,
      resetLogin: !!old && resetLogin,
      ...(secrets ? { secrets } : {}),
      ...(clientSecret !== undefined ? { clientSecret } : {}),
    };
  }

  /** 存檔：先寫新的機密，再寫設定檔（存不進去就把機密改回去），最後刪掉不用的機密 */
  private async apply(plans: Plan[]): Promise<void> {
    const undo = this.secrets.remember(plans.flatMap((p) => [secretKey(p.next.id), clientSecretKey(p.next.id)]));
    try {
      for (const p of plans) {
        if (p.secrets && Object.keys(p.secrets).length)
          await this.secrets.set(secretKey(p.next.id), JSON.stringify(p.secrets));
        if (p.clientSecret) await this.secrets.set(clientSecretKey(p.next.id), p.clientSecret);
      }
      this.file.edit((d) => {
        for (const { next } of plans) {
          const i = d.servers.findIndex((s) => s.id === next.id);
          if (i < 0) d.servers.push(next);
          else d.servers[i] = next;
        }
      });
    } catch (e) {
      undo();
      throw e;
    }
    for (const p of plans) {
      if (p.secrets && !Object.keys(p.secrets).length) this.secrets.delete(secretKey(p.next.id));
      if (p.clientSecret === null) this.secrets.delete(clientSecretKey(p.next.id));
      if (p.resetLogin) this.secrets.deletePrefix(authPrefix(p.next.id));
    }
  }

  private secretsOf(id: string): Record<string, string> {
    const raw = this.secrets.get(secretKey(id));
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  }

  delete(id: string): void {
    if (!this.has(id)) throw new UserError(goneText('伺服器'));
    this.file.edit((d) => void (d.servers = d.servers.filter((s) => s.id !== id)));
    this.secrets.delete(secretKey(id));
    this.secrets.delete(clientSecretKey(id));
    this.secrets.deletePrefix(authPrefix(id));
  }

  /** 這個伺服器的工具權限是「詢問」：任務可以預先允許的（09 §34；只看設定，沒連線也算得出來） */
  asks(id: string, tool: string): boolean {
    const s = this.servers.find((x) => x.id === id);
    return !!s && mcpPermissionOf(s.permissions, tool) === 'ask';
  }

  /** 連上時讀到的工具（Main 收到「已連線」時存）；跟存著的一樣就不寫檔 */
  setTools(id: string, tools: McpTool[]): void {
    const s = this.servers.find((x) => x.id === id);
    if (!s || JSON.stringify(s.tools ?? []) === JSON.stringify(tools)) return;
    this.file.record(() => void (s.tools = tools));
  }

  /** 上次連上時讀到的工具和各自的權限（設定頁、任務表單；沒連上也有，UI-36 ①） */
  listTools(id: string): McpToolInfo[] {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new UserError(goneText('伺服器'));
    return (s.tools ?? []).map((t) => ({ ...t, permission: mcpPermissionOf(s.permissions, t.name) }));
  }

  /**
   * 某個工具（或「全部工具」）的權限；設「全部工具」時，個別的設定一起清掉，
   * 跟內建檔案工具重複的除外（「全部工具」不管它們，UI-24）
   */
  setPermission(id: string, tool: string, permission: McpPermission): void {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new UserError(goneText('伺服器'));
    if (!PERMISSIONS.includes(permission)) throw new UserError('權限不正確');
    const t = String(tool ?? '').trim();
    if (!t) throw new UserError('請指定工具');
    const permissions =
      t === MCP_ALL_TOOLS
        ? {
            ...Object.fromEntries(Object.entries(s.permissions).filter(([k]) => isBuiltinFileDuplicate(k))),
            [MCP_ALL_TOOLS]: permission,
          }
        : { ...s.permissions, [t]: permission };
    this.file.edit(() => void (s.permissions = permissions));
  }

  // ---- OAuth 的登入資料（09 §13）：Agent 交來保存（Mastra 換到、更新 Token 時）；登出、刪伺服器、刪個人檔案時刪掉 ----

  isOAuth(id: string): boolean {
    return this.servers.some((s) => s.id === id && s.auth === 'oauth');
  }

  async saveAuth(id: string, profileId: string, data: Record<string, string>): Promise<void> {
    if (!this.isOAuth(id)) throw new Error('這個伺服器不是用瀏覽器登入');
    await this.secrets.set(authKey(id, profileId), JSON.stringify(data));
  }

  deleteAuth(id: string, profileId: string): void {
    this.secrets.delete(authKey(id, profileId));
  }

  /** 刪除個人檔案時：它在所有伺服器的登入資料 */
  deleteAuthForProfile(profileId: string): void {
    for (const s of this.servers) this.secrets.delete(authKey(s.id, profileId));
  }

  /**
   * 交給 Agent 的設定（含解密後的機密和登入資料，只在記憶體裡）；profilesOf：有啟用這個伺服器的個人檔案，
   * 每個個人檔案一條連線（UI-36）
   */
  configs(ids: Iterable<string>, profilesOf: (id: string) => string[] = () => []): McpServerConfig[] {
    const want = new Set(ids);
    return this.servers
      .filter((s) => want.has(s.id))
      .map((s) => {
        const secrets = this.secretsOf(s.id);
        return {
          id: s.id,
          name: s.name,
          prefix: s.prefix,
          type: s.type,
          ...(s.type === 'local'
            ? { command: s.command, args: s.args ?? [], env: secrets }
            : { url: s.url, headers: secrets }),
          permissions: { ...s.permissions },
          profiles: Object.fromEntries(
            profilesOf(s.id).map((pid) => {
              const raw = s.auth === 'oauth' ? this.secrets.get(authKey(s.id, pid)) : undefined;
              return [pid, raw ? (JSON.parse(raw) as Record<string, string>) : {}];
            }),
          ),
          ...(s.auth === 'oauth'
            ? {
                oauth: {
                  ...(s.oauthClientId ? { clientId: s.oauthClientId } : {}),
                  ...(s.oauthClientSecret ? { clientSecret: this.secrets.get(clientSecretKey(s.id)) ?? '' } : {}),
                },
              }
            : {}),
        };
      });
  }
}
