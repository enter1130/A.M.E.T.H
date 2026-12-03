// 設定和機密的測試（docs/08 §2、§5）：safeStorage 換成假的
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PERSONA } from '@projecta/shared';
import { ConfigStore } from './config.js';
import { SecretStore, type Crypto } from './secrets.js';

/** 假的 safeStorage：用「金鑰」做 XOR；金鑰換掉就解不開 */
class FakeCrypto implements Crypto {
  available = true;
  key = 7;
  encrypts = 0;
  isEncryptionAvailable() {
    return this.available;
  }
  encryptString(s: string) {
    this.encrypts++;
    return Buffer.concat([Buffer.from([this.key]), Buffer.from(s).map((b) => b ^ this.key)]);
  }
  decryptString(b: Buffer) {
    if (b[0] !== this.key) throw new Error('bad key');
    return Buffer.from(b.subarray(1).map((x) => x ^ this.key)).toString();
  }
}

let dir: string;
let crypto: FakeCrypto;
const open = () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), crypto);
  const loaded = secrets.load();
  return { secrets, loaded, cfg: new ConfigStore(dir, secrets) };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  crypto = new FakeCrypto();
});

describe('機密（secrets.bin）', () => {
  it('啟動時先暖機加密一次', () => {
    open();
    expect(crypto.encrypts).toBe(1);
  });

  it('Key 加密存檔，檔案裡沒有明文；重開後解得開', () => {
    const a = open();
    const id = a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic' });
    a.cfg.setApiKey(id, 'sk-ant-SECRET-1234');
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain('SECRET');
    for (const f of ['providers.json', 'profiles.json', 'settings.json'])
      if (fs.existsSync(path.join(dir, f))) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain('SECRET');
    const b = open();
    expect(b.cfg.listProviders()[0]).toMatchObject({ hasKey: true, keyNeedsReentry: false });
  });

  it('永久解不開：刪掉那一筆，提供者留著，標「需要重新輸入」；重新輸入後恢復', () => {
    const a = open();
    const id = a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic' });
    a.cfg.setApiKey(id, 'k1');
    crypto.key = 9; // 金鑰換了（例如 App 資料夾被重設）
    const b = open();
    expect(b.loaded.cleared).toEqual([`provider:${id}:key`]);
    expect(b.cfg.markClearedSecrets(b.loaded.cleared)).toEqual(['Anthropic']);
    expect(b.cfg.listProviders()[0]).toMatchObject({ id, hasKey: false, keyNeedsReentry: true });
    b.cfg.setApiKey(id, 'k2');
    expect(b.cfg.listProviders()[0]).toMatchObject({ hasKey: true, keyNeedsReentry: false });
  });

  it('暫時讀不到（加密功能不能用）：不刪', () => {
    const a = open();
    const id = a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic' });
    a.cfg.setApiKey(id, 'k1');
    crypto.available = false;
    const b = open();
    expect(b.loaded).toEqual({ cleared: [], unavailable: true });
    expect(b.cfg.listProviders()[0]?.hasKey).toBe(true);
    crypto.available = true;
    const c = open();
    expect(c.secrets.get(`provider:${id}:key`)).toBe('k1');
  });
});

