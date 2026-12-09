// 設定頁（10 §4、§4.2）：個人檔案、助理設定（模型、角色；解開造型後角色多懸浮球造型，09 §22）、授權資料夾、MCP、Skill、長期記憶、任務、LLM 提供者、一般
import { useEffect, useState } from 'react';
import {
  COMMON_PROVIDERS,
  CONTEXT_TOKENS_RANGE,
  DEFAULT_PERSONA,
  isCustomKind,
  OLLAMA_DEFAULT_URL,
  PERSONA_MAX,
  PROFILE_NAME_MAX,
  type CatalogProvider,
  type ProviderInfo,
} from '@projecta/shared';
import { api, type AppState, type SettingsCat } from '../state';
import {
  IcBack,
  IcBulb,
  IcChev,
  IcContext,
  IcFolder,
  IcGear,
  IcGeneral,
  IcImage,
  IcMcp,
  IcSkill,
  IcMemory,
  IcModel,
  IcOrganize,
  IcProviders,
  IcTasks,
} from './icons';
import { McpAdd, McpEditor, McpList } from './Mcp';
import { MemoryPage } from './Memory';
import { SkillsPage } from './Skills';
import { SkinPacks, SkinPicker, useHasBallSkins } from './BallSkins';
import { FolderList } from './Folders';
import { modelLabel, modelsFor } from './Onboarding';
import { colorOf, GeneralPage, ProfilePage } from './Profiles';
import { TasksPage } from './Tasks';

