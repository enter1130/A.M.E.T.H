// Main 保管的設定（docs/08 §2）：profiles.json、providers.json、settings.json，機密在 SecretStore
// 第一次啟動自動建立「我的」；可以有多個個人檔案（10 §3）
import path from 'node:path';
import {
  ACCENT_COLORS,
  CONTEXT_TOKENS_RANGE,
  customUrl,
  isCustomKind,
  NAME_MAX,
  nameProblem,
  providerInUse,
  providerUrlProblem,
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
  type MainWindowPlace,
  type LlmConfig,
  type ModelChoice,
  type Profile,
  type ProfileUpdate,
  type ProviderDraft,
  type ProviderInfo,
  type ProviderInput,
  goneText,
  UserError,
} from '@projecta/shared';
import { assistantFilesRoot } from '@projecta/shared/node';
import { hasList, isRecord, JsonFile, readJson } from './json-file.js';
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
  /** 自訂網址：同一次查到的上下文長度（伺服器有回報的模型才有） */
  serverContext?: Record<string, number>;
}

const keyName = (id: string) => `provider:${id}:key`;
const NO_ENCRYPTION = '目前無法讀取系統的加密功能，請重新啟動 App 再試';
/** 設定、任務、MCP 伺服器的 ID：「前綴-8 碼」 */
export const newId = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;

export class ConfigStore {
  private readonly f: {
    profiles: JsonFile<ProfilesFile>;
    providers: JsonFile<{ providers: StoredProvider[] }>;
    settings: JsonFile<AppSettings>;
  };

  constructor(
    private readonly dir: string,
    private readonly secrets: SecretStore,
  ) {
    const at = (name: string) => path.join(dir, name);
    const profiles = readJson<ProfilesFile>(at('profiles.json'), { currentId: '', profiles: [] }, hasList('profiles'));
    const providers = readJson<{ providers: StoredProvider[] }>(
      at('providers.json'),
      { providers: [] },
      hasList('providers'),
    );
    const s = readJson<Partial<AppSettings>>(at('settings.json'), {}, isRecord);
    const settings: AppSettings = {
      maxSteps: validSteps(s.maxSteps) ? s.maxSteps : MAX_STEPS_DEFAULT,
      onboarded: s.onboarded ?? false,
      appearance: APPEARANCES.includes(s.appearance as Appearance) ? (s.appearance as Appearance) : 'system',
      launchAtLogin: s.launchAtLogin === true,
      ...(s.ballHidden ? { ballHidden: true } : {}),
      ...(s.ballPosition && Number.isFinite(s.ballPosition.x) && Number.isFinite(s.ballPosition.y)
        ? { ballPosition: { x: s.ballPosition.x, y: s.ballPosition.y } }
        : {}),
      ...(() => {
        const w = s.mainWindow;
        return w && [w.x, w.y, w.width, w.height].every(Number.isFinite)
          ? { mainWindow: { x: w.x, y: w.y, width: w.width, height: w.height, maximized: w.maximized === true } }
          : {};
      })(),
      // 解開的造型（09 §22，所有個人檔案共用）
      ...(() => {
        const u = [...new Set((Array.isArray(s.unlockedSkins) ? s.unlockedSkins : []).filter(isSkinId))];
        return u.length ? { unlockedSkins: u } : {};
      })(),
    };
    this.f = {
      profiles: new JsonFile(at('profiles.json'), profiles),
      providers: new JsonFile(at('providers.json'), providers),
      settings: new JsonFile(at('settings.json'), settings),
    };
    // 第一次啟動：自動建立「我的」（10 §5.3）
    if (!profiles.profiles.length) {
      const id = newId('profile');
      this.edit('profiles', (d) => {
        d.currentId = id;
        d.profiles = [
          {
            id,
            name: '我的',
            nickname: '',
            type: 'other',
            color: 'blue',
            model: null,
            currentThread: null,
          },
        ];
      });
    }
  }

  private get profiles(): ProfilesFile {
    return this.f.profiles.data;
  }
  private get providers(): StoredProvider[] {
    return this.f.providers.data.providers;
  }
  private get settings(): AppSettings {
    return this.f.settings.data;
  }

