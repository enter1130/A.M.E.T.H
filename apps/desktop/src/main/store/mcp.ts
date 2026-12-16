// MCP 伺服器設定（docs/07 §7.2、08 §2）：mcp.json 不含機密；環境變數、HTTP 標頭的值加密存在 SecretStore
// 伺服器和工具權限所有個人檔案共用；每個個人檔案啟用哪些記在 profiles.json（ConfigStore）
import path from 'node:path';
import {
  isBuiltinFileDuplicate,
  MCP_ALL_TOOLS,
  mcpPermissionOf,
  type McpAuth,
  type McpPermission,
  type McpServerConfig,
  type McpServerInput,
  type McpServerType,
} from '@projecta/shared';
import { newId, UserError } from './config.js';
import { readJson, writeJson } from './json-file.js';
import type { SecretStore } from './secrets.js';

interface StoredServer {
  id: string;
  name: string;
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
  private servers: StoredServer[];
  private readonly file: string;

  constructor(
    dir: string,
    private readonly secrets: SecretStore,
  ) {
    this.file = path.join(dir, 'mcp.json');
    this.servers = readJson<{ servers: StoredServer[] }>(this.file, { servers: [] }).servers;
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
    const name = String(input?.name ?? '').trim();
    if (!name) throw new UserError('請輸入名稱');
    if (input.type !== 'local' && input.type !== 'url') throw new UserError('類型不正確');
    const command = String(input.command ?? '').trim();
    const url = String(input.url ?? '').trim();
    if (input.type === 'local' && !command) throw new UserError('請輸入指令');
    if (input.type === 'url') {
      try {
        const u = new URL(url);
        if (!/^https?:$/.test(u.protocol)) throw new Error();
      } catch {
        throw new UserError('網址不正確，請輸入 http:// 或 https:// 開頭的網址');
      }
    }
    if (input.secrets !== undefined && (typeof input.secrets !== 'object' || input.secrets === null))
      throw new UserError('機密資料的格式不正確');
    if (input.auth !== undefined && !['none', 'key', 'oauth'].includes(input.auth))
      throw new UserError('驗證方式不正確');
    if (input.auth === 'oauth' && input.type !== 'url') throw new UserError('在瀏覽器登入只適用於「網址」類型的伺服器');
    const old = input.id ? this.servers.find((s) => s.id === input.id) : undefined;
    if (input.id && !old) throw new UserError('找不到這個伺服器');
    const id = old?.id ?? newId('mcp');
    // 驗證方式：沒給（貼上設定匯入的、修改時沒改驗證方式）就看有沒有機密，有是 key，修改時照原本的；改成 oauth 或 none 時機密清掉
    const auth: McpAuth =
      input.auth ?? (input.secrets && Object.keys(input.secrets).length ? 'key' : old ? authOf(old) : 'none');
    if (auth !== 'key') input = { ...input, secrets: {} };
    // 用戶端密鑰：離開 oauth 時刪掉；給了值就換、空字串刪掉、沒給照舊
    const clientSecret = input.oauthClientSecret === undefined ? undefined : String(input.oauthClientSecret);
    const secretChanged =
      clientSecret !== undefined &&
      clientSecret !== (old?.oauthClientSecret ? (this.secrets.get(clientSecretKey(id)) ?? '') : '');
    const clientId = String(input.oauthClientId ?? (auth === 'oauth' ? (old?.oauthClientId ?? '') : '')).trim();
    // 登入資料屬於「網址＋client ID＋用戶端密鑰」這一組（07 §7.2，2026-12-11）：不再用瀏覽器登入、或這三個有一個改了，
    // 舊的作廢，每個個人檔案都要重新登入（不然舊伺服器的 Token 會送給新的伺服器）
    const sameLogin =
      auth === 'oauth' &&
      old?.auth === 'oauth' &&
      old.url === url &&
      (old.oauthClientId ?? '') === clientId &&
      !secretChanged;
    if (!sameLogin) this.secrets.deletePrefix(authPrefix(id));
    if (auth !== 'oauth' || clientSecret === '') this.secrets.delete(clientSecretKey(id));
    else if (clientSecret) await this.secrets.set(clientSecretKey(id), clientSecret);
    const hasClientSecret =
      auth === 'oauth' && (clientSecret ? true : clientSecret === '' ? false : !!old?.oauthClientSecret);
    const secrets = input.secrets
      ? Object.fromEntries(
          Object.entries(input.secrets)
            .map(([k, v]) => [String(k).trim(), String(v)] as const)
            .filter(([k]) => k),
        )
      : undefined;
    const next: StoredServer = {
      id,
      name,
      type: input.type,
      ...(input.type === 'local' ? { command, args: (input.args ?? []).map(String) } : { url }),
      secretNames: secrets ? Object.keys(secrets) : (old?.secretNames ?? []),
      permissions: old?.permissions ?? {},
      ...(auth === 'oauth'
        ? {
            auth: 'oauth' as const,
            ...(clientId ? { oauthClientId: clientId } : {}),
            ...(hasClientSecret ? { oauthClientSecret: true as const } : {}),
          }
        : {}),
    };
    if (secrets) {
      if (Object.keys(secrets).length) await this.secrets.set(secretKey(id), JSON.stringify(secrets));
      else this.secrets.delete(secretKey(id));
    }
    this.servers = old ? this.servers.map((s) => (s.id === id ? next : s)) : [...this.servers, next];
    this.write();
    return id;
  }

