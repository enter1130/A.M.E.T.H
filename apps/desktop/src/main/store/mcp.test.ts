// MCP 伺服器設定的測試（07 §7.2、08 §2）：mcp.json 不含機密；機密加密；權限；個人檔案的開關
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from './config.js';
import { authOf, McpStore } from './mcp.js';
import { SecretStore, type Crypto } from './secrets.js';

class FakeCrypto implements Crypto {
  async isAsyncEncryptionAvailable() {
    return true;
  }
  async encryptStringAsync(s: string) {
    return Buffer.from(Buffer.from(s).map((b) => b ^ 9));
  }
  async decryptStringAsync(b: Buffer) {
    return { result: Buffer.from(b.map((x) => x ^ 9)).toString(), shouldReEncrypt: false };
  }
}

let dir: string;
const open = async () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), new FakeCrypto());
  await secrets.load();
  return { mcp: new McpStore(dir, secrets), cfg: new ConfigStore(dir, secrets) };
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
});

describe('MCP 伺服器設定', () => {
  it('機密不寫進 mcp.json、清單只有名稱；交給 Agent 的設定有解密後的值；重開後還在', async () => {
    const { mcp } = await open();
    const id = await mcp.save({
      name: 'GitHub',
      type: 'local',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      secrets: { GITHUB_TOKEN: 'ghp_SECRET123' },
    });
    expect(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8')).not.toContain('ghp_SECRET123');
    expect(fs.readFileSync(path.join(dir, 'secrets.bin')).includes('ghp_SECRET123')).toBe(false);
    expect(mcp.list()[0]).toMatchObject({ id, name: 'GitHub', secretNames: ['GITHUB_TOKEN'] });
    expect(JSON.stringify(mcp.list())).not.toContain('ghp_SECRET123');
    const again = (await open()).mcp;
    expect(again.configs([id])[0]).toMatchObject({ command: 'npx', env: { GITHUB_TOKEN: 'ghp_SECRET123' } });
  });

  it('機密一組一組改（UI-36 ③）：沒提到的照舊、給值的加或換、null 移除；全部移除要改驗證方式；刪除時機密一起刪', async () => {
    const { mcp } = await open();
    const id = await mcp.save({
      name: 'A',
      type: 'url',
      url: 'https://example.com/mcp',
      secrets: { Authorization: 'Bearer x1' },
    });
    await mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp' });
    expect(mcp.configs([id])[0]).toMatchObject({ name: 'A2', headers: { Authorization: 'Bearer x1' } });
    const edit = (secrets: Record<string, string | null>) =>
      mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp', auth: 'key', secrets });
    await edit({ 'X-Key': 'k2' });
    expect(mcp.configs([id])[0]?.headers).toEqual({ Authorization: 'Bearer x1', 'X-Key': 'k2' });
    await edit({ Authorization: null, 'X-Key': 'k3' });
    expect(mcp.configs([id])[0]?.headers).toEqual({ 'X-Key': 'k3' });
    expect(mcp.list()[0]?.secretNames).toEqual(['X-Key']);
    await expect(edit({ 'X-Key': null })).rejects.toThrow('要填至少一組名稱和值');
    await expect(edit({ New: '' })).rejects.toThrow('「New」要填值');
    expect(mcp.configs([id])[0]?.headers).toEqual({ 'X-Key': 'k3' });
    mcp.delete(id);
    expect(mcp.list()).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${id}:`);
  });

  it('換類型（本機程式 ↔ 網址）沒給機密：舊的機密刪掉，不會變成新類型的標頭或環境變數；驗證方式變回不需要', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ name: 'A', type: 'local', command: 'npx', secrets: { GITHUB_TOKEN: 'ghp_OLD' } });
    await mcp.save({ id, name: 'A', type: 'url', url: 'https://example.com/mcp' });
    expect(mcp.list()[0]).toMatchObject({ type: 'url', secretNames: [] });
    expect(authOf(mcp.list()[0]!)).toBe('none');
    expect(mcp.configs([id])[0]?.headers ?? {}).toEqual({});
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${id}:`);
    // 換類型時一起給了新的機密：用新的
    await mcp.save({ id, name: 'A', type: 'local', command: 'npx', secrets: { TOKEN: 'new' } });
    expect(mcp.configs([id])[0]).toMatchObject({ command: 'npx', env: { TOKEN: 'new' } });
    // 換類型、說了是 API Key 但沒給值：不沿用舊的，要填
    await expect(mcp.save({ id, name: 'A', type: 'url', url: 'https://example.com/mcp', auth: 'key' })).rejects.toThrow(
      '要填至少一組名稱和值',
    );
    expect(mcp.configs([id])[0]).toMatchObject({ type: 'local', env: { TOKEN: 'new' } });
  });

  it('檢查欄位：名稱、指令、網址', async () => {
    const { mcp } = await open();
    await expect(mcp.save({ name: '', type: 'local', command: 'x' })).rejects.toThrow('名稱不能空白');
    await expect(mcp.save({ name: 'x'.repeat(21), type: 'local', command: 'x' })).rejects.toThrow('名稱最多 20 個字');
    await expect(mcp.save({ name: 'a', type: 'local' })).rejects.toThrow('要填指令');
    await expect(mcp.save({ name: 'a', type: 'url' })).rejects.toThrow('要填網址');
    await expect(mcp.save({ name: 'a', type: 'url', url: 'ftp://x' })).rejects.toThrow('要用 http:// 或 https:// 開頭');
    // 同名分不出是哪一台（UI-36 ③）；改自己的名稱不算重複
    const id = await mcp.save({ name: 'GitHub', type: 'local', command: 'x' });
    await expect(mcp.save({ name: 'GitHub', type: 'local', command: 'y' })).rejects.toThrow(
      '已經有叫「GitHub」的伺服器',
    );
    await expect(mcp.save({ id, name: 'GitHub', type: 'local', command: 'z' })).resolves.toBe(id);
    await expect(mcp.save({ name: 'a', type: 'local', command: 'x', args: [1] as never })).rejects.toThrow(
      '參數的格式不正確',
    );
  });

  it('工具名稱的前綴存起來：別台新增、刪除都不變；改名才換；避開內建工具、跟別台撞的加數字（全面檢查 08D-19、01-4）', async () => {
    const { mcp } = await open();
    const hr = await mcp.save({ name: '公司 HR', type: 'local', command: 'x' });
    const fin = await mcp.save({ name: '財務', type: 'local', command: 'x' });
    const prefix = (id: string) => mcp.list().find((s) => s.id === id)?.prefix;
    expect([prefix(hr), prefix(fin)]).toEqual(['hr', 'mcp1']);
    mcp.delete(hr);
    expect(prefix(fin)).toBe('mcp1');
    expect((await open()).mcp.list()[0]?.prefix).toBe('mcp1');
    await mcp.save({ id: fin, name: 'Finance', type: 'local', command: 'x' });
    expect(prefix(fin)).toBe('finance');
    const skill = await mcp.save({ name: 'Skill', type: 'local', command: 'x' });
    const fin2 = await mcp.save({ name: 'Finance Data', type: 'local', command: 'x' });
    const fin3 = await mcp.save({ name: 'finance', type: 'local', command: 'x' });
    expect([prefix(skill), prefix(fin2), prefix(fin3)]).toEqual(['skill1', 'finance_data', 'finance1']);
    expect(mcp.configs([skill])[0]?.prefix).toBe('skill1');
  });

  it('以前存的沒有前綴：讀檔時照原本的算法補上（模型看到的工具名稱不變）、存起來', async () => {
    const old = (id: string, name: string) => ({
      id,
      name,
      type: 'local',
      command: 'x',
      secretNames: [],
      permissions: {},
    });
    fs.writeFileSync(
      path.join(dir, 'mcp.json'),
      JSON.stringify({
        servers: [old('m1', 'GitHub'), old('m2', 'Google Drive'), old('m3', '財務'), old('m4', 'GitHub')],
      }),
    );
    const { mcp } = await open();
    expect(mcp.list().map((s) => s.prefix)).toEqual(['github', 'google_drive', 'mcp1', 'github1']);
    expect(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8')).toContain('"prefix": "github"');
  });

  it('貼上 JSON 一次新增好幾個（UI-36 ④）：有一個不行就都不新增；同一批同名也擋', async () => {
    const { mcp } = await open();
    await mcp.save({ name: 'GitHub', type: 'local', command: 'x' });
    const a = { name: 'A', type: 'local' as const, command: 'x', secrets: { T: 'tok-A' } };
    await expect(mcp.addMany([a, { name: 'GitHub', type: 'local', command: 'x' }])).rejects.toThrow(
      '「GitHub」：已經有叫「GitHub」的伺服器',
    );
    await expect(mcp.addMany([a, { ...a }])).rejects.toThrow('「A」：已經有叫「A」的伺服器');
    expect(mcp.list().map((s) => s.name)).toEqual(['GitHub']);
    const ids = await mcp.addMany([a, { name: 'B', type: 'url', url: 'https://b.example.com/mcp' }]);
    expect(mcp.list().map((s) => s.name)).toEqual(['GitHub', 'A', 'B']);
    expect(mcp.configs([ids[0]!])[0]?.env).toEqual({ T: 'tok-A' });
  });

  it('連上時讀到的工具存起來：沒連上也拿得到，權限照設定（UI-36 ①）', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ name: 'A', type: 'local', command: 'x' });
    expect(mcp.listTools(id)).toEqual([]);
    mcp.setTools(id, [
      { name: 'list', description: '列出' },
      { name: 'write_file', description: '寫檔' },
    ]);
    mcp.setPermission(id, 'list', 'allow');
    expect((await open()).mcp.listTools(id)).toEqual([
      { name: 'list', description: '列出', permission: 'allow' },
      { name: 'write_file', description: '寫檔', permission: 'deny' },
    ]);
  });

  it('工具權限：個別設定、「全部工具」會蓋掉個別的', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ name: 'A', type: 'local', command: 'x' });
    mcp.setPermission(id, 'create_issue', 'allow');
    mcp.setPermission(id, 'delete_repo', 'deny');
    expect(mcp.configs([id])[0]?.permissions).toEqual({ create_issue: 'allow', delete_repo: 'deny' });
    // 任務可以預先允許的：權限是「詢問」的（沒設定的預設詢問，09 §34）；沒有這個伺服器的不算
    expect([mcp.asks(id, 'create_issue'), mcp.asks(id, 'delete_repo'), mcp.asks(id, 'list')]).toEqual([
      false,
      false,
      true,
    ]);
    expect(mcp.asks('nope', 'list')).toBe(false);
    mcp.setPermission(id, '*', 'ask');
    expect(mcp.configs([id])[0]?.permissions).toEqual({ '*': 'ask' });
    // 跟內建檔案工具重複的：預設拒絕、「全部工具」不管它們，個別改過的留著（UI-24）
    expect(mcp.asks(id, 'write_file')).toBe(false);
    mcp.setPermission(id, 'write_file', 'ask');
    mcp.setPermission(id, '*', 'allow');
    expect(mcp.configs([id])[0]?.permissions).toEqual({ write_file: 'ask', '*': 'allow' });
    expect(mcp.asks(id, 'write_file')).toBe(true);
    expect(() => mcp.setPermission(id, 'x', 'maybe' as never)).toThrow('權限');
  });

  it('個人檔案的開關：目前的個人檔案、所有個人檔案、刪除時全部移除', async () => {
    const { cfg } = await open();
    cfg.setMcpEnabled('mcp-1', true);
    cfg.setMcpEnabled('mcp-2', true);
    cfg.setMcpEnabled('mcp-2', false);
    expect(cfg.mcpEnabled()).toEqual(['mcp-1']);
    expect([...cfg.mcpEnabledAnywhere()]).toEqual(['mcp-1']);
    cfg.removeMcpEverywhere('mcp-1');
    expect(cfg.mcpEnabled()).toEqual([]);
  });
});