  /** 啟動時：解不開的 Key 已被 SecretStore 刪掉，把那些提供者標成「需要重新輸入」 */
  markClearedSecrets(cleared: string[]): string[] {
    const hit = this.providers.filter((p) => cleared.includes(keyName(p.id)));
    if (hit.length)
      this.edit('providers', () => {
        for (const p of hit) p.keyNeedsReentry = true;
      });
    return hit.map((p) => p.name);
  }

  // ---- 個人檔案 ----

  private current(): StoredProfile {
    return this.profiles.profiles.find((p) => p.id === this.profiles.currentId) ?? this.profiles.profiles[0]!;
  }

  /** 指定的個人檔案；沒給 ID 就是目前的 */
  private profileOf(profileId?: string): StoredProfile | undefined {
    return profileId ? this.profiles.profiles.find((x) => x.id === profileId) : this.current();
  }

  /** 個人檔案啟用 / 停用一個 MCP 伺服器或 Skill；沒給 ID 就是目前的個人檔案 */
  private setEnabled(key: 'mcpServers' | 'skills', id: string, enabled: boolean, profileId?: string): void {
    const p = this.profileOf(profileId);
    if (!p) throw new UserError(goneText('個人檔案'));
    const set = new Set(p[key] ?? []);
    if (enabled) set.add(id);
    else set.delete(id);
    this.edit('profiles', () => void (p[key] = [...set]));
  }

