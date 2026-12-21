// 設定和機密的測試（docs/08 §2、§5）：safeStorage 換成假的
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PERSONA, MAX_STEPS_DEFAULT } from '@projecta/shared';
import { ConfigStore } from './config.js';
import { takeBrokenFiles } from './json-file.js';
import { McpStore } from './mcp.js';
import { SecretStore, type Crypto } from './secrets.js';
import { TaskStore } from './tasks.js';

/** 假的 safeStorage：用「金鑰」做 XOR；金鑰換掉就解不開 */
class FakeCrypto implements Crypto {
  available = true;
  key = 7;
  encrypts = 0;
  async isAsyncEncryptionAvailable() {
    return this.available;
  }
  async encryptStringAsync(s: string) {
    this.encrypts++;
    return Buffer.concat([Buffer.from([this.key]), Buffer.from(s).map((b) => b ^ this.key)]);
  }
  async decryptStringAsync(b: Buffer) {
    if (b[0] !== this.key) throw new Error('bad key');
    return { result: Buffer.from(b.subarray(1).map((x) => x ^ this.key)).toString(), shouldReEncrypt: false };
  }
}

let dir: string;
let crypto: FakeCrypto;
const open = async () => {
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), crypto);
  const loaded = await secrets.load();
  return { secrets, loaded, cfg: new ConfigStore(dir, secrets) };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  crypto = new FakeCrypto();
  takeBrokenFiles();
});

