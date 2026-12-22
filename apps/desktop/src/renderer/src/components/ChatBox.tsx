// 對話框的邏輯和組件（09 §10 6b 決定 ④）：主視窗和懸浮球小面板共用；訊息區、輸入膠囊、附件、提示行、新對話的打招呼
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ATTACHMENT_MAX_COUNT,
  attachmentKind,
  ERROR_INFO,
  fmtTaskTime,
  isCutReason,
  MAX_STEPS_DEFAULT,
  mbText,
  SUPPORTED_EXTS,
  attachmentTooBig,
  unsupportedAttachment,
  type AskedWith,
  type AttachmentInfo,
  type ErrorCategory,
  type SendAttachment,
  type ThreadMessage,
} from '@projecta/shared';
import {
  api,
  sendTaskOf,
  type AppState,
  type Draft,
  type LiveRun,
  type Picked,
  type SendTask,
  type SettingsCat,
} from '../state';
import { helloLine } from './hello';
import { IcAlert, IcClip, IcFile, IcPlus, IcSend, IcStop, IcTasks } from './icons';
import { Menu, useMenu } from './Menu';
import { openingSystemDialog } from './systemDialog';
import { runChat as run, setChatErr as setErr, useChatLine } from './chatErr';
import { useSkillPicker } from './SkillPicker';
import { Answer, AttachLine, liveParts, storedParts, type AnswerActs } from './Answer';

// 早安 5:00～11:59、午安 12:00～17:59、其他晚安（2026-12-02 使用者：11 點多說午安太早）
const greet = (h = new Date().getHours()) => (h >= 5 && h < 12 ? '早安' : h >= 12 && h < 18 ? '午安' : '晚安');

