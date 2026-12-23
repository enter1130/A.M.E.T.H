// 測試用：本機的 OAuth 登入伺服器＋要登入的 MCP 伺服器（HTTP）（09 §13；照 spikes/14-mcp-oauth）
// 支援 PKCE、401＋resource_metadata、refresh token；Token 做成 JWT 的樣子（payload 有 preferred_username），測「顯示登入的帳號」
// noRefresh：不給 refresh token（過期就要重新登入，像要求 passkey／MFA 的機密伺服器，技術驗證 40）
// scopeTool：多一個要 admin 權限的工具 admin（官方套件原生的 requireScopes，權限不夠回 403 insufficient_scope）
// 只給單元測試和 --selftest 用；不連外
import crypto from 'node:crypto';
import http from 'node:http';
import { McpServer, requireScopes } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { z } from 'zod';

export interface FakeOAuthMcp {
  /** MCP 伺服器的網址 */
  url: string;
  /** 接受的用戶端 ID */
  clientId: string;
  /** 登入次數、換 Token 的方式（authorization_code / refresh_token） */
  seen: { authorize: string[]; token: string[]; register: string[]; calls: string[] };
  /** 模擬瀏覽器：打開登入網址 → 跟著轉址回到 127.0.0.1 的回呼 */
  browse(url: string): Promise<void>;
  close(): Promise<void>;
}

const b64url = (b: Buffer) => b.toString('base64url');
const readBody = (r: http.IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = '';
    r.on('data', (c) => (s += c));
    r.on('end', () => ok(s));
  });