  /** 刪除 MCP 伺服器或 Skill：所有個人檔案一起移除 */
  private removeEverywhere(key: 'mcpServers' | 'skills', id: string): void {
    this.edit('profiles', (d) => {
      for (const p of d.profiles) p[key] = (p[key] ?? []).filter((x) => x !== id);
    });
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

  /** 這個個人檔案關掉了「整理長對話」（觀察記憶，UI-16） */
  organizeOff(profileId: string): boolean {
    return this.profiles.profiles.find((x) => x.id === profileId)?.organizeHistory === false;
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

  /** 名稱：不能空白、不能跟其他個人檔案同名、最多 NAME_MAX 字（10 §4.1；跟畫面同一份 nameProblem） */
  private checkName(name: unknown, selfId?: string): string {
    const n = String(name ?? '').trim();
    const bad = nameProblem(
      n,
      this.profiles.profiles.filter((p) => p.id !== selfId).map((p) => p.name),
      '個人檔案',
    );
    if (bad) throw new UserError(bad);
    return n;
  }

  /** 新增：模型沒給就跟目前的個人檔案一樣；授權資料夾由呼叫的人檢查（checkFolderToAdd），這裡只存 */
  createProfile(input: ProfileInput): string {
    const id = newId('profile');
    const cur = this.current().model;
    const model = input?.model === undefined ? (cur ? { ...cur } : null) : input.model && this.checkModel(input.model);
    const name = this.checkName(input?.name);
    const folders = input?.folders ?? [];
    this.edit('profiles', (d) => {
      d.profiles.push({
        id,
        name,
        nickname: shortText(input?.nickname, '稱呼'),
        type: checkType(input?.type),
        color: checkColor(input?.color),
        model,
        ...(folders.length ? { folders: [...folders] } : {}),
        currentThread: null,
      });
    });
    return id;
  }

  updateProfile(u: ProfileUpdate): void {
    const p = this.profiles.profiles.find((x) => x.id === u?.id);
    if (!p) throw new UserError(goneText('個人檔案'));
    this.edit('profiles', () => {
      if (u.name !== undefined) p.name = this.checkName(u.name, p.id);
      if (u.nickname !== undefined) p.nickname = shortText(u.nickname, '稱呼');
      // 助理的名字（UI-10）：最多 NAME_MAX 字（跟稱呼一樣），空白＝沒取（不留欄位）
      if (u.assistantName !== undefined) {
        const n = shortText(u.assistantName, '助理的名字');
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
      // 整理長對話（UI-16）：預設打開，只有關掉時留欄位
      if (u.organizeHistory !== undefined) {
        if (u.organizeHistory === false) p.organizeHistory = false;
        else delete p.organizeHistory;
      }
      if (u.type !== undefined) p.type = checkType(u.type);
      if (u.color !== undefined) p.color = checkColor(u.color);
    });
  }

  setCurrentProfile(id: string): void {
    if (!this.profiles.profiles.some((p) => p.id === id)) throw new UserError(goneText('個人檔案'));
    this.edit('profiles', (d) => void (d.currentId = id));
  }

  /** 移除（對話、記憶、附件由呼叫的人先清掉）；刪的是目前的就切到剩下的第一個（10 §4.1） */
  removeProfile(id: string): void {
    if (!this.profiles.profiles.some((p) => p.id === id)) throw new UserError(goneText('個人檔案'));
    if (this.profiles.profiles.length <= 1) throw new UserError('至少要保留一個個人檔案');
    this.edit('profiles', (d) => {
      d.profiles = d.profiles.filter((p) => p.id !== id);
      if (d.currentId === id) d.currentId = d.profiles[0]!.id;
    });
  }

  get currentThread(): string | null {
    return this.current().currentThread;
  }

  setCurrentThread(threadId: string | null): void {
    this.edit('profiles', () => void (this.current().currentThread = threadId));
  }

  // ---- 授權資料夾（07 §3.3、§7.5）：檢查由呼叫的人做（checkFolderToAdd），這裡只存 ----

  /** 個人檔案的白名單；沒給 ID 就是目前的個人檔案 */
  folders(profileId?: string): string[] {
    const p = this.profileOf(profileId);
    return [...(p?.folders ?? [])];
  }

  /**
   * 助理的資料夾在電腦上的位置（UI-34）：App 資料夾的 files/<個人檔案 ID>。只用 ID（英數字）：路徑沒有中文，
   * 別的程式打開也不會因為編碼出錯；個人檔案改名、改類型都不影響。沒給 ID 就是目前的個人檔案
   */
  ownFolder(profileId?: string): string {
    const p = this.profileOf(profileId);
    if (!p) throw new UserError(goneText('個人檔案'));
    return path.join(assistantFilesRoot(this.dir), p.id);
  }

  /** 助理碰得到的資料夾：助理的資料夾＋授權資料夾（Main 替助理開檔案、移到資源回收筒前檢查用） */
  fileRoots(profileId?: string): string[] {
    return [this.ownFolder(profileId), ...this.folders(profileId)];
  }

  addFolder(real: string): void {
    const p = this.current();
    this.edit('profiles', () => void (p.folders = [...(p.folders ?? []), real]));
  }

  removeFolder(folder: string): void {
    const p = this.current();
    if (!(p.folders ?? []).includes(folder)) throw new UserError('找不到這個資料夾，可能已經移除了');
    this.edit('profiles', () => void (p.folders = (p.folders ?? []).filter((x) => x !== folder)));
  }

  // ---- MCP 伺服器的開關（07 §7.2）：作用在目前的個人檔案 ----

  /** 個人檔案啟用的伺服器；沒給 ID 就是目前的個人檔案 */
  mcpEnabled(profileId?: string): string[] {
    const p = this.profileOf(profileId);
    return [...(p?.mcpServers ?? [])];
  }

  setMcpEnabled(serverId: string, enabled: boolean): void {
    this.setEnabled('mcpServers', serverId, enabled);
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
    this.removeEverywhere('mcpServers', serverId);
  }

  // ---- Skill（第二版，07 §5.9）：共用、每個個人檔案自己啟用，跟 MCP 伺服器一樣 ----
  skillsEnabled(profileId?: string): string[] {
    const p = this.profileOf(profileId);
    return [...(p?.skills ?? [])];
  }

  /** 沒給 ID 就是目前的個人檔案（新增 Skill 卡片：那次回答的個人檔案） */
  setSkillEnabled(skillId: string, enabled: boolean, profileId?: string): void {
    this.setEnabled('skills', skillId, enabled, profileId);
  }

  /** 刪除 Skill：所有個人檔案一起移除 */
  removeSkillEverywhere(skillId: string): void {
    this.removeEverywhere('skills', skillId);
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
      ...(p.serverModels?.length ? { models: [...p.serverModels] } : {}),
      ...(p.serverContext ? { modelContext: { ...p.serverContext } } : {}),
      usedBy: this.usersOf(p.id),
    }));
  }

  /** 用這個提供者的個人檔案名稱 */
  private usersOf(providerId: string): string[] {
    return this.profiles.profiles.filter((x) => x.model?.providerId === providerId).map((x) => x.name);
  }