/** 選檔視窗接受的副檔名（07 §4.1） */
const ACCEPT = SUPPORTED_EXTS.join(',');
const fileSize = (n: number) => (n >= 1024 * 1024 ? mbText(n) : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * 「還沒設定 LLM · 前往設定」要到哪一頁（全面檢查 08F-7）：沒有提供者、或選的模型的提供者少了 API Key → LLM 提供者
 * （那裡寫哪一家要重新輸入）；有提供者但還沒選模型 → 助理設定
 */
function llmFixAt(s: AppState): SettingsCat {
  const m = s.profile?.model;
  const p = m && s.providers.find((x) => x.id === m.providerId);
  return !s.providers.length || (p && !p.hasKey) ? 'providers' : 'model';
}

/** 一則提問（重試時再送）：文字、附件（App 資料夾裡的複本）、打 / 指定的 Skill、任務卡 */
interface Question {
  text: string;
  attachments?: AttachmentInfo[] | undefined;
  asked?: AskedWith | undefined;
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
    /** 小面板：送出去了（紙飛機射出；送不出去不叫） */
    onSent?: () => void;
  } = {},
) {
  // 還沒送出的字、附件、標籤：這個對話的草稿（AppState 記著，進設定頁、換對話都還在，10 §6.4）
  const { text, files } = s.draft;
  const setText = (v: string) => s.setDraft((d) => ({ ...d, text: v }));
  const setFiles = (f: (cur: Picked[]) => Picked[]) => s.setDraft((d) => ({ ...d, files: f(d.files) }));
  const setTag = (t: Draft['tag']) => s.setDraft(({ tag: _old, ...d }) => (t ? { ...d, tag: t } : d));
  /** 附件清單 */
  const pop = useMenu();
  const [popKey, setPopKey] = useState(0);
  const attRef = useRef<HTMLButtonElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  // 按了沒成功的原因（送出、附件、對話頁其他地方；UI-38 ⑧）
  const { text: err, ok: errOk } = useChatLine();
  const [atBottom, setAtBottom] = useState(true);
  const msgsRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLTextAreaElement>(null);

  const busyRun = s.currentRuns.find((r) => r.started);
  const busy = s.currentRuns.length > 0;
  // 一定要輸入問題；只有附件不能送（10 §6.4，2026-11-26）
  // 缺 MCP 伺服器的 Skill 提示按「前往設定」：主視窗到 MCP 頁，小面板打開主視窗的設定頁（07 §5.9 ⑤）
  /** 前往設定：主視窗到那一類；小面板沒有設定頁，打開主視窗的設定 */
  const goSettings = (cat: SettingsCat) => s.setView({ page: 'settings', cat });
  const sp = useSkillPicker(goSettings, () => setText(''), s.draft.tag, setTag, s.profile?.id);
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

  /** 送出；回傳送出去了沒有（送不出：錯誤顯示在輸入欄上方） */
  const doSend = async (
    value: string,
    attachments: SendAttachment[] = [],
    skillId?: string,
    task?: SendTask,
    newThread = false,
  ): Promise<boolean> => {
    // 任務卡可以不寫補充（提問是任務的指令，Main 組）
    if ((!value.trim() && !task) || blocked) return false;
    stick(true); // 送出（含重試）時一定跳到最新（2026-11-30）
    return run(() => s.send(value, attachments, skillId, task, newThread));
  };
  /**
   * 送出（Enter、送出鈕）：只送出；停止只在 ■ 停止鈕和 Esc（10 §6.4）。
   * 草稿先拿走（輸入欄清空，連按也不會送兩次）；送不出去（例如附件太大、Skill 沒啟用）整份放回，不用重打
   */
  const submit = () => {
    if (!has) return;
    const { draft, restore } = s.takeDraft();
    // 選了 Skill（打 /）：提問組好、帶上內部名稱（10 §8、09 §17）
    const { text: v, skillId, taskId } = sp.request(draft);
    void doSend(
      v,
      draft.files.map((f) => ({ path: f.path, name: f.name })),
      skillId,
      taskId ? { id: taskId } : undefined,
    ).then((sent) => {
      // 送出去了才告訴球（小面板：紙飛機射出，UI-38 ②）；送不出去球不動
      if (sent) opts.onSent?.();
      else restore();
    });
  };
  /**
   * 重試：同一則提問連同附件（App 資料夾裡的複本，Main 直接用）、打 / 指定的 Skill 再送一次；
   * 任務的提問（有任務卡）重送的是補充的話和任務（提問由 Main 照任務現在的指令重組；按「繼續」的那則還是只送「繼續」）
   */
  const retry = (q: Question, newThread = false) => {
    const card = q.asked?.taskCard;
    const attachments = (q.attachments ?? []).flatMap((a) => (a.path ? [{ path: a.path, name: a.name }] : []));
    void doSend(card ? (card.extra ?? '') : q.text, attachments, q.asked?.skill?.id, sendTaskOf(card), newThread);
  };
  /** 繼續：送出一則「繼續」；任務的回答一樣走任務的路（預先允許、記一筆執行），不重送任務的指令 */
  const goOn = (q: Question) => {
    const card = q.asked?.taskCard;
    void doSend('繼續', [], q.asked?.skill?.id, card ? { id: card.id, continued: true } : undefined);
  };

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
  /** 拖進來、選的、貼上的、拖到懸浮球上的檔案都經過這裡：不支援的說原因，其他的加入（主視窗、小面板同一套，UI-38 ③） */
  const addChecked = (list: Picked[]) => {
    const add: Picked[] = [];
    let bad = '';
    for (const f of list) {
      if (!attachmentKind(f.name)) bad = unsupportedAttachment(f.name);
      // 太大的選的時候就說（全面檢查 08E-25：原本送出才知道）；送出時 Main 照樣再檢查一次
      else if (attachmentTooBig(f.name, f.size)) bad = attachmentTooBig(f.name, f.size)!;
      else if (f.path) add.push(f);
    }
    addPicked(add, bad);
  };
  const addFiles = (list: FileList | File[]) =>
    addChecked(Array.from(list).map((f) => ({ path: api.app.pathForFile(f), name: f.name, size: f.size })));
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
  const openPicker = () => {
    pop.close();
    if (files.length >= ATTACHMENT_MAX_COUNT) return setErr(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
    openingSystemDialog();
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

  /** 這則回答的提問：沒存進紀錄的回答 Agent 記著提問；其他的是前面最後一則提問 */
  const questionOf = (m: ThreadMessage, i: number): Question => {
    if (m.unsaved) return m.unsaved;
    const u = s.messages.slice(0, i).findLast((x) => x.role === 'user');
    return { text: u?.text ?? '', attachments: u?.attachments, asked: u?.asked };
  };

  /**
   * 存好的訊息。回答最後一行 = 為什麼沒做完 · 你可以做什麼（10 §6.3）；
   * 按鈕只在對話的最後一則、而且沒在回答時才有，舊的回答只留那行字
   */
  const renderStored = (m: ThreadMessage, i: number) => {
    if (m.role === 'user')
      return (
        <div key={m.id} style={{ display: 'contents' }}>
          {m.text && <div className="u">{m.text}</div>}
          <AttachLine items={m.attachments} />
        </div>
      );
    const q = questionOf(m, i);
    // 沒存進紀錄的回答：提問也沒存到（第一步還沒做完就斷掉）時先補上提問氣泡
    const lost = !!m.unsaved && !s.messages.some((x) => x.role === 'user' && x.runId === m.runId);
    const note = s.notes[m.id];
    const error = m.error
      ? (note?.error ?? {
          category: m.error.category as never,
          message: m.error.message,
          retryable: ERROR_INFO[m.error.category as ErrorCategory]?.retryable ?? true,
          at: new Date(m.createdAt).getTime(),
          provider: m.error.provider ?? '',
          model: m.error.model ?? '',
        })
      : undefined;
    const act: AnswerActs | undefined =
      i === s.messages.length - 1 && !busy
        ? {
            retry: () => retry(q),
            newThread: () => retry(q, true),
            continue: () => goOn(q),
          }
        : undefined;
    return (
      <div key={m.id} style={{ display: 'contents' }}>
        {lost && q.text && <div className="u">{q.text}</div>}
        {lost && <AttachLine items={q.attachments} />}
        <Answer
          text={m.text}
          parts={storedParts(m)}
          timing={m.timing}
          at={m.createdAt}
          stopped={!!m.stopped}
          cut={!!m.unsaved && !m.stopped && !m.error}
          {...(q.asked?.skill ? { skillIds: [q.asked.skill.id] } : {})}
          {...(q.asked?.taskCard ? { taskCard: q.asked.taskCard } : {})}
          {...(error ? { error } : {})}
          maxSteps={s.settings?.maxSteps ?? MAX_STEPS_DEFAULT}
          act={act}
          onSettings={goProviders}
          onModelSettings={goModel}
        />
      </div>
    );
  };

  /** 同一個對話正在回答的那則停在卡片上（確認、回答、登入）：排隊的訊息要等卡片按了才輪到（全面檢查 08C-34） */
  const cardWait = s.currentRuns
    .find((r) => r.started)
    ?.parts.flatMap((p) => (p.kind === 'tools' ? p.steps : []))
    .find((st) => st.state === 'wait');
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
      {r.queued && cardWait && (
        <div className="qwait">
          {cardWait.approval?.login ? '上面的登入' : cardWait.approval?.input ? '上面的問題' : '上面的確認卡'}
          處理完才會輪到這則
        </div>
      )}
      {/* 附件：回答開始時出現（排隊中的輪到它才出現） */}
      {(r.started || r.finished) && <AttachLine items={r.attachments} />}
      {(r.started || r.finished) && (
        <Answer
          text={r.answer}
          parts={liveParts(r)}
          {...(r.skill ? { skillIds: [r.skill.id] } : {})}
          priorTools={storedTools}
          {...(r.taskCard ? { taskCard: r.taskCard } : {})}
          live={!r.finished}
          onRespond={(id, d, content) => api.chat.respondApproval(id, d, content)}
          stopped={r.finished === 'stopped'}
          // 助理中途當掉（全面檢查第二組 6）：跟重開後讀到的沒存進紀錄的回答一樣「沒回答完」
          cut={r.finished === 'interrupted'}
          {...(r.error ? { error: { ...r.error, provider: r.provider, model: r.model } } : {})}
          {...(isCutReason(r.finished) ? { timing: { reason: r.finished } } : {})}
          maxSteps={s.settings?.maxSteps ?? MAX_STEPS_DEFAULT}
          onSettings={goProviders}
          onModelSettings={goModel}
        />
      )}
    </div>
  );

  const empty = !s.messages.length && !s.runs.some((r) => r.threadId === s.current);
  const nick = s.profile?.nickname?.trim();
  // 打招呼第二行要知道這個個人檔案有幾個授權資料夾、能用幾個外部工具（10 §6.5、UI-36 ⑦：連上的伺服器沒拒絕的工具）：
  // 出現空白畫面、換個人檔案、連線狀態變了、視窗回到前面時重讀
  const [folderCount, setFolderCount] = useState(0);
  const [mcpCount, setMcpCount] = useState(0);
  const liveKey = s.mcp
    .filter((m) => m.enabled && m.status?.state === 'connected')
    .map((m) => m.id)
    .join('|');
  useEffect(() => {
    if (!empty) return;
    const load = () => {
      void api.folders.list().then(
        (f) => setFolderCount(f.length),
        () => {},
      );
      void Promise.all(liveKey ? liveKey.split('|').map((id) => api.mcp.listTools(id)) : []).then(
        (lists) => setMcpCount(lists.flat().filter((t) => t.permission !== 'deny').length),
        () => {},
      );
    };
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [empty, s.profile?.id, liveKey]);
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
        <button className="lnk2" onClick={() => void run(() => api.app.restartAgent(), '重新啟動不了')}>
          重新啟動
        </button>
      </>
    );
  else if (!s.llmReady)
    agst = (
      <>
        <IcAlert />
        還沒設定 LLM，設定好就能開始對話。<span className="dot">·</span>
        <button className="lnk2" onClick={() => goSettings(llmFixAt(s))}>
          前往設定
        </button>
      </>
    );
  else if (err)
    agst = (
      <>
        {!errOk && <IcAlert />}
        {err}
      </>
    );
  const noLlm = s.status === 'running' && !s.llmReady;

  /** 訊息（存好的＋進行中的）；新對話時是 hello */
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
              : files.length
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
          // 輸入法選字中的 Enter、Esc 是輸入法的（選字、取消選字），不送出、不停止、不收起（UI-38 ⑤）
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (sp.onKey(e)) return;
          // Enter 送出、Shift+Enter 換行
          if (e.key === 'Enter' && !e.shiftKey) {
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
                  : !has && files.length
                    ? '附了檔案也要打要問的事'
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
    onScroll,
    addFiles,
    addChecked,
    messages,
    helloText,
    attpop,
    agstEl,
    composer,
  };
}