/** dynamicRegistration：支援動態註冊（RFC 7591，/register）；註冊到的 ID 也接受 */
export async function startFakeOAuthMcp(
  opts: {
    tokenLifeMs?: number;
    clientId?: string;
    dynamicRegistration?: boolean;
    noRefresh?: boolean;
    scopeTool?: boolean;
    /** 像 Google：換 Token 時一定要帶用戶端密鑰（client_secret_post 或 client_secret_basic），沒帶回 invalid_client */
    clientSecret?: string;
    /**
     * 像 Google 的 MCP（技術驗證 44）：沒登入也能連線、列出工具（initialize、tools/list 不檢查），
     * 執行工具才檢查：401＝照 MCP 標準回 401＋WWW-Authenticate；403＝像 Google 回 403「Permission denied on the service.」
     */
    openDiscovery?: 401 | 403;
    /**
     * 找登入伺服器只能靠 401 的 WWW-Authenticate（固定網址 /.well-known/... 都是 404），
     * 登入伺服器在別的路徑（issuer＝<base>/as）
     */
    headerOnlyDiscovery?: boolean;
    /** 登入頁一直不回來（使用者還沒在瀏覽器登入）：測等待中的畫面和取消 */
    hangAuthorize?: boolean;
  } = {},
): Promise<FakeOAuthMcp> {
  const life = opts.tokenLifeMs ?? 60_000;
  const clientId = opts.clientId ?? 'test-client';
  const codes = new Map<string, { challenge: string; redirect: string; user: string }>();
  const tokens = new Map<string, { user: string; exp: number }>();
  const refreshes = new Map<string, string>();
  const seen = { authorize: [] as string[], token: [] as string[], register: [] as string[], calls: [] as string[] };
  const registered = new Set<string>();
  let n = 0;
  let base = '';
  /** JWT 的樣子：payload 有 preferred_username（測「顯示登入的帳號」）和亂數（每張都不一樣） */
  const jwt = (user: string) =>
    [
      b64url(Buffer.from('{"alg":"none"}')),
      b64url(Buffer.from(JSON.stringify({ preferred_username: user, n: b64url(crypto.randomBytes(8)) }))),
      'sig',
    ].join('.');

  const srv = http.createServer(async (r, res) => {
    const u = new URL(r.url ?? '/', base);
    const json = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    const issuer = opts.headerOnlyDiscovery ? `${base}/as` : base;
    const prm = opts.headerOnlyDiscovery ? '/prm' : '/.well-known/oauth-protected-resource';
    const asMeta = opts.headerOnlyDiscovery
      ? ['/.well-known/oauth-authorization-server/as', '/.well-known/openid-configuration/as']
      : ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'];
    if (u.pathname.startsWith(prm)) return json(200, { resource: `${base}/mcp`, authorization_servers: [issuer] });
    if (asMeta.includes(u.pathname))
      return json(200, {
        issuer,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        ...(opts.dynamicRegistration ? { registration_endpoint: `${base}/register` } : {}),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: opts.clientSecret
          ? ['client_secret_post', 'client_secret_basic']
          : ['none'],
        authorization_response_iss_parameter_supported: true,
      });
    if (u.pathname === '/register' && r.method === 'POST' && opts.dynamicRegistration) {
      const meta = JSON.parse(await readBody(r)) as Record<string, unknown>;
      const id = `dyn-${registered.size + 1}`;
      registered.add(id);
      seen.register.push(id);
      return json(201, {
        ...meta,
        client_id: id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        token_endpoint_auth_method: 'none',
      });
    }
    if (u.pathname === '/authorize') {
      const p = Object.fromEntries(u.searchParams);
      seen.authorize.push(p.redirect_uri ?? '');
      if (opts.hangAuthorize) return;
      if (p.client_id !== clientId && !registered.has(p.client_id ?? '')) return json(400, { error: 'invalid_client' });
      const code = b64url(crypto.randomBytes(16));
      codes.set(code, {
        challenge: p.code_challenge ?? '',
        redirect: p.redirect_uri ?? '',
        user: `user${++n}@example.com`,
      });
      const to = new URL(p.redirect_uri ?? '');
      to.searchParams.set('code', code);
      to.searchParams.set('state', p.state ?? '');
      to.searchParams.set('iss', issuer);
      res.writeHead(302, { location: to.href });
      return res.end();
    }
    if (u.pathname === '/token' && r.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(await readBody(r)));
      seen.token.push(p.grant_type ?? '');
      if (opts.clientSecret) {
        const basic = /^Basic (.+)$/i.exec(String(r.headers.authorization ?? ''))?.[1];
        const [bid, bsecret] = basic
          ? Buffer.from(basic, 'base64').toString('utf8').split(':').map(decodeURIComponent)
          : [];
        const ok = (bid === clientId && bsecret === opts.clientSecret) || p.client_secret === opts.clientSecret;
        if (!ok) return json(401, { error: 'invalid_client', error_description: 'client_secret is missing' });
      }
      let user: string | undefined;
      if (p.grant_type === 'authorization_code') {
        const c = codes.get(p.code ?? '');
        codes.delete(p.code ?? '');
        const ok =
          c &&
          b64url(
            crypto
              .createHash('sha256')
              .update(p.code_verifier ?? '')
              .digest(),
          ) === c.challenge;
        if (!c || !ok || c.redirect !== p.redirect_uri) return json(400, { error: 'invalid_grant' });
        user = c.user;
      } else if (p.grant_type === 'refresh_token') {
        user = refreshes.get(p.refresh_token ?? '');
        refreshes.delete(p.refresh_token ?? '');
        if (!user) return json(400, { error: 'invalid_grant' });
      } else return json(400, { error: 'unsupported_grant_type' });
      const access = jwt(user);
      const refresh = b64url(crypto.randomBytes(16));
      tokens.set(access, { user, exp: Date.now() + life });
      if (!opts.noRefresh) refreshes.set(refresh, user);
      return json(200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: Math.ceil(life / 1000),
        ...(opts.noRefresh ? {} : { refresh_token: refresh }),
      });
    }
    if (u.pathname === '/mcp') {
      const auth = String(r.headers.authorization ?? '').replace(/^Bearer /, '');
      const valid = tokens.get(auth);
      const body = r.method === 'POST' ? (JSON.parse((await readBody(r)) || 'null') as unknown) : undefined;
      const method = (body as { method?: string } | null)?.method ?? '';
      const open = !!opts.openDiscovery && (r.method !== 'POST' || method !== 'tools/call');
      if ((!valid || valid.exp < Date.now()) && !open) {
        if (opts.openDiscovery === 403) {
          res.writeHead(403, { 'content-type': 'application/json' });
          return res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: (body as { id?: unknown } | null)?.id ?? null,
              result: { content: [{ type: 'text', text: 'Permission denied on the service.' }], isError: true },
            }),
          );
        }
        res.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${base}${opts.headerOnlyDiscovery ? '/prm' : '/.well-known/oauth-protected-resource/mcp'}"`,
        });
        return res.end();
      }
      if (method === 'tools/call') seen.calls.push(valid ? 'auth' : 'anon');
      const hit = valid ?? { user: '(沒登入)', exp: Date.now() + 60_000 };
      const server = new McpServer({ name: 'fake-oauth-mcp', version: '1.0.0' });
      server.registerTool('whoami', { description: '回傳登入的使用者', inputSchema: z.object({}) }, async () => ({
        content: [{ type: 'text', text: hit.user }],
      }));
      if (opts.scopeTool)
        server.registerTool(
          'admin',
          { description: '要 admin 權限', inputSchema: z.object({}), scopeChallenge: requireScopes('admin') },
          async () => ({ content: [{ type: 'text', text: 'admin ok' }] }),
        );
      const tr = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(tr);
      res.on('close', () => {
        void tr.close();
        void server.close();
      });
      // 權限判斷（scopeTool）要的：這張 Token 的權限（只有一般的，沒有 admin）
      const req = Object.assign(r, {
        auth: { token: auth, clientId, scopes: ['read'], expiresAt: Math.floor(hit.exp / 1000) },
      });
      return tr.handleRequest(req, res, body);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return {
    url: `${base}/mcp`,
    clientId,
    seen,
    async browse(url) {
      const r = await fetch(url, { redirect: 'manual' });
      const loc = r.headers.get('location');
      if (loc) await fetch(loc);
    },
    close: () =>
      new Promise<void>((ok) => {
        srv.close(() => ok());
        srv.closeAllConnections();
      }),
  };
}
