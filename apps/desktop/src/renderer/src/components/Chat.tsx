// 對話區（10 §6.1、§6.3、§6.4、§6.5）：對話頭、訊息區、輸入區、送不出時的提示行、新對話的打招呼
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ATTACHMENT_EXTS,
  ATTACHMENT_MAX_COUNT,
  attachmentKind,
  ERROR_INFO,
  fmtTaskTime,
  isCutReason,
  MAX_STEPS_DEFAULT,
  unsupportedAttachment,
  type AnswerTiming,
  type ErrorCategory,
  type AttachmentInfo,
  type TaskCardInfo,
  type ThreadMessage,
} from '@projecta/shared';
import { api, type AnswerNote, type AppState, type LiveRun } from '../state';
import { Bot } from './Bot';
import { helloLine } from './hello';
import { IcAlert, IcChev, IcClip, IcFile, IcDown, IcPlus, IcSend, IcSidebar, IcStop, IcTasks } from './icons';
import { CopyButton, Markdown } from './Markdown';
import { Steps, type StepView } from './Steps';
import { useSkillPicker } from './SkillPicker';
import { savedFile, skillIdOf, skillLabel } from './toolText';

// 早安 5:00～11:59、午安 12:00～17:59、其他晚安（2026-12-02 使用者：11 點多說午安太早）
const greet = (h = new Date().getHours()) => (h >= 5 && h < 12 ? '早安' : h >= 12 && h < 18 ? '午安' : '晚安');

/**
 * 串流中：最後一行還沒寫完、而且只有 Markdown 符號時（例如清單「*   **雞排**」剛送到「*   **」），先不顯示這一行。
 * 不然那一瞬間會被當成分隔線（三個 *）或空的清單項目，畫面閃一條橫線。下一個字到了就照常顯示。
 */
export function holdPartialLine(text: string): string {
  const i = text.lastIndexOf('\n');
  const last = text.slice(i + 1);
  return last && /^[\s*\-_+=#>|`~]*$/.test(last) ? text.slice(0, i + 1) : text;
}

/** 思考過程：思考中閃動、即時顯示；想完收合成「已思考 N 秒 ›」 */
function Think({ text, live, sec }: { text: string; live: boolean; sec?: number }) {
  const [open, setOpen] = useState(live);
  useEffect(() => setOpen(live), [live]);
  // 思考中最多 4 行：新的字從下面出現，舊的往上推（2026-11-30 使用者要求）；想完點開看完整內容
  const tb = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (live && tb.current) tb.current.scrollTop = tb.current.scrollHeight;
  }, [live, text]);
  return (
    <div className={'think' + (live ? ' live open' : open ? ' open' : '')}>
      <div className="th0" onClick={() => !live && setOpen(!open)}>
        <span>{live ? '思考中…' : sec ? `已思考 ${sec} 秒` : '已思考'}</span>
        {!live && <IcChev />}
      </div>
      <div className="tb" ref={tb}>
        {text}
      </div>
    </div>
  );
}

/** 回答完成的時間（UI-04，2026-12-02）：今天只寫時間，其他天加日期，例如 12/1（一）09:15 */
function answerTime(at: string | number): string {
  const d = new Date(at);
  const full = fmtTaskTime(d);
  return d.toDateString() === new Date().toDateString() ? full.slice(-5) : full;
}

/**
 * 錯誤：一行小字，只有圖示是紅色；可以重試的是「重試」，不能的是「前往設定」；「詳細資訊」展開。
 * 內容太長（2026-12-08）：重試一定再失敗，改成「在新對話重問」「設定上下文長度」
 */
