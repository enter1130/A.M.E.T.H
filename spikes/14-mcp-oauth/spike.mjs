// 技術驗證 14：MCP 伺服器的 OAuth 登入（09 §13 第 0 步）
// 本機假的 OAuth 登入伺服器＋要登入的 MCP 伺服器；用 Mastra 原本的 MCPOAuthClientProvider＋MCPClient.authenticate() 跑完整流程
// 不呼叫 LLM、不開真的瀏覽器（用程式模擬瀏覽器：打開登入網址 → 跟著轉址回到 127.0.0.1 的回呼）
// 執行：在專案根目錄 node spikes/14-mcp-oauth/spike.mjs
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

const log = (...a) => console.log(...a);
const results = [];
const check = (name, ok, extra) => {
  results.push({ name, ok });
  log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};

// ---------------- 假的 OAuth 登入伺服器＋MCP 伺服器 ----------------
const TOKEN_LIFE_MS = 3000; // Token 3 秒就過期，測自動更新
const codes = new Map(); // code → { challenge, redirect_uri, client_id, sub }
const tokens = new Map(); // access token → { sub, exp }
const refreshes = new Map(); // refresh token → sub
const seen = { authorize: [], token: [], mcp401: 0 };
let subN = 0;

const b64url = (buf) => buf.toString('base64url');
const readBody = (r) => new Promise((ok) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => ok(s)); });