describe('設定（profiles、providers、settings）', () => {
  it('第一次啟動自動建立「我的」，重開還是同一個', () => {
    const a = open().cfg.currentProfile();
    expect(a).toMatchObject({ name: '我的', nickname: '', model: null });
    expect(open().cfg.currentProfile().id).toBe(a.id);
  });

  it('還沒設定 LLM：chat 用的設定會被拒絕', () => {
    const { cfg } = open();
    expect(() => cfg.llmForChat()).toThrow('還沒設定 LLM');
    const id = cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    cfg.setModel({ providerId: id, model: 'claude-x', vision: true, reasoning: false });
    expect(() => cfg.llmForChat()).toThrow('還沒設定 LLM'); // 已知的提供者沒有 Key
    cfg.setApiKey(id, 'k');
    expect(cfg.llmForChat()).toMatchObject({ kind: 'anthropic', model: 'claude-x', apiKey: 'k', vision: true });
  });

  it('自訂網址：要填網址；Key 可以不填；標頭加密、只能寫入', () => {
    const { cfg } = open();
    expect(() => cfg.saveProvider({ kind: 'openai-compatible', name: 'X' })).toThrow('請填網址');
    expect(() => cfg.saveProvider({ kind: 'openai-compatible', name: 'X', url: 'ftp://x' })).toThrow('網址格式');
    const id = cfg.saveProvider({
      kind: 'openai-compatible',
      name: '公司',
      url: 'http://h:8001/v1',
      headers: { 'X-Token': 'tok-1' },
    });
    cfg.setModel({ providerId: id, model: 'gemma4-26b', vision: false, reasoning: false });
    expect(cfg.llmForChat()).toMatchObject({ url: 'http://h:8001/v1', headers: { 'X-Token': 'tok-1' } });
    expect(cfg.llmForChat().apiKey).toBeUndefined();
    expect(cfg.listProviders()[0]).toMatchObject({ hasHeaders: true });
    expect(JSON.stringify(cfg.listProviders())).not.toContain('tok-1');
    expect(fs.readFileSync(path.join(dir, 'providers.json'), 'utf8')).not.toContain('tok-1');
  });

  it('有個人檔案正在使用的提供者不能刪除', () => {
    const { cfg } = open();
    const id = cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    cfg.setModel({ providerId: id, model: 'm', vision: false, reasoning: false });
    expect(() => cfg.deleteProvider(id)).toThrow('正在使用');
  });

  it('換提供者種類時 Key 清空', () => {
    const { cfg } = open();
    const id = cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    cfg.setApiKey(id, 'k');
    cfg.saveProvider({ id, kind: 'openai', name: 'A' });
    expect(cfg.listProviders()[0]?.hasKey).toBe(false);
  });

  it('角色設定（UI-10）：每個個人檔案一份；空白或跟預設一樣＝還原預設（不留欄位）；最多 2,000 字；重開還在', () => {
    const a = open().cfg;
    const id = a.currentProfile().id;
    expect(a.currentProfile().persona).toBeUndefined();
    a.updateProfile({ id, persona: '  你是我的寫作教練。 ' });
    expect(open().cfg.currentProfile().persona).toBe('你是我的寫作教練。');
    expect(a.persona(id)).toBe('你是我的寫作教練。');
    expect(() => a.updateProfile({ id, persona: 'x'.repeat(2001) })).toThrow('2,000');
    a.updateProfile({ id, persona: DEFAULT_PERSONA });
    expect(open().cfg.currentProfile().persona).toBeUndefined();
    a.updateProfile({ id, persona: '別的' });
    a.updateProfile({ id, persona: '   ' });
    expect(open().cfg.persona(id)).toBeUndefined();
    // 別的個人檔案不受影響
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.updateProfile({ id: other, persona: '私人的角色' });
    expect(open().cfg.persona(id)).toBeUndefined();
    expect(open().cfg.persona(other)).toBe('私人的角色');
  });

  it('稱呼、目前的對話、設定精靈完成、步數上限都會存檔', () => {
    const a = open().cfg;
    a.updateProfile({ id: a.currentProfile().id, nickname: '  小明 ' });
    a.setCurrentThread('thread-1');
    a.finishOnboarding();
    expect(() => a.setMaxSteps(51)).toThrow('超出範圍');
    a.setMaxSteps(30);
    const b = open().cfg;
    expect(b.currentProfile().nickname).toBe('小明');
    expect(b.currentThread).toBe('thread-1');
    expect(b.getSettings()).toEqual({
      maxSteps: 30,
      onboarded: true,
      appearance: 'system',
      launchAtLogin: false,
    });
  });

  it('助理的名字（UI-10）：每個個人檔案一個；前後空白拿掉、最多 20 字、空白＝沒取（不留欄位）；重開還在', () => {
    const a = open().cfg;
    const id = a.currentProfile().id;
    expect(a.assistantName(id)).toBe('');
    a.updateProfile({ id, assistantName: '  小球 ' });
    expect(open().cfg.currentProfile().assistantName).toBe('小球');
    a.updateProfile({ id, assistantName: '一二三四五六七八九十一二三四五六七八九十多' });
    expect(open().cfg.assistantName(id)).toHaveLength(20);
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.updateProfile({ id: other, assistantName: '小筆' });
    a.updateProfile({ id, assistantName: '  ' });
    const b = open().cfg;
    expect(b.assistantName(id)).toBe('');
    expect(b.currentProfile().assistantName).toBeUndefined();
    expect(b.assistantName(other)).toBe('小筆');
  });

  it('助理的名字以前是共用設定：舊的帶入每個還沒有名字的個人檔案，共用設定不再留（2026-12-03）', () => {
    const a = open().cfg;
    const id = a.currentProfile().id;
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.updateProfile({ id: other, assistantName: '小筆' });
    // 舊版的 settings.json：有共用的 assistantName
    const f = path.join(dir, 'settings.json');
    const old = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>) : {};
    fs.writeFileSync(f, JSON.stringify({ ...old, assistantName: ' 小球 ' }));
    const b = open().cfg;
    expect(b.assistantName(id)).toBe('小球');
    expect(b.assistantName(other)).toBe('小筆');
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).not.toHaveProperty('assistantName');
    expect(b.getSettings()).not.toHaveProperty('assistantName');
  });

  it('懸浮球的造型（09 §22）：預設白球；換過去後重開還在；再換回白球不留欄位', () => {
    const a = open().cfg;
    expect(a.ballSkin()).toBe('ball');
    expect(a.toggleBallSkin('xiaoai')).toBe('xiaoai');
    const b = open().cfg;
    expect(b.ballSkin()).toBe('xiaoai');
    expect(b.toggleBallSkin('xiaoai')).toBe('ball');
    expect(open().cfg.currentProfile()).not.toHaveProperty('ballSkin');
  });

  it('其他造型：打別的角色的那句話直接換過去，同一句再打一次回白球；重開還在', () => {
    const a = open().cfg;
    expect(a.toggleBallSkin('halo')).toBe('halo');
    const b = open().cfg;
    expect(b.ballSkin()).toBe('halo');
    expect(b.toggleBallSkin('halo-alt')).toBe('halo-alt');
    expect(b.toggleBallSkin('xiaoai')).toBe('xiaoai');
    expect(b.toggleBallSkin('halo')).toBe('halo');
    expect(b.toggleBallSkin('halo')).toBe('ball');
    expect(open().cfg.ballSkin()).toBe('ball');
    expect(() => b.toggleBallSkin('ball')).toThrow();
    // 名字的格式不對（有沒有這個造型由 handler 看造型包）
    expect(() => b.toggleBallSkin('Nope!')).toThrow();
    expect(() => b.toggleBallSkin('../x')).toThrow();
  });

  it('解開的造型（09 §22）：切換過的都記著（換回白球也留著）；舊設定檔裡正在用的算解開的', () => {
    const a = open().cfg;
    expect(a.getSettings().unlockedSkins).toBeUndefined();
    a.toggleBallSkin('halo');
    a.toggleBallSkin('xiaoai');
    a.toggleBallSkin('xiaoai');
    expect(open().cfg.getSettings().unlockedSkins).toEqual(['halo', 'xiaoai']);
    // 這個欄位出現以前就換過造型的設定檔
    const f = path.join(dir, 'settings.json');
    const old = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(f, JSON.stringify({ ...old, ballSkin: 'halo-alt', unlockedSkins: undefined }));
    expect(open().cfg.getSettings().unlockedSkins).toEqual(['halo-alt']);
  });

  it('每個個人檔案一個造型（2026-12-03）：切換個人檔案就換；新的個人檔案是白球；解開的所有個人檔案共用', () => {
    const a = open().cfg;
    const id = a.currentProfile().id;
    a.toggleBallSkin('halo');
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.setCurrentProfile(other);
    expect(a.ballSkin()).toBe('ball');
    // 另一個個人檔案解開的，回到原本的也算解開
    a.toggleBallSkin('xiaoai');
    const b = open().cfg;
    expect(b.ballSkin()).toBe('xiaoai');
    expect(b.getSettings().unlockedSkins).toEqual(['halo', 'xiaoai']);
    b.setCurrentProfile(id);
    expect(b.ballSkin()).toBe('halo');
    // 刪掉目前的個人檔案：換成剩下那個的造型
    b.setCurrentProfile(other);
    b.removeProfile(other);
    expect(b.ballSkin()).toBe('halo');
  });

  it('造型以前是共用設定：舊版正在用的帶入每個還沒選的個人檔案，共用設定不再留（2026-12-03）', () => {
    const a = open().cfg;
    const id = a.currentProfile().id;
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.setCurrentProfile(other);
    a.setBallSkin('xiaoai');
    a.setCurrentProfile(id);
    // 舊版的 settings.json：有共用的 ballSkin
    const f = path.join(dir, 'settings.json');
    const old = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>) : {};
    fs.writeFileSync(f, JSON.stringify({ ...old, ballSkin: 'halo' }));
    const b = open().cfg;
    expect(b.ballSkin()).toBe('halo');
    expect(b.getSettings().unlockedSkins).toContain('halo');
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).not.toHaveProperty('ballSkin');
    b.setCurrentProfile(other);
    expect(b.ballSkin()).toBe('xiaoai');
  });

  it('設定頁的造型區（09 §22）：直接選（白球不留欄位）', () => {
    const a = open().cfg;
    expect(a.setBallSkin('halo')).toBe('halo');
    expect(a.setBallSkin('ball')).toBe('ball');
    expect(a.currentProfile()).not.toHaveProperty('ballSkin');
    expect(() => a.setBallSkin('Nope!')).toThrow();
  });

  it('舊版記著的「解開時打的那句」（skinLabels）：啟動時清掉，原文不留（2026-12-03 名字改寫在造型包）', () => {
    open();
    const f = path.join(dir, 'settings.json');
    const old = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>) : {};
    fs.writeFileSync(f, JSON.stringify({ ...old, skinLabels: { xiaoai: '那句話' } }));
    const b = open().cfg;
    expect(b.getSettings()).not.toHaveProperty('skinLabels');
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).not.toHaveProperty('skinLabels');
  });
});

