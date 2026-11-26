// MCP 伺服器設定（docs/07 §7.2、08 §2）：mcp.json 不含機密；環境變數、HTTP 標頭的值加密存在 SecretStore
// 伺服器和工具權限所有個人檔案共用；每個個人檔案啟用哪些記在 profiles.json（ConfigStore）
import path from 'node:path';
import {
  MCP_ALL_TOOLS,
  type McpPermission,
  type McpServerConfig,
  type McpServerInput,
  type McpServerType,
} from '@projecta/shared';
import { UserError } from './config.js';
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
}

const secretKey = (id: string) => `mcp:${id}:secrets`;
const newId = () => `mcp-${crypto.randomUUID().slice(0, 8)}`;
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
  save(input: McpServerInput): string {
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
    const old = input.id ? this.servers.find((s) => s.id === input.id) : undefined;
    if (input.id && !old) throw new UserError('找不到這個伺服器');
    const id = old?.id ?? newId();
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
    };
    if (secrets) {
      if (Object.keys(secrets).length) this.secrets.set(secretKey(id), JSON.stringify(secrets));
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
    this.write();
  }

  /** 某個工具（或「全部工具」）的權限；設「全部工具」時，個別的設定一起清掉 */
  setPermission(id: string, tool: string, permission: McpPermission): void {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new UserError('找不到這個伺服器');
    if (!PERMISSIONS.includes(permission)) throw new UserError('權限不正確');
    const t = String(tool ?? '').trim();
    if (!t) throw new UserError('請指定工具');
    s.permissions = t === MCP_ALL_TOOLS ? { [MCP_ALL_TOOLS]: permission } : { ...s.permissions, [t]: permission };
    this.write();
  }

  /** 交給 Agent 的設定（含解密後的機密，只在記憶體裡） */
  configs(ids: Iterable<string>): McpServerConfig[] {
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
        };
      });
  }

  /** 遮掉機密用：目前所有伺服器的機密值 */
  secretValues(): string[] {
    return this.servers.flatMap((s) => {
      const raw = this.secrets.get(secretKey(s.id));
      return raw ? Object.values(JSON.parse(raw) as Record<string, string>) : [];
    });
  }

  private write(): void {
    writeJson(this.file, { servers: this.servers });
  }
}
