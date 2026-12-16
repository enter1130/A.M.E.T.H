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

  it('修改時沒給機密就不動；給了就整組換掉；刪除時機密一起刪', async () => {
    const { mcp } = await open();
    const id = await mcp.save({
      name: 'A',
      type: 'url',
      url: 'https://example.com/mcp',
      secrets: { Authorization: 'Bearer x1' },
    });
    await mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp' });
    expect(mcp.configs([id])[0]).toMatchObject({ name: 'A2', headers: { Authorization: 'Bearer x1' } });
    await mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp', secrets: { 'X-Key': 'k2' } });
    expect(mcp.configs([id])[0]?.headers).toEqual({ 'X-Key': 'k2' });
    mcp.delete(id);
    expect(mcp.list()).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${id}:`);
  });

  it('檢查欄位：名稱、指令、網址', async () => {
    const { mcp } = await open();
    await expect(mcp.save({ name: '', type: 'local', command: 'x' })).rejects.toThrow('名稱');
    await expect(mcp.save({ name: 'a', type: 'local' })).rejects.toThrow('指令');
    await expect(mcp.save({ name: 'a', type: 'url', url: 'ftp://x' })).rejects.toThrow('網址');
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
    expect(again.configs([id], () => ['work'])[0]?.oauth).toEqual({
      clientId: 'c',
      profiles: { work: { tokens: '{"access_token":"tok-WORK-1"}' } },
    });
    again.deleteAuth(id, 'work');
    expect(again.configs([id], () => ['work', 'home'])[0]?.oauth?.profiles).toEqual({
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
    expect(mcp.configs([a], () => ['work', 'home'])[0]?.oauth?.profiles).toEqual({
      work: { tokens: `${a}-work` },
      home: {},
    });
    mcp.delete(b);
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain(`mcp:${b}:oauth:`);
    expect((await open()).mcp.configs([a], () => ['work'])[0]?.oauth?.profiles.work).toEqual({ tokens: `${a}-work` });
    await mcp.save({ id: a, ...oauthServer, auth: 'key', secrets: { Authorization: 'Bearer x' } });
    expect(authOf(mcp.list()[0]!)).toBe('key');
    expect(mcp.list()[0]?.secretNames).toEqual(['Authorization']);
    expect(mcp.configs([a], () => ['work'])[0]?.oauth).toBeUndefined();
    await expect(mcp.saveAuth(a, 'work', {})).rejects.toThrow();
  });

  it('沒給驗證方式（修改時沒改驗證方式）：照原本的；改名稱不會清掉登入資料', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c' });
    await mcp.saveAuth(id, 'work', { tokens: 't' });
    await mcp.save({ id, name: 'Notion 2', type: 'url', url: oauthServer.url });
    expect(mcp.list()[0]).toMatchObject({ name: 'Notion 2', auth: 'oauth', oauthClientId: 'c' });
    expect(mcp.configs([id], () => ['work'])[0]?.oauth?.profiles.work).toEqual({ tokens: 't' });
  });

  it('改了網址、用戶端 ID、用戶端密鑰：每個個人檔案的登入資料都清掉；只改名稱、重送同樣的不清（07 §7.2，2026-12-11）', async () => {
    const { mcp } = await open();
    const id = await mcp.save({ ...oauthServer, oauthClientId: 'c', oauthClientSecret: 's' });
    const login = async () => {
      for (const p of ['work', 'home']) await mcp.saveAuth(id, p, { tokens: `tok-${p}` });
    };
    const profiles = () => mcp.configs([id], () => ['work', 'home'])[0]?.oauth?.profiles;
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
