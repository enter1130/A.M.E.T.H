// Main 保管的設定（docs/08 §2）：profiles.json、providers.json、settings.json，機密在 SecretStore
// 第一次啟動自動建立「我的」；可以有多個個人檔案（10 §3）
import path from 'node:path';
import {
  ACTIVITY_KEYWORD_LEN,
  ACTIVITY_KEYWORDS_MAX,
  ACTIVITY_TIMES,
  type ActivitySettings,
  ACCENT_COLORS,
  isCustomKind,
  PROFILE_NAME_MAX,
  DEFAULT_PERSONA,
  PERSONA_MAX,
  PROFILE_TYPES,
  type AccentColor,
  type Appearance,
  type BallSkin,
  type ProfileInput,
  type ProfileSummary,
  type ProfileType,
  MAX_STEPS_DEFAULT,
  MAX_STEPS_RANGE,
  type AppSettings,
  type LlmConfig,
  type ModelChoice,
  type Profile,
  type ProfileUpdate,
  type ProviderInfo,
  type ProviderInput,
} from '@projecta/shared';
import { readJson, writeJson } from './json-file.js';
import type { SecretStore } from './secrets.js';

interface StoredProfile extends Profile {
  /** 目前的對話（03 §7）；null ＝ 新對話 */
  currentThread: string | null;
  /** 授權的資料夾（07 §3.3，每個個人檔案一份；真正的位置） */
  folders?: string[];
  /** 啟用的 MCP 伺服器 ID（07 §7.2：伺服器共用，每個個人檔案用開關選） */
  mcpServers?: string[];
  /** 啟用的 Skill（內部名稱，07 §5.9：Skill 共用、每個個人檔案自己啟用） */
  skills?: string[];
}
interface ProfilesFile {
  currentId: string;
  profiles: StoredProfile[];
}
interface StoredProvider {
  id: string;
  kind: string;
  name: string;
  url?: string;
  /** Key 解不開，已清除，要重新輸入（08 §5） */
  keyNeedsReentry?: boolean;
  /** 自訂網址：上次測試連線查到的伺服器模型 */
  serverModels?: string[];
}

/** 使用者看得懂的錯誤（例如「還沒設定 LLM」），畫面直接顯示 message */
export class UserError extends Error {}

const keyName = (id: string) => `provider:${id}:key`;
const headersName = (id: string) => `provider:${id}:headers`;
const newId = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;

export class ConfigStore {
  private profiles: ProfilesFile;
  private providers: StoredProvider[];
  private settings: AppSettings;
  private readonly f: { profiles: string; providers: string; settings: string };

