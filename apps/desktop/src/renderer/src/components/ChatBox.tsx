// 對話框的邏輯和組件（09 §10 6b 決定 ④）：主視窗和懸浮球小面板共用；訊息區、輸入膠囊、附件、提示行、新對話的打招呼
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ATTACHMENT_MAX_COUNT,
  attachmentKind,
  ERROR_INFO,
  fmtTaskTime,
  isCutReason,
  MAX_STEPS_DEFAULT,
  SUPPORTED_EXTS,
  unsupportedAttachment,
  type AskedWith,
  type ErrorCategory,
  type ThreadMessage,
} from '@projecta/shared';
import { api, type AppState, type LiveRun, type SettingsCat } from '../state';
import { helloLine } from './hello';
import { IcAlert, IcClip, IcFile, IcPlus, IcSend, IcStop, IcTasks } from './icons';
import { Menu, useMenu } from './Menu';
import { useErr } from './useErr';
import { useSkillPicker } from './SkillPicker';
import { Answer, AttachLine, ErrorLine, liveParts, storedParts } from './Answer';

// 早安 5:00～11:59、午安 12:00～17:59、其他晚安（2026-12-02 使用者：11 點多說午安太早）
const greet = (h = new Date().getHours()) => (h >= 5 && h < 12 ? '早安' : h >= 12 && h < 18 ? '午安' : '晚安');

/** 選檔視窗接受的副檔名（07 §4.1） */
const ACCEPT = SUPPORTED_EXTS.join(',');
const fileSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
interface Picked {
  path: string;
  name: string;
  size: number;
}

/**
 * 對話框的邏輯和組件（09 §10 6b 決定 ④）：主視窗和懸浮球小面板用同一套。
 * 主視窗：對話頭、訊息區、↓、附件清單、拖檔案的虛線框、提示行、輸入膠囊（有送出 / 停止鈕）。
 * 小面板：自己的標題列；輸入膠囊沒有送出 / 停止鈕（Enter 送出、回答中 Esc 停止，10 §7）。
 */
