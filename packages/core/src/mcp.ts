// MCP 伺服器（docs/07 §7）：Main 用 mcp.configure 給「所有個人檔案有啟用的」伺服器，Agent 連著；
// 每次回答只把這個個人檔案啟用的伺服器的工具交給模型，每個工具外面包一層我們的確認（允許／詢問；拒絕的不給）
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { MCPClient } from '@mastra/mcp';
import { mcpPermissionOf, type McpServerConfig, type McpStatus, type McpToolInfo } from '@projecta/shared';
import type { GateResult, ToolLevel } from './approval.js';
import { maskSecrets } from './errors.js';

/** 這次回答給 MCP 工具用的環境（跟本機檔案工具同一套確認） */
export interface McpToolEnv {
  signal: AbortSignal;
  ask(a: {
    toolCallId: string;
    toolName: string;
    args: unknown;
    level: ToolLevel;
    reason: string;
  }): Promise<GateResult>;
  track<T>(toolCallId: string, p: Promise<T>): Promise<T>;
}

type AnyTool = {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: unknown, ctx: unknown) => Promise<unknown>;
};

interface Conn {
  cfg: McpServerConfig;
  /** 連線參數（不含權限）：改權限不用重新連線 */
  key: string;
  /** 工具名稱的前綴：模型看到的是「前綴_工具」，只能英數字和底線 */
  prefix: string;
  client?: MCPClient;
  status: McpStatus;
  tools: Record<string, AnyTool>;
  /** 每次連線一個編號：舊的連線晚回來時不要蓋掉新的 */
  attempt: number;
}

const toolCallIdOf = (ctx: unknown) => String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
const connKey = (c: McpServerConfig) =>
  JSON.stringify([c.type, c.command, c.args, c.url, c.env ?? {}, c.headers ?? {}]);
const CONNECT_TIMEOUT_MS = 60_000;

export class McpManager {
  private conns = new Map<string, Conn>();

  constructor(private readonly onStatus: (s: McpStatus) => void) {}

  /** 依 Main 給的清單連線、斷線；連線在背景做，結果用狀態事件通知（Main 的請求不用等） */
  configure(servers: McpServerConfig[]): void {
    const want = new Map(servers.map((s) => [s.id, s]));
    for (const [id, c] of this.conns)
      if (!want.has(id)) {
        this.conns.delete(id);
        void c.client?.disconnect().catch(() => {});
        this.onStatus({ serverId: id, state: 'off' });
      }
    for (const cfg of servers) {
      const old = this.conns.get(cfg.id);
      if (old && old.key === connKey(cfg)) {
        old.cfg = cfg; // 只改了名稱或權限：不用重新連線
        continue;
      }
      if (old) void old.client?.disconnect().catch(() => {});
      this.connect(cfg, old?.attempt ?? 0);
    }
  }

  reconnect(serverId: string): void {
    const c = this.conns.get(serverId);
    if (!c) throw new Error('這個伺服器沒有啟用');
    void c.client?.disconnect().catch(() => {});
    this.connect(c.cfg, c.attempt);
  }

  statuses(): McpStatus[] {
    return [...this.conns.values()].map((c) => c.status);
  }

  listTools(serverId: string): McpToolInfo[] {
    const c = this.conns.get(serverId);
    if (!c) return [];
    return Object.entries(c.tools).map(([name, t]) => ({
      name,
      description: String(t.description ?? ''),
      permission: mcpPermissionOf(c.cfg.permissions, name),
    }));
  }