function ErrorLine({
  e,
  onRetry,
  onNewThread,
  onSettings,
  onModelSettings,
}: {
  e: NonNullable<AnswerNote['error']>;
  onRetry?: () => void;
  onNewThread?: () => void;
  onSettings: () => void;
  onModelSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // 展開詳細資訊後，捲到看得到
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open]);
  return (
    <div ref={ref} className={'errl' + (open ? ' open' : '')}>
      <div className="r">
        <IcAlert />
        {e.message}。<span className="dot">·</span>
        {e.category === 'contextTooLong' ? (
          <>
            {onNewThread && (
              <>
                <button className="lnk2" onClick={onNewThread}>
                  在新對話重問
                </button>
                <span className="dot">·</span>
              </>
            )}
            <button className="lnk2" onClick={onModelSettings}>
              設定上下文長度
            </button>
          </>
        ) : e.retryable && onRetry ? (
          <button className="lnk2" onClick={onRetry}>
            重試
          </button>
        ) : (
          <button className="lnk2" onClick={onSettings}>
            前往設定
          </button>
        )}
        <span className="dot">·</span>
        <span className="th0" onClick={() => setOpen(!open)}>
          詳細資訊
          <IcChev />
        </span>
        {/* 回答結束的時間：這一行的最右邊 */}
        <span className="atime" title="回答結束的時間">
          {answerTime(e.at)}
        </span>
      </div>
      <pre>
        {`分類：${ERROR_INFO[e.category]?.label ?? e.category}\n提供者：${e.provider || '—'} · ${e.model || '—'}\n時間：${fmtTaskTime(e.at)}\n訊息：${e.detail ?? e.message}（API Key 已遮掉）`}
      </pre>
    </div>
  );
}

/** 回答裡照順序的一段（10 §2） */
type ViewPart =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string; live: boolean; sec?: number }
  | { kind: 'tools'; steps: StepView[]; live: boolean };

/** 助理存好的檔案：點一下開啟，右鍵「開啟」「在資料夾中顯示」（10 §6.3） */
function FileChip({ path, name: shown, thumb }: { path: string; name?: string; thumb?: string }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);
  const open = () => api.app.openPath(path).catch((e: Error) => setErr(e.message));
  const name = shown ?? path.split(/[\\/]/).pop() ?? path;
  return (
    <>
      <button
        className={thumb ? 'thumbb' : 'chip fchip'}
        title={err || name}
        onClick={() => void open()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {thumb ? (
          <img className="thumb" src={thumb} alt={name} />
        ) : (
          <>
            <IcFile />
            {name}
          </>
        )}
      </button>
      <div
        className={'menu ctx' + (menu ? ' on' : '')}
        role="menu"
        style={menu ? { left: menu.x, top: menu.y } : undefined}
      >
        <div className="mi" onClick={() => void open()}>
          開啟
        </div>
        <div className="mi" onClick={() => void api.app.showInFolder(path).catch((e: Error) => setErr(e.message))}>
          在資料夾中顯示
        </div>
      </div>
    </>
  );
}