export function useChatBox(
  s: AppState,
  opts: {
    panel?: boolean;
    /** 小面板：沒有在回答時按 Esc（收起面板） */
    onIdleEscape?: () => void;
    /** 小面板：送出的那一刻（紙飛機射出） */
    onSent?: () => void;
    /** 小面板：「前往設定」打開主視窗的設定頁（小面板沒有設定頁） */
    onOpenSettings?: () => void;
  } = {},
) {
  const [text, setText] = useState('');
  // 附件球（10 §6.4）：還沒送出的附件、清單有沒有打開
  const [files, setFiles] = useState<Picked[]>([]);
  /** 附件清單 */
  const pop = useMenu();
  const [popKey, setPopKey] = useState(0);
  const attRef = useRef<HTMLButtonElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const { err, setErr, run } = useErr();
  const [atBottom, setAtBottom] = useState(true);
  const msgsRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLTextAreaElement>(null);

  const busyRun = s.currentRuns.find((r) => r.started);
  const busy = s.currentRuns.length > 0;
  // 一定要輸入問題；只有附件不能送（10 §6.4，2026-11-26）
  // 缺 MCP 伺服器的 Skill 提示按「前往設定」：主視窗到 MCP 頁，小面板打開主視窗的設定頁（07 §5.9 ⑤）
  /** 前往設定：主視窗到那一類；小面板沒有設定頁，打開主視窗的設定 */
  const goSettings = (cat: SettingsCat) =>
    opts.onOpenSettings ? opts.onOpenSettings() : s.setView({ page: 'settings', cat });
  const sp = useSkillPicker(
    () => goSettings('mcp'),
    () => setText(''),
  );
  const has = !!text.trim() || !!sp.chosen;
  const blocked = s.status !== 'running' || !s.llmReady;
  const showStop = busy && !has && !!busyRun;

  // 新內容：停在最下面時自動往下捲；往上捲就不捲，右下角出現「↓」
  // 2026-11-30 使用者回報：回答一直在更新時往上捲會被拉回去。原因：state 還沒更新前，下一次畫面更新又把它捲到底。
  // 改成用 ref 記「要不要跟著最新」：使用者往上捲（scrollTop 變小）就馬上停；捲回最下面才恢復
  const follow = useRef(true);
  const lastTop = useRef(0);
  const stick = (on: boolean) => {
    follow.current = on;
    setAtBottom(on);
  };
  useLayoutEffect(() => {
    const el = msgsRef.current;
    if (el && follow.current) {
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    }
  });
  useEffect(() => {
    stick(true);
    setErr('');
    inRef.current?.focus();
  }, [s.current]);
  const onScroll = () => {
    const el = msgsRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (el.scrollTop < lastTop.current - 1) stick(false);
    else if (near) stick(true);
    lastTop.current = el.scrollTop;
  };

  const grow = () => {
    const t = inRef.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, opts.panel ? 120 : 174) + 'px';
  };
  useEffect(grow, [text]);

  /** 送出；送不出（例如附件太大）時，把附件放回附件球，不用重新選 */
  const doSend = async (value: string, picked: Picked[] = [], skillId?: string, taskId?: string, newThread = false) => {
    // 任務卡可以不寫補充（提問氣泡寫「執行「名稱」」，Main 組）
    if ((!value.trim() && !taskId) || blocked) return;
    stick(true); // 送出（含重試）時一定跳到最新（2026-11-30）
    const sent = await run(() =>
      s.send(
        value,
        picked.map((f) => f.path),
        skillId,
        taskId,
        newThread,
      ),
    );
    if (!sent && picked.length && picked.every((p) => p.name)) setFiles((cur) => (cur.length ? cur : picked));
  };
  /** 送出（Enter、送出鈕）：只送出；停止只在 ■ 停止鈕和 Esc（10 §6.4） */
  const submit = () => {
    if (!has) return;
    // 選了 Skill（打 /）：提問組好、帶上內部名稱（10 §8、09 §17）
    const { text: v, skillId, taskId } = sp.take(text);
    const picked = files;
    setText('');
    setFiles([]);
    opts.onSent?.();
    void doSend(v, picked, skillId, taskId);
  };
  /**
   * 重試：同一則提問連同打 / 指定的 Skill、任務卡再送一次（只送文字的話，任務卡的提問只有「執行「名稱」」，模型看不到指令）。
   * 附件：被打斷的用記下的複本；其他的用這次開著的 App 送出時記得的
   */
  const retry = (
    q: { text: string; asked?: AskedWith | undefined },
    newThread = false,
    picked: Picked[] = s.lastPaths(s.current).map((p) => ({ path: p, name: '', size: 0 })),
  ) => void doSend(q.text, picked, q.asked?.skill?.id, q.asked?.taskCard?.id, newThread);

  /** 加入附件：先依副檔名檢查一次，正式檢查在 Main（07 §4.5）；拖到懸浮球上的是路徑 */
  const addPicked = (add: Picked[], bad = '') => {
    setFiles((files) => {
      const next = [...files, ...add.filter((a) => !files.some((c) => c.path === a.path))];
      if (next.length > ATTACHMENT_MAX_COUNT) bad = `一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`;
      if (next.length > files.length) setPopKey((k) => k + 1);
      setErr(bad);
      return next.slice(0, ATTACHMENT_MAX_COUNT);
    });
  };
  const addFiles = (list: FileList | File[]) => {
    const add: Picked[] = [];
    let bad = '';
    for (const f of Array.from(list)) {
      if (!attachmentKind(f.name)) {
        bad = unsupportedAttachment(f.name);
        continue;
      }
      const p = api.app.pathForFile(f);
      if (p) add.push({ path: p, name: f.name, size: f.size });
    }
    addPicked(add, bad);
  };
  /**
   * 貼上（Ctrl+V，2026-12-08）：有文字就照常貼文字（從 Word、網頁複製的會同時帶圖片，不攔）；
   * 檔案總管複製的檔案有路徑，照拖進來一樣加入；截圖這類沒有檔案的圖片，請 Main 讀剪貼簿存成 PNG 再加入
   */
  const onPaste = (e: React.ClipboardEvent) => {
    const list = Array.from(e.clipboardData.files);
    if (!list.length || e.clipboardData.getData('text/plain')) return;
    e.preventDefault();
    if (list.some((f) => api.app.pathForFile(f))) return addFiles(list);
    if (!list.some((f) => f.type.startsWith('image/'))) return;
    void run(async () => addPicked([await api.app.pasteImage()]));
  };
  // 系統的選檔視窗開著（視窗會失去焦點）：懸浮球小面板不要因此收起；回到視窗時清掉
  const picking = useRef(false);
  useEffect(() => {
    const back = () => (picking.current = false);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
  const openPicker = () => {
    pop.close();
    if (files.length >= ATTACHMENT_MAX_COUNT) return setErr(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
    picking.current = true;
    pickRef.current?.click();
  };
  // 附件都移除了（或送出了）：清單收起
  useEffect(() => {
    if (!files.length) pop.close();
  }, [files.length]);
  const goProviders = () => goSettings('providers');
  /** 內容太長：到助理設定填上下文長度（06 §7） */
  const goModel = () => goSettings('model');

  /** 這段對話（存好的訊息）用過的工具 */
  const storedTools = s.messages.flatMap((m) =>
    (m.parts ?? []).flatMap((p) => (p.type === 'tool' ? [p.toolName] : [])),
  );

  /** 接在對話最後的錯誤：重試送那則提問（紀錄裡沒存到時用錯誤記下的） */
  const tailAsked = () =>
    s.tailNote?.userText ? { text: s.tailNote.userText, asked: s.tailNote.asked } : lastAsked(s.messages.length);
  /** 這個位置前面最後一則提問（重試送它） */
  const lastAsked = (before: number) => {
    const m = [...s.messages.slice(0, before)].reverse().find((x) => x.role === 'user');
    return { text: m?.text ?? '', asked: m?.asked };
  };

  const renderStored = (m: ThreadMessage, i: number) => {
    // App 被關掉時還沒回答完（技術驗證 49）：還沒做完的那一步已經顯示的內容（2026-12-15），最後一行灰字「App 關掉時還沒回答完 · 重試」；
    // 紀錄裡沒有這則提問（第一步還沒做完就被關掉）時先補上提問氣泡。Agent 單獨重新啟動時畫面已經有錯誤那一行，不重複
    if (m.interrupted) {
      if (s.tailNote?.error) return null;
      const q = m.interrupted;
      const asked = lastAsked(i).text === q.text;
      const canRetry = i === s.messages.length - 1 && !busy && !!q.text.trim();
      return (
        <div key={m.id} style={{ display: 'contents' }}>
          {!asked && q.text && <div className="u">{q.text}</div>}
          {!asked && <AttachLine items={q.attachments} />}
          <Answer
            text=""
            parts={storedParts(m)}
            timing={m.timing}
            onContinue={() => void doSend('繼續')}
            onSettings={goProviders}
            onModelSettings={goModel}
            note={
              <div className="endnote">
                App 關掉時還沒回答完
                {canRetry && (
                  <>
                    <span className="dot">·</span>
                    <button
                      className="lnk2"
                      onClick={() =>
                        retry(
                          q,
                          false,
                          (q.attachments ?? []).flatMap((x) =>
                            x.path ? [{ path: x.path, name: x.name, size: 0 }] : [],
                          ),
                        )
                      }
                    >
                      重試
                    </button>
                  </>
                )}
              </div>
            }
          />
        </div>
      );
    }
    if (m.role === 'user')
      return (
        <div key={m.id} style={{ display: 'contents' }}>
          {m.text && <div className="u">{m.text}</div>}
          <AttachLine items={m.attachments} />
        </div>
      );
    const note = s.notes[m.id];
    const error = m.error
      ? (note?.error ?? {
          category: m.error.category as never,
          message: m.error.message,
          retryable: ERROR_INFO[m.error.category as ErrorCategory]?.retryable ?? true,
          at: new Date(m.createdAt).getTime(),
          provider: '',
          model: '',
        })
      : undefined;
    const isLast = i === s.messages.length - 1;
    return (
      <Answer
        key={m.id}
        text={m.text}
        parts={storedParts(m)}
        timing={m.timing}
        at={m.createdAt}
        stopped={!!m.stopped}
        {...(m.taskCard ? { taskCard: m.taskCard } : {})}
        {...(error ? { error } : {})}
        maxSteps={s.settings?.maxSteps ?? MAX_STEPS_DEFAULT}
        onContinue={() => void doSend('繼續')}
        {...(isLast && !busy
          ? { onRetry: () => retry(lastAsked(i)), onNewThread: () => retry(lastAsked(i), true) }
          : {})}
        onSettings={goProviders}
        onModelSettings={goModel}
      />
    );
  };

  const renderLive = (r: LiveRun) => (
    <div key={r.runId} style={{ display: 'contents' }}>
      {r.userText && (
        <div className={'u' + (r.queued ? ' q' : '')}>
          {r.queued && (
            <button className="qx2" aria-label="取消這則排隊的訊息" title="取消" onClick={() => s.stop(r.runId)}>
              ✕
            </button>
          )}
          {r.userText}
        </div>
      )}
      {/* 附件：回答開始時出現（排隊中的輪到它才出現） */}
      {(r.started || r.finished) && <AttachLine items={r.attachments} />}
      {r.started && !r.parts.length && !r.error && !r.finished && (
        <div className="typing">
          <i />
          <i />
          <i />
        </div>
      )}
      {(r.started || r.finished) && (
        <Answer
          text={r.answer}
          parts={liveParts(r)}
          {...(r.skill ? { skillIds: [r.skill.id] } : {})}
          priorTools={storedTools}
          {...(r.taskCard ? { taskCard: r.taskCard } : {})}
          live={!r.finished}
          onRespond={(id, d, content) => void api.chat.respondApproval(id, d, content).catch(() => {})}
          stopped={r.finished === 'stopped'}
          {...(r.error ? { error: { ...r.error, provider: r.provider, model: r.model } } : {})}
          {...(isCutReason(r.finished) ? { timing: { reason: r.finished } } : {})}
          maxSteps={s.settings?.maxSteps ?? MAX_STEPS_DEFAULT}
          onContinue={() => void doSend('繼續')}
          onSettings={goProviders}
          onModelSettings={goModel}
        />
      )}
    </div>
  );

  const empty = !s.messages.length && !s.runs.some((r) => r.threadId === s.current) && !s.tailNote;
  const nick = s.profile?.nickname?.trim();
  // 打招呼第二行要知道這個個人檔案有幾個授權資料夾（10 §6.5）：出現空白畫面、換個人檔案、視窗回到前面時重讀
  const [folderCount, setFolderCount] = useState(0);
  useEffect(() => {
    if (!empty) return;
    const load = () =>
      void api.folders.list().then(
        (f) => setFolderCount(f.length),
        () => {},
      );
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [empty, s.profile?.id]);
  const mcpCount = s.mcp.filter((m) => m.enabled && m.status.state === 'connected').length;
  /** 打招呼的文字（10 §6.5）：主視窗旁邊有角色，小面板不放（球就在旁邊，10 §7） */
  const helloText = (
    <>
      <b>{nick ? `${greet()}，${nick}` : '你好'}</b>
      <small>{helloLine({ folders: folderCount, mcp: mcpCount })}</small>
    </>
  );

  // 送不出時：輸入欄正上方一行小字（10 §6.5）
  let agst: React.ReactNode = null;
  if (s.status === 'restarting')
    agst = (
      <>
        <i className="sp2" />
        助理重新啟動中…
      </>
    );
  else if (s.status === 'failed')
    agst = (
      <>
        <IcAlert />
        助理無法啟動。<span className="dot">·</span>
        <button className="lnk2" onClick={() => void api.app.restartAgent()}>
          重新啟動
        </button>
      </>
    );
  else if (!s.llmReady)
    agst = (
      <>
        <IcAlert />
        還沒設定 LLM，設定好就能開始對話。<span className="dot">·</span>
        <button className="lnk2" onClick={() => goSettings(s.providers.length ? 'model' : 'providers')}>
          前往設定
        </button>
      </>
    );
  else if (err)
    agst = (
      <>
        <IcAlert />
        {err}
      </>
    );
  const noLlm = s.status === 'running' && !s.llmReady;

  /** 訊息（存好的＋進行中的＋接在最後的錯誤）；新對話時是 hello */
  const messages = (hello: React.ReactNode) =>
    empty ? (
      hello
    ) : (
      <>
        {/* 任務執行開的對話：最上面一行「任務「名稱」· 12/4（五）16:00 自動執行」（UI-06） */}
        {(() => {
          const tk = s.threads.find((x) => x.id === s.current)?.task;
          return (
            tk && (
              <div className="tline">
                <IcTasks />
                任務「{tk.name}」· {fmtTaskTime(tk.at)} 自動執行{tk.makeup ? '（補做）' : ''}
              </div>
            )
          );
        })()}
        {s.messages.map(renderStored)}
        {s.runs.filter((r) => r.threadId === s.current).map(renderLive)}
        {/* 出錯但紀錄裡沒有那則回答（例如 Agent 當掉）：錯誤接在最後 */}
        {s.tailNote?.error && !busy && (
          <>
            {(s.tailNote.userText || s.tailNote.attachments?.length) &&
              !(
                s.messages.at(-1)?.role === 'user' &&
                s.messages.at(-1)?.text === s.tailNote.userText &&
                (s.messages.at(-1)?.attachments?.length ?? 0) === (s.tailNote.attachments?.length ?? 0)
              ) && (
                <>
                  {s.tailNote.userText && <div className="u">{s.tailNote.userText}</div>}
                  <AttachLine items={s.tailNote.attachments} />
                </>
              )}
            <ErrorLine
              e={s.tailNote.error}
              onRetry={() => retry(tailAsked())}
              onNewThread={() => retry(tailAsked(), true)}
              onSettings={goProviders}
              onModelSettings={goModel}
            />
          </>
        )}
      </>
    );

  const attpop = (
    <>
      {sp.menuEl}
      {sp.needEl}
      <Menu m={pop} className="menu attpop">
        <div>
          {files.map((f, i) => (
            <div key={f.path} className="fr">
              <IcFile />
              <span title={f.name}>{f.name}</span>
              <small>{f.size ? fileSize(f.size) : ''}</small>
              <button aria-label={`移除 ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ))}
        </div>
        <div className="msep" />
        <div className="mi" role="menuitem" onClick={openPicker}>
          <IcPlus />
          上傳附件
        </div>
      </Menu>
    </>
  );

  const agstEl = <div className={'agst' + (agst ? ' on' : '')}>{agst}</div>;

  const composer = (
    <div className={'composer' + (noLlm ? ' off' : '')} style={pop.anchor}>
      <button
        ref={attRef}
        className={'att' + (files.length ? ' has' : '')}
        aria-label={files.length ? `附件（${files.length} 個）` : '加入附件'}
        title={files.length ? '附件' : '加入附件'}
        disabled={noLlm}
        // 有附件：點一下打開 / 關上清單（選單對齊整個輸入框）；沒有：直接選檔案
        {...(files.length ? { popoverTarget: pop.id, 'aria-expanded': pop.open } : {})}
        onClick={() => !files.length && openPicker()}
      >
        <i key={popKey} className={'cnt' + (popKey ? ' pop' : '')}>
          {files.length || ''}
        </i>
        <IcClip />
      </button>
      <input
        ref={pickRef}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {sp.chipEl}
      <textarea
        ref={inRef}
        rows={1}
        value={text}
        disabled={noLlm}
        placeholder={
          noLlm
            ? '設定好 LLM 才能輸入'
            : sp.chosen
              ? '補充說明（選填）'
              : files.length && opts.panel
                ? '這個檔案要問什麼？'
                : '輸入訊息…'
        }
        aria-label="輸入訊息"
        onChange={(e) => {
          setText(e.target.value);
          sp.onText(e.target.value);
        }}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (sp.onKey(e)) return;
          // Enter 送出、Shift+Enter 換行；輸入法選字時按 Enter 不送出
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            if (!blocked) submit();
          }
          // Esc：回答中是停止；小面板沒有在回答時是收起（10 §7）
          if (e.key === 'Escape') {
            if (busyRun) s.stop(busyRun.runId);
            else opts.onIdleEscape?.();
          }
        }}
      />
      {!opts.panel && (
        <button
          className={'send' + (showStop ? ' stop' : '')}
          disabled={showStop ? false : blocked || !has}
          aria-label={showStop ? '停止回答' : busy ? '送出（排隊）' : '送出'}
          title={
            showStop
              ? '停止回答'
              : s.status === 'restarting'
                ? '助理重新啟動中，稍後就能送出'
                : noLlm
                  ? '還沒設定 LLM'
                  : busy
                    ? '送出（等目前的回答完成後處理）'
                    : '送出'
          }
          onClick={() => (showStop && busyRun ? s.stop(busyRun.runId) : submit())}
        >
          {showStop ? <IcStop /> : <IcSend />}
        </button>
      )}
    </div>
  );

  return {
    text,
    busy,
    busyRun,
    noLlm,
    atBottom,
    msgsRef,
    attRef,
    inRef,
    picking,
    onScroll,
    addFiles,
    addPicked,
    messages,
    helloText,
    attpop,
    agstEl,
    composer,
  };
}