  constructor(
    dir: string,
    private readonly secrets: SecretStore,
  ) {
    this.f = {
      profiles: path.join(dir, 'profiles.json'),
      providers: path.join(dir, 'providers.json'),
      settings: path.join(dir, 'settings.json'),
    };
    this.profiles = readJson<ProfilesFile>(this.f.profiles, { currentId: '', profiles: [] });
    // 第一次啟動：自動建立「我的」（10 §5.3）
    if (!this.profiles.profiles.length) {
      const id = newId('profile');
      this.profiles = {
        currentId: id,
        profiles: [{ id, name: '我的', nickname: '', type: 'other', color: 'blue', model: null, currentThread: null }],
      };
      writeJson(this.f.profiles, this.profiles);
    }
    // 第 4 階段以前建立的個人檔案沒有類型和強調色：補上預設（其他、藍，10 §5.3）
    for (const p of this.profiles.profiles) {
      p.type ??= 'other';
      p.color ??= 'blue';
    }
    this.providers = readJson<{ providers: StoredProvider[] }>(this.f.providers, { providers: [] }).providers;
    const s = readJson<Partial<AppSettings>>(this.f.settings, {});
    // 舊版放在共用設定的欄位（2026-12-03 起每個個人檔案一個）：下面帶入個人檔案
    const legacySkin = (s as { ballSkin?: unknown }).ballSkin;
    this.settings = {
      maxSteps: s.maxSteps ?? MAX_STEPS_DEFAULT,
      onboarded: s.onboarded ?? false,
      appearance: APPEARANCES.includes(s.appearance as Appearance) ? (s.appearance as Appearance) : 'system',
      launchAtLogin: s.launchAtLogin === true,
      ...(s.ballHidden ? { ballHidden: true } : {}),
      ...(s.ballPosition && Number.isFinite(s.ballPosition.x) && Number.isFinite(s.ballPosition.y)
        ? { ballPosition: { x: s.ballPosition.x, y: s.ballPosition.y } }
        : {}),
      ...(s.activity ? { activity: cleanActivity(s.activity) } : {}),
      // 解開的造型（09 §22，所有個人檔案共用）：舊版正在用的一定算解開（這個欄位出現以前就換過的）
      ...(() => {
        const u = [
          ...new Set([...(Array.isArray(s.unlockedSkins) ? s.unlockedSkins : []), legacySkin].filter(isSkinId)),
        ];
        return u.length ? { unlockedSkins: u } : {};
      })(),
    };
    // 助理的名字以前是共用設定（2026-12-03 起每個個人檔案一個，UI-10）：舊的帶入每個還沒有名字的個人檔案，共用設定不再留
    const legacyName = String((s as { assistantName?: unknown }).assistantName ?? '')
      .trim()
      .slice(0, PROFILE_NAME_MAX);
    // 懸浮球的造型也是（09 §22）：舊版正在用的帶入每個還沒選的個人檔案。
    // 舊版記著的「解開時打的那句」（skinLabels，當時拿來當名字）：名字改寫在造型包裡（2026-12-03），原文不留，重寫一次就沒了
    if ('assistantName' in s || 'ballSkin' in s || 'skinLabels' in s) {
      for (const p of this.profiles.profiles) {
        if (legacyName) p.assistantName ??= legacyName;
        if (isSkinId(legacySkin)) p.ballSkin ??= legacySkin;
      }
      writeJson(this.f.profiles, this.profiles);
      writeJson(this.f.settings, this.settings);
    }
  }

  /** 啟動時：解不開的 Key 已被 SecretStore 刪掉，把那些提供者標成「需要重新輸入」 */
  markClearedSecrets(cleared: string[]): string[] {
    const names: string[] = [];
    for (const p of this.providers)
      if (cleared.includes(keyName(p.id))) {
        p.keyNeedsReentry = true;
        names.push(p.name);
      }
    if (names.length) this.saveProviders();
    return names;
  }

  // ---- 個人檔案 ----

  private current(): StoredProfile {
    return this.profiles.profiles.find((p) => p.id === this.profiles.currentId) ?? this.profiles.profiles[0]!;
  }

  currentProfile(): Profile {
    const { currentThread: _ignored, ...p } = this.current();
    return p;
  }

  /** 這個個人檔案希望怎麼稱呼（任務執行用任務所屬的個人檔案，09 §19） */
  nickname(profileId: string): string {
    return this.profiles.profiles.find((x) => x.id === profileId)?.nickname ?? '';
  }

  /** 這個個人檔案的助理的名字（UI-10）；沒取是空字串 */
  assistantName(profileId: string): string {
    return this.profiles.profiles.find((x) => x.id === profileId)?.assistantName ?? '';
  }

  /** 這個個人檔案的角色設定（UI-10）；沒改過是 undefined（Agent 用預設） */
  persona(profileId: string): string | undefined {
    return this.profiles.profiles.find((x) => x.id === profileId)?.persona;
  }

  listProfiles(): ProfileSummary[] {
    return this.profiles.profiles.map((p) => ({ id: p.id, name: p.name, type: p.type, color: p.color }));
  }

  get currentProfileId(): string {
    return this.current().id;
  }

  /** 名稱：不能空白、不能跟其他個人檔案同名、最多 20 字（10 §4.1） */
  private checkName(name: unknown, selfId?: string): string {
    const n = String(name ?? '').trim();
    if (!n) throw new UserError('名稱不能空白');
    if (n.length > PROFILE_NAME_MAX) throw new UserError(`名稱最多 ${PROFILE_NAME_MAX} 個字`);
    if (this.profiles.profiles.some((p) => p.id !== selfId && p.name === n))
      throw new UserError(`已經有叫「${n}」的個人檔案`);
    return n;
  }

