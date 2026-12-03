// 設定頁（10 §4、§4.2）：個人檔案、模型、授權資料夾、MCP、長期記憶、任務、LLM 提供者、一般；解開造型後多一頁懸浮球造型（09 §22）
import { useState } from 'react';
import { isCustomKind, OLLAMA_DEFAULT_URL, type CatalogProvider, type ProviderInfo } from '@projecta/shared';
import { api, type AppState } from '../state';
import {
  IcBack,
  IcBall,
  IcBulb,
  IcChev,
  IcFolder,
  IcGear,
  IcGeneral,
  IcImage,
  IcMcp,
  IcSkill,
  IcMemory,
  IcModel,
  IcProviders,
  IcTasks,
} from './icons';
import { McpAdd, McpEditor, McpList } from './Mcp';
import { MemoryPage } from './Memory';
import { SkillsPage } from './Skills';
import { ActivityPage } from './Activity';
import { BallSkinsPage, useHasBallSkins } from './BallSkins';
import { FolderList } from './Folders';
import { modelsFor } from './Onboarding';
import { colorOf, GeneralPage, ProfilePage } from './Profiles';
import { TasksPage } from './Tasks';

const DESC = {
  profile: '這個個人檔案的名稱、稱呼、類型和強調色。',
  model: '這個個人檔案對話時用的模型。',
  folders: '助理只能讀寫這裡列出的資料夾，包含子資料夾。',
  mcp: '外部工具。伺服器所有個人檔案共用，開關只影響目前的個人檔案。',
  memory: '助理在對話中記住的事，這個個人檔案的所有對話共用。',
  tasks: '時間到或手動執行。在對話中說「每週五下午 4 點幫我整理週報」也能建立。',
  providers: 'API Key 和連線，所有個人檔案共用。',
  general: '所有個人檔案共用。',
  skins: '你解開的造型，點一下就換。所有個人檔案共用。',
};
type Cat = 'profile' | 'model' | 'folders' | 'mcp' | 'skills' | 'memory' | 'tasks' | 'providers' | 'general' | 'skins';
const COMMON = ['openai', 'anthropic', 'google', 'openrouter', 'ollama', 'openai-compatible'];

export function Settings({ s }: { s: AppState }) {
  const catalog = s.catalog;
  const hasSkins = useHasBallSkins();
  const v0 = s.view.page === 'settings' ? s.view : { page: 'settings' as const, cat: 'model' as const };
  // 造型區只在解開後才有：沒有的時候（例如重新載入後包不見了）回到一般
  const v = v0.cat === 'skins' && !hasSkins ? { ...v0, cat: 'general' as const } : v0;
  const go = (cat: Cat, edit?: string | 'new') => s.setView({ page: 'settings', cat, ...(edit ? { edit } : {}) });
  const back = (
    <button className="back" onClick={() => s.setView({ page: 'chat' })}>
      <IcBack />
      對話
    </button>
  );

  return (
    <div className="settings" style={{ display: 'flex' }}>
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
          模型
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
        {/* 懸浮球造型：解開後才有，放在「一般」上面（2026-12-03 使用者決定） */}
        {hasSkins && (
          <button className={'item' + (v.cat === 'skins' ? ' on' : '')} onClick={() => go('skins')}>
            <IcBall />
            懸浮球造型
          </button>
        )}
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
        {v.cat === 'skins' && (
          <>
            {back}
            <h3>懸浮球造型</h3>
            <p className="hint">{DESC.skins}</p>
            <BallSkinsPage />
          </>
        )}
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
            <h3>模型</h3>
            <p className="hint">{DESC.model}</p>
            <ModelPage s={s} catalog={catalog} onAdd={() => go('providers', 'new')} />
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
        {v.cat === 'memory' && !v.edit && (
          <>
            {back}
            <h3>長期記憶</h3>
            <p className="hint">{DESC.memory}</p>
            <MemoryPage s={s} onActivity={() => go('memory', 'activity')} />
          </>
        )}
        {v.cat === 'memory' && v.edit === 'activity' && <ActivityPage s={s} onBack={() => go('memory')} />}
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

/** 模型頁：下拉選單依提供者分組；看圖片、深度思考開關；發布日期 */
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
                      {m}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </div>
      </div>
      {cur && (
        <div className="group">
          {row('vision', '看圖片', visionSup, IcImage)}
          {row('reasoning', '深度思考', reasonSup, IcBulb)}
        </div>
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
              {COMMON.map((k) => (
                <option key={k} value={k}>
                  {nameOf(k)}
                </option>
              ))}
            </optgroup>
            <optgroup label="更多提供者">
              {catalog
                .filter((c) => !COMMON.includes(c.id))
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
