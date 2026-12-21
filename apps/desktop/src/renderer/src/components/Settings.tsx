// 設定頁（10 §4、§4.2）：個人檔案、助理設定（模型、角色；解開造型後角色多懸浮球造型，09 §22）、授權資料夾、MCP、Skill、長期記憶、任務、LLM 提供者、一般
import { useEffect, useState } from 'react';
import {
  COMMON_PROVIDERS,
  CONTEXT_TOKENS_RANGE,
  DEFAULT_PERSONA,
  isCustomKind,
  NAME_MAX,
  nameProblem,
  OLLAMA_DEFAULT_URL,
  PERSONA_MAX,
  providerInUse,
  providerUrlProblem,
  type CatalogProvider,
  type ProviderDraft,
  type ProviderInfo,
} from '@projecta/shared';
import { api, type AppState, type SettingsCat } from '../state';
import { useErr, useRowErrs } from './useErr';
import { leaveNow, useEditing } from './leave';
import { chooseModel, defaultProviderName, kindName, testText, useProviderTest } from '../providers';
import {
  IcBulb,
  IcChev,
  IcContext,
  IcFolder,
  IcGear,
  IcGeneral,
  IcImage,
  IcMcp,
  IcSkill,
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
import { GeneralPage, ProfilePage } from './Profiles';
import { Avatar, Count, FormActions, Lbl, PageHead, SHARED, Switch } from './controls';
import { TasksPage } from './Tasks';
import { Confirm } from './Alert';

const DESC = {
  profile: '這個個人檔案的名稱、稱呼、類型和強調色。',
  model: '這個個人檔案的助理：用哪個模型、叫什麼、怎麼說話',
  folders: '助理可以讀寫這裡列出的資料夾，包含子資料夾。',
  mcp: '外部工具。伺服器所有個人檔案共用，開關只影響目前的個人檔案。',
  memory: '助理在對話中記住的事，這個個人檔案的所有對話共用。',
  providers: 'API Key 和連線，所有個人檔案共用。',
  general: SHARED,
};
export function Settings({ s }: { s: AppState }) {
  const catalog = s.catalog;
  const hasSkins = useHasBallSkins();
  const v = s.view.page === 'settings' ? s.view : { page: 'settings' as const, cat: 'model' as const };
  /** 一次新增好幾個 MCP 伺服器後，清單要捲到的那一列 */
  const [mcpFocus, setMcpFocus] = useState<string>();
  /** from：從哪一頁來的，做完回那一頁（助理設定 → 新增提供者，08F-8） */
  const go = (cat: SettingsCat, edit?: string | 'new', from?: SettingsCat) => {
    setMcpFocus(undefined);
    s.setView({ page: 'settings', cat, ...(edit ? { edit } : {}), ...(from ? { from } : {}) });
  };
  const toChat = () => s.setView({ page: 'chat' });
  /** 分類頁的標題：返回對話 */
  const head = (title: string, hint: string) => <PageHead back="對話" onBack={toChat} title={title} hint={hint} />;

  return (
    <div className="settings">
      <nav className="scat">
        <button className={'item acct' + (v.cat === 'profile' ? ' on' : '')} onClick={() => go('profile')}>
          <Avatar name={s.profile?.name} color={s.profile?.color} />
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
        <button className={'item' + (v.cat === 'memory' ? ' on' : '')} onClick={() => go('memory')}>
          <IcBulb />
          長期記憶
        </button>
        <button className={'item' + (v.cat === 'skills' ? ' on' : '')} onClick={() => go('skills')}>
          <IcSkill />
          Skill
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
      <div className="scon" key={s.visit}>
        {v.cat === 'profile' && (
          <>
            {head('個人檔案', DESC.profile)}
            <ProfilePage s={s} fresh={v.edit === 'new'} />
          </>
        )}
        {v.cat === 'tasks' && <TasksPage key={s.profile?.id} s={s} onBack={toChat} pick={v.edit} />}
        {v.cat === 'general' && (
          <>
            {head('一般', DESC.general)}
            <GeneralPage s={s} />
          </>
        )}
        {v.cat === 'model' && (
          <>
            {/* 解開過造型才提「長什麼樣子」：沒解開的看不出有這個功能（09 §22） */}
            {head('助理設定', DESC.model + (hasSkins ? '、長什麼樣子。' : '。'))}
            <div className="ghd">模型</div>
            <ModelPage
              key={s.profile?.id}
              s={s}
              catalog={catalog}
              {...(v.edit ? { pick: v.edit } : {})}
              onAdd={() => go('providers', 'new', 'model')}
            />
            <div className="ghd">角色</div>
            <RoleGroup s={s} />
            <SkinPacks />
          </>
        )}
        {v.cat === 'folders' && (
          <>
            {head('授權資料夾', DESC.folders)}
            <FolderList key={s.profile?.id} />
          </>
        )}
        {v.cat === 'skills' && <SkillsPage key={s.profile?.id} s={s} onBack={toChat} />}
        {v.cat === 'mcp' && !v.edit && (
          <>
            {head('MCP 伺服器', DESC.mcp)}
            <McpList s={s} onOpen={(id) => go('mcp', id)} {...(mcpFocus ? { focus: mcpFocus } : {})} />
          </>
        )}
        {v.cat === 'mcp' && v.edit === 'new' && (
          <McpAdd
            s={s}
            onBack={() => go('mcp')}
            onAdded={(ids) => {
              // 新增一個：打開它的頁面；好幾個：回清單、捲到第一個新的（UI-18）
              if (ids.length === 1) return go('mcp', ids[0]);
              go('mcp');
              setMcpFocus(ids[0]); // go() 會清掉，所以放在後面
            }}
          />
        )}
        {v.cat === 'mcp' && v.edit && v.edit !== 'new' && (
          <McpEditor key={v.edit} s={s} id={v.edit} onBack={() => go('mcp')} />
        )}
        {v.cat === 'memory' && (
          <>
            {head('長期記憶', DESC.memory)}
            <MemoryPage key={s.profile?.id} s={s} />
          </>
        )}
        {v.cat === 'providers' && !v.edit && (
          <>
            {head('LLM 提供者', DESC.providers)}
            <div className="group">
              {s.providers.length === 0 && (
                <div className="gr">
                  <span className="lbl val">還沒有 LLM 提供者</span>
                </div>
              )}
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
          <ProviderEditor
            key={v.edit}
            s={s}
            catalog={catalog}
            id={v.edit}
            back={v.from === 'model' ? '助理設定' : 'LLM 提供者'}
            onBack={() => (v.from === 'model' ? go('model') : go('providers'))}
            onSaved={(pid) => (v.from === 'model' ? go('model', pid) : go('providers'))}
          />
        )}
      </div>
    </div>
  );
}

/**
 * 整理長對話（觀察記憶，UI-16，2026-12-09 使用者決定放在助理設定「能力」、上下文長度上面；長期記憶是所有對話共用，這個是每個對話自己的）：每個個人檔案一個開關，預設打開，下一則訊息生效。
 * 存不進去：原因在這一列下面，開關回到原本的位置（UI-35）
 */
function OrganizeRow({ s }: { s: AppState }) {
  const { err, run } = useErr();
  const p = s.profile;
  if (!p) return null;
  const on = p.organizeHistory !== false;
  return (
    <div className="gr cap">
      <IcOrganize />
      <Lbl
        err={err}
        note={
          on
            ? '對話太長時，先把之前的對話整理成重點，助理才記得前面講過的事；整理時會多呼叫模型'
            : '關掉時，對話太長只帶最近的部分，最前面的會被略過'
        }
      >
        整理長對話
      </Lbl>
      <Switch
        on={on}
        label="整理長對話"
        onChange={(v) => void run(() => api.profiles.update({ id: p.id, organizeHistory: v }))}
      />
    </div>
  );
}

/** 提供者的 Key 有問題（08F-7）：要到「LLM 提供者」補，原因寫在模型那一列下面 */
const keyProblem = (p?: ProviderInfo) =>
  !p
    ? ''
    : p.keyNeedsReentry
      ? `「${p.name}」的 API Key 需要重新輸入，到「LLM 提供者」設定`
      : !isCustomKind(p.kind) && !p.hasKey
        ? `「${p.name}」還沒有 API Key，到「LLM 提供者」設定`
        : '';

/**
 * 助理設定頁的「模型」（2026-12-18 使用者決定改成兩段）：第一列選 LLM 提供者，第二列選那個提供者的模型；
 * 伺服器沒有模型清單的提供者，第二列是輸入框（離開欄位就存）。換提供者時還沒存，選了模型才存。
 * 看圖片、深度思考開關；發布日期。pick：從這頁新增好的提供者（08F-8），先選好它
 */
function ModelPage({
  s,
  catalog,
  pick,
  onAdd,
}: {
  s: AppState;
  catalog: CatalogProvider[];
  pick?: string;
  onAdd: () => void;
}) {
  const cur = s.profile?.model ?? null;
  const rows = useRowErrs();
  /** 在這頁換了、還沒選模型的提供者 */
  const [sel, setSel] = useState<string | undefined>(pick);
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
  const byId = (id?: string) => s.providers.find((p) => p.id === id);
  const curProvider = byId(cur?.providerId);
  const capOf = (pv?: ProviderInfo, m?: string) =>
    catalog.find((c) => c.id === pv?.kind)?.models.find((x) => x.id === m);
  const cap = capOf(curProvider, cur?.model);
  const custom = isCustomKind(curProvider?.kind ?? '');
  const visionSup = custom ? 'unknown' : (cap?.vision ?? 'unknown');
  const reasonSup = custom ? 'unknown' : (cap?.reasoning ?? 'unknown');
  /** 畫面上選的提供者：這頁換過的，沒換過是現在用的 */
  const shown = byId(sel) ?? curProvider;
  const list = shown ? modelsFor(shown.kind, catalog, shown.models) : [];
  /** 現在用的模型（選的提供者就是現在用的才有） */
  const mine = cur && shown && cur.providerId === shown.id ? cur.model : '';

  const choose = (model: string) =>
    shown &&
    void rows
      .run('model', () => chooseModel(shown.id, model, capOf(shown, model)))
      .then((ok) => ok && setSel(undefined));
  const toggle = (k: 'vision' | 'reasoning') =>
    cur && void rows.run(k, () => api.providers.setModel({ ...cur, [k]: !cur[k] }));
  const row = (k: 'vision' | 'reasoning', name: string, sup: string, Icon: () => React.ReactElement) => {
    const on = !!cur?.[k] && sup !== 'no';
    return (
      <div className="gr cap">
        <Icon />
        <Lbl
          err={rows.of(k)}
          note={sup === 'no' ? '這個模型不支援' : sup === 'unknown' ? '判斷不出來，確定支援再打開' : undefined}
        >
          {name}
        </Lbl>
        <Switch on={on} label={name} disabled={sup === 'no' || !cur} onChange={() => toggle(k)} />
      </div>
    );
  };

  return (
    <>
      <div className="group">
        <div className="gr">
          <Lbl err={keyProblem(shown)}>LLM 提供者</Lbl>
          <select value={shown?.id ?? ''} onChange={(e) => setSel(e.target.value)}>
            {!shown && <option value="">選擇提供者</option>}
            {s.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        {shown && list.length > 0 && (
          <div className="gr">
            <Lbl err={rows.of('model')}>模型</Lbl>
            <select value={mine} onChange={(e) => e.target.value && choose(e.target.value)}>
              {!mine && <option value="">選擇模型</option>}
              {/* 以前自己輸入、不在清單上的模型：照樣列出來，看得到現在用的是哪個 */}
              {mine && !list.includes(mine) && <option value={mine}>{mine}</option>}
              {list.map((m) => (
                <option key={m} value={m}>
                  {modelLabel(shown.kind, catalog, m)}
                </option>
              ))}
            </select>
          </div>
        )}
        {shown && list.length === 0 && (
          <ModelNameRow key={shown.id} saved={mine} err={rows.of('model')} onSave={choose} />
        )}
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
          key={`${s.profile?.id}|${cur.providerId}|${cur.model}`}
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

/** 伺服器沒有模型清單時的「模型」：輸入框，離開欄位就存；saved：現在用的模型（換了提供者時是空的） */
function ModelNameRow(p: { saved: string; err: string; onSave: (model: string) => void }) {
  const [text, setText] = useState(p.saved);
  return (
    <div className="gr">
      <Lbl err={p.err || '這個伺服器沒有模型清單，照伺服器上的名稱輸入'}>模型</Lbl>
      <input
        type="text"
        placeholder="模型名稱"
        aria-label="模型"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() && text.trim() !== p.saved && p.onSave(text.trim())}
      />
    </div>
  );
}

/**
 * 模型頁的「能力」群組（2026-12-08）：看圖片、深度思考、整理長對話（2026-12-09）、上下文長度一組；說明跟 App 其他列一樣放在名稱底下。
 * 上下文長度：Mastra 的模型資料和 AI SDK 都沒有這個數字。自訂網址的伺服器有回報（測試連線時查到）就先用它，
 * 使用者可以改；填的和伺服器一樣就不另存。都沒有＝對話紀錄最多帶 80,000 token。離開輸入框就存（不顯示「已儲存」，UI-35），換模型時清空。
 * 整理長對話打開時 Mastra 不照這個數字刪舊的，只在關掉時有用
 */
function CapGroup({ s, server, rows }: { s: AppState; server?: number; rows: React.ReactNode }) {
  const cur = s.profile?.model ?? null;
  const fmt = (n?: number) => (n ? n.toLocaleString('en-US') : '');
  const [text, setText] = useState(fmt(cur?.contextTokens ?? server));
  const { err, setErr, run } = useErr();
  const [lo, hi] = CONTEXT_TOKENS_RANGE;
  const save = () => {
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
    const { contextTokens: _old, ...rest } = cur;
    void run(() => api.providers.setModel(want ? { ...rest, contextTokens: want } : rest));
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
          <Lbl err={err} note={ctxNote}>
            上下文長度
          </Lbl>
          <input
            type="text"
            className="ctxlen"
            inputMode="numeric"
            aria-label="上下文長度"
            placeholder="未設定"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setErr('');
            }}
            onBlur={save}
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
 * 離開輸入框就存，不顯示「已儲存」；存不進去的原因在那一列的標籤下面（UI-35）；字數在文字區右下
 */
function RoleGroup({ s }: { s: AppState }) {
  const p = s.profile;
  const savedPersona = p?.persona ?? DEFAULT_PERSONA;
  const savedName = p?.assistantName ?? '';
  const [text, setText] = useState(savedPersona);
  const [name, setName] = useState(savedName);
  const nameSave = useErr();
  const personaSave = useErr();
  useEffect(() => {
    setText(savedPersona);
    setName(savedName);
    nameSave.setErr('');
    personaSave.setErr('');
  }, [p?.id, savedPersona, savedName]);
  if (!p) return null;
  const savePersona = (v: string) => {
    const t = v.trim() || DEFAULT_PERSONA;
    if (t === savedPersona) setText(savedPersona);
    else void personaSave.run(() => api.profiles.update({ id: p.id, persona: t }));
  };
  return (
    <>
      <div className="group role">
        <SkinPicker />
        <div className="gr">
          <Lbl err={nameSave.err} note="助理介紹自己時用，可以不填">
            助理的名字
          </Lbl>
          <input
            type="text"
            aria-label="助理的名字"
            maxLength={NAME_MAX}
            placeholder="可以不填"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() =>
              name.trim() !== savedName &&
              void nameSave.run(() => api.profiles.update({ id: p.id, assistantName: name.trim() }))
            }
          />
        </div>
        <div className="gr">
          <Lbl err={personaSave.err} note="助理的角色和回答方式，下一則訊息生效">
            角色設定
          </Lbl>
        </div>
        <div className="pbox">
          <textarea
            value={text}
            maxLength={PERSONA_MAX}
            aria-label="角色設定"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => savePersona(text)}
          />
          <Count n={text.length} max={PERSONA_MAX}>
            {/* 還原預設：文字區左下角的紅字（沒有框），改過才出現（2026-12-03 使用者決定） */}
            {savedPersona !== DEFAULT_PERSONA && (
              <button className="reset" onClick={() => savePersona(DEFAULT_PERSONA)}>
                還原預設
              </button>
            )}
          </Count>
        </div>
      </div>
    </>
  );
}

/**
 * LLM 提供者編輯頁（UI-35 ②）：提供者、名稱、網址；API Key 和測試連線同一列。按「儲存」才存，Key 和測試查到的模型一起存（08F-5）；
 * 測試連線用畫面上現在填的（還沒存）。填錯在那一列下面、「儲存」灰掉；存不進去在按鈕左邊；刪除在同一列最左邊。
 * 換種類先問（Key 會清掉、用它的個人檔案要重新選模型，08F-4）；改過沒存就離開先問
 */
function ProviderEditor({
  s,
  catalog,
  id,
  back,
  onBack,
  onSaved,
}: {
  s: AppState;
  catalog: CatalogProvider[];
  id: string;
  /** 返回鍵的字：從哪一頁來的 */
  back: string;
  onBack: () => void;
  /** 存好了：回到來的那一頁（從助理設定來的，選好這個提供者） */
  onSaved: (providerId: string) => void;
}) {
  const isNew = id === 'new';
  const p = s.providers.find((x) => x.id === id);
  const first = { kind: p?.kind ?? 'anthropic', name: p?.name ?? '', url: p?.url ?? '' };
  const [kind, setKind] = useState(first.kind);
  const [name, setName] = useState(first.name);
  const [url, setUrl] = useState(first.url);
  const [key, setKey] = useState('');
  const [keyEdit, setKeyEdit] = useState(!p?.hasKey);
  const { test, run: runTest, reset: resetTest } = useProviderTest();
  const saving = useErr();
  const [askDel, setAskDel] = useState(false);
  /** 換種類前先問：要換成的種類 */
  const [askKind, setAskKind] = useState<string | null>(null);
  const others = s.providers.filter((x) => x.id !== id).map((x) => x.name);
  const nameErr = name.trim() ? nameProblem(name, others, '提供者') : '';
  const urlErr = url.trim() || kind === 'openai-compatible' ? providerUrlProblem(kind, url) : '';
  const found = test.st === 'ok' ? test.r : undefined;
  const dirty =
    kind !== first.kind || name.trim() !== first.name || url.trim() !== first.url || !!key.trim() || !!found?.models;
  useEditing(dirty, isNew ? '新增提供者' : (p?.name ?? ''));

  const draft = (): ProviderDraft => ({
    ...(isNew ? {} : { id }),
    kind,
    url,
    ...(key.trim() ? { key: key.trim() } : {}),
  });
  const save = () =>
    void saving.run(async () => {
      const pid = await api.providers.save({
        ...draft(),
        name: name.trim() || defaultProviderName(kind, catalog, others),
        ...(found?.models ? { models: found.models } : {}),
        ...(found?.modelContext ? { modelContext: found.modelContext } : {}),
      });
      leaveNow(() => onSaved(pid));
    });
  const applyKind = (k: string) => {
    // 換提供者：API Key 要重新輸入（10 §4.2）、測試結果不算了；名稱是原本種類的預設名稱就跟著換
    if (name.trim() === defaultProviderName(kind, catalog, others)) setName('');
    setKind(k);
    setKeyEdit(true);
    setKey('');
    resetTest();
  };
  const kindText = () =>
    [
      p?.hasKey ? '原本的 API Key 會清掉' : '',
      p?.usedBy.length ? `${p.usedBy.map((u) => `「${u}」`).join('')}用這個提供者，要重新選模型` : '',
    ]
      .filter(Boolean)
      .join('；') + '。';

  const t = testText(test);
  const keyNote = t ? (
    <small className={t.cls}>{t.text}</small>
  ) : p?.keyNeedsReentry && !key.trim() ? (
    <small className="err">API Key 需要重新輸入</small>
  ) : kind !== 'ollama' ? (
    <small>加密存在這台電腦</small>
  ) : null;

  return (
    <>
      <PageHead back={back} onBack={onBack} title={isNew ? '新增提供者' : p?.name} hint={SHARED} />
      <div className="group">
        <div className="gr">
          <span className="lbl">提供者</span>
          <select
            value={kind}
            onChange={(e) => {
              const k = e.target.value;
              // 存著的提供者換成別的種類：Key 有存或有人在用，先問（儲存時才真的換）
              if (p && k !== p.kind && (p.hasKey || p.usedBy.length)) setAskKind(k);
              else applyKind(k);
            }}
          >
            <optgroup label="常用">
              {COMMON_PROVIDERS.map((k) => (
                <option key={k} value={k}>
                  {kindName(k, catalog)}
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
          <Lbl err={nameErr}>名稱</Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            placeholder={defaultProviderName(kind, catalog, others)}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {isCustomKind(kind) && (
          <div className="gr">
            <Lbl err={urlErr}>網址</Lbl>
            <input
              type="text"
              placeholder={kind === 'ollama' ? OLLAMA_DEFAULT_URL : 'https://…/v1'}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                resetTest();
              }}
            />
          </div>
        )}
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            API Key
            {keyNote}
          </span>
          {kind === 'ollama' ? (
            <span className="val">不需要</span>
          ) : keyEdit || !p?.hasKey ? (
            <input
              type="password"
              placeholder="貼上 API Key"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                resetTest();
              }}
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
            disabled={test.st === 'run' || s.status !== 'running' || !!urlErr}
            onClick={() => void runTest(draft())}
          >
            測試連線
          </button>
        </div>
      </div>
      <FormActions
        {...(p
          ? {
              del: {
                label: '刪除這個提供者…',
                // 有個人檔案在用：不先問，直接說原因（Main 也會擋）
                onClick: () => (p.usedBy.length ? saving.setErr(providerInUse(p.usedBy)) : setAskDel(true)),
              },
            }
          : {})}
        err={saving.err}
        busy={saving.busy}
        can={!nameErr && !urlErr && (isNew || dirty)}
        onCancel={() => leaveNow(onBack)}
        onSave={save}
      />
      <Confirm
        open={!!askKind}
        onClose={() => setAskKind(null)}
        title={`換成「${kindName(askKind ?? '', catalog)}」？`}
        text={kindText()}
        action="換種類"
        onConfirm={() => askKind && applyKind(askKind)}
      />
      <Confirm
        open={askDel}
        onClose={() => setAskDel(false)}
        title={`刪除「${p?.name}」？`}
        text="API Key 也會一起刪除，無法復原。"
        onConfirm={() => saving.run(() => api.providers.delete(id)).then((ok) => ok && leaveNow(onBack))}
      />
    </>
  );
}