/** 一則回答＋下方的提示（步數上限、被模型切掉、已停止、錯誤） */
function Answer(props: {
  text: string;
  parts?: ViewPart[];
  /** 存好的紀錄的思考內容（進行中的回答用 parts） */
  reasoning?: string;
  /** 思考秒數、回答沒有正常結束的原因（存好的紀錄；進行中的回答只有結束原因） */
  timing?: AnswerTiming | undefined;
  stopped?: boolean;
  error?: NonNullable<AnswerNote['error']>;
  live?: boolean;
  maxSteps?: number;
  onContinue: () => void;
  onRetry?: () => void;
  onNewThread?: () => void;
  onSettings: () => void;
  onModelSettings: () => void;
  onRespond?: (toolCallId: string, decision: 'allow' | 'allowAlways' | 'deny', content?: unknown) => void;
  /** 打 / 指定的 Skill：還沒呼叫 skill 工具前就顯示（10 §8） */
  skillIds?: string[];
  /** 這則回答之前、這段對話用過的工具（存成 Skill 時找出用過的 MCP 伺服器，07 §5.9 ⑤） */
  priorTools?: readonly string[];
  /** 任務卡執行的回答：最上面一行「執行任務：名稱 ›」（09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo | undefined;
  /** 整理之前的對話（UI-16）：正在整理，或整理花了幾秒 */
  organize?: { live: boolean; sec?: number } | undefined;
  /** 回答完成的時間（存好的紀錄才有；出錯時放在錯誤那一行） */
  at?: string | undefined;
}) {
  const n = props.timing;
  const showAt = !props.live && !!props.at && !props.error;
  // 沒有工具的回答：只有思考和文字
  const parts: ViewPart[] = props.parts ?? [
    ...(props.reasoning
      ? [
          {
            kind: 'reasoning' as const,
            text: props.reasoning,
            live: false,
            ...(n?.thinkSec ? { sec: n.thinkSec } : {}),
          },
        ]
      : []),
    ...(props.text ? [{ kind: 'text' as const, text: props.text }] : []),
  ];
  // Skill（10 §8）：回答最上面一行「使用了 Skill：名稱 ›」；時間軸裡的「使用 Skill」那一步也留著（拿掉會讓前後兩段思考黏在一起，2026-12-01 使用者決定）
  const skillIds = [
    ...new Set([
      ...(props.skillIds ?? []),
      ...parts.flatMap((p) =>
        p.kind === 'tools' ? p.steps.flatMap((x) => (x.toolName === 'skill' ? [skillIdOf(obj(x.args).name)] : [])) : [],
      ),
    ]),
  ].filter((x): x is string => !!x);
  // 助理存好的檔案：回答結束後才放在最後面（進行中放最後會夾在還在長的步驟下面，2026-11-30 使用者回報）
  const files = (props.live ? [] : parts)
    .flatMap((p) =>
      p.kind === 'tools' ? p.steps.map((x) => (x.state === 'ok' ? savedFile(x.toolName, x.result) : null)) : [],
    )
    .filter((x): x is string => !!x);
  const usedTools = [
    ...(props.priorTools ?? []),
    ...parts.flatMap((p) => (p.kind === 'tools' ? p.steps.map((x) => x.toolName) : [])),
  ];
  const tail =
    n?.reason || props.stopped || files.length || (!props.live && props.text) || showAt ? (
      <>
        {files.length > 0 && (
          <div className="fchips">
            {files.map((p) => (
              <FileChip key={p} path={p} />
            ))}
          </div>
        )}
        {n?.reason === 'stepLimit' && (
          <div className="endnote">
            已達步數上限{props.maxSteps ? `（${props.maxSteps} 步）` : ''}
            <span className="dot">·</span>
            <button className="lnk2" onClick={props.onContinue}>
              繼續
            </button>
          </div>
        )}
        {/* 模型那邊切掉了回答（AI SDK 的 finishReason，2026-12-08）：原本顯示成正常完成 */}
        {(n?.reason === 'length' || n?.reason === 'incomplete' || n?.reason === 'noAnswer') && (
          <div className="endnote">
            {n.reason === 'noAnswer'
              ? '模型沒有寫出回答'
              : n.reason === 'incomplete'
                ? '模型伺服器中途結束，回答沒有完成'
                : props.text
                  ? '回答太長，被模型的輸出上限截斷'
                  : '還沒寫出回答就到了模型的輸出上限'}
            <span className="dot">·</span>
            <button className="lnk2" onClick={props.onContinue}>
              繼續
            </button>
          </div>
        )}
        {n?.reason === 'contentFilter' && <div className="endnote">回答被模型的內容過濾擋下，沒有說完</div>}
        {props.stopped && <div className="endnote">已停止</div>}
        {/* 最下面一行：「複製」和完成時間（最右邊）都是滑過回答才出現（UI-04，2026-12-02） */}
        {!props.live && (props.text || showAt) && (
          <div className="mact">
            {props.text && <CopyButton text={props.text} />}
            {showAt && (
              <span className="atime" title="回答完成的時間">
                {answerTime(props.at!)}
              </span>
            )}
          </div>
        )}
      </>
    ) : null;
  // 一則回答一個外框：底下那一列（步數上限、已停止、存好的檔案、複製和時間）放在整則回答最後面。
  // 原本沒有外框，那一列塞在最後一段文字裡，回答以工具步驟結尾（停在工具、步數上限）時順序會錯（2026-12-07 使用者回報）
  return (
    <div className="ans">
      <TaskCardLine info={props.taskCard} />
      <SkillLine ids={skillIds} />
      <OrganizeLine o={props.organize} />
      {parts.map((p, i) =>
        p.kind === 'reasoning' ? (
          <Think key={i} text={p.text} live={p.live} {...(p.sec ? { sec: p.sec } : {})} />
        ) : p.kind === 'tools' ? (
          <Steps
            key={i}
            steps={p.steps}
            live={p.live}
            usedTools={usedTools}
            {...(props.onRespond ? { onRespond: props.onRespond } : {})}
          />
        ) : (
          <div key={i} className="a">
            <Markdown
              text={props.live && i === parts.length - 1 ? holdPartialLine(p.text) : p.text}
              streaming={props.live && i === parts.length - 1}
            />
          </div>
        ),
      )}
      {tail && <div className="a atail">{tail}</div>}
      {props.error && (
        <ErrorLine
          e={props.error}
          {...(props.onRetry ? { onRetry: props.onRetry } : {})}
          {...(props.onNewThread ? { onNewThread: props.onNewThread } : {})}
          onSettings={props.onSettings}
          onModelSettings={props.onModelSettings}
        />
      )}
    </div>
  );
}