  /** 新增（10 §5.3）：模型複製目前的；授權資料夾、MCP 是空的；不切換 */
  createProfile(input: ProfileInput): string {
    const id = newId('profile');
    const model = this.current().model;
    this.profiles.profiles.push({
      id,
      name: this.checkName(input?.name),
      nickname: String(input?.nickname ?? '')
        .trim()
        .slice(0, PROFILE_NAME_MAX),
      type: checkType(input?.type),
      color: checkColor(input?.color),
      model: model ? { ...model } : null,
      currentThread: null,
    });
    writeJson(this.f.profiles, this.profiles);
    return id;
  }

  updateProfile(u: ProfileUpdate): void {
    const p = this.profiles.profiles.find((x) => x.id === u?.id);
    if (!p) throw new UserError('找不到這個個人檔案');
    if (u.name !== undefined) p.name = this.checkName(u.name, p.id);
    if (u.nickname !== undefined) p.nickname = String(u.nickname).trim().slice(0, PROFILE_NAME_MAX);
    // 助理的名字（UI-10）：最多 20 字（跟稱呼一樣），空白＝沒取（不留欄位）
    if (u.assistantName !== undefined) {
      const n = String(u.assistantName).trim().slice(0, PROFILE_NAME_MAX);
      if (n) p.assistantName = n;
      else delete p.assistantName;
    }
    // 角色設定（UI-10）：空白或跟預設一樣＝還原預設（不留欄位）；最多 PERSONA_MAX 字
    if (u.persona !== undefined) {
      const t = String(u.persona).trim();
      if (t.length > PERSONA_MAX) throw new UserError(`角色設定最多 ${PERSONA_MAX.toLocaleString()} 個字`);
      if (!t || t === DEFAULT_PERSONA) delete p.persona;
      else p.persona = t;
    }
    if (u.type !== undefined) p.type = checkType(u.type);
    if (u.color !== undefined) p.color = checkColor(u.color);
    writeJson(this.f.profiles, this.profiles);
  }

  setCurrentProfile(id: string): void {
    if (!this.profiles.profiles.some((p) => p.id === id)) throw new UserError('找不到這個個人檔案');
    this.profiles.currentId = id;
    writeJson(this.f.profiles, this.profiles);
  }

  /** 移除（對話、記憶、附件由呼叫的人先清掉）；刪的是目前的就切到剩下的第一個（10 §4.1） */
  removeProfile(id: string): void {
    if (!this.profiles.profiles.some((p) => p.id === id)) throw new UserError('找不到這個個人檔案');
    if (this.profiles.profiles.length <= 1) throw new UserError('至少要保留一個個人檔案');
    this.profiles.profiles = this.profiles.profiles.filter((p) => p.id !== id);
    if (this.profiles.currentId === id) this.profiles.currentId = this.profiles.profiles[0]!.id;
    writeJson(this.f.profiles, this.profiles);
  }

  get currentThread(): string | null {
    return this.current().currentThread;
  }

  setCurrentThread(threadId: string | null): void {
    this.current().currentThread = threadId;
    writeJson(this.f.profiles, this.profiles);
  }

  // ---- 授權資料夾（07 §3.3、§7.5）：檢查由呼叫的人做（checkFolderToAdd），這裡只存 ----

  /** 個人檔案的白名單；沒給 ID 就是目前的個人檔案 */
  folders(profileId?: string): string[] {
    const p = profileId ? this.profiles.profiles.find((x) => x.id === profileId) : this.current();
    return [...(p?.folders ?? [])];
  }

  addFolder(real: string): void {
    const p = this.current();
    p.folders = [...(p.folders ?? []), real];
    writeJson(this.f.profiles, this.profiles);
  }

  removeFolder(folder: string): void {
    const p = this.current();
    p.folders = (p.folders ?? []).filter((x) => x !== folder);
    writeJson(this.f.profiles, this.profiles);
  }

  // ---- MCP 伺服器的開關（07 §7.2）：作用在目前的個人檔案 ----

  /** 個人檔案啟用的伺服器；沒給 ID 就是目前的個人檔案 */
  mcpEnabled(profileId?: string): string[] {
    const p = profileId ? this.profiles.profiles.find((x) => x.id === profileId) : this.current();
    return [...(p?.mcpServers ?? [])];
  }

  setMcpEnabled(serverId: string, enabled: boolean): void {
    const p = this.current();
    const set = new Set(p.mcpServers ?? []);
    if (enabled) set.add(serverId);
    else set.delete(serverId);
    p.mcpServers = [...set];
    writeJson(this.f.profiles, this.profiles);
  }

