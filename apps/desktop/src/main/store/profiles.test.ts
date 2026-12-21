// 多個個人檔案的規則（10 §3、§4.1、§5.3；09 §8）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from './config.js';
import { SecretStore, type Crypto } from './secrets.js';

class FakeCrypto implements Crypto {
  async isAsyncEncryptionAvailable() {
    return true;
  }
  async encryptStringAsync(s: string) {
    return Buffer.from(s);
  }
  async decryptStringAsync(b: Buffer) {
    return { result: b.toString(), shouldReEncrypt: false };
  }
}

let dir: string;
const open = async () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), new FakeCrypto());
  await secrets.load();
  return new ConfigStore(dir, secrets);
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prof-'));
});

describe('個人檔案', () => {
  it('第一次啟動：「我的」，類型其他、藍色', async () => {
    const cfg = await open();
    expect(cfg.listProfiles()).toEqual([{ id: expect.any(String), name: '我的', type: 'other', color: 'blue' }]);
  });

  it('新增：模型複製目前的；授權資料夾、MCP 是空的；不會自動切換', async () => {
    const cfg = await open();
    const me = cfg.currentProfileId;
    cfg.addFolder('C:/Work');
    cfg.setMcpEnabled('mcp-1', true);
    (cfg as unknown as { current(): { model: unknown } }).current().model = {
      providerId: 'p',
      model: 'm',
      vision: true,
      reasoning: false,
    };
    const id = cfg.createProfile({ name: '私人', type: 'personal', color: 'green' });
    expect(cfg.currentProfileId).toBe(me);
    cfg.setCurrentProfile(id);
    expect(cfg.currentProfile()).toMatchObject({
      name: '私人',
      type: 'personal',
      color: 'green',
      model: { model: 'm', vision: true },
    });
    expect(cfg.folders()).toEqual([]);
    expect(cfg.mcpEnabled()).toEqual([]);
    expect(cfg.currentThread).toBeNull();
    // 兩邊互不影響
    cfg.addFolder('C:/Pictures');
    expect(cfg.folders(me)).toEqual(['C:/Work']);
  });

  it('新增時一起選模型和授權資料夾（UI-39）：模型要是有的提供者，可以不選；資料夾存在新的那個', async () => {
    const cfg = await open();
    const me = cfg.currentProfileId;
    const pid = await cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic', key: 'sk-ant-1' });
    expect(() =>
      cfg.createProfile({
        name: 'a',
        type: 'work',
        color: 'blue',
        model: { providerId: 'nope', model: 'm', vision: false, reasoning: false },
      }),
    ).toThrow('找不到這個提供者');
    const none = cfg.createProfile({ name: '空的', type: 'work', color: 'blue', model: null });
    const id = cfg.createProfile({
      name: '工作',
      type: 'work',
      color: 'blue',
      model: { providerId: pid, model: ' m2 ', vision: true, reasoning: false },
      folders: ['C:/Work'],
    });
    cfg.setCurrentProfile(none);
    expect(cfg.currentProfile().model).toBeNull();
    cfg.setCurrentProfile(id);
    expect(cfg.currentProfile().model).toEqual({ providerId: pid, model: 'm2', vision: true, reasoning: false });
    expect(cfg.folders()).toEqual(['C:/Work']);
    expect(cfg.folders(me)).toEqual([]);
  });

  it('名稱：不能空白、不能同名、最多 20 字；類型和強調色要是有的', async () => {
    const cfg = await open();
    expect(() => cfg.createProfile({ name: '  ', type: 'work', color: 'blue' })).toThrow('名稱不能空白');
    expect(() => cfg.createProfile({ name: '我的', type: 'work', color: 'blue' })).toThrow(
      '已經有叫「我的」的個人檔案',
    );
    expect(() => cfg.createProfile({ name: 'x'.repeat(21), type: 'work', color: 'blue' })).toThrow('最多 20 個字');
    expect(() => cfg.createProfile({ name: 'a', type: 'boss' as never, color: 'blue' })).toThrow('類型');
    expect(() => cfg.createProfile({ name: 'a', type: 'work', color: 'gold' as never })).toThrow('強調色');
    const id = cfg.createProfile({ name: '工作', type: 'work', color: 'blue' });
    expect(() => cfg.updateProfile({ id, name: '我的' })).toThrow('已經有');
    cfg.updateProfile({ id, name: ' 工作 ', color: 'teal', nickname: '王經理' });
    expect(cfg.listProfiles().find((p) => p.id === id)).toMatchObject({ name: '工作', color: 'teal' });
  });

  it('移除：只剩一個不行；刪的是目前的就切到剩下的第一個；重開後還在', async () => {
    const cfg = await open();
    const me = cfg.currentProfileId;
    expect(() => cfg.removeProfile(me)).toThrow('至少要保留一個個人檔案');
    const id = cfg.createProfile({ name: '私人', type: 'personal', color: 'pink' });
    cfg.setCurrentProfile(id);
    cfg.removeProfile(id);
    expect(cfg.currentProfileId).toBe(me);
    expect((await open()).listProfiles().map((p) => p.name)).toEqual(['我的']);
  });

  it('外觀：預設跟隨系統；改了會存', async () => {
    const cfg = await open();
    expect(cfg.getSettings().appearance).toBe('system');
    cfg.setAppearance('dark');
    expect((await open()).getSettings().appearance).toBe('dark');
    expect(() => cfg.setAppearance('pink' as never)).toThrow('外觀不正確');
  });
});