describe('MCP 伺服器的登入（OAuth，09 §13）', () => {
  const oauthServer = {
    name: 'Notion',
    type: 'url' as const,
    url: 'https://mcp.example.com/mcp',
    auth: 'oauth' as const,
  };

  it('在瀏覽器登入只適用於網址類型；用戶端 ID 存在 mcp.json（不是機密）', async () => {
    const { mcp } = await open();
    await expect(mcp.save({ name: 'x', type: 'local', command: 'npx', auth: 'oauth' })).rejects.toThrow('網址');
    const id = await mcp.save({ ...oauthServer, oauthClientId: ' client-123 ' });
    expect(mcp.list()[0]).toMatchObject({ id, auth: 'oauth', oauthClientId: 'client-123', secretNames: [] });
    expect(mcp.isOAuth(id)).toBe(true);
  });

  it('登入資料：一個「伺服器 × 個人檔案」一份、加密、交給 Agent 時只有有啟用的個人檔案；登出刪那一份', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c' });
    await mcp.saveAuth(id, 'work', { tokens: '{"access_token":"tok-WORK-1"}' });
    await mcp.saveAuth(id, 'home', { tokens: '{"access_token":"tok-HOME-1"}' });
    expect(fs.readFileSync(path.join(dir, 'secrets.bin')).includes('tok-WORK-1')).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8')).not.toContain('tok-');
    const again = (await open()).mcp;
    expect(again.configs([id], () => ['work'])[0]).toMatchObject({
      oauth: { clientId: 'c' },
      profiles: { work: { tokens: '{"access_token":"tok-WORK-1"}' } },
    });
    again.deleteAuth(id, 'work');
    expect(again.configs([id], () => ['work', 'home'])[0]?.profiles).toEqual({
      work: {},
      home: { tokens: '{"access_token":"tok-HOME-1"}' },
    });
  });

  it('刪個人檔案刪它的登入；刪伺服器刪全部；改成 API Key 或不需要時登入資料清掉', async () => {
    const { mcp } = await open();
    const a = await mcp.save({ ...oauthServer, oauthClientId: 'c' });
    const b = await mcp.save({ ...oauthServer, name: 'B', oauthClientId: 'c' });
    for (const id of [a, b]) for (const p of ['work', 'home']) await mcp.saveAuth(id, p, { tokens: `${id}-${p}` });
    mcp.deleteAuthForProfile('home');
    expect(mcp.configs([a], () => ['work', 'home'])[0]?.profiles).toEqual({
      work: { tokens: `${a}-work` },
      home: {},
    });
    mcp.delete(b);
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${b}:oauth:`);
    expect((await open()).mcp.configs([a], () => ['work'])[0]?.profiles.work).toEqual({ tokens: `${a}-work` });
    await mcp.save({ id: a, ...oauthServer, auth: 'key', secrets: { Authorization: 'Bearer x' } });
    expect(authOf(mcp.list()[0]!)).toBe('key');
    expect(mcp.list()[0]?.secretNames).toEqual(['Authorization']);
    expect(mcp.configs([a], () => ['work'])[0]?.oauth).toBeUndefined();
    await expect(mcp.saveAuth(a, 'work', {})).rejects.toThrow();
  });

  it('在瀏覽器登入的伺服器換成本機程式（沒給驗證方式）：存得進去，登入資料、用戶端密鑰都清掉', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c', oauthClientSecret: 'sec' });
    await mcp.saveAuth(id, 'work', { tokens: 'tok' });
    await mcp.save({ id, name: 'Notion', type: 'local', command: 'npx' });
    expect(mcp.list()[0]).toMatchObject({ type: 'local', secretNames: [] });
    expect(mcp.isOAuth(id)).toBe(false);
    expect(mcp.list()[0]).not.toHaveProperty('oauthClientId');
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${id}:`);
  });

  it('沒給驗證方式（修改時沒改驗證方式）：照原本的；改名稱不會清掉登入資料', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c' });
    await mcp.saveAuth(id, 'work', { tokens: 't' });
    await mcp.save({ id, name: 'Notion 2', type: 'url', url: oauthServer.url });
    expect(mcp.list()[0]).toMatchObject({ name: 'Notion 2', auth: 'oauth', oauthClientId: 'c' });
    expect(mcp.configs([id], () => ['work'])[0]?.profiles.work).toEqual({ tokens: 't' });
  });

  it('改了網址、用戶端 ID、用戶端密鑰：每個個人檔案的登入資料都清掉；只改名稱、重送同樣的不清（07 §7.2，2026-12-11）', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c', oauthClientSecret: 's' });
    const login = async () => {
      for (const p of ['work', 'home']) await mcp.saveAuth(id, p, { tokens: `tok-${p}` });
    };
    const profiles = () => mcp.configs([id], () => ['work', 'home'])[0]?.profiles;
    const loggedIn = { work: { tokens: 'tok-work' }, home: { tokens: 'tok-home' } };
    const cleared = { work: {}, home: {} };
    await login();
    // 不清：改名稱、重送同樣的網址／ID／密鑰
    await mcp.save({ id, ...oauthServer, name: 'Notion 2' });
    await mcp.save({ id, ...oauthServer, oauthClientId: 'c', oauthClientSecret: 's' });
    expect(profiles()).toEqual(loggedIn);
    // 清：網址、用戶端 ID、用戶端密鑰（換值、刪掉）各改一次
    for (const change of [
      { url: 'https://other.example.com/mcp' },
      { oauthClientId: 'c2' },
      { oauthClientSecret: 's2' },
      { oauthClientSecret: '' },
    ]) {
      await login();
      expect(profiles()).toEqual(loggedIn);
      await mcp.save({ id, ...oauthServer, ...change });
      expect(profiles(), JSON.stringify(change)).toEqual(cleared);
      // 改回原本的設定，下一輪從同一個狀態開始
      await mcp.save({ id, ...oauthServer, oauthClientId: 'c', oauthClientSecret: 's' });
    }
  });

  it('用戶端密鑰（2026-12-08）：加密、只能寫入；沒給不動、空字串刪掉；離開 oauth、刪伺服器時刪掉', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'g', oauthClientSecret: 'GOCSPX-SECRET9' });
    expect(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8')).not.toContain('GOCSPX-SECRET9');
    expect(fs.readFileSync(path.join(dir, 'secrets.bin')).includes('GOCSPX-SECRET9')).toBe(false);
    expect(JSON.stringify(mcp.list())).not.toContain('GOCSPX-SECRET9');
    expect(mcp.list()[0]).toMatchObject({ oauthClientSecret: true });
    expect((await open()).mcp.configs([id])[0]?.oauth).toMatchObject({ clientId: 'g', clientSecret: 'GOCSPX-SECRET9' });
    // 改名稱（沒給密鑰）不動
    await mcp.save({ id, ...oauthServer, name: 'Google' });
    expect(mcp.configs([id])[0]?.oauth?.clientSecret).toBe('GOCSPX-SECRET9');
    // 空字串刪掉
    await mcp.save({ id, ...oauthServer, oauthClientSecret: '' });
    expect(mcp.list()[0]?.oauthClientSecret).toBeUndefined();
    expect(mcp.configs([id])[0]?.oauth?.clientSecret).toBeUndefined();
    // 離開 oauth 刪掉
    await mcp.save({ id, ...oauthServer, oauthClientSecret: 's2' });
    await mcp.save({ id, ...oauthServer, auth: 'none' });
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${id}:client-secret`);
    // 刪伺服器刪掉
    const b = await mcp.save({ ...oauthServer, name: 'B', oauthClientSecret: 's3' });
    mcp.delete(b);
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${b}:client-secret`);
  });
});