  /** 所有個人檔案有啟用的伺服器（Agent 要連著這些，03 §3.8） */
  mcpEnabledAnywhere(): Set<string> {
    return new Set(this.profiles.profiles.flatMap((p) => p.mcpServers ?? []));
  }

  /** 有啟用這個伺服器的個人檔案（OAuth：一個個人檔案一份登入，09 §13） */
  mcpProfilesFor(serverId: string): string[] {
    return this.profiles.profiles.filter((p) => (p.mcpServers ?? []).includes(serverId)).map((p) => p.id);
  }

  /** 刪除伺服器：所有個人檔案一起移除 */
  removeMcpEverywhere(serverId: string): void {
    for (const p of this.profiles.profiles) p.mcpServers = (p.mcpServers ?? []).filter((x) => x !== serverId);
    writeJson(this.f.profiles, this.profiles);
  }

  // ---- Skill（第二版，07 §5.9）：共用、每個個人檔案自己啟用，跟 MCP 伺服器一樣 ----
  skillsEnabled(profileId?: string): string[] {
    const p = profileId ? this.profiles.profiles.find((x) => x.id === profileId) : this.current();
    return [...(p?.skills ?? [])];
  }

  setSkillEnabled(skillId: string, enabled: boolean, profileId?: string): void {
    const p = (profileId ? this.profiles.profiles.find((x) => x.id === profileId) : undefined) ?? this.current();
    const set = new Set(p.skills ?? []);
    if (enabled) set.add(skillId);
    else set.delete(skillId);
    p.skills = [...set];
    writeJson(this.f.profiles, this.profiles);
  }

  /** 刪除 Skill：所有個人檔案一起移除 */
  removeSkillEverywhere(skillId: string): void {
    for (const p of this.profiles.profiles) p.skills = (p.skills ?? []).filter((x) => x !== skillId);
    writeJson(this.f.profiles, this.profiles);
  }

  // ---- LLM 提供者（06） ----

  listProviders(): ProviderInfo[] {
    return this.providers.map((p) => ({
      id: p.id,
      kind: p.kind,
      name: p.name,
      ...(p.url ? { url: p.url } : {}),
      hasKey: this.secrets.has(keyName(p.id)),
      keyNeedsReentry: !!p.keyNeedsReentry,
      hasHeaders: this.secrets.has(headersName(p.id)),
      ...(p.serverModels?.length ? { models: [...p.serverModels] } : {}),
    }));
  }

  /** 測試連線查到伺服器上的模型時記下來（09 §6 決定 ②） */
  setServerModels(id: string, models: string[] | undefined): void {
    const p = this.providers.find((x) => x.id === id);
    if (!p || !models?.length) return;
    p.serverModels = models.slice(0, 200);
    this.saveProviders();
  }

  saveProvider(input: ProviderInput): string {
    const name = String(input?.name ?? '').trim();
    const kind = String(input?.kind ?? '').trim();
    if (!kind) throw new UserError('請選擇提供者');
    if (!name) throw new UserError('名稱不能空白');
    const custom = isCustomKind(kind);
    const url = custom ? String(input.url ?? '').trim() : undefined;
    if (custom && kind === 'openai-compatible' && !url) throw new UserError('請填網址');
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new UserError('網址格式不正確，例如 http://localhost:11434/v1');
    let p = input.id ? this.providers.find((x) => x.id === input.id) : undefined;
    if (input.id && !p) throw new UserError('找不到這個提供者');
    if (p) {
      // 換提供者種類時 Key 清空（06 §3）
      if (p.kind !== kind) this.secrets.delete(keyName(p.id));
      // 換了種類或網址，伺服器上的模型要重新查
      if (p.kind !== kind || p.url !== url) delete p.serverModels;
      Object.assign(p, { kind, name, url });
      if (!url) delete p.url;
    } else {
      p = { id: newId('provider'), kind, name, ...(url ? { url } : {}) };
      this.providers.push(p);
    }
    // 額外 HTTP 標頭：只有自訂網址；只能寫入（給了就整組取代）
    if (input.headers !== undefined) {
      const h = custom ? sanitizeHeaders(input.headers) : {};
      if (Object.keys(h).length) this.secrets.set(headersName(p.id), JSON.stringify(h));
      else this.secrets.delete(headersName(p.id));
    } else if (!custom) this.secrets.delete(headersName(p.id));
    this.saveProviders();
    return p.id;
  }

