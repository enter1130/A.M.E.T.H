// 設定頁「MCP 伺服器」（10 §4.4、UI-03；規則以 07 §7 為準）
// 伺服器設定（指令、網址、Token）和工具權限所有個人檔案共用；開關只影響目前的個人檔案
import { useEffect, useState } from 'react';
import {
  MCP_ALL_TOOLS,
  parseMcpConfig,
  type McpAuth,
  type McpParsedServer,
  type McpPermission,
  type McpServerInfo,
  type McpServerType,
  type McpToolInfo,
} from '@projecta/shared';
import { api, type AppState } from '../state';
import { IcBack, IcChev, IcMcp, IcWarn } from './icons';

const PERM: [McpPermission, string][] = [
  ['allow', '允許'],
  ['ask', '詢問'],
  ['deny', '拒絕'],
];
const JSON_EG =
  '{\n  "mcpServers": {\n    "github": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-github"],\n      "env": { "GITHUB_TOKEN": "ghp_..." }\n    }\n  }\n}';
const LOCAL_WARN = '需要先安裝 Node.js 或 Python。';
/** 貼上 JSON 的清單：本機的伺服器那一列多一行（UI-12 A） */
const LOCAL_ROW_WARN = '本機程式，會在你的電腦上執行，請確認來源可信；需要 Node.js 或 Python';

