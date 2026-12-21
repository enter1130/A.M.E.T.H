// 設定頁「MCP 伺服器」（10 §4.4、UI-03；規則以 07 §7 為準）
// 伺服器設定（指令、網址、Token）和工具權限所有個人檔案共用；開關只影響目前的個人檔案
import { useEffect, useRef, useState } from 'react';
import {
  isBuiltinFileDuplicate,
  MCP_ALL_TOOLS,
  mcpFieldProblem,
  mcpLoginKept,
  NAME_MAX,
  OAUTH_REDIRECT_URL,
  parseMcpConfig,
  parseMcpJson,
  type McpAuth,
  type McpParsedServer,
  type McpPermission,
  type McpServerInfo,
  type McpServerType,
  type McpToolInfo,
} from '@projecta/shared';
import { AGENT_DOWN, api, type AppState } from '../state';
import { joinCommand, splitCommand } from '../commandLine';
import { useErr, useRowErrs } from './useErr';
import { leave, leaveNow, useEditing } from './leave';
import { IcChev, IcMcp, IcWarn } from './icons';
import { FormActions, Lbl, LoadFailRow, PageHead, Seg, SHARED, Switch } from './controls';
import { Confirm, DangerRow } from './Alert';

const PERM: [McpPermission, string][] = [
  ['allow', '允許'],
  ['ask', '詢問'],
  ['deny', '拒絕'],
];
const JSON_EG =
  '{\n  "mcpServers": {\n    "github": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-github"],\n      "env": { "GITHUB_TOKEN": "ghp_..." }\n    }\n  }\n}';
/** 本機程式的提醒（UI-12 A、UI-19）：逐項填寫放在「類型」標籤下面；貼上 JSON 放在本機伺服器那一列，前面加「本機程式，」 */
const LOCAL_WARN = '會在你的電腦上執行，請確認來源可信；需要 Node.js 或 Python';

/**
 * 清單每一列、伺服器頁「狀態」下方的小字（UI-36 ①）：目前個人檔案那條連線的狀態，照實寫
 * （沒啟用、助理沒在運作不再寫「連線中…」）
 */
function StatusText({ s, m }: { s: AppState; m: McpServerInfo }) {
  if (!m.enabled) return <small>在「{s.profile?.name ?? ''}」中已關閉</small>;
  if (s.status !== 'running') return <small>{AGENT_DOWN}</small>;
  const st = m.status;
  if (st?.loggingIn) return <small>等你在瀏覽器登入…</small>;
  if (st?.state === 'connected') return <small className="okt">已連線 · {st.toolCount ?? 0} 個工具</small>;
  if (st?.state === 'needsLogin') return <small className="err">需要登入</small>;
  if (st?.state === 'error') return <small className="err">{st.error}</small>;
  return <small>連線中…</small>;
}

/** 驗證方式的選項（09 §13、UI-07）：在瀏覽器登入只有「網址」類型才有（MCP 標準只規範遠端伺服器） */
const authOptions = (type: McpServerType): [McpAuth, string][] => [
  ['none', '不需要'],
  ['key', type === 'local' ? '環境變數（API Key、Token）' : 'HTTP 標頭（API Key、Token）'],
  ...(type === 'url' ? ([['oauth', '在瀏覽器登入（OAuth）']] as [McpAuth, string][]) : []),
];