  /** 網址：自訂網址的空白用 Ollama 的預設（OpenAI 相容要自己填，providerUrlProblem 擋）；內建的提供者沒有網址 */
  private urlOf(kind: string, url: unknown): string | undefined {
    if (!isCustomKind(kind)) return undefined;
    const u = customUrl(kind, String(url ?? ''));
    const bad = providerUrlProblem(kind, u);
    if (bad) throw new UserError(bad);
    return u;
  }

  /**
   * 新增或修改提供者（UI-35：按「儲存」一次存好，Key 一起）：Key 先寫進加密的地方，寫不進去就什麼都沒存（08F-5）。
   * 換了種類：舊的 Key 清掉、用它的個人檔案的模型清掉（要重新選，08F-4）；換了種類或網址：伺服器的模型清單換成這次測試查到的，沒測就清掉
   */
  async saveProvider(input: ProviderInput): Promise<string> {
    const kind = String(input?.kind ?? '').trim();
    if (!kind) throw new UserError('請選擇提供者');
    const old = input.id ? this.providers.find((x) => x.id === input.id) : undefined;
    if (input.id && !old) throw new UserError(goneText('提供者'));
    const name = String(input.name ?? '').trim();
    const bad = nameProblem(
      name,
      this.providers.filter((x) => x.id !== old?.id).map((x) => x.name),
      '提供者',
    );
    if (bad) throw new UserError(bad);
    const url = this.urlOf(kind, input.url);
    const id = old?.id ?? newId('provider');
    const kindChanged = !!old && old.kind !== kind;
    const key = String(input.key ?? '').trim();
    const p: StoredProvider = { id, kind, name, ...(url ? { url } : {}) };
    // Key 解不開要重新輸入：輸入了新的才算好
    if (old?.keyNeedsReentry && !key && !kindChanged) p.keyNeedsReentry = true;
    const models = input.models?.slice(0, 200);
    if (models?.length) {
      p.serverModels = models;
      const ctx = Object.entries(input.modelContext ?? {}).filter(
        ([m, n]) => models.includes(m) && Number.isInteger(n),
      );
      if (ctx.length) p.serverContext = Object.fromEntries(ctx);
    } else if (old && !kindChanged && old.url === url) {
      if (old.serverModels) p.serverModels = old.serverModels;
      if (old.serverContext) p.serverContext = old.serverContext;
    }
    const undo = this.secrets.remember([keyName(id)]);
    if (key) await this.secrets.set(keyName(id), key);
    else if (kindChanged) this.secrets.delete(keyName(id));
    try {
      const before = this.providers;
      this.edit(
        'providers',
        (d) => void (d.providers = old ? before.map((x) => (x.id === id ? p : x)) : [...before, p]),
      );
      if (kindChanged)
        try {
          this.edit('profiles', (d) => {
            for (const prof of d.profiles) if (prof.model?.providerId === id) prof.model = null;
          });
        } catch (e) {
          this.edit('providers', (d) => void (d.providers = before));
          throw e;
        }
    } catch (e) {
      undo();
      throw e;
    }
    return id;
  }

  deleteProvider(id: string): void {
    if (!this.providers.some((p) => p.id === id)) throw new UserError(goneText('提供者'));
    const users = this.usersOf(id);
    if (users.length) throw new UserError(providerInUse(users));
    this.edit('providers', (d) => void (d.providers = d.providers.filter((p) => p.id !== id)));
    this.secrets.deletePrefix(`provider:${id}:`);
  }

  setModel(choice: ModelChoice): void {
    const model = this.checkModel(choice);
    this.edit('profiles', () => void (this.current().model = model));
  }

  /** 選的模型：提供者要在、模型名稱不能空白、上下文長度在範圍內 */
  private checkModel(choice: ModelChoice): NonNullable<Profile['model']> {
    if (!this.providers.some((p) => p.id === choice?.providerId)) throw new UserError(goneText('提供者'));
    const model = String(choice.model ?? '').trim();
    if (!model) throw new UserError('請選擇模型');
    const ctx = choice.contextTokens;
    const [lo, hi] = CONTEXT_TOKENS_RANGE;
    if (ctx !== undefined && (!Number.isInteger(ctx) || ctx < lo || ctx > hi))
      throw new UserError(`上下文長度請填 ${lo.toLocaleString()}～${hi.toLocaleString()} 的整數`);
    return {
      providerId: choice.providerId,
      model,
      vision: !!choice.vision,
      reasoning: !!choice.reasoning,
      ...(ctx !== undefined ? { contextTokens: ctx } : {}),
    };
  }