  delete(id: string): void {
    if (!this.has(id)) throw new UserError('找不到這個伺服器');
    this.servers = this.servers.filter((s) => s.id !== id);
    this.secrets.delete(secretKey(id));
    this.secrets.delete(clientSecretKey(id));
    this.secrets.deletePrefix(authPrefix(id));
    this.write();
  }

  /** 這個伺服器的工具權限是「詢問」：任務可以預先允許的（09 §34；只看設定，沒連線也算得出來） */
  asks(id: string, tool: string): boolean {
    const s = this.servers.find((x) => x.id === id);
    return !!s && mcpPermissionOf(s.permissions, tool) === 'ask';
  }

  /**
   * 某個工具（或「全部工具」）的權限；設「全部工具」時，個別的設定一起清掉，
   * 跟內建檔案工具重複的除外（「全部工具」不管它們，UI-24）
   */
  setPermission(id: string, tool: string, permission: McpPermission): void {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new UserError('找不到這個伺服器');
    if (!PERMISSIONS.includes(permission)) throw new UserError('權限不正確');
    const t = String(tool ?? '').trim();
    if (!t) throw new UserError('請指定工具');
    s.permissions =
      t === MCP_ALL_TOOLS
        ? {
            ...Object.fromEntries(Object.entries(s.permissions).filter(([k]) => isBuiltinFileDuplicate(k))),
            [MCP_ALL_TOOLS]: permission,
          }
        : { ...s.permissions, [t]: permission };
    this.write();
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

  /** 交給 Agent 的設定（含解密後的機密和登入資料，只在記憶體裡）；profilesOf：有啟用這個伺服器的個人檔案 */
  configs(ids: Iterable<string>, profilesOf: (id: string) => string[] = () => []): McpServerConfig[] {
    const want = new Set(ids);
    return this.servers
      .filter((s) => want.has(s.id))
      .map((s) => {
        const raw = this.secrets.get(secretKey(s.id));
        const secrets = raw ? (JSON.parse(raw) as Record<string, string>) : {};
        return {
          id: s.id,
          name: s.name,
          type: s.type,
          ...(s.type === 'local'
            ? { command: s.command, args: s.args ?? [], env: secrets }
            : { url: s.url, headers: secrets }),
          permissions: { ...s.permissions },
          ...(s.auth === 'oauth'
            ? {
                oauth: {
                  ...(s.oauthClientId ? { clientId: s.oauthClientId } : {}),
                  ...(s.oauthClientSecret ? { clientSecret: this.secrets.get(clientSecretKey(s.id)) ?? '' } : {}),
                  profiles: Object.fromEntries(
                    profilesOf(s.id).map((pid) => {
                      const raw = this.secrets.get(authKey(s.id, pid));
                      return [pid, raw ? (JSON.parse(raw) as Record<string, string>) : {}];
                    }),
                  ),
                },
              }
            : {}),
        };
      });
  }

  private write(): void {
    writeJson(this.file, { servers: this.servers });
  }
}