  deleteProvider(id: string): void {
    if (this.profiles.profiles.some((p) => p.model?.providerId === id))
      throw new UserError('有個人檔案正在使用這個提供者，請先換成別的模型');
    this.providers = this.providers.filter((p) => p.id !== id);
    this.secrets.deletePrefix(`provider:${id}:`);
    this.saveProviders();
  }

  setApiKey(id: string, key: string): void {
    const p = this.providers.find((x) => x.id === id);
    if (!p) throw new UserError('找不到這個提供者');
    const k = String(key ?? '').trim();
    if (k) this.secrets.set(keyName(id), k);
    else this.secrets.delete(keyName(id));
    if (p.keyNeedsReentry) {
      delete p.keyNeedsReentry;
      this.saveProviders();
    }
  }

  setModel(choice: ModelChoice): void {
    if (!this.providers.some((p) => p.id === choice?.providerId)) throw new UserError('找不到這個提供者');
    const model = String(choice.model ?? '').trim();
    if (!model) throw new UserError('請選擇模型');
    this.current().model = {
      providerId: choice.providerId,
      model,
      vision: !!choice.vision,
      reasoning: !!choice.reasoning,
    };
    writeJson(this.f.profiles, this.profiles);
  }

  /** providers.test：用這個提供者的設定和 Key；模型用目前個人檔案選的（同一個提供者時），否則空白讓 Agent 自己找 */
  llmForProvider(id: string): LlmConfig {
    const p = this.providers.find((x) => x.id === id);
    if (!p) throw new UserError('找不到這個提供者');
    const m = this.current().model;
    return this.llm(p, m?.providerId === id ? m : { providerId: id, model: '', vision: false, reasoning: false });
  }

  /** 對話（目前的個人檔案）或指定的個人檔案（電腦使用習慣整理，09 §16）用的模型；還沒設定就拒絕（10 §6.5，不建立對話） */
  llmForChat(profileId?: string): LlmConfig {
    const prof = profileId ? this.profiles.profiles.find((x) => x.id === profileId) : this.current();
    if (!prof) throw new UserError('找不到這個個人檔案');
    const m = prof.model;
    const p = m && this.providers.find((x) => x.id === m.providerId);
    if (!m || !p) throw new UserError('還沒設定 LLM');
    if (this.secrets.unavailable) throw new UserError('目前無法讀取系統的加密功能，請重新啟動 App 再試');
    if (!isCustomKind(p.kind) && !this.secrets.has(keyName(p.id))) throw new UserError('還沒設定 LLM');
    return this.llm(p, m);
  }

  private llm(p: StoredProvider, m: ModelChoice): LlmConfig {
    const key = this.secrets.get(keyName(p.id));
    const headers = this.secrets.get(headersName(p.id));
    return {
      kind: p.kind,
      providerName: p.name,
      model: m.model,
      ...(p.url ? { url: p.url } : {}),
      ...(key ? { apiKey: key } : {}),
      ...(headers ? { headers: JSON.parse(headers) as Record<string, string> } : {}),
      vision: m.vision,
      reasoning: m.reasoning,
    };
  }

  private saveProviders(): void {
    writeJson(this.f.providers, { providers: this.providers });
  }

  // ---- 一般設定（03 §6） ----

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  finishOnboarding(): void {
    this.settings.onboarded = true;
    writeJson(this.f.settings, this.settings);
  }

  setAppearance(a: Appearance): void {
    if (!APPEARANCES.includes(a)) throw new UserError('外觀不正確');
    this.settings.appearance = a;
    writeJson(this.f.settings, this.settings);
  }

  /** 目前個人檔案的懸浮球造型（09 §22，每個個人檔案一個）：沒選是白球 */
  ballSkin(): BallSkin {
    return this.current().ballSkin ?? 'ball';
  }

  /** 用出現條件換造型（09 §22）：目前的個人檔案不是 target 就換成它、已經是就換回白球；記成解開的（所有個人檔案共用） */
  toggleBallSkin(target: BallSkin): BallSkin {
    if (!isSkinId(target)) throw new UserError('角色不正確');
    if (!this.settings.unlockedSkins?.includes(target)) {
      this.settings.unlockedSkins = [...(this.settings.unlockedSkins ?? []), target];
      writeJson(this.f.settings, this.settings);
    }
    return this.setBallSkin(this.current().ballSkin === target ? 'ball' : target);
  }

