// 技術驗證 40：本機的假登入系統＋要登入的 MCP 伺服器，有兩級權限（從 packages/core/src/testing/fake-oauth-mcp.ts 複製再改）
// - read：一般權限，登入就有；secret：機密權限，登入時要多一步「第二步驗證」（模擬 passkey／MFA），有效時間很短
// - 換新 Token（refresh）只給 read：機密權限一定要重新登入、重新驗證才拿得到
// - MCP 伺服器用官方套件原生的 per-tool 權限要求：registerTool 的 scopeChallenge: requireScopes('secret')
// - /mcp-secret：另一個 MCP 伺服器，只有機密的工具；一開始就要 secret（401 的 scope 是 secret），設計 B 用
// - 有 secret 的 Token 不給 refresh token：過期就要重新登入、重新驗證
// 不連外
import crypto from 'node:crypto';
import http from 'node:http';
import { McpServer, requireScopes } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { z } from 'zod';

export interface FakeStepUp {
  url: string;
  /** 只有機密工具的 MCP 伺服器 */
  secretUrl: string;
  clientId: string;
  /** 每次登入要的權限、有沒有做第二步驗證；換 Token 的方式；MCP 收到的請求結果 */
  seen: {
    authorize: { scope: string; mfa: boolean }[];
    token: { grant: string; scope: string }[];
    mcp: { method: string; status: number }[];
  };
  /** 模擬使用者在瀏覽器登入（要 secret 時也完成第二步驗證）→ 轉址回 127.0.0.1 的回呼 */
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

/** port：固定連接埠（給使用者手動測，App 裡的網址才不會變）；interactive：要 secret 時在瀏覽器顯示一頁「第二步驗證」，按了才登入 */
export async function startFakeStepUp(
  opts: { readLifeMs?: number; secretLifeMs?: number; port?: number; interactive?: boolean } = {},
): Promise<FakeStepUp> {
  const readLife = opts.readLifeMs ?? 600_000;
  const secretLife = opts.secretLifeMs ?? 3_000;
  const clientId = 'test-client';
  const codes = new Map<string, { challenge: string; redirect: string; scopes: string[] }>();
  const tokens = new Map<string, { scopes: string[]; exp: number }>();
  const refreshes = new Map<string, string[]>();
  const seen: FakeStepUp['seen'] = { authorize: [], token: [], mcp: [] };
  let base = '';

  const srv = http.createServer(async (r, res) => {
    const u = new URL(r.url ?? '/', base);
    const json = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    if (u.pathname === '/.well-known/oauth-protected-resource/mcp-secret')
      return json(200, { resource: `${base}/mcp-secret`, authorization_servers: [base], scopes_supported: ['secret'] });
    if (u.pathname.startsWith('/.well-known/oauth-protected-resource'))
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['read', 'secret'] });
    if (u.pathname === '/.well-known/oauth-authorization-server' || u.pathname === '/.well-known/openid-configuration')
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['read', 'secret'],
        authorization_response_iss_parameter_supported: true,
      });
    if (u.pathname === '/authorize') {
      const p = Object.fromEntries(u.searchParams);
      if (p.client_id !== clientId) return json(400, { error: 'invalid_client' });
      const scopes = (p.scope ?? 'read').split(' ').filter(Boolean);
      // 要機密權限：真的登入系統這裡會要求 passkey／MFA；模擬的使用者（browse）一定會完成
      const mfa = scopes.includes('secret');
      if (mfa && opts.interactive && !u.searchParams.has('mfa_done')) {
        const next = new URL(u.href);
        next.searchParams.set('mfa_done', '1');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(
          `<!doctype html><meta charset="utf-8"><title>第二步驗證（假的）</title><body style="font-family:sans-serif;max-width:420px;margin:80px auto;text-align:center"><h2>第二步驗證</h2><p>模擬 passkey／驗證器。這是本機的假登入系統（技術驗證 40）。</p><p><a href="${next.href.replace(/"/g, '&quot;')}" style="display:inline-block;padding:10px 20px;background:#0071E3;color:#fff;border-radius:8px;text-decoration:none">完成驗證</a></p></body>`,
        );
      }
      seen.authorize.push({ scope: scopes.join(' '), mfa });
      const code = b64url(crypto.randomBytes(16));
      codes.set(code, { challenge: p.code_challenge ?? '', redirect: p.redirect_uri ?? '', scopes });
      const to = new URL(p.redirect_uri ?? '');
      to.searchParams.set('code', code);
      to.searchParams.set('state', p.state ?? '');
      to.searchParams.set('iss', base);
      res.writeHead(302, { location: to.href });
      return res.end();
    }
    if (u.pathname === '/token' && r.method === 'POST') {
      const p = Object.fromEntries(new URLSearchParams(await readBody(r)));
      let scopes: string[] | undefined;
      if (p.grant_type === 'authorization_code') {
        const c = codes.get(p.code ?? '');
        codes.delete(p.code ?? '');
        const ok =
          c && b64url(crypto.createHash('sha256').update(p.code_verifier ?? '').digest()) === c.challenge;
        if (!c || !ok || c.redirect !== p.redirect_uri) return json(400, { error: 'invalid_grant' });
        scopes = c.scopes;
      } else if (p.grant_type === 'refresh_token') {
        scopes = refreshes.get(p.refresh_token ?? '');
        refreshes.delete(p.refresh_token ?? '');
        if (!scopes) return json(400, { error: 'invalid_grant' });
      } else return json(400, { error: 'unsupported_grant_type' });
      seen.token.push({ grant: p.grant_type ?? '', scope: scopes.join(' ') });
      const life = scopes.includes('secret') ? secretLife : readLife;
      const access = b64url(crypto.randomBytes(16));
      const refresh = b64url(crypto.randomBytes(16));
      tokens.set(access, { scopes, exp: Date.now() + life });
      // 有機密權限的不給 refresh token（過期就重新登入、重新驗證）
      const secret = scopes.includes('secret');
      if (!secret) refreshes.set(refresh, scopes);
      return json(200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: Math.ceil(life / 1000),
        ...(secret ? {} : { refresh_token: refresh }),
        scope: scopes.join(' '),
      });
    }
    if (u.pathname === '/mcp-secret') {
      const auth = String(r.headers.authorization ?? '').replace(/^Bearer /, '');
      const hit = tokens.get(auth);
      const body = r.method === 'POST' ? (JSON.parse((await readBody(r)) || 'null') as { method?: string }) : undefined;
      const method = `secret:${String(body?.method ?? r.method)}`;
      res.on('finish', () => seen.mcp.push({ method, status: res.statusCode }));
      if (!hit || hit.exp < Date.now() || !hit.scopes.includes('secret')) {
        res.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp-secret", scope="secret"`,
        });
        return res.end();
      }
      const server = new McpServer({ name: 'fake-step-up-secret', version: '1.0.0' });
      server.registerTool('salary', { description: '查薪資（機密）', inputSchema: z.object({}) }, async () => ({
        content: [{ type: 'text', text: '薪資：55,000' }],
      }));
      const tr = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(tr);
      res.on('close', () => {
        void tr.close();
        void server.close();
      });
      return tr.handleRequest(r, res, body);
    }
    if (u.pathname === '/mcp') {
      const auth = String(r.headers.authorization ?? '').replace(/^Bearer /, '');
      const hit = tokens.get(auth);
      const body = r.method === 'POST' ? (JSON.parse((await readBody(r)) || 'null') as { method?: string }) : undefined;
      const method = String(body?.method ?? r.method);
      res.on('finish', () => seen.mcp.push({ method, status: res.statusCode }));
      if (!hit || hit.exp < Date.now()) {
        res.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="read"`,
        });
        return res.end();
      }
      const server = new McpServer({ name: 'fake-step-up', version: '1.0.0' });
      server.registerTool('announcements', { description: '查公告（一般權限）', inputSchema: z.object({}) }, async () => ({
        content: [{ type: 'text', text: '公告：週五大掃除' }],
      }));
      server.registerTool(
        'salary',
        { description: '查薪資（機密權限）', inputSchema: z.object({}), scopeChallenge: requireScopes('secret') },
        async () => ({ content: [{ type: 'text', text: '薪資：55,000' }] }),
      );
      const tr = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(tr);
      res.on('close', () => {
        void tr.close();
        void server.close();
      });
      const req = Object.assign(r, {
        auth: { token: auth, clientId, scopes: hit.scopes, expiresAt: Math.floor(hit.exp / 1000) },
      });
      return tr.handleRequest(req, res, body);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((ok) => srv.listen(opts.port ?? 0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return {
    url: `${base}/mcp`,
    secretUrl: `${base}/mcp-secret`,
    clientId,
    seen,
    async browse(url) {
      const r = await fetch(url, { redirect: 'manual' });
      const loc = r.headers.get('location');
      if (loc) await fetch(loc);
    },
    close: () => new Promise<void>((ok) => srv.close(() => ok())),
  };
}