/** 存好的紀錄 → 照順序的內容（工具步驟的秒數、確認的決定記在紀錄的 timing 裡） */
function storedParts(m: ThreadMessage): ViewPart[] | undefined {
  if (!m.parts) return undefined;
  const out: ViewPart[] = [];
  for (const p of m.parts) {
    if (p.type === 'text') out.push({ kind: 'text', text: p.text });
    else if (p.type === 'reasoning') out.push({ kind: 'reasoning', text: p.text, live: false });
    else {
      const extra = m.timing?.steps?.[p.toolCallId];
      const res = p.result as { stopped?: boolean } | undefined;
      const step: StepView = {
        toolCallId: p.toolCallId,
        toolName: p.toolName,
        args: p.args,
        result: p.result,
        state: extra?.stopped || res?.stopped ? 'stop' : p.isError ? 'bad' : 'ok',
        ...(extra?.sec !== undefined ? { sec: extra.sec } : {}),
        ...(extra?.decided ? { approval: { reason: '', decided: extra.decided } } : {}),
      };
      const last = out.at(-1);
      if (last?.kind === 'tools') last.steps.push(step);
      else out.push({ kind: 'tools', steps: [step], live: false });
    }
  }
  return out;
}

/** 進行中的回答 → 照順序的內容 */
function liveParts(r: LiveRun): ViewPart[] {
  return r.parts.map((p): ViewPart => {
    if (p.kind === 'text') return { kind: 'text', text: p.text };
    if (p.kind === 'reasoning')
      return { kind: 'reasoning', text: p.text, live: !!r.thinkFrom && !r.thinkTo && !r.finished };
    return {
      kind: 'tools',
      live: !r.finished,
      steps: p.steps.map((x) => ({
        toolCallId: x.toolCallId,
        toolName: x.toolName,
        args: x.args,
        state: x.state,
        ...(x.to ? { sec: (x.to - x.from) / 1000 } : {}),
        ...(x.result !== undefined ? { result: x.result } : {}),
        ...(x.truncated ? { truncated: x.truncated } : {}),
        ...(x.approval ? { approval: x.approval } : {}),
        ...(x.remote ? { remote: x.remote } : {}),
      })),
    };
  });
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});

/** 整理之前的對話（UI-16）：整理時「正在整理之前的對話…」閃動，完成後留一行「整理過之前的對話 · N 秒」，不能展開 */
function OrganizeLine({ o }: { o?: { live: boolean; sec?: number } | undefined }) {
  if (!o) return null;
  return (
    <div className={'think plain' + (o.live ? ' live' : '')}>
      <div className="th0">
        <span>{o.live ? '正在整理之前的對話…' : `整理過之前的對話${o.sec ? ` · ${o.sec} 秒` : ''}`}</span>
      </div>
    </div>
  );
}

/** 進行中的回答的「整理之前的對話」：正在整理，或已經整理完（失敗的不顯示） */
function liveOrganize(r: LiveRun): { live: boolean; sec?: number } | undefined {
  if (r.organizeFrom !== undefined && !r.finished) return { live: true };
  return r.organizeMs !== undefined ? { live: false, sec: Math.max(1, Math.round(r.organizeMs / 1000)) } : undefined;
}

/** 回答最上面「執行任務：名稱 ›」（09 §19 決定 ⑤，跟「使用了 Skill」同一種）；點開看任務的指令 */
function TaskCardLine({ info }: { info?: TaskCardInfo | undefined }) {
  const [open, setOpen] = useState(false);
  if (!info) return null;
  return (
    <div className={'think' + (open ? ' open' : '')}>
      <div className="th0" onClick={() => setOpen(!open)}>
        <span>執行任務：{info.name}</span>
        <IcChev />
      </div>
      <div className="tb skdoc">{info.prompt}</div>
    </div>
  );
}