const srv = http.createServer(async (r, res) => {
  const u = new URL(r.url, base);
  const json = (code, obj, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
  if (u.pathname.startsWith('/.well-known/oauth-protected-resource'))
    return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['read'] });
  if (u.pathname === '/.well-known/oauth-authorization-server' || u.pathname === '/.well-known/openid-configuration')
    return json(200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    });
  if (u.pathname === '/authorize') {
    const p = Object.fromEntries(u.searchParams);
    seen.authorize.push({ client_id: p.client_id, redirect_uri: p.redirect_uri, method: p.code_challenge_method, resource: p.resource, scope: p.scope });
    if (p.client_id !== 'spike-client') return json(400, { error: 'invalid_client' });
    const code = b64url(crypto.randomBytes(16));
    codes.set(code, { challenge: p.code_challenge, redirect_uri: p.redirect_uri, client_id: p.client_id, sub: `user${++subN}` });
    const to = new URL(p.redirect_uri);
    to.searchParams.set('code', code);
    to.searchParams.set('state', p.state);
    to.searchParams.set('iss', base);
    res.writeHead(302, { location: to.href });
    return res.end();
  }
  if (u.pathname === '/token' && r.method === 'POST') {
    const p = Object.fromEntries(new URLSearchParams(await readBody(r)));
    seen.token.push(p.grant_type);
    let sub;
    if (p.grant_type === 'authorization_code') {
      const c = codes.get(p.code);
      codes.delete(p.code);
      const okPkce = c && b64url(crypto.createHash('sha256').update(p.code_verifier || '').digest()) === c.challenge;
      if (!c || !okPkce || c.redirect_uri !== p.redirect_uri) return json(400, { error: 'invalid_grant' });
      sub = c.sub;
    } else if (p.grant_type === 'refresh_token') {
      sub = refreshes.get(p.refresh_token);
      refreshes.delete(p.refresh_token);
      if (!sub) return json(400, { error: 'invalid_grant' });
    } else return json(400, { error: 'unsupported_grant_type' });
    const access = b64url(crypto.randomBytes(16));
    const refresh = b64url(crypto.randomBytes(16));
    tokens.set(access, { sub, exp: Date.now() + TOKEN_LIFE_MS });
    refreshes.set(refresh, sub);
    return json(200, { access_token: access, token_type: 'Bearer', expires_in: TOKEN_LIFE_MS / 1000, refresh_token: refresh, scope: 'read' });
  }
  if (u.pathname === '/mcp') {
    const t = tokens.get(String(r.headers.authorization || '').replace(/^Bearer /, ''));
    if (!t || t.exp < Date.now()) {
      seen.mcp401++;
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
      return res.end();
    }
    const body = r.method === 'POST' ? JSON.parse((await readBody(r)) || 'null') : undefined;
    const server = new McpServer({ name: 'oauth-mcp', version: '1.0.0' });
    server.registerTool('whoami', { description: '回傳登入的使用者', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: t.sub }] }));
    const tr = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(tr);
    res.on('close', () => { tr.close(); server.close(); });
    return tr.handleRequest(r, res, body);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${srv.address().port}`;
log('假伺服器：', base);

// ---------------- Mastra 這邊 ----------------
const REDIRECT_PORT = 33418;
/** 記錄 Mastra 對 OAuthStorage 做了什麼（只記 key 和長度，不印 Token） */
function memStorage(tag) {
  const data = new Map();
  const ops = [];
  return {
    ops,
    data,
    set(k, v) { ops.push(`set ${k} (${v.length} 字)`); data.set(k, v); },
    get(k) { return data.get(k); },
    delete(k) { ops.push(`delete ${k}`); data.delete(k); },
  };
}
/** 模擬瀏覽器：打開登入網址 → 跟著轉址回到 127.0.0.1 的回呼 */
const browser = async (url) => {
  const r = await fetch(url, { redirect: 'manual' });
  const loc = r.headers.get('location');
  if (loc) await fetch(loc);
};
/** 只有在使用者按「登入」時才開瀏覽器：一般連線遇到 401，Mastra 也會呼叫 onRedirectToAuthorization（第一次跑發現的） */
const gate = { active: false, blocked: 0 };
const login = async (mcp) => {
  gate.active = true;
  try {
    await mcp.authenticate('s', { timeoutMs: 20000 });
  } finally {
    gate.active = false;
  }
};
function makeClient(tag, storage, { openBrowser = browser } = {}) {
  const redirectUrl = `http://127.0.0.1:${REDIRECT_PORT}/oauth/callback`;
  const provider = new MCPOAuthClientProvider({
    redirectUrl,
    clientInformation: { client_id: 'spike-client' },
    clientMetadata: {
      redirect_uris: [redirectUrl],
      client_name: 'spike',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    storage,
    onRedirectToAuthorization: (u) => (gate.active ? openBrowser(u) : void gate.blocked++),
  });
  return new MCPClient({ id: `spike-${tag}`, servers: { s: { url: new URL(`${base}/mcp`), authProvider: provider } }, timeout: 20000 });
}
const whoami = async (mcp) => {
  const tools = await mcp.listTools();
  const t = tools.s_whoami ?? Object.values(tools)[0];
  const out = await t.execute({}, {});
  return out?.content?.[0]?.text ?? JSON.stringify(out);
};