const DESC = {
  profile: '這個個人檔案的名稱、稱呼、類型和強調色。',
  model: '這個個人檔案的助理：用哪個模型、叫什麼、怎麼說話',
  folders: '助理只能讀寫這裡列出的資料夾，包含子資料夾。',
  mcp: '外部工具。伺服器所有個人檔案共用，開關只影響目前的個人檔案。',
  memory: '助理在對話中記住的事，這個個人檔案的所有對話共用。',
  providers: 'API Key 和連線，所有個人檔案共用。',
  general: '所有個人檔案共用。',
};
export function Settings({ s }: { s: AppState }) {
  const catalog = s.catalog;
  const hasSkins = useHasBallSkins();
  const v = s.view.page === 'settings' ? s.view : { page: 'settings' as const, cat: 'model' as const };
  const go = (cat: SettingsCat, edit?: string | 'new') =>
    s.setView({ page: 'settings', cat, ...(edit ? { edit } : {}) });
  const back = (
    <button className="back" onClick={() => s.setView({ page: 'chat' })}>
      <IcBack />
      對話
    </button>
  );

  return (
    <div className="settings">
      <nav className="scat">
        <button className={'item acct' + (v.cat === 'profile' ? ' on' : '')} onClick={() => go('profile')}>
          <span className="av" style={{ background: colorOf(s.profile?.color).fill }}>
            {(s.profile?.name ?? '我').slice(0, 1)}
          </span>
          <span className="who">
            <b>{s.profile?.name}</b>
            <small>個人檔案</small>
          </span>
        </button>
        <button className={'item' + (v.cat === 'model' ? ' on' : '')} onClick={() => go('model')}>
          <IcModel />
          助理設定
        </button>
        <button className={'item' + (v.cat === 'folders' ? ' on' : '')} onClick={() => go('folders')}>
          <IcFolder />
          授權資料夾
        </button>
        <button className={'item' + (v.cat === 'mcp' ? ' on' : '')} onClick={() => go('mcp')}>
          <IcMcp />
          MCP 伺服器
        </button>
        <button className={'item' + (v.cat === 'skills' ? ' on' : '')} onClick={() => go('skills')}>
          <IcSkill />
          Skill
        </button>
        <button className={'item' + (v.cat === 'memory' ? ' on' : '')} onClick={() => go('memory')}>
          <IcMemory />
          長期記憶
        </button>
        <button className={'item' + (v.cat === 'tasks' ? ' on' : '')} onClick={() => go('tasks')}>
          <IcTasks />
          任務
        </button>
        <div className="sep" />
        <button className={'item' + (v.cat === 'providers' ? ' on' : '')} onClick={() => go('providers')}>
          <IcProviders />
          LLM 提供者
        </button>
        <button className={'item' + (v.cat === 'general' ? ' on' : '')} onClick={() => go('general')}>
          <IcGeneral />
          一般
        </button>
        <button className="foot on" onClick={() => s.setView({ page: 'chat' })}>
          <IcGear />
          設定
        </button>
      </nav>
      <div className="scon">
        {v.cat === 'profile' && (
          <>
            {back}
            <h3>個人檔案</h3>
            <p className="hint">{DESC.profile}</p>
            <ProfilePage s={s} fresh={v.edit === 'new'} />
          </>
        )}
        {v.cat === 'tasks' && <TasksPage key={s.profile?.id} s={s} back={back} />}
        {v.cat === 'general' && (
          <>
            {back}
            <h3>一般</h3>
            <p className="hint">{DESC.general}</p>
            <GeneralPage s={s} />
          </>
        )}
        {v.cat === 'model' && (
          <>
            {back}
            <h3>助理設定</h3>
            {/* 解開過造型才提「長什麼樣子」：沒解開的看不出有這個功能（09 §22） */}
            <p className="hint">{DESC.model + (hasSkins ? '、長什麼樣子。' : '。')}</p>
            <div className="ghd">模型</div>
            <ModelPage s={s} catalog={catalog} onAdd={() => go('providers', 'new')} />
            <div className="ghd">角色</div>
            <RoleGroup s={s} />
            <SkinPacks />
          </>
        )}
        {v.cat === 'folders' && (
          <>
            {back}
            <h3>授權資料夾</h3>
            <p className="hint">{DESC.folders}</p>
            <FolderList key={s.profile?.id} />
          </>
        )}
        {v.cat === 'skills' && <SkillsPage key={s.profile?.id} s={s} back={back} />}
        {v.cat === 'mcp' && !v.edit && (
          <>
            {back}
            <h3>MCP 伺服器</h3>
            <p className="hint">{DESC.mcp}</p>
            <McpList s={s} onOpen={(id) => go('mcp', id)} />
          </>
        )}
        {v.cat === 'mcp' && v.edit === 'new' && <McpAdd s={s} onBack={() => go('mcp')} />}
        {v.cat === 'mcp' && v.edit && v.edit !== 'new' && (
          <McpEditor key={v.edit} s={s} id={v.edit} onBack={() => go('mcp')} />
        )}
        {v.cat === 'memory' && (
          <>
            {back}
            <h3>長期記憶</h3>
            <p className="hint">{DESC.memory}</p>
            <MemoryPage s={s} />
          </>
        )}
        {v.cat === 'providers' && !v.edit && (
          <>
            {back}
            <h3>LLM 提供者</h3>
            <p className="hint">{DESC.providers}</p>
            <div className="group">
              {s.providers.map((p) => (
                <div key={p.id} className="gr row" onClick={() => go('providers', p.id)}>
                  <span className="lbl">
                    {p.name}
                    <small className={p.keyNeedsReentry ? 'err' : undefined}>
                      {p.keyNeedsReentry
                        ? 'API Key 需要重新輸入'
                        : p.kind === 'ollama'
                          ? '本機，不需要 API Key'
                          : p.hasKey
                            ? 'API Key 已設定'
                            : 'API Key 未設定'}
                    </small>
                  </span>
                  <IcChev />
                </div>
              ))}
              <div className="gr link" onClick={() => go('providers', 'new')}>
                新增提供者…
              </div>
            </div>
          </>
        )}
        {v.cat === 'providers' && v.edit && (
          <ProviderEditor key={v.edit} s={s} catalog={catalog} id={v.edit} onBack={() => go('providers')} />
        )}
      </div>
    </div>
  );
}

/**
 * 整理長對話（觀察記憶，UI-16，2026-12-09 使用者決定放在助理設定「能力」、上下文長度上面；長期記憶是所有對話共用，這個是每個對話自己的）：每個個人檔案一個開關，預設打開，下一則訊息生效。
 */
function OrganizeRow({ s }: { s: AppState }) {
  const p = s.profile;
  if (!p) return null;
  const on = p.organizeHistory !== false;
  return (
    <div className="gr cap">
      <IcOrganize />
      <span className="lbl">
        整理長對話
        <small>
          {on
            ? '對話太長時，先把之前的對話整理成重點，助理才記得前面講過的事；整理時會多呼叫模型'
            : '關掉時，對話太長只帶最近的部分，最前面的會被略過'}
        </small>
      </span>
      <button
        className={'switch' + (on ? ' on' : '')}
        aria-label="整理長對話"
        aria-pressed={on}
        onClick={() =>
          void api.profiles
            .update({ id: p.id, organizeHistory: !on })
            .then(s.refreshConfig)
            .catch(() => {})
        }
      />
    </div>
  );
}