/** 回答最上面「使用了 Skill：名稱 ›」（10 §8，跟附件那一行同一種樣子）；點開看做法 */
function SkillLine({ ids }: { ids: string[] }) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    for (const id of ids)
      if (docs[id] === undefined)
        void api.skills.get(id).then(
          (d) => setDocs((x) => ({ ...x, [id]: d.instructions })),
          () => setDocs((x) => ({ ...x, [id]: '（這個 Skill 已經刪除）' })),
        );
  }, [open, ids.join(',')]);
  if (!ids.length) return null;
  return (
    <div className={'think' + (open ? ' open' : '')}>
      <div className="th0" onClick={() => setOpen(!open)}>
        <span>
          {ids.length === 1
            ? `使用了 Skill：${skillLabel(ids[0]!)}`
            : `使用了 ${ids.length} 個 Skill：${ids.map(skillLabel).join('、')}`}
        </span>
        <IcChev />
      </div>
      <div className="tb skdoc">
        {ids.map((id) => (
          <div key={id}>
            {ids.length > 1 && <b>{skillLabel(id)}</b>}
            <div>{docs[id] ?? '讀取中…'}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 附件：照 Skill 的做法放在助理那邊（10 §6.3，2026-11-26）——一行灰字「讀了附件：檔名 ›」，
 * 點開是檔案標籤和圖片縮圖；點標籤開啟 App 保存的複本，右鍵「在資料夾中顯示」
 */
function AttachLine({ items }: { items?: AttachmentInfo[] | undefined }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  return (
    <div className={'think' + (open ? ' open' : '')}>
      <div className="th0" onClick={() => setOpen(!open)}>
        <span>{items.length === 1 ? `讀了附件：${items[0]!.name}` : `讀了 ${items.length} 個附件`}</span>
        <IcChev />
      </div>
      <div className="tb">
        <div className="attl">
          {items.map((a, i) =>
            a.path ? (
              <FileChip
                key={i}
                path={a.path}
                name={a.name}
                {...(a.kind === 'image' && a.url ? { thumb: a.url } : {})}
              />
            ) : a.kind === 'image' && a.url ? (
              <img key={i} className="thumb" src={a.url} alt={a.name} title={a.name} />
            ) : (
              <span key={i} className="chip">
                <IcFile />
                {a.name}
              </span>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

/** 選檔視窗接受的副檔名（07 §4.1） */
const ACCEPT = Object.values(ATTACHMENT_EXTS).flat().join(',');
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
  const [popOpen, setPopOpen] = useState(false);
  const [popKey, setPopKey] = useState(0);
  const attRef = useRef<HTMLButtonElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState('');
  const [atBottom, setAtBottom] = useState(true);
  const msgsRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLTextAreaElement>(null);

  const busyRun = s.currentRuns.find((r) => r.started);
  const busy = s.currentRuns.length > 0;
  // 一定要輸入問題；只有附件不能送（10 §6.4，2026-11-26）
  // 缺 MCP 伺服器的 Skill 提示按「前往設定」：主視窗到 MCP 頁，小面板打開主視窗的設定頁（07 §5.9 ⑤）
  const sp = useSkillPicker(
    () => (opts.onOpenSettings ? opts.onOpenSettings() : s.setView({ page: 'settings', cat: 'mcp' })),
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
    setErr('');
    stick(true); // 送出（含重試）時一定跳到最新（2026-11-30）
    try {
      await s.send(
        value,
        picked.map((f) => f.path),
        skillId,
        taskId,
        newThread,
      );
    } catch (e) {
      setErr((e as Error).message);
      if (picked.length && picked.every((p) => p.name)) setFiles((cur) => (cur.length ? cur : picked));
    }
  };
  const submit = () => {
    if (showStop && busyRun) return s.stop(busyRun.runId);
    if (!has) return;
    // 選了 Skill（打 /）：提問組好、帶上內部名稱（10 §8、09 §17）
    const { text: v, skillId, taskId } = sp.take(text);
    const picked = files;
    setText('');
    setFiles([]);
    setPopOpen(false);
    opts.onSent?.();
    void doSend(v, picked, skillId, taskId);
  };
  /** 重試：同一則提問的附件一起再送（只有這次開著的 App 送出的才記得） */
  const retry = (value: string, newThread = false) =>
    void doSend(
      value,
      s.lastPaths(s.current).map((p) => ({ path: p, name: '', size: 0 })),
      undefined,
      undefined,
      newThread,
    );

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
    void api.app.pasteImage().then(
      (p) => addPicked([p]),
      (err: Error) => setErr(err.message),
    );
  };
  // 系統的選檔視窗開著（視窗會失去焦點）：懸浮球小面板不要因此收起；回到視窗時清掉
  const picking = useRef(false);
  useEffect(() => {
    const back = () => (picking.current = false);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
  const openPicker = () => {
    setPopOpen(false);
    if (files.length >= ATTACHMENT_MAX_COUNT) return setErr(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
    picking.current = true;
    pickRef.current?.click();
  };
  // 點清單外面就收起；附件都移除了也收起
  useEffect(() => {
    if (!popOpen) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.attpop, .att')) setPopOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [popOpen]);
  useEffect(() => {
    if (!files.length) setPopOpen(false);
  }, [files.length]);
  const goSettings = () =>
    opts.onOpenSettings
      ? opts.onOpenSettings()
      : s.setView({ page: 'settings', cat: s.providers.length ? 'model' : 'providers' });
  const goProviders = () =>
    opts.onOpenSettings ? opts.onOpenSettings() : s.setView({ page: 'settings', cat: 'providers' });
  /** 內容太長：到助理設定填上下文長度（06 §7） */
  const goModel = () => (opts.onOpenSettings ? opts.onOpenSettings() : s.setView({ page: 'settings', cat: 'model' }));

  /** 這段對話（存好的訊息）用過的工具 */
  const storedTools = s.messages.flatMap((m) =>
    (m.parts ?? []).flatMap((p) => (p.type === 'tool' ? [p.toolName] : [])),
  );

  const lastUserText = (before: number) =>
    [...s.messages.slice(0, before)].reverse().find((m) => m.role === 'user')?.text ?? '';

  const renderStored = (m: ThreadMessage, i: number) => {
    // App 被關掉時還沒回答完（技術驗證 49）：一行灰字「App 關掉時還沒回答完 · 重試」；
    // 紀錄裡沒有這則提問（第一步還沒做完就被關掉）時先補上提問氣泡。Agent 單獨重新啟動時畫面已經有錯誤那一行，不重複
    if (m.interrupted) {
      if (s.tailNote?.error) return null;
      const q = m.interrupted;
      const asked = lastUserText(i) === q.text;
      const canRetry = i === s.messages.length - 1 && !busy && !!q.text.trim();
      return (
        <div key={m.id} style={{ display: 'contents' }}>
          {!asked && q.text && <div className="u">{q.text}</div>}
          {!asked && <AttachLine items={q.attachments} />}
          <div className="a atail">
            <div className="endnote">
              App 關掉時還沒回答完
              {canRetry && (
                <>
                  <span className="dot">·</span>
                  <button
                    className="lnk2"
                    onClick={() =>
                      void doSend(
                        q.text,
                        (q.attachments ?? []).flatMap((x) => (x.path ? [{ path: x.path, name: x.name, size: 0 }] : [])),
                      )
                    }
                  >
                    重試
                  </button>
                </>
              )}
            </div>
          </div>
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
        {...(m.parts ? { parts: storedParts(m)! } : {})}
        {...(m.reasoning ? { reasoning: m.reasoning } : {})}
        timing={m.timing}
        {...(m.timing?.organizeSec ? { organize: { live: false, sec: m.timing.organizeSec } } : {})}
        at={m.createdAt}
        stopped={!!m.stopped}
        {...(m.taskCard ? { taskCard: m.taskCard } : {})}
        {...(error ? { error } : {})}
        maxSteps={s.settings?.maxSteps ?? MAX_STEPS_DEFAULT}
        onContinue={() => void doSend('繼續')}
        {...(isLast && !busy
          ? { onRetry: () => retry(lastUserText(i)), onNewThread: () => retry(lastUserText(i), true) }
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
      {r.started &&
        !r.answer &&
        !r.reasoning &&
        !r.toolSteps &&
        !r.error &&
        !r.finished &&
        r.organizeFrom === undefined && (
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
          organize={liveOrganize(r)}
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
        <button className="lnk2" onClick={goSettings}>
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
              onRetry={() => retry(s.tailNote?.userText || lastUserText(s.messages.length))}
              onNewThread={() => retry(s.tailNote?.userText || lastUserText(s.messages.length), true)}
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
      <div
        className={'attpop' + (popOpen ? ' on' : '')}
        role="menu"
        style={opts.panel ? undefined : { bottom: (composerRef.current?.offsetHeight ?? 44) + 20 }}
      >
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
      </div>
    </>
  );

  const agstEl = <div className={'agst' + (agst ? ' on' : '')}>{agst}</div>;

  const composer = (
    <div className={'composer' + (noLlm ? ' off' : '')} ref={composerRef}>
      <button
        ref={attRef}
        className={'att' + (files.length ? ' has' : '')}
        aria-label={files.length ? `附件（${files.length} 個）` : '加入附件'}
        title={files.length ? '附件' : '加入附件'}
        disabled={noLlm}
        onClick={(e) => {
          e.stopPropagation();
          if (!files.length) openPicker();
          else setPopOpen((o) => !o);
        }}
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
            if (!blocked && (has || !opts.panel)) submit();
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
          onClick={submit}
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

/** 側欄寬度（含分隔線，跟 main-window.css 收起時的 margin-left 一樣）、動畫時間、訊息欄最寬（跟 CSS 的 --col 一樣） */
const SIDE_W = 231;
const SIDE_MS = 200;
const COL_MAX = 760;

export function Chat({ s, sideOpen, onToggleSide }: { s: AppState; sideOpen: boolean; onToggleSide: () => void }) {
  const b = useChatBox(s);
  // 側欄動畫中（UI-04，2026-12-02）：訊息欄寬度先固定成「動畫前後比較窄的那個」，滑完放開——打開時一開始換一次行、收起時滑完再換一次，不會每一格都重排
  const chatRef = useRef<HTMLElement>(null);
  const freezeT = useRef(0);
  const toggleSide = () => {
    const el = chatRef.current;
    if (el && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const w = el.clientWidth;
      const next = sideOpen ? w + SIDE_W : w - SIDE_W;
      el.style.setProperty('--col', `${Math.min(COL_MAX, Math.min(w, next) - 40)}px`);
      clearTimeout(freezeT.current);
      freezeT.current = window.setTimeout(() => el.style.removeProperty('--col'), SIDE_MS + 20);
    }
    onToggleSide();
  };
  // 檔案正拖在對話區上面：虛線框從迴紋針展開到整個對話區（10 §6.4）
  const [dragging, setDragging] = useState(false);
  const [origin, setOrigin] = useState({ x: 24, y: 0 });
  const dragDepth = useRef(0);
  const dropRef = useRef<HTMLDivElement>(null);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  /** 虛線框的圓心放在迴紋針上 */
  const dropOrigin = () => {
    const d = dropRef.current?.getBoundingClientRect();
    const a = b.attRef.current?.getBoundingClientRect();
    if (d && a) setOrigin({ x: a.left + a.width / 2 - d.left, y: a.top + a.height / 2 - d.top });
  };

  return (
    <section
      ref={chatRef}
      className="chat"
      // 拖檔案到對話區：虛線框從迴紋針展開到整個對話區，放開後縮回迴紋針、收進附件球（10 §6.4）
      onDragEnter={(e) => {
        if (!hasFiles(e) || b.noLlm) return;
        e.preventDefault();
        if (dragDepth.current++ === 0) dropOrigin();
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={() => {
        if (--dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (b.noLlm || !e.dataTransfer.files.length) return;
        // 等虛線框縮回迴紋針（約 400ms）再收進去，數字才跳出來
        const list = Array.from(e.dataTransfer.files);
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        setTimeout(() => b.addFiles(list), reduce ? 0 : 400);
      }}
    >
      <div className="chead">
        <button className="ibtn" aria-label="顯示或隱藏側欄" title="顯示或隱藏側欄" onClick={toggleSide}>
          <IcSidebar />
        </button>
        <b>{s.threadTitle(s.current)}</b>
        <span className="sp" />
        <button className="ibtn newchat" aria-label="新對話" title="新對話" onClick={s.newChat}>
          <IcPlus />
        </button>
      </div>
      <div className="msgs" ref={b.msgsRef} onScroll={b.onScroll}>
        {b.messages(
          <div className="hello">
            <Bot />
            <div className="ht">{b.helloText}</div>
          </div>,
        )}
      </div>
      <button
        className={'tobot' + (b.atBottom ? '' : ' on')}
        aria-label="捲到最新訊息"
        title="捲到最新訊息"
        onClick={() => b.msgsRef.current?.scrollTo({ top: b.msgsRef.current.scrollHeight, behavior: 'smooth' })}
      >
        <IcDown />
      </button>
      {b.attpop}
      <div
        ref={dropRef}
        className={'drop' + (dragging ? ' on' : '')}
        style={{ '--ox': `${origin.x}px`, '--oy': `${origin.y}px` } as React.CSSProperties}
      >
        <div>
          <IcClip />
          放開以加入附件
        </div>
      </div>
      {b.agstEl}
      {b.composer}
    </section>
  );
}