function AuthSelect({
  type,
  value,
  onPick,
  note,
}: {
  type: McpServerType;
  value: McpAuth;
  onPick: (a: McpAuth) => void;
  /** 下面一行灰字（在瀏覽器登入時：伺服器頁說明登入跟著個人檔案，UI-18；新增頁說新增後去哪裡登入，UI-19） */
  note?: string;
}) {
  return (
    <div className="gr">
      <span className="lbl">
        驗證方式
        {note && <small>{note}</small>}
      </span>
      <select value={value} onChange={(e) => onPick(e.target.value as McpAuth)}>
        {authOptions(type).map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * 進階設定（在瀏覽器登入時）：用戶端 ID（選填；沒填時用動態註冊，伺服器不支援才要填，09 §13）、
 * 用戶端密鑰（2026-12-08：Google 這類登入服務要求；只能寫入，存檔後看不到；可以清除，UI-36 ②）、
 * 回呼網址（自己去登入服務註冊用戶端的人照這個填）。跟著表單按「儲存」才存。
 * relogin：改了網址、用戶端 ID 或密鑰，儲存後每個個人檔案都要重新登入（提醒寫在改到的那一列下面）
 */
function ClientIdRows(p: {
  id: string;
  onId: (v: string) => void;
  /** 新的用戶端密鑰；null＝清除 */
  secret: string | null;
  onSecret: (v: string | null) => void;
  /** 已經存著用戶端密鑰（顯示「已設定」，按「更換…」才能輸入） */
  secretSet: boolean;
  idChanged: boolean;
  relogin: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [secretEdit, setSecretEdit] = useState(!p.secretSet);
  const [copied, setCopied] = useState(false);
  const warn = '要重新登入';
  return (
    <>
      <div className="gr link" onClick={() => setOpen(!open)}>
        {open ? '隱藏進階設定' : '進階設定…'}
      </div>
      {open && (
        <div className="gr">
          <Lbl
            note="伺服器不能自動註冊時才填"
            {...(p.relogin && p.idChanged ? { warn: `改了用戶端 ID，${warn}` } : {})}
          >
            用戶端 ID
          </Lbl>
          <input type="text" placeholder="例如：8f3c…" value={p.id} onChange={(e) => p.onId(e.target.value)} />
        </div>
      )}
      {open && (
        <div className="gr">
          <Lbl
            {...(p.relogin && (p.secret === null || !!p.secret) ? { warn: `改了用戶端密鑰，${warn}` } : {})}
            {...(p.secretSet && !secretEdit ? {} : { note: '登入服務要求時才填，例如 Google' })}
          >
            用戶端密鑰
          </Lbl>
          {p.secret === null ? (
            <>
              <span className="val">儲存後清除</span>
              <button className="lnk" onClick={() => p.onSecret('')}>
                復原
              </button>
            </>
          ) : p.secretSet && !secretEdit ? (
            <>
              <span className="val">已設定</span>
              <button className="lnk" onClick={() => setSecretEdit(true)}>
                更換…
              </button>
              <button className="act" onClick={() => p.onSecret(null)}>
                清除
              </button>
            </>
          ) : (
            <input type="password" placeholder="值" value={p.secret} onChange={(e) => p.onSecret(e.target.value)} />
          )}
        </div>
      )}
      {open && (
        <div className="gr">
          <Lbl note={copied ? '已複製' : '註冊用戶端時填這個'}>回呼網址</Lbl>
          <span className="val mono">{OAUTH_REDIRECT_URL}</span>
          <button
            className="lnk"
            onClick={() => void navigator.clipboard.writeText(OAUTH_REDIRECT_URL).then(() => setCopied(true))}
          >
            複製
          </button>
        </div>
      )}
    </>
  );
}

/**
 * 機密（環境變數或 HTTP 標頭）一組一列（UI-36 ③）：存著的寫「已設定」，可以「更換…」「移除」；
 * 「加一組…」多一列名稱和值。值只能寫入，存檔後看不到
 */
interface SecretRow {
  /** 存著的名稱（照舊、更換、移除）；沒有是新加的一組 */
  saved?: string;
  name: string;
  value: string;
  /** 存著的：按了「更換…」 */
  edit?: boolean;
}
/** 機密清單的檢查：沒問題回空字串 */
function secretProblem(rows: SecretRow[]): string {
  if (!rows.length) return '要填至少一組名稱和值';
  for (const r of rows) {
    if (r.saved && !r.edit) continue;
    if (!r.name.trim()) return '每一組都要填名稱';
    if (!r.value) return `「${r.name.trim()}」要填值`;
  }
  const names = rows.map((r) => r.name.trim());
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  return dup ? `「${dup}」重複了` : '';
}
/** 要送出的改動：更換、新加的給值，移除的給 null，照舊的不提 */
function secretPatch(rows: SecretRow[], saved: string[]): Record<string, string | null> {
  const left = new Set(rows.flatMap((r) => (r.saved ? [r.saved] : [])));
  return {
    ...Object.fromEntries(saved.filter((n) => !left.has(n)).map((n) => [n, null])),
    ...Object.fromEntries(rows.filter((r) => !r.saved || r.edit).map((r) => [r.name.trim(), r.value])),
  };
}
function SecretRows(p: { type: McpServerType; rows: SecretRow[]; onRows: (r: SecretRow[]) => void; err: string }) {
  const set = (i: number, r: Partial<SecretRow>) => p.onRows(p.rows.map((x, j) => (j === i ? { ...x, ...r } : x)));
  return (
    <>
      <div className="gtitle">{p.type === 'local' ? '環境變數' : 'HTTP 標頭'}</div>
      <p className={p.err ? 'gnote attn' : 'gnote'}>{p.err || '加密存在這台電腦，存了就看不到。'}</p>
      <div className="group">
        {p.rows.map((r, i) => (
          <div key={i} className="gr">
            {r.saved ? (
              <span className="lbl">{r.saved}</span>
            ) : (
              <input
                type="text"
                className="kname"
                placeholder={`名稱，例如 ${p.type === 'local' ? 'GITHUB_TOKEN' : 'Authorization'}`}
                value={r.name}
                onChange={(e) => set(i, { name: e.target.value })}
              />
            )}
            {r.saved && !r.edit ? (
              <>
                <span className="val">已設定</span>
                <button className="lnk" onClick={() => set(i, { edit: true })}>
                  更換…
                </button>
              </>
            ) : (
              <input
                type="password"
                placeholder="值"
                value={r.value}
                onChange={(e) => set(i, { value: e.target.value })}
              />
            )}
            <button className="act" onClick={() => p.onRows(p.rows.filter((_, j) => j !== i))}>
              移除
            </button>
          </div>
        ))}
        <div className="gr link" onClick={() => p.onRows([...p.rows, { name: '', value: '' }])}>
          加一組…
        </div>
      </div>
    </>
  );
}

/**
 * 清單：名稱、狀態、開關、›；最後一列「新增伺服器…」。開關存不進去：原因在那一列下面（UI-35）。
 * 一次新增好幾個伺服器後回到這裡：捲到第一個新的列（focus，UI-18），各列自己顯示連線中、結果
 */
export function McpList({ s, onOpen, focus }: { s: AppState; onOpen: (id: string | 'new') => void; focus?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useRowErrs();
  useEffect(() => {
    if (focus) box.current?.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focus]);
  return (
    <div className="group" ref={box}>
      {s.mcp.length ? (
        s.mcp.map((m) => (
          <div key={m.id} data-id={m.id} className="gr row cap" onClick={() => onOpen(m.id)}>
            <IcMcp />
            <span className="lbl">
              {m.name}
              {rows.of(m.id) ? <small className="err">{rows.of(m.id)}</small> : <StatusText s={s} m={m} />}
            </span>
            <Switch
              on={m.enabled}
              label="在這個個人檔案啟用"
              onChange={(on) => void rows.run(m.id, () => api.mcp.setEnabled(m.id, on).then(s.refreshMcp))}
            />
            <IcChev />
          </div>
        ))
      ) : (
        <div className="gr">
          <span className="lbl val">還沒有 MCP 伺服器</span>
        </div>
      )}
      <div className="gr link" onClick={() => onOpen('new')}>
        新增伺服器…
      </div>
    </div>
  );
}

/** 新增：貼上 JSON（預設）或逐項填寫；新增好了交給 onAdded（新伺服器的 ID，UI-18：一個就打開它的頁面，好幾個回清單） */
export function McpAdd({ s, onBack, onAdded }: { s: AppState; onBack: () => void; onAdded: (ids: string[]) => void }) {
  const [mode, setMode] = useState<'json' | 'form'>('json');
  const [json, setJson] = useState('');
  const [parsed, setParsed] = useState<{ servers?: McpParsedServer[]; err?: string } | null>(null);
  const adding = useErr();

  /** 「檢查」：在畫面直接解析，只顯示機密的名稱 */
  const check = () => {
    const r = parseMcpJson(json);
    setParsed(r.ok ? { servers: r.servers } : { err: r.reason });
  };
  /**
   * 「新增 N 個伺服器」：機密的值只在這裡從貼上的文字取出，一次交給 Main（只能寫入）。
   * 有一個存不進去就一個都不新增，原因在按鈕左邊，可以直接再按（UI-36 ④）
   */
  const importAll = () => {
    const r = parseMcpConfig(json);
    if (!r.ok) return setParsed({ err: r.reason });
    void adding.run(async () => {
      const ids = await api.mcp.addMany(
        r.servers.map((x) => ({
          name: x.name,
          type: x.type,
          ...(x.type === 'local' ? { command: x.command ?? '', args: x.args ?? [] } : { url: x.url ?? '' }),
          ...(Object.keys(x.secrets).length ? { secrets: x.secrets } : {}),
        })),
      );
      await s.refreshMcp();
      onAdded(ids);
    });
  };

  return (
    <>
      <PageHead back="MCP 伺服器" onBack={onBack} title="新增伺服器" hint={SHARED} />
      <div className="segrow">
        <Seg
          label="新增方式"
          value={mode}
          items={[
            ['json', '貼上 JSON'],
            ['form', '逐項填寫'],
          ]}
          onPick={setMode}
        />
      </div>
      {/* 逐項填寫的表單一直留著（只是藏起來）：切到貼上 JSON 再切回來，填過的還在 */}
      <div hidden={mode !== 'form'}>
        <McpForm s={s} save="新增" onCancel={onBack} onSaved={(id) => onAdded([id])} />
      </div>
      {mode === 'json' && (
        <>
          <div className="group">
            <div className="gr col">
              <textarea
                spellCheck={false}
                placeholder={JSON_EG}
                value={json}
                onChange={(e) => {
                  setJson(e.target.value);
                  setParsed(null);
                  adding.setErr('');
                }}
              />
              {parsed?.err && <small className="err">{parsed.err}</small>}
              <small>
                格式是 {'{'}"mcpServers": {'{'}…{'}'}
                {'}'}（Claude Desktop、Cursor 用的寫法），可以一次貼好幾個；env、headers 裡的值會加密保存。
              </small>
            </div>
          </div>
          {parsed?.servers ? (
            <>
              <div className="group">
                {parsed.servers.map((x, i) => (
                  <div key={i} className="gr cap">
                    <IcMcp />
                    <span className="lbl">
                      {x.name}
                      <small>
                        {x.type === 'local' ? joinCommand(x.command, x.args) : x.url}
                        {x.secretNames.length ? ` · 機密：${x.secretNames.join('、')}` : ''}
                      </small>
                      {x.type === 'local' && (
                        <small className="warnt">
                          <IcWarn />
                          本機程式，{LOCAL_WARN}
                        </small>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <div className="frm">
                {adding.err && <span className="ferr">{adding.err}</span>}
                <button className="btn" onClick={onBack}>
                  取消
                </button>
                <button className="btn pri" disabled={adding.busy} onClick={importAll}>
                  {adding.busy ? '新增中…' : `新增 ${parsed.servers.length} 個伺服器`}
                </button>
              </div>
            </>
          ) : (
            <div className="frm">
              <button className="btn" onClick={onBack}>
                取消
              </button>
              <button className="btn pri" disabled={!json.trim()} onClick={() => void check()}>
                檢查
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** 連線設定的摘要（伺服器頁「連線設定 ›」那一列下面）：類型 · 指令或網址 · 驗證方式 */
const connSummary = (m: McpServerInfo) =>
  [
    m.type === 'local' ? '本機程式' : '網址',
    m.type === 'local' ? joinCommand(m.command, m.args) : m.url,
    m.auth === 'none'
      ? ''
      : authOptions(m.type)
          .find(([a]) => a === m.auth)?.[1]
          .replace(/（.*）$/, ''),
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * 伺服器的連線設定表單（UI-35 ⑦、UI-36）：名稱、類型、指令或網址、驗證方式和機密、用戶端 ID 和密鑰。
 * 新增頁的「逐項填寫」（UI-19）和伺服器頁的「連線設定」同一份；按「儲存」才存，換類型和網址一起存，不會只存一半。
 * 填錯在那一列下面、「儲存」灰掉；存不進去在按鈕左邊；改過沒存就離開先問。
 * 換類型：驗證方式變回不需要、機密要重新輸入（環境變數 ↔ HTTP 標頭，存檔時舊的會清掉，07 §7）；換回原本的類型就照存著的
 */
function McpForm({
  s,
  m,
  save: saveLabel,
  onCancel,
  onSaved,
}: {
  s: AppState;
  /** 改現有的伺服器；沒有是新增 */
  m?: McpServerInfo;
  save?: string;
  onCancel: () => void;
  onSaved: (id: string) => void;
}) {
  /** 存著的機密（同一種類型、驗證方式是 API Key 才照舊） */
  const savedRows = (t: McpServerType, a: McpAuth): SecretRow[] =>
    m && m.type === t && m.auth === 'key' && a === 'key'
      ? m.secretNames.map((n) => ({ saved: n, name: n, value: '' }))
      : a === 'key'
        ? [{ name: '', value: '' }]
        : [];
  const [name, setName] = useState(m?.name ?? '');
  const [type, setType] = useState<McpServerType>(m?.type ?? 'local');
  const [cmd, setCmd] = useState(joinCommand(m?.command, m?.args));
  const [url, setUrl] = useState(m?.url ?? '');
  const [auth, setAuth] = useState<McpAuth>(m?.auth ?? 'none');
  const [secrets, setSecrets] = useState<SecretRow[]>(savedRows(m?.type ?? 'local', m?.auth ?? 'none'));
  const [clientId, setClientId] = useState(m?.oauthClientId ?? '');
  /** 新的用戶端密鑰（空的＝不改）；null＝清除 */
  const [clientSecret, setClientSecret] = useState<string | null>('');
  const saving = useErr();

  const bad = mcpFieldProblem(
    { name, type, command: splitCommand(cmd).command, url },
    s.mcp.filter((x) => x.id !== m?.id).map((x) => x.name),
  );
  const keyBad = auth === 'key' ? secretProblem(secrets) : '';
  const keepSecrets = m && m.type === type && m.auth === 'key' && auth === 'key' ? m.secretNames : [];
  const first = JSON.stringify([m?.name ?? '', m?.type ?? 'local', joinCommand(m?.command, m?.args), m?.url ?? '']);
  const dirty =
    JSON.stringify([name, type, cmd, url]) !== first ||
    auth !== (m?.auth ?? 'none') ||
    (auth === 'key' && Object.keys(secretPatch(secrets, keepSecrets)).length > 0) ||
    clientSecret !== '' ||
    clientId !== (m?.oauthClientId ?? '');
  useEditing(dirty, m?.name ?? '新增伺服器');
  const errOf = (f: 'name' | 'command' | 'url') => (bad?.field === f ? bad.problem : '');
  // 登入資料屬於「網址＋用戶端 ID＋用戶端密鑰」：改了任一個，儲存後每個個人檔案都要重新登入（跟 Main 同一個判斷）
  const relogin =
    m?.auth === 'oauth' &&
    !mcpLoginKept(
      { auth: m.auth, url: m.url, clientId: m.oauthClientId },
      { auth, url: url.trim(), clientId: clientId.trim(), secretChanged: clientSecret !== '' },
    );

  const save = () =>
    void saving.run(async () => {
      const id = await api.mcp.save({
        ...(m ? { id: m.id } : {}),
        name: name.trim(),
        type,
        ...(type === 'local' ? splitCommand(cmd) : { url: url.trim() }),
        auth,
        ...(auth === 'key' ? { secrets: secretPatch(secrets, keepSecrets) } : {}),
        ...(auth === 'oauth' ? { oauthClientId: clientId.trim() } : {}),
        ...(auth === 'oauth' && clientSecret !== '' ? { oauthClientSecret: clientSecret ?? '' } : {}),
      });
      await s.refreshMcp();
      leaveNow(() => onSaved(id));
    });
  const pickAuth = (a: McpAuth) => {
    setAuth(a);
    setSecrets(savedRows(type, a));
  };

  return (
    <>
      <div className="group">
        <div className="gr">
          <Lbl err={errOf('name')}>名稱</Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            placeholder="例如：GitHub"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="gr">
          <span className="lbl">
            類型
            {type === 'local' && (
              <small className="warnt">
                <IcWarn />
                {LOCAL_WARN}
              </small>
            )}
          </span>
          <Seg
            label="類型"
            value={type}
            items={[
              ['local', '本機程式'],
              ['url', '網址'],
            ]}
            onPick={(t) => {
              const a = m && t === m.type ? m.auth : 'none';
              setType(t);
              setAuth(a);
              setSecrets(savedRows(t, a));
            }}
          />
        </div>
        {type === 'local' ? (
          <div className="gr">
            <Lbl err={errOf('command')}>指令</Lbl>
            <input
              type="text"
              className="wide"
              placeholder="例如：npx -y @modelcontextprotocol/server-github"
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
            />
          </div>
        ) : (
          <div className="gr">
            <Lbl
              err={errOf('url')}
              {...(relogin && url.trim() !== (m?.url ?? '') ? { warn: '改了網址，要重新登入' } : {})}
            >
              網址
            </Lbl>
            <input
              type="text"
              className="wide"
              placeholder="https://…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
        )}
      </div>
      <div className="group">
        <AuthSelect
          type={type}
          value={auth}
          onPick={pickAuth}
          {...(auth === 'oauth' ? { note: m ? '每個個人檔案各自登入' : '新增後在伺服器的頁面登入' } : {})}
        />
        {auth === 'oauth' && (
          <ClientIdRows
            id={clientId}
            onId={setClientId}
            secret={clientSecret}
            onSecret={setClientSecret}
            secretSet={!!m?.oauthClientSecretSet && m.type === type && m.auth === 'oauth'}
            idChanged={clientId.trim() !== (m?.oauthClientId ?? '')}
            relogin={relogin}
          />
        )}
      </div>
      {auth === 'key' && <SecretRows type={type} rows={secrets} onRows={setSecrets} err={keyBad} />}
      <FormActions
        err={saving.err}
        busy={saving.busy}
        can={!bad && !keyBad && (!m || dirty)}
        {...(saveLabel ? { save: saveLabel } : {})}
        onCancel={() => leaveNow(onCancel)}
        onSave={save}
      />
    </>
  );
}

/**
 * 「帳號」一列（09 §13、UI-36 ②）：登入跟著目前的個人檔案，只在這個個人檔案啟用時出現；登入在系統瀏覽器完成，結果用狀態事件更新。
 * 有登入資料就能登出（伺服器暫時連不上也一樣）；登入取消、逾時的原因寫在這裡
 */
function LoginRow({ s, m }: { s: AppState; m: McpServerInfo }) {
  const { err, run } = useErr();
  const st = m.status;
  const signedIn = !!st?.signedIn && st.state !== 'needsLogin';
  const text = err ? (
    <small className="err">{err}</small>
  ) : st?.loggingIn ? (
    <small>在瀏覽器登入完，會自動回到這裡</small>
  ) : signedIn ? (
    st?.account && <small>{st.account}</small>
  ) : (
    // 沒登入：狀態那一列已經寫「需要登入」，這裡只寫取消、逾時的原因
    st?.state === 'needsLogin' && st.error && <small className="err">{st.error}</small>
  );
  return (
    <div className="gr">
      <span className="lbl">
        帳號
        {text}
      </span>
      {st?.loggingIn ? (
        <button className="btn sm" onClick={() => void run(() => api.mcp.cancelLogin(m.id))}>
          取消登入
        </button>
      ) : signedIn ? (
        <button className="btn sm" onClick={() => void run(() => api.mcp.logout(m.id))}>
          登出
        </button>
      ) : (
        <button
          className="btn sm pri"
          disabled={s.status !== 'running'}
          onClick={() => void run(() => api.mcp.login(m.id))}
        >
          在瀏覽器登入
        </button>
      )}
    </div>
  );
}

/** 伺服器頁的工具先顯示幾個（UI-18） */
const TOOLS_SHOWN = 5;

/** 一組工具的權限：超過 TOOLS_SHOWN 個時先顯示前幾個，按「顯示全部」展開（UI-18；兩組各自展開，UI-24）；存不進去在那一列下面 */
function ToolRows({
  tools,
  errOf,
  onPick,
}: {
  tools: McpToolInfo[];
  errOf: (tool: string) => string;
  onPick: (tool: string, p: McpPermission) => void;
}) {
  const [more, setMore] = useState(false);
  return (
    <>
      {(more ? tools : tools.slice(0, TOOLS_SHOWN)).map((t) => (
        <div key={t.name} className="gr tool">
          <Lbl err={errOf(t.name)}>{t.name}</Lbl>
          <Seg small label={`${t.name} 的權限`} value={t.permission} items={PERM} onPick={(p) => onPick(t.name, p)} />
        </div>
      ))}
      {tools.length > TOOLS_SHOWN && (
        <div className="gr link" onClick={() => setMore(!more)}>
          {more ? `只顯示 ${TOOLS_SHOWN} 個` : `顯示全部 ${tools.length} 個工具`}
        </div>
      )}
    </>
  );
}

/**
 * 伺服器頁（UI-35 ⑦）：狀態和「重新連線」、「連線設定 ›」（點進去是 McpForm）、在瀏覽器登入、工具權限、刪除。
 * 工具權限改了就生效；重新連線、工具權限、刪除失敗，原因在那一列下面
 */
export function McpEditor({ s, id, onBack }: { s: AppState; id: string; onBack: () => void }) {
  const m = s.mcp.find((x) => x.id === id);
  const rows = useRowErrs();
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  /** 刪除的確認：受影響的 Skill 和任務（打開時才讀） */
  const [askDel, setAskDel] = useState<{ skills: string[]; tasks: string[] } | null>(null);
  /** 打開「連線設定」頁 */
  const [conn, setConn] = useState(false);
  const st = m?.status;

  // 工具清單是 Main 存著的上次連上時讀到的（UI-36 ①）：沒連上也能先設權限；連上、工具數變了時重讀
  // 讀不到：工具權限那一組換成「讀不到工具清單 · 重試」（全面檢查 03-12：原本整組不見，不說原因）
  const loadTools = () => void rows.run('tools', async () => setTools(await api.mcp.listTools(id)));
  useEffect(loadTools, [id, st?.state, st?.toolCount]);

  if (!m) return null;
  if (conn)
    return (
      <>
        <PageHead back={m.name} onBack={() => leave(() => setConn(false))} title="連線設定" hint={SHARED} />
        <McpForm s={s} m={m} onCancel={() => setConn(false)} onSaved={() => setConn(false)} />
      </>
    );
  // 工具的錯誤 key 前面加「tool:」，不會跟「status」「del」撞名
  const toolErr = (tool: string) => rows.of(`tool:${tool}`);
  const setPerm = (tool: string, p: McpPermission) =>
    void rows.run(`tool:${tool}`, async () => {
      await api.mcp.setToolPermission(id, tool, p);
      setTools(await api.mcp.listTools(id));
    });
  // 跟內建檔案工具重複的另外一組（UI-24）；「全部工具」只管其他的
  const dup = tools.filter((t) => isBuiltinFileDuplicate(t.name));
  const rest = tools.filter((t) => !isBuiltinFileDuplicate(t.name));
  const all = rest.length && rest.every((x) => x.permission === rest[0]!.permission) ? rest[0]!.permission : '';
  const connected = st?.state === 'connected';
  // 受影響的寫在後半句（UI-36 ⑤）：沒有就不寫
  const affected = [
    ...(askDel?.skills.length ? [`${askDel.skills.map((n) => `Skill「${n}」`).join('、')}需要它`] : []),
    ...(askDel?.tasks.length
      ? [`${askDel.tasks.map((n) => `任務「${n}」`).join('、')}打開的 ${m.name} 工具會一起關掉`]
      : []),
  ];
  const delText =
    '所有個人檔案都會刪除它，登入資料和機密也會刪除，無法復原。' + (affected.length ? `${affected.join('；')}。` : '');

  return (
    <>
      <PageHead back="MCP 伺服器" onBack={onBack} title={m.name} hint={SHARED} />
      {/* 狀態放第一組：新增後直接打開這頁，一進來就看到連上沒有（UI-18） */}
      <div className="group">
        <div className="gr">
          <span className="lbl">
            狀態
            {rows.of('status') ? <small className="err">{rows.of('status')}</small> : <StatusText s={s} m={m} />}
          </span>
          {m.enabled && (
            <button
              className="btn sm"
              disabled={s.status !== 'running' || !!st?.loggingIn}
              onClick={() => void rows.run('status', () => api.mcp.reconnect(id))}
            >
              重新連線
            </button>
          )}
        </div>
      </div>
      <div className="group">
        <div className="gr row" onClick={() => setConn(true)}>
          <Lbl note={connSummary(m)}>連線設定</Lbl>
          <IcChev />
        </div>
        {m.auth === 'oauth' && m.enabled && <LoginRow s={s} m={m} />}
      </div>
      {rows.of('tools') && (
        <div className="group">
          <LoadFailRow what="工具清單" err={rows.of('tools')} onRetry={loadTools} />
        </div>
      )}
      {rest.length > 0 && (
        <>
          <div className="gtitle">工具權限</div>
          {!connected && <p className="gnote">上次連上時的 {tools.length} 個工具，現在就能先設定。</p>}
          <div className="group">
            <div className="gr">
              <Lbl err={toolErr(MCP_ALL_TOOLS)} note="允許就直接執行；詢問會先問你；拒絕的助理看不到">
                全部工具
              </Lbl>
              <Seg small label="全部工具的權限" value={all} items={PERM} onPick={(p) => setPerm(MCP_ALL_TOOLS, p)} />
            </div>
            <ToolRows tools={rest} errOf={toolErr} onPick={setPerm} />
          </div>
        </>
      )}
      {dup.length > 0 && (
        <>
          <div className="gtitle">跟內建檔案工具重複的工具</div>
          <p className="gnote">
            App 已經有一樣的檔案工具，這些預設拒絕：助理一律用內建的，只存到授權資料夾，存檔前也會先問你。
          </p>
          <div className="group">
            <ToolRows tools={dup} errOf={toolErr} onPick={setPerm} />
          </div>
        </>
      )}
      <div className="group">
        <DangerRow
          label="刪除這個伺服器…"
          err={rows.of('del')}
          onClick={() => void rows.run('del', async () => setAskDel(await api.mcp.usage(id)))}
        />
      </div>
      <Confirm
        open={!!askDel}
        onClose={() => setAskDel(null)}
        title={`刪除「${m.name}」？`}
        text={delText}
        onConfirm={() =>
          rows
            .run('del', async () => {
              await api.mcp.delete(id);
              await s.refreshMcp();
            })
            .then((ok) => ok && onBack())
        }
      />
    </>
  );
}