describe('設定改了就通知（畫面重讀設定的唯一來源）', () => {
  it('每次存檔都通知；同一輪改好幾個檔只通知一次', async () => {
    const { cfg } = await open();
    await Promise.resolve();
    const changed = vi.fn();
    cfg.onChanged = changed;
    cfg.setAppearance('dark');
    cfg.setMaxSteps(30);
    cfg.createProfile({ name: '工作', type: 'work', color: 'green' });
    expect(changed).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
    cfg.setMaxSteps(40);
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('設定檔讀不出來（2026-12-11，08 §2）', () => {
  it('原檔改名留著、內容不變，用預設值開啟；之後存檔不會蓋掉它', async () => {
    const a = await open();
    const id = await a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic', key: 'sk-ant-1' });
    expect(takeBrokenFiles()).toEqual([]);
    // 兩個檔案壞掉（例如同步軟體寫壞）
    const bad = { 'profiles.json': '{"currentId": "p1", "profi', 'secrets.bin': '\u0000\u0001garbage' };
    for (const [f, text] of Object.entries(bad)) fs.writeFileSync(path.join(dir, f), text);

    const b = await open();
    const broken = takeBrokenFiles();
    expect(broken.map((x) => path.basename(x.file)).sort()).toEqual(['profiles.json', 'secrets.bin']);
    for (const x of broken) {
      expect(path.basename(x.kept)).toMatch(/^(profiles|secrets)\.壞掉-\d{8}-\d{6}\.(json|bin)$/);
      expect(fs.readFileSync(x.kept, 'utf8')).toBe(bad[path.basename(x.file) as keyof typeof bad]);
    }
    // 用預設值開啟：第一次啟動的「我的」；Key 讀不到
    expect(b.cfg.listProfiles().map((p) => p.name)).toEqual(['我的']);
    expect(b.cfg.listProviders()[0]).toMatchObject({ hasKey: false });
    // 之後存檔寫的是新檔，留著的不動
    await b.cfg.saveProvider({ id, kind: 'anthropic', name: 'Anthropic', key: 'sk-ant-2' });
    for (const x of broken)
      expect(fs.readFileSync(x.kept, 'utf8')).toBe(bad[path.basename(x.file) as keyof typeof bad]);
    expect(takeBrokenFiles()).toEqual([]);
  });

  it('讀得出來、但最外層不是該有的樣子（null、陣列、少了清單）：一樣改名留著、用預設值開啟，App 開得起來', async () => {
    const bad = {
      'profiles.json': 'null',
      'providers.json': '{"provider": []}',
      'settings.json': '[]',
      'mcp.json': '{"servers": {}}',
      'tasks.json': '{}',
      'secrets.bin': '"x"',
    };
    for (const [f, text] of Object.entries(bad)) fs.writeFileSync(path.join(dir, f), text);
    const { cfg, secrets } = await open();
    const mcp = new McpStore(dir, secrets);
    const tasks = new TaskStore(dir, () => false);
    const broken = takeBrokenFiles();
    expect(broken.map((x) => path.basename(x.file)).sort()).toEqual(Object.keys(bad).sort());
    for (const x of broken)
      expect(fs.readFileSync(x.kept, 'utf8')).toBe(bad[path.basename(x.file) as keyof typeof bad]);
    expect(cfg.listProfiles().map((p) => p.name)).toEqual(['我的']);
    expect(cfg.listProviders()).toEqual([]);
    expect(mcp.list()).toEqual([]);
    expect(tasks.listAll()).toEqual([]);
  });

  it('檔案不存在：照舊用預設值，不算讀不出來', async () => {
    const a = await open();
    expect(a.cfg.listProfiles().map((p) => p.name)).toEqual(['我的']);
    expect(takeBrokenFiles()).toEqual([]);
    expect(fs.readdirSync(dir).some((f) => f.includes('壞掉'))).toBe(false);
  });
});

describe('機密（secrets.bin）', () => {
  it('啟動時先暖機加密一次', async () => {
    await open();
    expect(crypto.encrypts).toBe(1);
  });

  it('Key 加密存檔，檔案裡沒有明文；重開後解得開', async () => {
    const a = await open();
    await a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic', key: 'sk-ant-SECRET-1234' });
    expect(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8')).not.toContain('SECRET');
    for (const f of ['providers.json', 'profiles.json', 'settings.json'])
      if (fs.existsSync(path.join(dir, f))) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain('SECRET');
    const b = await open();
    expect(b.cfg.listProviders()[0]).toMatchObject({ hasKey: true, keyNeedsReentry: false });
  });

  it('永久解不開：刪掉那一筆，提供者留著，標「需要重新輸入」；重新輸入後恢復', async () => {
    const a = await open();
    const id = await a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic', key: 'k1' });
    crypto.key = 9; // 金鑰換了（例如 App 資料夾被重設）
    const b = await open();
    expect(b.loaded.cleared).toEqual([`provider:${id}:key`]);
    expect(b.cfg.markClearedSecrets(b.loaded.cleared)).toEqual(['Anthropic']);
    expect(b.cfg.listProviders()[0]).toMatchObject({ id, hasKey: false, keyNeedsReentry: true });
    // 沒輸入新的 Key（例如只改名稱）：還是要重新輸入
    await b.cfg.saveProvider({ id, kind: 'anthropic', name: 'Anthropic' });
    expect(b.cfg.listProviders()[0]).toMatchObject({ keyNeedsReentry: true });
    await b.cfg.saveProvider({ id, kind: 'anthropic', name: 'Anthropic', key: 'k2' });
    expect(b.cfg.listProviders()[0]).toMatchObject({ hasKey: true, keyNeedsReentry: false });
  });

  it('暫時讀不到（加密功能不能用）：不刪', async () => {
    const a = await open();
    const id = await a.cfg.saveProvider({ kind: 'anthropic', name: 'Anthropic', key: 'k1' });
    crypto.available = false;
    const b = await open();
    expect(b.loaded).toEqual({ cleared: [], unavailable: true });
    expect(b.cfg.listProviders()[0]?.hasKey).toBe(true);
    // 測試連線沒填 Key：說加密不能用，不當成沒有 Key 照送（08F-18）
    expect(() => b.cfg.llmForTest({ id, kind: 'anthropic' })).toThrow('目前無法讀取系統的加密功能');
    expect(b.cfg.llmForTest({ id, kind: 'anthropic', key: 'typed' }).apiKey).toBe('typed');
    crypto.available = true;
    const c = await open();
    expect(c.secrets.get(`provider:${id}:key`)).toBe('k1');
  });
});

describe('設定（profiles、providers、settings）', () => {
  it('第一次啟動自動建立「我的」，重開還是同一個', async () => {
    const a = (await open()).cfg.currentProfile();
    expect(a).toMatchObject({ name: '我的', nickname: '', model: null });
    expect((await open()).cfg.currentProfile().id).toBe(a.id);
  });

  it('助理的資料夾（UI-34）：App 資料夾的 files/<個人檔案 ID>，只有英數字；改名不影響；碰得到的是它加授權資料夾', async () => {
    const { cfg } = await open();
    const me = cfg.currentProfile().id;
    expect(cfg.ownFolder()).toBe(path.join(dir, 'files', me));
    expect(path.basename(cfg.ownFolder())).toMatch(/^[a-z0-9-]+$/);
    const work = cfg.createProfile({ name: '工作:A/B.', nickname: '', type: 'work', color: 'blue' });
    expect(cfg.ownFolder(work)).toBe(path.join(dir, 'files', work));
    cfg.updateProfile({ id: me, name: '家裡' });
    expect(cfg.ownFolder(me)).toBe(path.join(dir, 'files', me));
    expect(cfg.fileRoots(me)).toEqual([cfg.ownFolder(me), ...cfg.folders(me)]);
  });

  it('授權資料夾：移除不在清單上的（已經移除了）說找不到（UI-35）', async () => {
    const { cfg } = await open();
    cfg.addFolder('C:\\a');
    cfg.removeFolder('C:\\a');
    expect(cfg.folders()).toEqual([]);
    expect(() => cfg.removeFolder('C:\\a')).toThrow('找不到這個資料夾');
  });

  it('還沒設定 LLM：chat 用的設定會被拒絕', async () => {
    const { cfg } = await open();
    expect(() => cfg.llmForChat()).toThrow('還沒設定 LLM');
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    cfg.setModel({ providerId: id, model: 'claude-x', vision: true, reasoning: false });
    expect(() => cfg.llmForChat()).toThrow('還沒設定 LLM'); // 已知的提供者沒有 Key
    await cfg.saveProvider({ id, kind: 'anthropic', name: 'A', key: 'k' });
    expect(cfg.llmForChat()).toMatchObject({ kind: 'anthropic', model: 'claude-x', apiKey: 'k', vision: true });
  });

  it('自訂網址：要填網址；Key 可以不填', async () => {
    const { cfg } = await open();
    await expect(cfg.saveProvider({ kind: 'openai-compatible', name: 'X' })).rejects.toThrow('請填網址');
    await expect(cfg.saveProvider({ kind: 'openai-compatible', name: 'X', url: 'ftp://x' })).rejects.toThrow(
      '要用 http:// 或 https:// 開頭',
    );
    const id = await cfg.saveProvider({
      kind: 'openai-compatible',
      name: '公司',
      url: 'http://h:8001/v1',
    });
    cfg.setModel({ providerId: id, model: 'gemma4-26b', vision: false, reasoning: false });
    expect(cfg.llmForChat()).toMatchObject({ url: 'http://h:8001/v1' });
    expect(cfg.llmForChat().apiKey).toBeUndefined();
  });

  it('上下文長度（2026-12-08）：存在模型選擇裡、交給 Agent；超出範圍或不是整數擋下；沒填就不帶', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'openai-compatible', name: '公司', url: 'http://h:8001/v1' });
    cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false, contextTokens: 131_072 });
    expect(cfg.llmForChat().contextTokens).toBe(131_072);
    expect(() =>
      cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false, contextTokens: 1_000 }),
    ).toThrow('上下文長度');
    expect(() =>
      cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false, contextTokens: 50_000.5 }),
    ).toThrow('上下文長度');
    cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false });
    expect(cfg.llmForChat().contextTokens).toBeUndefined();
  });

  it('伺服器回報的上下文長度：跟著儲存一起存；沒填時用它、自己填的優先；換網址就清掉', async () => {
    const { cfg } = await open();
    const base = { kind: 'openai-compatible', name: '公司', url: 'http://h:8001/v1' };
    // 不在模型清單裡的長度不收
    const id = await cfg.saveProvider({ ...base, models: ['g', 'h'], modelContext: { g: 131_072, x: 65_536 } });
    expect(cfg.listProviders()[0]?.modelContext).toEqual({ g: 131_072 });
    cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false });
    expect(cfg.llmForChat().contextTokens).toBe(131_072);
    cfg.setModel({ providerId: id, model: 'g', vision: false, reasoning: false, contextTokens: 65_536 });
    expect(cfg.llmForChat().contextTokens).toBe(65_536);
    cfg.setModel({ providerId: id, model: 'h', vision: false, reasoning: false });
    expect(cfg.llmForChat().contextTokens).toBeUndefined();
    // 只改名稱（沒有再測）：模型清單照舊
    await cfg.saveProvider({ ...base, id, name: '公司 2' });
    expect(cfg.listProviders()[0]).toMatchObject({ models: ['g', 'h'], modelContext: { g: 131_072 } });
    // 再測一次伺服器不回報了：舊的長度清掉
    await cfg.saveProvider({ ...base, id, models: ['g', 'h'] });
    expect(cfg.listProviders()[0]?.modelContext).toBeUndefined();
    await cfg.saveProvider({ ...base, id, models: ['g'], modelContext: { g: 131_072 } });
    await cfg.saveProvider({ ...base, id, url: 'http://h:9000/v1' });
    expect(cfg.listProviders()[0]).not.toHaveProperty('models');
    expect(cfg.listProviders()[0]?.modelContext).toBeUndefined();
  });

  it('有個人檔案正在使用的提供者不能刪除（清單上看得到誰在用）；刪不存在的提供者會說找不到', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    cfg.setModel({ providerId: id, model: 'm', vision: false, reasoning: false });
    expect(cfg.listProviders()[0]?.usedBy).toEqual(['我的']);
    expect(() => cfg.deleteProvider(id)).toThrow('「我的」正在使用這個提供者');
    expect(() => cfg.deleteProvider('provider-nope')).toThrow('找不到這個提供者');
  });

  it('換提供者種類（08F-4）：Key 清空、用它的個人檔案的模型清掉；同時給了新 Key 就用新的', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' });
    cfg.setModel({ providerId: id, model: 'claude-x', vision: false, reasoning: false });
    await cfg.saveProvider({ id, kind: 'openai', name: 'A' });
    expect(cfg.listProviders()[0]).toMatchObject({ hasKey: false, usedBy: [] });
    expect(cfg.currentProfile().model).toBeNull();
    await cfg.saveProvider({ id, kind: 'google', name: 'A', key: 'g' });
    expect(cfg.listProviders()[0]?.hasKey).toBe(true);
  });

  it('提供者的名稱（UI-35）：不能空白、最多 20 字、不能重複（自己不算）', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A' });
    await expect(cfg.saveProvider({ kind: 'openai', name: ' ' })).rejects.toThrow('名稱不能空白');
    await expect(cfg.saveProvider({ kind: 'openai', name: 'x'.repeat(21) })).rejects.toThrow('名稱最多 20 個字');
    await expect(cfg.saveProvider({ kind: 'openai', name: 'A' })).rejects.toThrow('已經有叫「A」的提供者');
    await cfg.saveProvider({ id, kind: 'anthropic', name: 'A' });
    expect(cfg.listProviders()).toHaveLength(1);
  });

  it('Key 存不進去（08F-5）：提供者沒有建立，再按一次也不會多一筆', async () => {
    const { cfg } = await open();
    crypto.available = false;
    await expect(cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' })).rejects.toThrow();
    await expect(cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' })).rejects.toThrow();
    crypto.available = true;
    expect(cfg.listProviders()).toEqual([]);
  });

  it('測試連線用畫面上填的（UI-35）：沒填 Key 用存著的（同一種提供者才用）；Ollama 的網址空白用預設', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' });
    expect(cfg.llmForTest({ id, kind: 'anthropic' })).toMatchObject({ apiKey: 'k', model: '' });
    expect(cfg.llmForTest({ id, kind: 'anthropic', key: 'new' }).apiKey).toBe('new');
    expect(cfg.llmForTest({ id, kind: 'openai' }).apiKey).toBeUndefined();
    expect(cfg.llmForTest({ kind: 'ollama' }).url).toBe('http://localhost:11434/v1');
    expect(() => cfg.llmForTest({ kind: 'openai-compatible', url: 'x' })).toThrow('要用 http://');
  });

  it('角色設定（UI-10）：每個個人檔案一份；空白或跟預設一樣＝還原預設（不留欄位）；最多 2,000 字；重開還在', async () => {
    const a = (await open()).cfg;
    const id = a.currentProfile().id;
    expect(a.currentProfile().persona).toBeUndefined();
    a.updateProfile({ id, persona: '  你是我的寫作教練。 ' });
    expect((await open()).cfg.currentProfile().persona).toBe('你是我的寫作教練。');
    expect(a.persona(id)).toBe('你是我的寫作教練。');
    expect(() => a.updateProfile({ id, persona: 'x'.repeat(2001) })).toThrow('2,000');
    a.updateProfile({ id, persona: DEFAULT_PERSONA });
    expect((await open()).cfg.currentProfile().persona).toBeUndefined();
    a.updateProfile({ id, persona: '別的' });
    a.updateProfile({ id, persona: '   ' });
    expect((await open()).cfg.persona(id)).toBeUndefined();
    // 別的個人檔案不受影響
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.updateProfile({ id: other, persona: '私人的角色' });
    expect((await open()).cfg.persona(id)).toBeUndefined();
    expect((await open()).cfg.persona(other)).toBe('私人的角色');
  });

  it('稱呼、目前的對話、設定精靈完成、步數上限都會存檔', async () => {
    const a = (await open()).cfg;
    a.updateProfile({ id: a.currentProfile().id, nickname: '  小明 ' });
    a.setCurrentThread('thread-1');
    a.finishOnboarding();
    expect(() => a.setMaxSteps(51)).toThrow('步數上限要在');
    a.setMaxSteps(30);
    const b = (await open()).cfg;
    expect(b.currentProfile().nickname).toBe('小明');
    expect(b.currentThread).toBe('thread-1');
    expect(b.getSettings()).toEqual({
      maxSteps: 30,
      onboarded: true,
      appearance: 'system',
      launchAtLogin: false,
    });
    // 設定檔被改成範圍外：用預設（全面檢查 02-29）
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ...b.getSettings(), maxSteps: 999 }));
    expect((await open()).cfg.getSettings().maxSteps).toBe(MAX_STEPS_DEFAULT);
  });

  it('助理的名字（UI-10）：每個個人檔案一個；前後空白拿掉、超過 20 字擋下、空白＝沒取（不留欄位）；重開還在', async () => {
    const a = (await open()).cfg;
    const id = a.currentProfile().id;
    expect(a.assistantName(id)).toBe('');
    a.updateProfile({ id, assistantName: '  小球 ' });
    expect((await open()).cfg.currentProfile().assistantName).toBe('小球');
    expect(() => a.updateProfile({ id, assistantName: '一二三四五六七八九十一二三四五六七八九十多' })).toThrow(
      '助理的名字最多 20 個字',
    );
    expect((await open()).cfg.assistantName(id)).toBe('小球');
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.updateProfile({ id: other, assistantName: '小筆' });
    a.updateProfile({ id, assistantName: '  ' });
    const b = (await open()).cfg;
    expect(b.assistantName(id)).toBe('');
    expect(b.currentProfile().assistantName).toBeUndefined();
    expect(b.assistantName(other)).toBe('小筆');
  });

  it('懸浮球的造型（09 §22）：預設白球；換過去後重開還在；再換回白球不留欄位', async () => {
    const a = (await open()).cfg;
    expect(a.ballSkin()).toBe('ball');
    expect(a.toggleBallSkin('xiaoai')).toBe('xiaoai');
    const b = (await open()).cfg;
    expect(b.ballSkin()).toBe('xiaoai');
    expect(b.toggleBallSkin('xiaoai')).toBe('ball');
    expect((await open()).cfg.currentProfile()).not.toHaveProperty('ballSkin');
  });

  it('其他造型：打別的角色的那句話直接換過去，同一句再打一次回白球；重開還在', async () => {
    const a = (await open()).cfg;
    expect(a.toggleBallSkin('halo')).toBe('halo');
    const b = (await open()).cfg;
    expect(b.ballSkin()).toBe('halo');
    expect(b.toggleBallSkin('halo-alt')).toBe('halo-alt');
    expect(b.toggleBallSkin('xiaoai')).toBe('xiaoai');
    expect(b.toggleBallSkin('halo')).toBe('halo');
    expect(b.toggleBallSkin('halo')).toBe('ball');
    expect((await open()).cfg.ballSkin()).toBe('ball');
    expect(() => b.toggleBallSkin('ball')).toThrow();
    // 名字的格式不對（有沒有這個造型由 handler 看造型包）
    expect(() => b.toggleBallSkin('Nope!')).toThrow();
    expect(() => b.toggleBallSkin('../x')).toThrow();
  });

  it('解開的造型（09 §22）：切換過的都記著（換回白球也留著）', async () => {
    const a = (await open()).cfg;
    expect(a.getSettings().unlockedSkins).toBeUndefined();
    a.toggleBallSkin('halo');
    a.toggleBallSkin('xiaoai');
    a.toggleBallSkin('xiaoai');
    expect((await open()).cfg.getSettings().unlockedSkins).toEqual(['halo', 'xiaoai']);
  });

  it('每個個人檔案一個造型（2026-12-03）：切換個人檔案就換；新的個人檔案是白球；解開的所有個人檔案共用', async () => {
    const a = (await open()).cfg;
    const id = a.currentProfile().id;
    a.toggleBallSkin('halo');
    const other = a.createProfile({ name: '私人', type: 'other', color: 'blue' });
    a.setCurrentProfile(other);
    expect(a.ballSkin()).toBe('ball');
    // 另一個個人檔案解開的，回到原本的也算解開
    a.toggleBallSkin('xiaoai');
    const b = (await open()).cfg;
    expect(b.ballSkin()).toBe('xiaoai');
    expect(b.getSettings().unlockedSkins).toEqual(['halo', 'xiaoai']);
    b.setCurrentProfile(id);
    expect(b.ballSkin()).toBe('halo');
    // 刪掉目前的個人檔案：換成剩下那個的造型
    b.setCurrentProfile(other);
    b.removeProfile(other);
    expect(b.ballSkin()).toBe('halo');
  });

  it('設定頁的造型區（09 §22）：直接選（白球不留欄位）', async () => {
    const a = (await open()).cfg;
    expect(a.setBallSkin('halo')).toBe('halo');
    expect(a.setBallSkin('ball')).toBe('ball');
    expect(a.currentProfile()).not.toHaveProperty('ballSkin');
    expect(() => a.setBallSkin('Nope!')).toThrow();
  });
});

describe('Skill 的啟用（07 §5.9：共用、每個個人檔案自己啟用）', () => {
  it('啟用、停用只影響那個個人檔案；刪除 Skill 時所有個人檔案一起移除；重開還在', async () => {
    const { cfg } = await open();
    const a = cfg.currentProfileId;
    const b = cfg.createProfile({ name: '私人', type: 'personal', color: 'green' } as never);
    cfg.setSkillEnabled('skill-aaaa', true);
    cfg.setSkillEnabled('skill-bbbb', true);
    cfg.setSkillEnabled('skill-aaaa', true, b);
    expect(cfg.skillsEnabled()).toEqual(['skill-aaaa', 'skill-bbbb']);
    expect(cfg.skillsEnabled(b)).toEqual(['skill-aaaa']);
    cfg.setSkillEnabled('skill-bbbb', false);
    cfg.removeSkillEverywhere('skill-aaaa');
    expect((await open()).cfg.skillsEnabled(a)).toEqual([]);
    expect((await open()).cfg.skillsEnabled(b)).toEqual([]);
  });
});