/** 「npx -y @x/server」→ 指令和參數；雙引號裡的空白不切開 */
export function splitCommand(line: string): { command: string; args: string[] } {
  const parts = (line.match(/"[^"]*"|\S+/g) ?? []).map((p) => p.replace(/^"(.*)"$/, '$1'));
  return { command: parts[0] ?? '', args: parts.slice(1) };
}
const joinCommand = (command?: string, args?: string[]) =>
  [command ?? '', ...(args ?? [])].map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');

/** 每一列下方的狀態小字 */
function StatusText({ m }: { m: McpServerInfo }) {
  if (!m.enabled) return <small>這個個人檔案沒有啟用</small>;
  const st = m.status;
  if (st.loggingIn) return <small>正在等待瀏覽器登入…</small>;
  if (st.state === 'connected') return <small className="okt">已連線 · {st.toolCount ?? 0} 個工具</small>;
  if (st.state === 'needsLogin') return <small className="err">需要登入</small>;
  if (st.state === 'error') return <small className="err">錯誤：{st.error}</small>;
  return <small>連線中…</small>;
}

/** 驗證方式的選項（09 §13、UI-07）：在瀏覽器登入只有「網址」類型才有（MCP 標準只規範遠端伺服器） */
const authOptions = (type: McpServerType): [McpAuth, string][] => [
  ['none', '不需要'],
  ['key', type === 'local' ? '環境變數（API Key、Token）' : 'HTTP 標頭（API Key、Token）'],
  ...(type === 'url' ? ([['oauth', '在瀏覽器登入（OAuth）']] as [McpAuth, string][]) : []),
];

function AuthSelect({ type, value, onPick }: { type: McpServerType; value: McpAuth; onPick: (a: McpAuth) => void }) {
  return (
    <div className="gr">
      <span className="lbl">驗證方式</span>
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

/** 進階設定：用戶端 ID（選填；沒填時用動態註冊，伺服器不支援才要填，09 §13） */
/** 進階設定：用戶端 ID、用戶端密鑰（2026-12-08：Google 這類登入服務要求；只能寫入，存檔後看不到） */
function ClientIdRows({
  value,
  onSave,
  secretSet,
  onSecret,
}: {
  value: string;
  onSave: (v: string) => void;
  secretSet: boolean;
  /** 回傳是否存好（新增畫面只是記下來） */
  onSecret: (v: string) => Promise<boolean> | boolean;
}) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const [secretEdit, setSecretEdit] = useState(!secretSet);
  useEffect(() => setSecretEdit(!secretSet), [secretSet]);
  const [secret, setSecret] = useState('');
  return (
    <>
      <div className="gr link" onClick={() => setOpen(!open)}>
        {open ? '隱藏進階設定' : '進階設定…'}
      </div>
      {open && (
        <div className="gr">
          <span className="lbl">
            用戶端 ID
            <small>選填。伺服器不支援自動註冊時才填</small>
          </span>
          <input
            type="text"
            placeholder="例如：8f3c…"
            value={v}
            onChange={(e) => setV(e.target.value)}
            onBlur={() => v.trim() !== value && onSave(v.trim())}
          />
        </div>
      )}
      {open && (
        <div className="gr">
          <span className="lbl">
            用戶端密鑰
            <small>
              {secretSet && !secretEdit
                ? '只能寫入，存檔後看不到'
                : '選填。登入服務要求時才填，例如 Google'}
            </small>
          </span>
          {secretSet && !secretEdit ? (
            <>
              <span className="val">已設定</span>
              <button className="lnk" onClick={() => setSecretEdit(true)}>
                更換…
              </button>
            </>
          ) : (
            <input
              type="password"
              placeholder="值"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              onBlur={async () => {
                if (!secret) return;
                if (await onSecret(secret)) {
                  setSecret('');
                  setSecretEdit(false);
                }
              }}
            />
          )}
        </div>
      )}
    </>
  );
}

function PermSeg({ value, onPick }: { value: McpPermission | ''; onPick: (p: McpPermission) => void }) {
  return (
    <div className="seg sm">
      {PERM.map(([v, t]) => (
        <button key={v} className={v === value ? 'on' : ''} onClick={() => onPick(v)}>
          {t}
        </button>
      ))}
    </div>
  );
}

/** 清單：名稱、狀態、開關、›；最後一列「新增伺服器…」 */
export function McpList({ s, onOpen }: { s: AppState; onOpen: (id: string | 'new') => void }) {
  return (
    <div className="group">
      {s.mcp.length ? (
        s.mcp.map((m) => (
          <div key={m.id} className="gr row cap" onClick={() => onOpen(m.id)}>
            <IcMcp />
            <span className="lbl">
              {m.name}
              <StatusText m={m} />
            </span>
            <button
              className={'switch' + (m.enabled ? ' on' : '')}
              aria-label="在這個個人檔案啟用"
              aria-pressed={m.enabled}
              onClick={(e) => {
                e.stopPropagation();
                void api.mcp
                  .setEnabled(m.id, !m.enabled)
                  .then(s.refreshMcp)
                  .catch(() => {});
              }}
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

/** 新增：貼上 JSON（預設）或逐項填寫 */
export function McpAdd({ s, onBack }: { s: AppState; onBack: () => void }) {
  const [mode, setMode] = useState<'json' | 'form'>('json');
  const [json, setJson] = useState('');
  const [parsed, setParsed] = useState<{ servers?: McpParsedServer[]; err?: string } | null>(null);
  const [type, setType] = useState<McpServerType>('local');
  const [name, setName] = useState('');
  const [cmd, setCmd] = useState('');
  const [url, setUrl] = useState('');
  const [keyName, setKeyName] = useState('');
  const [keyVal, setKeyVal] = useState('');
  const [auth, setAuth] = useState<McpAuth>('none');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const check = async () => {
    const r = await api.mcp.parseJson(json).catch((e: Error) => ({ ok: false as const, reason: e.message }));
    setParsed(r.ok ? { servers: r.servers } : { err: r.reason });
  };
  /** 「新增 N 個伺服器」：機密的值只在這裡從貼上的文字取出，透過 mcp.save 寫入（只能寫入） */
  const importAll = async () => {
    const r = parseMcpConfig(json);
    if (!r.ok) return setParsed({ err: r.reason });
    setBusy(true);
    try {
      for (const x of r.servers)
        await api.mcp.save({
          name: x.name,
          type: x.type,
          ...(x.type === 'local' ? { command: x.command ?? '', args: x.args ?? [] } : { url: x.url ?? '' }),
          ...(Object.keys(x.secrets).length ? { secrets: x.secrets } : {}),
        });
      await s.refreshMcp();
      onBack();
    } catch (e) {
      setParsed({ err: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const addOne = async () => {
    setErr('');
    setBusy(true);
    try {
      await api.mcp.save({
        name: name.trim(),
        type,
        ...(type === 'local' ? splitCommand(cmd.trim()) : { url: url.trim() }),
        auth: auth === 'key' && !(keyName.trim() && keyVal) ? 'none' : auth,
        ...(auth === 'key' && keyName.trim() && keyVal ? { secrets: { [keyName.trim()]: keyVal } } : {}),
        ...(auth === 'oauth' ? { oauthClientId: clientId.trim() } : {}),
        ...(auth === 'oauth' && clientSecret ? { oauthClientSecret: clientSecret } : {}),
      });
      await s.refreshMcp();
      onBack();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="back" onClick={onBack}>
        <IcBack />
        MCP 伺服器
      </button>
      <h3>新增伺服器</h3>
      <p className="hint">所有個人檔案共用。</p>
      <div className="segrow">
        <div className="seg">
          <button className={mode === 'json' ? 'on' : ''} onClick={() => setMode('json')}>
            貼上 JSON
          </button>
          <button className={mode === 'form' ? 'on' : ''} onClick={() => setMode('form')}>
            逐項填寫
          </button>
        </div>
      </div>
      {mode === 'json' ? (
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
                }}
              />
              {parsed?.err && <small className="ferr">{parsed.err}</small>}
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
                          {LOCAL_ROW_WARN}
                        </small>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <div className="frm">
                <button className="btn" onClick={onBack}>
                  取消
                </button>
                <button className="btn pri" disabled={busy} onClick={() => void importAll()}>
                  新增 {parsed.servers.length} 個伺服器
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
      ) : (
        <>
          {type === 'local' && (
            <div className="warn">
              <IcWarn />
              這會在你的電腦上執行一個程式，請確認來源可信。{LOCAL_WARN}
            </div>
          )}
          <ServerFields
            name={name}
            type={type}
            cmd={cmd}
            url={url}
            onName={setName}
            onType={(t) => {
              setType(t);
              setKeyName('');
              setKeyVal('');
              if (t === 'local' && auth === 'oauth') setAuth('none');
            }}
            onCmd={setCmd}
            onUrl={setUrl}
            err={err}
          />
          <div className="group">
            <AuthSelect type={type} value={auth} onPick={setAuth} />
            {auth === 'key' && (
              <div className="gr">
                <span className="lbl">
                  {type === 'local' ? '環境變數' : 'HTTP 標頭'}
                  <small>機密資料，例如 {type === 'local' ? 'GITHUB_TOKEN' : 'Authorization'}</small>
                </span>
                <input
                  type="text"
                  className="kname"
                  placeholder="名稱"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                />
                <input type="password" placeholder="值" value={keyVal} onChange={(e) => setKeyVal(e.target.value)} />
              </div>
            )}
            {auth === 'oauth' && (
              <ClientIdRows
                value={clientId}
                onSave={setClientId}
                secretSet={!!clientSecret}
                onSecret={(v) => (setClientSecret(v), true)}
              />
            )}
          </div>
          <p className="gnote">
            {auth === 'oauth'
              ? '新增後到這個伺服器的頁面登入。登入網址和權限由伺服器決定；伺服器設定所有個人檔案共用，登入跟著個人檔案。'
              : '新增後會自動連線，連上後可以設定每個工具要允許、詢問或拒絕（預設詢問）。'}
          </p>
          <div className="frm">
            <button className="btn" onClick={onBack}>
              取消
            </button>
            <button className="btn pri" disabled={busy} onClick={() => void addOne()}>
              新增
            </button>
          </div>
        </>
      )}
    </>
  );
}

/** 名稱、類型、指令或網址 */
function ServerFields(p: {
  name: string;
  type: McpServerType;
  cmd: string;
  url: string;
  onName: (v: string) => void;
  onType: (t: McpServerType) => void;
  onCmd: (v: string) => void;
  onUrl: (v: string) => void;
  onBlur?: () => void;
  err?: string;
}) {
  return (
    <div className="group">
      <div className="gr">
        <span className="lbl">名稱{p.err && <small className="err">{p.err}</small>}</span>
        <input
          type="text"
          maxLength={20}
          placeholder="例如：GitHub"
          value={p.name}
          onChange={(e) => p.onName(e.target.value)}
          onBlur={p.onBlur}
        />
      </div>
      <div className="gr">
        <span className="lbl">類型</span>
        <div className="seg">
          <button className={p.type === 'local' ? 'on' : ''} onClick={() => p.onType('local')}>
            本機程式
          </button>
          <button className={p.type === 'url' ? 'on' : ''} onClick={() => p.onType('url')}>
            網址
          </button>
        </div>
      </div>
      {p.type === 'local' ? (
        <div className="gr">
          <span className="lbl">指令</span>
          <input
            type="text"
            className="wide"
            placeholder="例如：npx -y @modelcontextprotocol/server-github"
            value={p.cmd}
            onChange={(e) => p.onCmd(e.target.value)}
            onBlur={p.onBlur}
          />
        </div>
      ) : (
        <div className="gr">
          <span className="lbl">網址</span>
          <input
            type="text"
            className="wide"
            placeholder="https://…"
            value={p.url}
            onChange={(e) => p.onUrl(e.target.value)}
            onBlur={p.onBlur}
          />
        </div>
      )}
    </div>
  );
}

/** 「在『工作』登入」一列（09 §13、UI-07）：登入跟著目前的個人檔案；登入在系統瀏覽器完成，結果用狀態事件更新 */
function LoginRow({ s, m }: { s: AppState; m: McpServerInfo }) {
  const [err, setErr] = useState('');
  const st = m.status;
  const who = s.profile?.name ?? '';
  const run = (p: Promise<void>) => {
    setErr('');
    p.catch((e: Error) => setErr(e.message));
  };
  const text = !m.enabled ? (
    <small>這個個人檔案沒有啟用這個伺服器</small>
  ) : st.loggingIn ? (
    <small>正在等待瀏覽器登入…登入完成會自動回到這裡</small>
  ) : st.state === 'connected' ? (
    <small className="okt">已登入{st.account ? ` · ${st.account}` : ''}</small>
  ) : st.state === 'needsLogin' ? (
    st.error ? (
      <small className="err">{st.error}</small>
    ) : (
      <small>還沒登入</small>
    )
  ) : st.state === 'error' ? (
    <small className="err">{st.error}</small>
  ) : (
    <small>連線中…</small>
  );
  return (
    <div className="gr">
      <span className="lbl">
        在「{who}」登入
        {err ? <small className="err">{err}</small> : text}
      </span>
      {st.loggingIn ? (
        <button className="btn sm" onClick={() => run(api.mcp.cancelLogin(m.id))}>
          取消
        </button>
      ) : st.state === 'connected' ? (
        <button className="btn sm" onClick={() => run(api.mcp.logout(m.id))}>
          登出
        </button>
      ) : (
        <button
          className="btn sm pri"
          disabled={!m.enabled || s.status !== 'running'}
          onClick={() => run(api.mcp.login(m.id))}
        >
          在瀏覽器登入…
        </button>
      )}
    </div>
  );
}

/** 編輯（共用）：改了就存；機密只能寫入；狀態和「重新連線」；工具權限；刪除 */
export function McpEditor({ s, id, onBack }: { s: AppState; id: string; onBack: () => void }) {
  const m = s.mcp.find((x) => x.id === id);
  const [name, setName] = useState(m?.name ?? '');
  const [type, setType] = useState<McpServerType>(m?.type ?? 'local');
  const [cmd, setCmd] = useState(joinCommand(m?.command, m?.args));
  const [url, setUrl] = useState(m?.url ?? '');
  const [keyEdit, setKeyEdit] = useState(!m?.secretNames.length);
  const [auth, setAuth] = useState<McpAuth>(m?.auth ?? 'none');
  useEffect(() => setAuth(m?.auth ?? 'none'), [m?.auth]);
  const [keyName, setKeyName] = useState('');
  const [keyVal, setKeyVal] = useState('');
  const [err, setErr] = useState('');
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  const [askDel, setAskDel] = useState(false);
  const connected = m?.status.state === 'connected';

  // 連上之後讀工具清單；狀態改變（重新連線）時重讀
  useEffect(() => {
    if (!connected) return setTools([]);
    api.mcp.listTools(id).then(setTools, () => setTools([]));
  }, [id, connected, m?.status.toolCount]);

  if (!m) return null;
  const save = async (
    over: {
      type?: McpServerType;
      secrets?: Record<string, string>;
      auth?: McpAuth;
      oauthClientId?: string;
      oauthClientSecret?: string;
    } = {},
  ) => {
    const t = over.type ?? type;
    setErr('');
    try {
      await api.mcp.save({
        id,
        name: name.trim(),
        type: t,
        ...(t === 'local' ? splitCommand(cmd.trim()) : { url: url.trim() }),
        ...(over.secrets ? { secrets: over.secrets } : {}),
        ...(over.auth ? { auth: over.auth } : {}),
        ...(over.oauthClientId !== undefined ? { oauthClientId: over.oauthClientId } : {}),
        ...(over.oauthClientSecret !== undefined ? { oauthClientSecret: over.oauthClientSecret } : {}),
      });
      await s.refreshMcp();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  const setPerm = async (tool: string, p: McpPermission) => {
    await api.mcp.setToolPermission(id, tool, p).catch(() => {});
    setTools(await api.mcp.listTools(id).catch(() => tools));
  };
  const all = tools.length && tools.every((x) => x.permission === tools[0]!.permission) ? tools[0]!.permission : '';

  return (
    <>
      <button className="back" onClick={onBack}>
        <IcBack />
        MCP 伺服器
      </button>
      <h3>{m.name}</h3>
      <p className="hint">所有個人檔案共用。</p>
      <ServerFields
        name={name}
        type={type}
        cmd={cmd}
        url={url}
        onName={setName}
        onType={(t) => {
          // 換類型：機密要重新輸入（環境變數 ↔ HTTP 標頭）；填好指令或網址後離開欄位才存
          setType(t);
          setKeyEdit(true);
          if (t === 'local' && auth === 'oauth') setAuth('none');
        }}
        onCmd={setCmd}
        onUrl={setUrl}
        onBlur={() => void save(type === 'local' && auth === 'oauth' ? { auth: 'none' } : {})}
        err={err}
      />
      <div className="group">
        <AuthSelect
          type={type}
          value={auth}
          onPick={(a) => {
            // API Key：等輸入了值才存；不需要、在瀏覽器登入：馬上存（機密或登入資料會清掉，09 §13）
            setAuth(a);
            if (a === 'key') setKeyEdit(true);
            else void save({ auth: a });
          }}
        />
        {auth === 'key' && (
          <div className="gr">
            <span className="lbl">
              {type === 'local' ? '環境變數' : 'HTTP 標頭'}
              <small>
                {!keyEdit && m.secretNames.length
                  ? `${m.secretNames.join('、')} · 只能寫入，存檔後看不到`
                  : `機密資料，例如 ${type === 'local' ? 'GITHUB_TOKEN' : 'Authorization'}`}
              </small>
            </span>
            {!keyEdit && m.secretNames.length ? (
              <>
                <span className="val">已設定</span>
                <button className="lnk" onClick={() => setKeyEdit(true)}>
                  更換…
                </button>
              </>
            ) : (
              <>
                <input
                  type="text"
                  className="kname"
                  placeholder="名稱"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                />
                <input
                  type="password"
                  placeholder="值"
                  value={keyVal}
                  onChange={(e) => setKeyVal(e.target.value)}
                  onBlur={async () => {
                    if (!keyName.trim() || !keyVal) return;
                    if (await save({ auth: 'key', secrets: { [keyName.trim()]: keyVal } })) {
                      setKeyVal('');
                      setKeyName('');
                      setKeyEdit(false);
                    }
                  }}
                />
              </>
            )}
          </div>
        )}
        {auth === 'oauth' && m.auth === 'oauth' && (
          <>
            <LoginRow s={s} m={m} />
            <ClientIdRows
              value={m.oauthClientId ?? ''}
              onSave={(v) => void save({ oauthClientId: v })}
              secretSet={!!m.oauthClientSecretSet}
              onSecret={(v) => save({ oauthClientSecret: v })}
            />
          </>
        )}
      </div>
      {auth === 'oauth' && (
        <p className="gnote">
          登入網址和權限由伺服器決定（MCP
          標準）。伺服器設定所有個人檔案共用，登入跟著個人檔案：在不同的個人檔案可以登入不同帳號。
        </p>
      )}
      <div className="group">
        <div className="gr">
          <span className="lbl">
            狀態
            <StatusText m={{ ...m, enabled: true }} />
          </span>
          <button
            className="btn sm"
            disabled={s.status !== 'running' || !m.enabled}
            title={m.enabled ? '重新連線' : '這個個人檔案沒有啟用'}
            onClick={() => void api.mcp.reconnect(id).catch(() => {})}
          >
            重新連線
          </button>
        </div>
      </div>
      {connected && tools.length > 0 && (
        <div className="group">
          <div className="gr">
            <span className="lbl">
              全部工具
              <small>允許：直接執行 · 詢問：每次先問你 · 拒絕：助理看不到</small>
            </span>
            <PermSeg value={all} onPick={(p) => void setPerm(MCP_ALL_TOOLS, p)} />
          </div>
          {tools.map((t) => (
            <div key={t.name} className="gr tool">
              <span className="lbl">{t.name}</span>
              <PermSeg value={t.permission} onPick={(p) => void setPerm(t.name, p)} />
            </div>
          ))}
        </div>
      )}
      <div className="group">
        <div className="gr danger" onClick={() => setAskDel(true)}>
          刪除這個伺服器…
        </div>
      </div>
      <div className={'alert-bg' + (askDel ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskDel(false)}>
        <div className="alert" role="alertdialog">
          <b>刪除「{m.name}」？</b>
          <p>所有個人檔案都會移除它，機密資料也會刪除。</p>
          <div className="row">
            <button autoFocus onClick={() => setAskDel(false)}>
              取消
            </button>
            <button
              className="del"
              onClick={async () => {
                setAskDel(false);
                await api.mcp.delete(id).catch(() => {});
                await s.refreshMcp();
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