  /** 這次回答的 MCP 工具：只有這個個人檔案啟用、已連線的伺服器；「拒絕」的不給，「詢問」的先跳確認卡 */
  toolsFor(serverIds: readonly string[], env: McpToolEnv): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const id of serverIds) {
      const c = this.conns.get(id);
      if (!c || c.status.state !== 'connected') continue;
      for (const [name, tool] of Object.entries(c.tools)) {
        const permission = mcpPermissionOf(c.cfg.permissions, name);
        if (permission === 'deny') continue;
        const full = `${c.prefix}_${name}`;
        const level: ToolLevel = permission === 'allow' ? 'safe' : 'confirm';
        out[full] = createTool({
          id: full,
          description: String(tool.description ?? ''),
          inputSchema: tool.inputSchema as never,
          execute: async (input: unknown, ctx: unknown) => {
            if (env.signal.aborted) return { error: '使用者已停止' };
            const toolCallId = toolCallIdOf(ctx);
            const d = await env.ask({
              toolCallId,
              toolName: full,
              args: input,
              level,
              reason: `${c.cfg.name}：${name}`,
            });
            if (d === 'stopped') return { error: '使用者已停止' };
            if (d === 'deny') return { error: '使用者拒絕了這個操作，沒有執行' };
            if (!tool.execute) return { error: '這個工具沒辦法執行' };
            try {
              // 按停止時帶著這次回答的停止訊號：MCP 的 SDK 會通知伺服器取消（05「正在執行 MCP 工具」）
              return await env.track(toolCallId, tool.execute(input, { ...(ctx as object), abortSignal: env.signal }));
            } catch (e) {
              return { error: `執行失敗：${this.clean(c, e)}` };
            }
          },
        } as never);
      }
    }
    return out;
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.conns.values()].map((c) => c.client?.disconnect()));
    this.conns.clear();
  }

  private connect(cfg: McpServerConfig, lastAttempt: number): void {
    const attempt = lastAttempt + 1;
    const c: Conn = {
      cfg,
      key: connKey(cfg),
      prefix: this.prefixFor(cfg),
      status: { serverId: cfg.id, state: 'connecting' },
      tools: {},
      attempt,
    };
    this.conns.set(cfg.id, c);
    this.onStatus(c.status);
    const server =
      cfg.type === 'local'
        ? {
            command: String(cfg.command),
            args: cfg.args ?? [],
            env: cfg.env ?? {},
            stderr: 'pipe' as const,
            logger: () => {},
          }
        : { url: new URL(String(cfg.url)), requestInit: { headers: cfg.headers ?? {} }, logger: () => {} };
    const client = new MCPClient({
      id: `projecta-${cfg.id}-${attempt}`,
      servers: { [c.prefix]: server as never },
      timeout: CONNECT_TIMEOUT_MS,
    });
    // Mastra 的 MCP 會把錯誤細節（完整路徑、可能有機密）印到主控台，關掉（跟 Agent 一樣，spikes/10）
    client.__setLogger(noopLogger);
    c.client = client;
    // listToolsets 連不上時不會丟錯（只印出來、回傳空的），所以用會回傳錯誤的版本
    void client
      .listToolsetsWithErrors()
      .then(({ toolsets, errors }) => {
        if (this.conns.get(cfg.id) !== c) return void client.disconnect().catch(() => {});
        if (errors[c.prefix]) throw new Error(errors[c.prefix]);
        c.tools = ((toolsets as Record<string, unknown>)[c.prefix] ?? {}) as Record<string, AnyTool>;
        c.status = {
          serverId: cfg.id,
          state: 'connected',
          toolCount: Object.keys(c.tools).length,
          prefix: c.prefix,
        };
        this.onStatus(c.status);
      })
      .catch((e: unknown) => {
        if (this.conns.get(cfg.id) !== c) return;
        c.status = { serverId: cfg.id, state: 'error', error: this.clean(c, e) };
        this.onStatus(c.status);
        void client.disconnect().catch(() => {});
      });
  }

  /** 錯誤訊息：常見的換成看得懂的話；遮掉這個伺服器的機密（環境變數、HTTP 標頭的值） */
  private clean(c: Conn, e: unknown): string {
    const raw = String((e as Error)?.message ?? e).split('\n')[0] ?? '';
    const msg = /ENOENT|Connection closed|spawn/i.test(raw)
      ? c.cfg.type === 'local'
        ? '伺服器程式沒有啟動或馬上結束了：請確認指令正確，以及需要的 Node.js、Python 已經安裝'
        : '連不上這個網址'
      : /\b40[13]\b|unauthorized|forbidden/i.test(raw)
        ? '驗證失敗：請確認 Token 或 HTTP 標頭'
        : /timed? ?out/i.test(raw)
          ? '連線逾時'
          : raw.replace(/^.*Failed to connect to MCP server [^:]*:\s*/, '');
    return maskSecrets(msg, [...Object.values(c.cfg.env ?? {}), ...Object.values(c.cfg.headers ?? {})]).slice(0, 300);
  }

  /** 工具名稱前綴：伺服器名稱裡的英數字（例如 GitHub → github）；中文名稱或重複時用 mcp1、mcp2… */
  private prefixFor(cfg: McpServerConfig): string {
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