  /**
   * providers.test：畫面上現在填的（還沒存，UI-35）。Key 沒填就用存著的（同一個 id、同一種提供者才用）；
   * 模型用目前個人檔案選的（同一個提供者、網址沒改時），否則空白讓 Agent 自己找
   */
  llmForTest(d: ProviderDraft): LlmConfig {
    const kind = String(d?.kind ?? '').trim();
    if (!kind) throw new UserError('請選擇提供者');
    const old = d.id ? this.providers.find((x) => x.id === d.id) : undefined;
    if (d.id && !old) throw new UserError(goneText('提供者'));
    const url = this.urlOf(kind, d.url);
    const same = !!old && old.kind === kind;
    const key = String(d.key ?? '').trim() || (same ? this.savedKey(old.id) : undefined);
    const m = this.current().model;
    const model = same && m?.providerId === old.id && old.url === url ? m.model : '';
    return {
      kind,
      providerName: old?.name ?? kind,
      model,
      ...(url ? { url } : {}),
      ...(key ? { apiKey: key } : {}),
      vision: false,
      reasoning: false,
    };
  }

  /** 對話（目前的個人檔案）或指定的個人檔案（例如任務所屬的）用的模型；還沒設定就拒絕（10 §6.5，不建立對話） */
  llmForChat(profileId?: string): LlmConfig {
    const prof = this.profileOf(profileId);
    if (!prof) throw new UserError(goneText('個人檔案'));
    const m = prof.model;
    const p = m && this.providers.find((x) => x.id === m.providerId);
    if (!m || !p) throw new UserError('還沒設定 LLM');
    if (this.secrets.unavailable) throw new UserError(NO_ENCRYPTION);
    if (!isCustomKind(p.kind) && !this.secrets.has(keyName(p.id))) throw new UserError('還沒設定 LLM');
    return this.llm(p, m);
  }

  /** 存著的 Key：讀不到系統的加密功能時說原因，不當成沒有 Key 照送（對話、測試連線同一個，全面檢查 08F-18） */
  private savedKey(providerId: string): string | undefined {
    if (this.secrets.unavailable) throw new UserError(NO_ENCRYPTION);
    return this.secrets.get(keyName(providerId));
  }

  private llm(p: StoredProvider, m: ModelChoice): LlmConfig {
    const key = this.savedKey(p.id);
    return {
      kind: p.kind,
      providerName: p.name,
      model: m.model,
      ...(p.url ? { url: p.url } : {}),
      ...(key ? { apiKey: key } : {}),
      vision: m.vision,
      reasoning: m.reasoning,
      ...((m.contextTokens ?? p.serverContext?.[m.model])
        ? { contextTokens: m.contextTokens ?? p.serverContext![m.model] }
        : {}),
    };
  }

  /** 設定改了就通知（Main 廣播給所有視窗重讀，03 §2）；同一輪改好幾個檔只通知一次 */
  onChanged: () => void = () => {};
  private notifying = false;
  /** 使用者改的設定（存不進去就整個不算，JsonFile） */
  private edit<K extends 'profiles' | 'providers' | 'settings'>(
    which: K,
    change: (data: ConfigStore['f'][K]['data']) => void,
  ): void {
    (this.f[which] as JsonFile<ConfigStore['f'][K]['data']>).edit(change);
    if (this.notifying) return;
    this.notifying = true;
    queueMicrotask(() => {
      this.notifying = false;
      this.onChanged();
    });
  }

  // ---- 一般設定（03 §6） ----

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  finishOnboarding(): void {
    this.edit('settings', (d) => void (d.onboarded = true));
  }

  setAppearance(a: Appearance): void {
    if (!APPEARANCES.includes(a)) throw new UserError('外觀不正確');
    this.edit('settings', (d) => void (d.appearance = a));
  }

  /** 目前個人檔案的懸浮球造型（09 §22，每個個人檔案一個）：沒選是白球 */
  ballSkin(): BallSkin {
    return this.current().ballSkin ?? 'ball';
  }