/** 助理設定頁的「模型」：下拉選單依提供者分組；看圖片、深度思考開關；發布日期 */
function ModelPage({ s, catalog, onAdd }: { s: AppState; catalog: CatalogProvider[]; onAdd: () => void }) {
  const cur = s.profile?.model ?? null;
  if (!s.providers.length)
    return (
      <div className="group">
        <div className="gr">
          <span className="lbl val">還沒有 LLM 提供者</span>
        </div>
        <div className="gr link" onClick={onAdd}>
          新增提供者…
        </div>
      </div>
    );
  const curProvider = s.providers.find((p) => p.id === cur?.providerId);
  const kindOf = (p?: ProviderInfo) => p?.kind ?? '';
  const capOf = (pv?: ProviderInfo, m?: string) =>
    catalog.find((c) => c.id === kindOf(pv))?.models.find((x) => x.id === m);
  const cap = capOf(curProvider, cur?.model);
  const custom = isCustomKind(kindOf(curProvider));
  const visionSup = custom ? 'unknown' : (cap?.vision ?? 'unknown');
  const reasonSup = custom ? 'unknown' : (cap?.reasoning ?? 'unknown');

  const choose = async (providerId: string, model: string) => {
    const pv = s.providers.find((p) => p.id === providerId);
    const c = capOf(pv, model);
    // 換模型：兩個開關重設成新模型的預設值（看圖片支援就開，深度思考關）
    await api.providers.setModel({ providerId, model, vision: c?.vision === 'yes', reasoning: false });
    await s.refreshConfig();
  };
  const toggle = async (k: 'vision' | 'reasoning') => {
    if (!cur) return;
    await api.providers.setModel({ ...cur, [k]: !cur[k] });
    await s.refreshConfig();
  };
  const row = (k: 'vision' | 'reasoning', name: string, sup: string, Icon: () => React.ReactElement) => {
    const on = !!cur?.[k] && sup !== 'no';
    return (
      <div className="gr cap">
        <Icon />
        <span className="lbl">
          {name}
          {sup === 'no' ? (
            <small>這個模型不支援</small>
          ) : sup === 'unknown' ? (
            <small>判斷不出來，確定支援再打開</small>
          ) : null}
        </span>
        <button
          className={'switch' + (on ? ' on' : '') + (sup === 'no' ? ' dis' : '')}
          disabled={sup === 'no' || !cur}
          aria-label={name}
          aria-pressed={on}
          onClick={() => void toggle(k)}
        />
      </div>
    );
  };
  const curList = curProvider ? modelsFor(curProvider.kind, catalog, curProvider.models) : [];
  const inList = !!cur && curList.includes(cur.model);

  return (
    <>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            模型<small>{curProvider?.name ?? '還沒選'}</small>
          </span>
          <select
            value={cur && inList ? `${cur.providerId}|${cur.model}` : cur ? 'other' : ''}
            onChange={(e) => {
              const [pid, ...m] = e.target.value.split('|');
              if (pid && m.length) void choose(pid, m.join('|'));
            }}
          >
            {!cur && <option value="">選擇模型</option>}
            {cur && !inList && <option value="other">{cur.model}</option>}
            {s.providers.map((p) => {
              const list = modelsFor(p.kind, catalog, p.models);
              return (
                <optgroup key={p.id} label={p.name}>
                  {list.map((m) => (
                    <option key={m} value={`${p.id}|${m}`}>
                      {modelLabel(p.kind, catalog, m)}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </div>
        {cap?.deprecated && (
          <div className="gr">
            <span className="lbl">
              <small>提供者已停用這個模型，之後可能不能用，建議換一個</small>
            </span>
          </div>
        )}
      </div>
      {cur && (
        <CapGroup
          key={`${cur.providerId}|${cur.model}`}
          s={s}
          server={curProvider?.modelContext?.[cur.model]}
          rows={
            <>
              {row('vision', '看圖片', visionSup, IcImage)}
              {row('reasoning', '深度思考', reasonSup, IcBulb)}
            </>
          }
        />
      )}
      {cap?.releaseDate && (
        <div className="group">
          <div className="gr">
            <span className="lbl">發布日期</span>
            <span className="val">{cap.releaseDate.replaceAll('-', '/')}</span>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * 模型頁的「能力」群組（2026-12-08）：看圖片、深度思考、整理長對話（2026-12-09）、上下文長度一組；說明跟 App 其他列一樣放在名稱底下。
 * 上下文長度：Mastra 的模型資料和 AI SDK 都沒有這個數字。自訂網址的伺服器有回報（測試連線時查到）就先用它，
 * 使用者可以改；填的和伺服器一樣就不另存。都沒有＝對話紀錄最多帶 80,000 token。離開輸入框就存，換模型時清空。
 * 整理長對話打開時 Mastra 不照這個數字刪舊的，只在關掉時有用
 */
function CapGroup({ s, server, rows }: { s: AppState; server?: number; rows: React.ReactNode }) {
  const cur = s.profile?.model ?? null;
  const fmt = (n?: number) => (n ? n.toLocaleString('en-US') : '');
  const [text, setText] = useState(fmt(cur?.contextTokens ?? server));
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const [lo, hi] = CONTEXT_TOKENS_RANGE;
  const save = async () => {
    if (!cur) return;
    const t = text.replace(/[,\s]/g, '');
    const n = Number(t);
    if (t && (!Number.isInteger(n) || n < lo || n > hi)) {
      setErr(`上下文長度請填 ${lo.toLocaleString()}～${hi.toLocaleString()} 的整數`);
      return;
    }
    // 空白或跟伺服器回報的一樣＝不另存，用伺服器的（沒有就用預設）
    const want = !t || n === server ? undefined : n;
    setText(fmt(want ?? server));
    if (want === cur.contextTokens) return;
    try {
      const { contextTokens: _old, ...rest } = cur;
      await api.providers.setModel(want ? { ...rest, contextTokens: want } : rest);
      await s.refreshConfig();
      setErr('');
      setOk(true);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const mine = cur?.contextTokens;
  // 整理長對話打開時 Mastra 不照這個數字刪舊的（技術驗證 52），只在關掉時有用
  const ctxNote =
    s.profile?.organizeHistory !== false
      ? '整理長對話打開時，太長會先整理，不照這個數字刪掉舊的'
      : mine
        ? server
          ? `你填的；清空就用伺服器回報的 ${fmt(server)}`
          : '你填的；清空時對話紀錄最多帶 80,000'
        : server
          ? '伺服器回報的，可以自己改'
          : '看模型的說明填；沒填時對話紀錄最多帶 80,000';
  return (
    <>
      <div className="gtitle">能力</div>
      <div className="group">
        {rows}
        <OrganizeRow s={s} />
        <div className="gr cap">
          <IcContext />
          <span className="lbl">
            上下文長度
            {err ? (
              <small className="err">{err}</small>
            ) : (
              <small className={ok ? 'okt' : undefined}>{ok ? '已儲存' : ctxNote}</small>
            )}
          </span>
          <input
            type="text"
            className="ctx"
            inputMode="numeric"
            aria-label="上下文長度"
            placeholder="未設定"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setErr('');
              setOk(false);
            }}
            onBlur={() => void save()}
          />
          <span className="tunit">token</span>
        </div>
      </div>
    </>
  );
}

/**
 * 助理設定頁的「角色」（UI-10）：助理的名字（每個個人檔案一個，2026-12-03 從一般設定搬過來）、角色設定（App 原本寫死的那句指示，
 * 每個個人檔案可以改；一開始就是預設那句，清空＝預設；改過才在文字區左下角出現紅字的「還原預設」）。最上面是懸浮球造型（解開過才有，SkinPicker），
 * 順序是選造型 → 名字 → 角色設定（2026-12-03 使用者決定）。
 * 離開輸入框就存；字數在文字區右下，存好時旁邊顯示「已儲存」（跟長期記憶頁一樣）
 */
function RoleGroup({ s }: { s: AppState }) {
  const p = s.profile;
  const savedPersona = p?.persona ?? DEFAULT_PERSONA;
  const savedName = p?.assistantName ?? '';
  const [text, setText] = useState(savedPersona);
  const [name, setName] = useState(savedName);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setText(savedPersona);
    setName(savedName);
    setErr('');
  }, [p?.id, savedPersona, savedName]);
  useEffect(() => {
    if (!ok) return;
    const t = setTimeout(() => setOk(false), 1600);
    return () => clearTimeout(t);
  }, [ok]);
  if (!p) return null;
  const update = (u: { persona?: string; assistantName?: string }) => {
    setErr('');
    api.profiles
      .update({ id: p.id, ...u })
      .then(s.refreshConfig)
      .then(() => setOk(true))
      .catch((e: unknown) => setErr(String((e as Error)?.message ?? e)));
  };
  const savePersona = (v: string) => {
    const t = v.trim() || DEFAULT_PERSONA;
    if (t === savedPersona) setText(savedPersona);
    else update({ persona: t });
  };
  const n = text.length;
  return (
    <>
      <div className="group role">
        <SkinPicker />
        <div className="gr">
          <span className="lbl">
            助理的名字<small>助理介紹自己時用，可以不填</small>
          </span>
          <input
            type="text"
            aria-label="助理的名字"
            maxLength={PROFILE_NAME_MAX}
            placeholder="可以不填"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() !== savedName && update({ assistantName: name.trim() })}
          />
        </div>
        <div className="gr">
          <span className="lbl">
            角色設定<small>助理的角色和回答方式，下一則訊息生效</small>
          </span>
        </div>
        <div className="pbox">
          <textarea
            value={text}
            maxLength={PERSONA_MAX}
            aria-label="角色設定"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => savePersona(text)}
          />
          <div className={'cnt' + (PERSONA_MAX - n <= 200 ? ' near' : '')}>
            {/* 還原預設：文字區左下角的紅字（沒有框），改過才出現（2026-12-03 使用者決定） */}
            {savedPersona !== DEFAULT_PERSONA && (
              <button className="reset" onClick={() => savePersona(DEFAULT_PERSONA)}>
                還原預設
              </button>
            )}
            {err ? <span className="err">{err}</span> : ok ? <span className="okt">已儲存</span> : null}
            <span>
              {n.toLocaleString()} / {PERSONA_MAX.toLocaleString()}
            </span>
          </div>
        </div>
      </div>
    </>
  );
}

/** LLM 提供者編輯頁：提供者、名稱、網址；API Key 和測試連線同一列；刪除 */
function ProviderEditor({
  s,
  catalog,
  id,
  onBack,
}: {
  s: AppState;
  catalog: CatalogProvider[];
  id: string;
  onBack: () => void;
}) {
  const isNew = id === 'new';
  const p = s.providers.find((x) => x.id === id);
  const [kind, setKind] = useState(p?.kind ?? 'anthropic');
  const [name, setName] = useState(p?.name ?? '');
  const [url, setUrl] = useState(p?.url ?? '');
  const [key, setKey] = useState('');
  const [keyEdit, setKeyEdit] = useState(!p?.hasKey);
  const [test, setTest] = useState<{ st: '' | 'run' | 'ok' | 'bad'; msg?: string; ms?: number }>({ st: '' });
  const [err, setErr] = useState('');
  const [askDel, setAskDel] = useState(false);
  /** 新增時按「測試連線」就先存起來（才測得了）；之後的儲存都改這一筆，不會重複新增 */
  const [savedId, setSavedId] = useState<string | null>(isNew ? null : id);
  const custom = isCustomKind(kind);
  const nameOf = (k: string) => catalog.find((c) => c.id === k)?.name ?? k;
  const inUse = !!p && s.profile?.model?.providerId === p.id;

  /** 改現有的：改了就存（10 §4.2）；新增：按「新增」才存 */
  const save = async (over: Partial<{ kind: string; name: string; url: string }> = {}) => {
    const k = over.kind ?? kind;
    const input = {
      kind: k,
      name: (over.name ?? name).trim() || nameOf(k),
      ...(isCustomKind(k) ? { url: (over.url ?? url).trim() || (k === 'ollama' ? OLLAMA_DEFAULT_URL : '') } : {}),
    };
    setErr('');
    try {
      const newId = await api.providers.save({ ...(savedId ? { id: savedId } : {}), ...input });
      setSavedId(newId);
      if (key.trim()) {
        await api.providers.setApiKey(newId, key.trim());
        setKey('');
        setKeyEdit(false);
      }
      await s.refreshConfig();
      return newId;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    }
  };
  const runTest = async () => {
    setTest({ st: 'run' });
    const pid = await save();
    if (!pid) return setTest({ st: '' });
    const r = await api.providers.test(pid).catch((e: Error) => ({ ok: false, ms: 0, message: e.message }));
    setTest(r.ok ? { st: 'ok', ms: r.ms } : { st: 'bad', msg: r.message ?? '連線失敗' });
    await s.refreshConfig();
  };

  const sub =
    test.st === 'run' ? (
      <small>測試中…</small>
    ) : test.st === 'ok' ? (
      <small className="okt">連線成功（{((test.ms ?? 0) / 1000).toFixed(1)} 秒）</small>
    ) : test.st === 'bad' ? (
      <small className="err">{test.msg}</small>
    ) : p?.keyNeedsReentry ? (
      <small className="err">API Key 需要重新輸入</small>
    ) : kind !== 'ollama' && keyEdit ? (
      <small>只能寫入，存檔後看不到</small>
    ) : null;

  return (
    <>
      <button className="back" onClick={onBack}>
        <IcBack />
        LLM 提供者
      </button>
      <h3>{isNew ? '新增提供者' : p?.name}</h3>
      <p className="hint">所有個人檔案共用。</p>
      <div className="group">
        <div className="gr">
          <span className="lbl">提供者</span>
          <select
            value={kind}
            onChange={(e) => {
              const k = e.target.value;
              // 換提供者：API Key 清空，要重新輸入（10 §4.2）
              setKind(k);
              setKeyEdit(true);
              setTest({ st: '' });
              if (!name || name === nameOf(kind)) setName(nameOf(k));
              if (!isNew) void save({ kind: k, name: !name || name === nameOf(kind) ? nameOf(k) : name });
            }}
          >
            <optgroup label="常用">
              {COMMON_PROVIDERS.map((k) => (
                <option key={k} value={k}>
                  {nameOf(k)}
                </option>
              ))}
            </optgroup>
            <optgroup label="更多提供者">
              {catalog
                .filter((c) => !COMMON_PROVIDERS.includes(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </optgroup>
          </select>
        </div>
        <div className="gr">
          <span className="lbl">名稱{err && <small className="err">{err}</small>}</span>
          <input
            type="text"
            maxLength={20}
            placeholder={nameOf(kind)}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => !isNew && void save()}
          />
        </div>
        {custom && (
          <div className="gr">
            <span className="lbl">網址</span>
            <input
              type="text"
              placeholder={kind === 'ollama' ? OLLAMA_DEFAULT_URL : 'https://…/v1'}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() => !isNew && void save()}
            />
          </div>
        )}
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            API Key
            {sub}
          </span>
          {kind === 'ollama' ? (
            <span className="val">不需要</span>
          ) : keyEdit || !p?.hasKey ? (
            <input
              type="password"
              placeholder="貼上 API Key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onBlur={() => !isNew && key.trim() && void save()}
            />
          ) : (
            <>
              <span className="val">已設定</span>
              <button className="lnk" onClick={() => setKeyEdit(true)}>
                更換…
              </button>
            </>
          )}
          <button
            className="btn sm"
            disabled={test.st === 'run' || s.status !== 'running' || (kind === 'openai-compatible' && !url.trim())}
            onClick={() => void runTest()}
          >
            測試連線
          </button>
        </div>
      </div>
      {isNew ? (
        <div className="frm">
          <button
            className="btn"
            onClick={async () => {
              // 測試連線時已經先存了：按取消就把那一筆刪掉
              if (savedId) {
                await api.providers.delete(savedId).catch(() => {});
                await s.refreshConfig();
              }
              onBack();
            }}
          >
            取消
          </button>
          <button
            className="btn pri"
            onClick={async () => {
              const pid = await save();
              if (pid) onBack();
            }}
          >
            新增
          </button>
        </div>
      ) : (
        <div className="group">
          {inUse ? (
            <div className="gr danger off">
              <span className="lbl">
                刪除這個提供者…<small>「{s.profile?.name}」正在使用，先換成別的模型</small>
              </span>
            </div>
          ) : (
            <div className="gr danger" onClick={() => setAskDel(true)}>
              刪除這個提供者…
            </div>
          )}
        </div>
      )}
      <div className={'alert-bg' + (askDel ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskDel(false)}>
        <div className="alert" role="alertdialog">
          <b>刪除「{p?.name}」？</b>
          <p>API Key 也會一起刪除，無法復原。</p>
          <div className="row">
            <button autoFocus onClick={() => setAskDel(false)}>
              取消
            </button>
            <button
              className="del"
              onClick={async () => {
                await api.providers.delete(id);
                setAskDel(false);
                await s.refreshConfig();
                onBack();
              }}
            >
              刪除
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