  /** 設定頁直接選目前個人檔案的造型（09 §22）：'ball'＝白球（不留欄位）；能不能選（畫面拿得到的）由 handler 看造型包 */
  setBallSkin(target: BallSkin): BallSkin {
    const p = this.current();
    if (target === 'ball') delete p.ballSkin;
    else if (isSkinId(target)) p.ballSkin = target;
    else throw new UserError('角色不正確');
    writeJson(this.f.profiles, this.profiles);
    return this.ballSkin();
  }

  /** 懸浮球的位置、隱藏（Main 自己用，畫面不能改） */
  setBall(u: { hidden?: boolean; position?: { x: number; y: number } | null }): void {
    if (u.hidden !== undefined) {
      if (u.hidden) this.settings.ballHidden = true;
      else delete this.settings.ballHidden;
    }
    if (u.position !== undefined) {
      if (u.position) this.settings.ballPosition = { x: Math.round(u.position.x), y: Math.round(u.position.y) };
      else delete this.settings.ballPosition;
    }
    writeJson(this.f.settings, this.settings);
  }

  setLaunchAtLogin(on: boolean): void {
    this.settings.launchAtLogin = on;
    writeJson(this.f.settings, this.settings);
  }

  /** 電腦使用習慣的設定（09 §16）：打開、記到哪個個人檔案、整理時間、不記錄的關鍵字 */
  setActivity(u: Partial<ActivitySettings>): ActivitySettings {
    const cur = this.settings.activity ?? {
      enabled: false,
      profileId: this.currentProfileId,
      time: '18:00',
      keywords: [],
    };
    if (u.profileId !== undefined && !this.profiles.profiles.some((p) => p.id === u.profileId))
      throw new UserError('找不到這個個人檔案');
    if (u.time !== undefined && !(ACTIVITY_TIMES as readonly string[]).includes(u.time))
      throw new UserError('時間不正確');
    const next = cleanActivity({ ...cur, ...u });
    this.settings.activity = next;
    writeJson(this.f.settings, this.settings);
    return { ...next, keywords: [...next.keywords] };
  }

  setMaxSteps(n: number): void {
    if (!Number.isInteger(n) || n < MAX_STEPS_RANGE[0] || n > MAX_STEPS_RANGE[1]) throw new UserError('超出範圍');
    this.settings.maxSteps = n;
    writeJson(this.f.settings, this.settings);
  }
}

const APPEARANCES: Appearance[] = ['system', 'light', 'dark'];
function checkType(t: unknown): ProfileType {
  if (!PROFILE_TYPES.some(([v]) => v === t)) throw new UserError('類型不正確');
  return t as ProfileType;
}
function checkColor(c: unknown): AccentColor {
  if (!ACCENT_COLORS.some((x) => x.id === c)) throw new UserError('強調色不正確');
  return c as AccentColor;
}

function sanitizeHeaders(h: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    const name = k.trim();
    if (/^[A-Za-z0-9-]+$/.test(name) && typeof v === 'string' && v.trim()) out[name] = v.trim();
  }
  return out;
}

/** 設定檔裡的電腦使用習慣：型別、範圍不對的改成預設；關鍵字去重、去空白、限制數量和長度 */
function cleanActivity(a: Partial<ActivitySettings>): ActivitySettings {
  const keywords = [
    ...new Set(
      (Array.isArray(a.keywords) ? a.keywords : []).map((k) => String(k).trim().slice(0, ACTIVITY_KEYWORD_LEN)),
    ),
  ]
    .filter(Boolean)
    .slice(0, ACTIVITY_KEYWORDS_MAX);
  return {
    enabled: a.enabled === true,
    profileId: typeof a.profileId === 'string' ? a.profileId : '',
    time: (ACTIVITY_TIMES as readonly string[]).includes(String(a.time)) ? String(a.time) : '18:00',
    keywords,
  };
}

/** 造型 id（09 §22）：造型包裡的名字（小寫英文、數字、-），'ball' 是白球不記 */
function isSkinId(v: unknown): v is BallSkin {
  return typeof v === 'string' && v !== 'ball' && /^[a-z][a-z0-9-]{0,31}$/.test(v);
}