  /** 用出現條件換造型（09 §22）：目前的個人檔案不是 target 就換成它、已經是就換回白球；記成解開的（所有個人檔案共用） */
  toggleBallSkin(target: BallSkin): BallSkin {
    if (!isSkinId(target)) throw new UserError('角色不正確');
    if (!this.settings.unlockedSkins?.includes(target)) {
      this.edit('settings', (d) => void (d.unlockedSkins = [...(d.unlockedSkins ?? []), target]));
    }
    return this.setBallSkin(this.current().ballSkin === target ? 'ball' : target);
  }

  /** 設定頁直接選目前個人檔案的造型（09 §22）：'ball'＝白球（不留欄位）；能不能選（畫面拿得到的）由 handler 看造型包 */
  setBallSkin(target: BallSkin): BallSkin {
    if (target !== 'ball' && !isSkinId(target)) throw new UserError('角色不正確');
    this.edit('profiles', () => {
      const p = this.current();
      if (target === 'ball') delete p.ballSkin;
      else p.ballSkin = target;
    });
    return this.ballSkin();
  }

  /**
   * 視窗擺在哪裡（懸浮球的位置、隱藏，主視窗的大小、位置）：Main 自己用、畫面不能改，也不算「設定改了」——
   * 存檔不通知各視窗重讀（拖一下球不用讓主視窗、小面板重讀設定，UI-38 ⑫）；存不進去也不打斷（JsonFile 的 record）
   */
  private savePlace(change: (data: AppSettings) => void): void {
    this.f.settings.record(change);
  }

  setMainWindow(place: MainWindowPlace): void {
    const r = (n: number) => Math.round(n);
    const mainWindow = {
      x: r(place.x),
      y: r(place.y),
      width: r(place.width),
      height: r(place.height),
      maximized: place.maximized,
    };
    this.savePlace((d) => void (d.mainWindow = mainWindow));
  }

  /** 懸浮球的位置、隱藏 */
  setBall(u: { hidden?: boolean; position?: { x: number; y: number } | null }): void {
    this.savePlace((d) => {
      if (u.hidden !== undefined) {
        if (u.hidden) d.ballHidden = true;
        else delete d.ballHidden;
      }
      if (u.position !== undefined) {
        if (u.position) d.ballPosition = { x: Math.round(u.position.x), y: Math.round(u.position.y) };
        else delete d.ballPosition;
      }
    });
  }

  setLaunchAtLogin(on: boolean): void {
    this.edit('settings', (d) => void (d.launchAtLogin = on));
  }

  setMaxSteps(n: number): void {
    if (!validSteps(n)) throw new UserError(`步數上限要在 ${MAX_STEPS_RANGE[0]}～${MAX_STEPS_RANGE[1]} 之間`);
    this.edit('settings', (d) => void (d.maxSteps = n));
  }
}

/** 步數上限：畫面設的、設定檔讀進來的同一個檢查（設定檔被改成範圍外的用預設，全面檢查 02-29） */
const validSteps = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= MAX_STEPS_RANGE[0] && n <= MAX_STEPS_RANGE[1];
const APPEARANCES: Appearance[] = ['system', 'light', 'dark'];
/** 稱呼、助理的名字：最多 NAME_MAX 字（畫面的欄位打不下，Main 也擋） */
function shortText(v: unknown, what: string): string {
  const t = String(v ?? '').trim();
  if (t.length > NAME_MAX) throw new UserError(`${what}最多 ${NAME_MAX} 個字`);
  return t;
}
function checkType(t: unknown): ProfileType {
  if (!PROFILE_TYPES.some(([v]) => v === t)) throw new UserError('類型不正確');
  return t as ProfileType;
}
function checkColor(c: unknown): AccentColor {
  if (!ACCENT_COLORS.some((x) => x.id === c)) throw new UserError('強調色不正確');
  return c as AccentColor;
}

/** 造型 id（09 §22）：造型包裡的名字（小寫英文、數字、-），'ball' 是白球不記 */
function isSkinId(v: unknown): v is BallSkin {
  return typeof v === 'string' && v !== 'ball' && /^[a-z][a-z0-9-]{0,31}$/.test(v);
}
