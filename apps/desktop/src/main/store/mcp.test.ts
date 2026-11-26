// MCP 伺服器設定的測試（07 §7.2、08 §2）：mcp.json 不含機密；機密加密；權限；個人檔案的開關
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from './config.js';
import { McpStore } from './mcp.js';
import { SecretStore, type Crypto } from './secrets.js';

class FakeCrypto implements Crypto {
  isEncryptionAvailable() {
    return true;
  }
  encryptString(s: string) {
    return Buffer.from(Buffer.from(s).map((b) => b ^ 9));
  }
  decryptString(b: Buffer) {
    return Buffer.from(b.map((x) => x ^ 9)).toString();
  }
}

let dir: string;
const open = () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), new FakeCrypto());
  secrets.load();
  return { mcp: new McpStore(dir, secrets), cfg: new ConfigStore(dir, secrets) };
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
});

describe('MCP 伺服器設定', () => {
  it('機密不寫進 mcp.json、清單只有名稱；交給 Agent 的設定有解密後的值；重開後還在', () => {
    const { mcp } = open();
    const id = mcp.save({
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
    const again = open().mcp;
    expect(again.configs([id])[0]).toMatchObject({ command: 'npx', env: { GITHUB_TOKEN: 'ghp_SECRET123' } });
  });

  it('修改時沒給機密就不動；給了就整組換掉；刪除時機密一起刪', () => {
    const { mcp } = open();
    const id = mcp.save({
      name: 'A',
      type: 'url',
      url: 'https://example.com/mcp',
      secrets: { Authorization: 'Bearer x1' },
    });
    mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp' });
    expect(mcp.configs([id])[0]).toMatchObject({ name: 'A2', headers: { Authorization: 'Bearer x1' } });
    mcp.save({ id, name: 'A2', type: 'url', url: 'https://example.com/mcp', secrets: { 'X-Key': 'k2' } });
    expect(mcp.configs([id])[0]?.headers).toEqual({ 'X-Key': 'k2' });
    mcp.delete(id);
    expect(mcp.list()).toEqual([]);
    expect(mcp.secretValues()).toEqual([]);
  });

  it('檢查欄位：名稱、指令、網址', () => {
    const { mcp } = open();
    expect(() => mcp.save({ name: '', type: 'local', command: 'x' })).toThrow('名稱');
    expect(() => mcp.save({ name: 'a', type: 'local' })).toThrow('指令');
    expect(() => mcp.save({ name: 'a', type: 'url', url: 'ftp://x' })).toThrow('網址');
  });

  it('工具權限：個別設定、「全部工具」會蓋掉個別的', () => {
    const { mcp } = open();
    const id = mcp.save({ name: 'A', type: 'local', command: 'x' });
    mcp.setPermission(id, 'create_issue', 'allow');
    mcp.setPermission(id, 'delete_repo', 'deny');
    expect(mcp.configs([id])[0]?.permissions).toEqual({ create_issue: 'allow', delete_repo: 'deny' });
    mcp.setPermission(id, '*', 'ask');
    expect(mcp.configs([id])[0]?.permissions).toEqual({ '*': 'ask' });
    expect(() => mcp.setPermission(id, 'x', 'maybe' as never)).toThrow('權限');
  });

  it('個人檔案的開關：目前的個人檔案、所有個人檔案、刪除時全部移除', () => {
    const { cfg } = open();
    cfg.setMcpEnabled('mcp-1', true);
    cfg.setMcpEnabled('mcp-2', true);
    cfg.setMcpEnabled('mcp-2', false);
    expect(cfg.mcpEnabled()).toEqual(['mcp-1']);
    expect([...cfg.mcpEnabledAnywhere()]).toEqual(['mcp-1']);
    cfg.removeMcpEverywhere('mcp-1');
    expect(cfg.mcpEnabled()).toEqual([]);
  });
});