try {
  // 1. 沒登入：連線失敗、狀態 needs-auth
  const stA = memStorage('A');
  const A = makeClient('A', stA);
  let failed = false;
  try { await A.listTools(); const n = Object.keys(await A.listTools()).length; failed = n === 0; } catch { failed = true; }
  check('1. 沒登入：拿不到工具，狀態是 needs-auth', failed && A.getServerAuthState('s') === 'needs-auth', { state: A.getServerAuthState('s') });

  // 2. 登入：authenticate() 跑完，拿到工具、呼叫成功
  await login(A);
  const who = await whoami(A);
  check('2. authenticate() 之後呼叫工具成功', /^user\d+$/.test(who), { who, state: A.getServerAuthState('s'), authorize: seen.authorize.at(-1) });
  log('   OAuthStorage 的動作：', stA.ops);

  // 3. Token 過期：Mastra 自己用 refresh token 更新
  const before = seen.token.filter((g) => g === 'refresh_token').length;
  const opsBefore = stA.ops.length;
  await new Promise((r) => setTimeout(r, TOKEN_LIFE_MS + 500));
  let who3 = '';
  try { who3 = await whoami(A); } catch (e) { who3 = 'ERR ' + e.message; }
  const after = seen.token.filter((g) => g === 'refresh_token').length;
  check('3. Token 過期後自動更新，工具照常可用', who3 === who && after > before, { who3, refreshCalls: after - before, newOps: stA.ops.slice(opsBefore) });

  // 4. 另一個「個人檔案」：自己的 storage，自己登入，是另一個使用者；彼此不影響
  const stB = memStorage('B');
  const B = makeClient('B', stB);
  try { await B.listTools(); } catch {}
  await login(B);
  const whoB = await whoami(B);
  check('4. 另一份 storage 是獨立的登入（不同使用者）', whoB !== who && (await whoami(A)) === who, { A: who, B: whoB });

  // 5. 回呼的連接埠被佔用：看 Mastra 換到哪個連接埠、送出的 redirect_uri 變成什麼
  const blocker = http.createServer((_, res) => res.end('busy'));
  await new Promise((ok) => blocker.listen(REDIRECT_PORT, '127.0.0.1', ok));
  const stC = memStorage('C');
  const C = makeClient('C', stC);
  try { await C.listTools(); } catch {}
  let okC = true;
  try { await login(C); } catch (e) { okC = false; log('   C 失敗：', e.message); }
  blocker.close();
  check('5. 連接埠被佔用時還是能登入', okC, { redirect_uri: seen.authorize.at(-1)?.redirect_uri });

  // 6. 取消：瀏覽器沒有登入（模擬使用者關掉），cancelAuthentication 之後可以重來
  const stD = memStorage('D');
  let openCount = 0;
  const D = makeClient('D', stD, { openBrowser: async (u) => { openCount++; if (openCount > 1) await browser(u); } });
  try { await D.listTools(); } catch {}
  gate.active = true;
  const pending = D.authenticate('s', { timeoutMs: 20000 }).then(() => 'ok', (e) => 'rejected: ' + e.message);
  await new Promise((r) => setTimeout(r, 1000));
  const cancelled = await D.cancelAuthentication('s');
  gate.active = false;
  const first = await pending;
  let retry = 'ok';
  try { await login(D); await whoami(D); } catch (e) { retry = 'ERR ' + e.message; }
  check('6. 取消後 authenticate 會結束，再登入一次可以成功', cancelled === true && first.startsWith('rejected') && retry === 'ok', { cancelled, first, retry, state: D.getServerAuthState('s') });

  // 7. 登出：清掉 storage → 新的用戶端（同一份空的 storage）變回需要登入
  for (const k of [...stA.data.keys()]) stA.delete(k);
  await A.disconnect();
  const A2 = makeClient('A2', stA);
  let failed7 = false;
  try { failed7 = Object.keys(await A2.listTools()).length === 0; } catch { failed7 = true; }
  check('7. 清掉 storage（登出）後要重新登入', failed7 && A2.getServerAuthState('s') === 'needs-auth', { state: A2.getServerAuthState('s') });

  // 8. 重開 App：同一份 storage（模擬從加密檔讀回來）建新的用戶端，不用再登入
  const stE = memStorage('E');
  for (const [k, v] of stB.data) stE.data.set(k, v);
  const E = makeClient('E', stE);
  let whoE = '';
  try { whoE = await whoami(E); } catch (e) { whoE = 'ERR ' + e.message; }
  check('8. 用存下來的 storage 重開：不用再登入', whoE === whoB, { whoE, state: E.getServerAuthState('s') });

  for (const c of [A2, B, C, D, E]) await c.disconnect().catch(() => {});
} catch (e) {
  check('執行中出錯', false, { message: e.message });
  console.error(e);
} finally {
  srv.close();
  log('\n授權請求：', seen.authorize.map((a) => a.redirect_uri + ' ' + a.method + ' resource=' + a.resource));
  log('換 Token：', seen.token.join(', '), '｜MCP 回 401 次數：', seen.mcp401);
  log('一般連線時擋下的開瀏覽器次數：', gate.blocked);
  log(`\n結果：${results.filter((r) => r.ok).length}/${results.length} 通過`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