describe('電腦使用習慣的設定（09 §16）', () => {
  it('預設沒有；打開後記住；關鍵字去重、去空白；重開還在', () => {
    const { cfg } = open();
    expect(cfg.getSettings().activity).toBeUndefined();
    const pid = cfg.currentProfileId;
    const a = cfg.setActivity({ enabled: true, profileId: pid, keywords: [' LINE ', 'LINE', '', '薪資'] });
    expect(a).toEqual({ enabled: true, profileId: pid, time: '18:00', keywords: ['LINE', '薪資'] });
    expect(open().cfg.getSettings().activity).toEqual(a);
  });
  it('不存在的個人檔案、不在選項裡的時間：拒絕', () => {
    const { cfg } = open();
    expect(() => cfg.setActivity({ profileId: 'nope' })).toThrow('找不到這個個人檔案');
    expect(() => cfg.setActivity({ time: '03:00' })).toThrow('時間不正確');
  });
});

describe('Skill 的啟用（07 §5.9：共用、每個個人檔案自己啟用）', () => {
  it('啟用、停用只影響那個個人檔案；刪除 Skill 時所有個人檔案一起移除；重開還在', () => {
    const { cfg } = open();
    const a = cfg.currentProfileId;
    const b = cfg.createProfile({ name: '私人', type: 'personal', color: 'green' } as never);
    cfg.setSkillEnabled('skill-aaaa', true);
    cfg.setSkillEnabled('skill-bbbb', true);
    cfg.setSkillEnabled('skill-aaaa', true, b);
    expect(cfg.skillsEnabled()).toEqual(['skill-aaaa', 'skill-bbbb']);
    expect(cfg.skillsEnabled(b)).toEqual(['skill-aaaa']);
    cfg.setSkillEnabled('skill-bbbb', false);
    cfg.removeSkillEverywhere('skill-aaaa');
    expect(open().cfg.skillsEnabled(a)).toEqual([]);
    expect(open().cfg.skillsEnabled(b)).toEqual([]);
  });
});
