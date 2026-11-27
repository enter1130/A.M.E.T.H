// 技術驗證 14-2：動態註冊（Dynamic Client Registration，RFC 7591）
// Mastra 的 MCPOAuthClientProvider 不做動態註冊；MCP SDK 會做（provider 的 clientInformation() 回傳 undefined、而且有 saveClientInformation() 時）
// 做法：繼承 Mastra 的 provider，只覆寫這兩個方法；其他（PKCE、本機回呼、authenticate、Token 更新）都用 Mastra 的
// 執行：在專案根目錄 node spikes/14-mcp-oauth/dcr.mjs（不呼叫 LLM、不開真的瀏覽器）
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { MCPClient, MCPOAuthClientProvider } = await load('@mastra/mcp');
const { McpServer } = await load('@modelcontextprotocol/server');
const { NodeStreamableHTTPServerTransport } = await load('@modelcontextprotocol/node');
const { z } = await load('zod');

const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};

// ---------------- 假伺服器：OAuth（多了 /register）＋MCP ----------------
const clients = new Map(); // 註冊過的用戶端 ID → redirect_uris
const codes = new Map();
const tokens = new Map();
const seen = { register: [], authorizeClient: [] };
let base = '';
const b64url = (b) => b.toString('base64url');
const readBody = (r) => new Promise((ok) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => ok(s)); });
const srv = http.createServer(async (r, res) => {
  const u = new URL(r.url, base);
  const json = (code, obj, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(obj)); };
  if (u.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
  if (u.pathname === '/.well-known/oauth-authorization-server' || u.pathname === '/.well-known/openid-configuration')
    return json(200, {
      issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    });
  if (u.pathname === '/register' && r.method === 'POST') {
    const meta = JSON.parse(await readBody(r));
    const id = `dyn-${clients.size + 1}`;
    clients.set(id, meta.redirect_uris ?? []);
    seen.register.push({ client_name: meta.client_name, redirect_uris: meta.redirect_uris, auth: meta.token_endpoint_auth_method });
    return json(201, { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), ...meta, token_endpoint_auth_method: 'none' });
  }
  if (u.pathname === '/authorize') {
    const p = Object.fromEntries(u.searchParams);
    seen.authorizeClient.push(p.client_id);
    const allowed = clients.get(p.client_id);
    if (!allowed) return json(400, { error: 'invalid_client' });
    const code = b64url(crypto.randomBytes(16));
    codes.set(code, { challenge: p.code_challenge, redirect: p.redirect_uri, client: p.client_id });
    const to = new URL(p.redirect_uri);
    to.searchParams.set('code', code); to.searchParams.set('state', p.state); to.searchParams.set('iss', base);
    res.writeHead(302, { location: to.href });
    return res.end();
  }
  if (u.pathname === '/token' && r.method === 'POST') {
    const p = Object.fromEntries(new URLSearchParams(await readBody(r)));
    if (p.grant_type !== 'authorization_code') return json(400, { error: 'unsupported_grant_type' });
    const c = codes.get(p.code); codes.delete(p.code);
    const ok = c && c.client === p.client_id && b64url(crypto.createHash('sha256').update(p.code_verifier || '').digest()) === c.challenge;
    if (!ok) return json(400, { error: 'invalid_grant' });
    const t = b64url(crypto.randomBytes(16)); tokens.set(t, c.client);
    return json(200, { access_token: t, token_type: 'Bearer', expires_in: 3600 });
  }
  if (u.pathname === '/mcp') {
    const who = tokens.get(String(r.headers.authorization || '').replace(/^Bearer /, ''));
    if (!who) { res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }); return res.end(); }
    const body = r.method === 'POST' ? JSON.parse((await readBody(r)) || 'null') : undefined;
    const server = new McpServer({ name: 'dcr', version: '1.0.0' });
    server.registerTool('whoami', { description: 'x', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: who }] }));
    const tr = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(tr); res.on('close', () => { tr.close(); server.close(); });
    return tr.handleRequest(r, res, body);
  }
  res.writeHead(404); res.end();
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
base = `http://127.0.0.1:${srv.address().port}`;

// ---------------- 繼承 Mastra 的 provider：只加動態註冊 ----------------
const PLACEHOLDER = '__dynamic__'; // Mastra 的建構子一定要有用戶端身分；真正用的在 clientInformation() 決定
class DynamicProvider extends MCPOAuthClientProvider {
  constructor(opts, store) {
    super({ ...opts, clientInformation: { client_id: PLACEHOLDER } });
    this.store = store;
  }
  // 有註冊過（存在 storage 的 client_info）→ 用它；沒有 → undefined，SDK 就會去註冊
  clientInformation() {
    const raw = this.store.get('client_info');
    return raw ? JSON.parse(raw) : undefined;
  }
  saveClientInformation(info) {
    this.store.set('client_info', JSON.stringify(info));
  }
}

const REDIRECT = 'http://127.0.0.1:33418/oauth/callback';
const gate = { active: false };
const browse = async (url) => { if (!gate.active) return; const r = await fetch(url, { redirect: 'manual' }); const loc = r.headers.get('location'); if (loc) await fetch(loc); };
function memStorage() { const data = new Map(); return { data, get: (k) => data.get(k), set: (k, v) => void data.set(k, v), delete: (k) => void data.delete(k) }; }
function makeClient(tag, storage) {
  const provider = new DynamicProvider({
    redirectUrl: REDIRECT,
    clientMetadata: { redirect_uris: [REDIRECT], client_name: 'projectA', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    storage,
    onRedirectToAuthorization: browse,
  }, storage);
  return new MCPClient({ id: `dcr-${tag}`, servers: { s: { url: new URL(`${base}/mcp`), authProvider: provider } }, timeout: 20000 });
}
const whoami = async (mcp) => { const t = await mcp.listTools(); return (await Object.values(t)[0].execute({}, {}))?.content?.[0]?.text; };

try {
  const st = memStorage();
  const A = makeClient('A', st);
  try { await A.listTools(); } catch {}
  // 第一次跑發現：一般連線遇到 401，SDK 就會先註冊一次（不開瀏覽器、不用使用者動作），之後登入沿用，不會重複註冊
  check('1. 沒登入：需要登入；一般連線時 SDK 先註冊一次（不開瀏覽器）', A.getServerAuthState('s') === 'needs-auth' && seen.register.length <= 1 && seen.authorizeClient.length === 0, { state: A.getServerAuthState('s'), 註冊次數: seen.register.length });

  gate.active = true;
  await A.authenticate('s', { timeoutMs: 20000 });
  gate.active = false;
  const who = await whoami(A);
  check('2. authenticate：自動註冊一次 → 用註冊到的 ID 登入 → 工具可用；Mastra 的 authenticate 接受繼承的 provider', who === 'dyn-1' && seen.register.length === 1 && seen.authorizeClient.at(-1) === 'dyn-1', { who, register: seen.register, authorize用的ID: seen.authorizeClient });
  check('3. 註冊到的用戶端資料存在 storage（跟 Token 一起加密保存即可）', !!st.data.get('client_info') && JSON.parse(st.data.get('client_info')).client_id === 'dyn-1', { keys: [...st.data.keys()] });
  await A.disconnect();

  // 重開 App：同一份 storage → 不用再註冊、不用再登入
  const B = makeClient('B', st);
  const whoB = await whoami(B);
  check('4. 重開：沿用註冊過的 ID 和 Token，不會重新註冊', whoB === 'dyn-1' && seen.register.length === 1, { whoB, 註冊次數: seen.register.length });
  await B.disconnect();

  // 另一個個人檔案（另一份 storage）：各自註冊（各自的用戶端），互不影響
  const st2 = memStorage();
  const C = makeClient('C', st2);
  try { await C.listTools(); } catch {}
  gate.active = true; await C.authenticate('s', { timeoutMs: 20000 }); gate.active = false;
  check('5. 另一份 storage 自己註冊一次', (await whoami(C)) === 'dyn-2' && seen.register.length === 2, { 註冊次數: seen.register.length });
  await C.disconnect();
} catch (e) {
  check('執行中出錯', false, { message: e.message });
  console.error(e);
} finally {
  srv.close();
  console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
