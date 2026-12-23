// 對話裡一則回答的顯示（10 §6.3）：思考、步驟、回答內容、出錯行、附件和 Skill、任務卡
import { useEffect, useRef, useState } from 'react';
import {
  ERROR_INFO,
  fmtTaskTime,
  type AnswerTiming,
  type ApprovalDecision,
  type AttachmentInfo,
  type TaskCardInfo,
  type ThreadMessage,
} from '@projecta/shared';
import { api, type AnswerNote, type LiveRun } from '../state';
import { IcAlert, IcChev, IcFile, IcStepBad } from './icons';
import { Fold, keyToggle } from './Fold';
import { FILE_ACTIONS, FileButton } from './FileButton';
import { CopyButton, Markdown } from './Markdown';
import { Steps, type StepView } from './Steps';
import { ToolImages } from './ToolImages';
import { storedStep } from '../runs';
import { skillIdOf, skillName } from './toolText';
import { basename, obj } from '../util';

/**
 * 串流中：最後一行還沒寫完、而且只有 Markdown 符號時（例如清單「*   **雞排**」剛送到「*   **」），先不顯示這一行。
 * 不然那一瞬間會被當成分隔線（三個 *）或空的清單項目，畫面閃一條橫線。下一個字到了就照常顯示。
 */
function holdPartialLine(text: string): string {
  const i = text.lastIndexOf('\n');
  const last = text.slice(i + 1);
  return last && /^[\s*\-_+=#>|`~]*$/.test(last) ? text.slice(0, i + 1) : text;
}

/**
 * 思考過程：思考中只有一行會呼吸的「思考中…」，不能點開（UI-28，2026-12-16 使用者：回答開始和思考中同一個樣子，不要中途多出 ›；
 * UI-21 原本思考中可以點開看即時的最後 4 行）；想完收合成「已思考 N 秒 ›」，點開看完整內容
 */
function Think({ text, live, sec, wait }: { text: string; live: boolean; sec?: number; wait?: string[] }) {
  if (live)
    return (
      <div className="think plain live">
        <div className="th0">
          {/* 回答開始前在等 MCP 伺服器連線（最久 1 分鐘）：寫是哪幾台，不是一直「思考中」（全面檢查 08D-34） */}
          <span>{wait ? `等 MCP 伺服器${wait.map((n) => `「${n}」`).join('')}連線…` : '思考中…'}</span>
        </div>
      </div>
    );
  return <Fold title={sec ? `已思考 ${sec} 秒` : '已思考'}>{() => <div className="tb">{text}</div>}</Fold>;
}

/** 回答完成的時間（UI-04，2026-12-02）：今天只寫時間，其他天加日期，例如 12/1（一）09:15 */
function answerTime(at: string | number): string {
  const d = new Date(at);
  const full = fmtTaskTime(d);
  return d.toDateString() === new Date().toDateString() ? full.slice(-5) : full;
}

/**
 * 回答最後一行的按鈕（10 §6.3「回答沒做完時的最後一行」）：只有對話最後一則、沒在回答時才有，舊的回答只留那行字。
 * retry、newThread 送同一則提問（連同附件、Skill、任務卡）；continue 送「繼續」
 */
export interface AnswerActs {
  retry: () => void;
  newThread: () => void;
  continue: () => void;
}

/**
 * 錯誤：一行小字，只有圖示是紅色；「詳細資訊」展開。有按鈕時（act）：可以重試的是「重試」，不能的是「前往設定」；
 * 內容太長（2026-12-08）：重試一定再失敗，改成「在新對話重問」「設定上下文長度」
 */
function ErrorLine({
  e,
  act,
  onSettings,
  onModelSettings,
}: {
  e: NonNullable<AnswerNote['error']>;
  act?: Pick<AnswerActs, 'retry' | 'newThread'> | undefined;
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
        {sentence(e.message)}
        {act && (
          <>
            <span className="dot">·</span>
            {e.category === 'contextTooLong' ? (
              <>
                <button className="lnk2" onClick={act.newThread}>
                  在新對話重問
                </button>
                <span className="dot">·</span>
                <button className="lnk2" onClick={onModelSettings}>
                  設定上下文長度
                </button>
              </>
            ) : e.retryable ? (
              <button className="lnk2" onClick={act.retry}>
                重試
              </button>
            ) : (
              // 不能重試的：模型設定錯了到「助理設定」選模型，其他的（API Key）到「LLM 提供者」（全面檢查第二組 13）
              <button className="lnk2" onClick={e.category === 'modelConfig' ? onModelSettings : onSettings}>
                前往設定
              </button>
            )}
          </>
        )}
        <span className="dot">·</span>
        <span
          className="th0"
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          onKeyDown={keyToggle(() => setOpen(!open))}
        >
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
  | { kind: 'reasoning'; text: string; live: boolean; sec?: number; wait?: string[] }
  | { kind: 'tools'; steps: StepView[]; live: boolean }
  | { kind: 'organize'; live: boolean; sec?: number };

/** 助理存好的檔案：點一下開啟，右鍵「開啟」「在資料夾中顯示」（10 §6.3） */
function FileChip({ path, name: shown, thumb }: { path: string; name?: string; thumb?: string }) {
  const name = shown ?? basename(path);
  return (
    <FileButton path={path} name={name} className={thumb ? 'thumbb' : 'chip fchip'} title={name} actions={FILE_ACTIONS}>
      {thumb ? (
        <img className="thumb" src={thumb} alt={name} />
      ) : (
        <>
          <IcFile />
          {name}
        </>
      )}
    </FileButton>
  );
}

/** 「· 按鈕」：有按鈕時才接在那一行後面 */
function Act({ on, label }: { on: (() => void) | undefined; label: string }) {
  return on ? (
    <>
      <span className="dot">·</span>
      <button className="lnk2" onClick={on}>
        {label}
      </button>
    </>
  ) : null;
}

/** 錯誤訊息當一句話顯示：結尾沒有標點才補句號（全面檢查 04-28：原本一律補，原因自己有句號的變成兩個） */
const sentence = (m: string) => (/[。！？.!?]$/.test(m) ? m : `${m}。`);

/** 一則回答＋下方的提示（步數上限、被模型切掉、已停止、沒回答完、錯誤；10 §6.3） */
export function Answer(props: {
  /** 整則回答的純文字（複製用） */
  text: string;
  /** 照順序的內容：存好的紀錄（storedParts）和進行中的回答（liveParts）同一種 */
  parts: ViewPart[];
  /** 思考秒數、回答沒有正常結束的原因（存好的紀錄；進行中的回答只有結束原因） */
  timing?: AnswerTiming | undefined;
  stopped?: boolean;
  error?: NonNullable<AnswerNote['error']>;
  live?: boolean;
  maxSteps?: number;
  /** 最後一行的按鈕：只有對話最後一則、沒在回答時才有 */
  act?: AnswerActs | undefined;
  /** 中途斷掉、沒存進紀錄的回答（App 關掉、助理當掉、排隊中就關掉）：最後一行「沒回答完」 */
  cut?: boolean;
  onSettings: () => void;
  onModelSettings: () => void;
  onRespond?: (toolCallId: string, decision: ApprovalDecision, content?: unknown) => Promise<void>;
  /** 打 / 指定的 Skill：還沒呼叫 skill 工具前就顯示（10 §8） */
  skillIds?: string[];
  /** 這則回答之前、這段對話用過的工具（存成 Skill 時找出用過的 MCP 伺服器，07 §5.9 ⑤） */
  priorTools?: readonly string[];
  /** 任務卡執行的回答：最上面一行「執行任務：名稱 ›」（09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo | undefined;
  /** 回答完成的時間（存好的紀錄才有；出錯時放在錯誤那一行） */
  at?: string | undefined;
}) {
  const n = props.timing;
  const showAt = !props.live && !!props.at && !props.error;
  // 「已思考 N 秒」（UI-21）：存好的回答照順序配 Agent 記的每段秒數；進行中的回答每段自己算好了
  let k = 0;
  const parts = n?.thinkSecs
    ? props.parts.map((p) => {
        if (p.kind !== 'reasoning') return p;
        const sec = n.thinkSecs![k++];
        return sec ? { ...p, sec } : p;
      })
    : props.parts;
  // Skill（10 §8）：回答最上面一行「使用了 Skill：名稱 ›」；時間軸裡的「使用 Skill」那一步也留著（拿掉會讓前後兩段思考黏在一起，2026-12-01 使用者決定）
  const skillIds = [
    ...new Set([
      ...(props.skillIds ?? []),
      ...parts.flatMap((p) =>
        p.kind === 'tools' ? p.steps.flatMap((x) => (x.toolName === 'skill' ? [skillIdOf(obj(x.args).name)] : [])) : [],
      ),
    ]),
  ].filter((x): x is string => !!x);
  // 助理做出來的檔案（寫入、修改、複製、搬移）：回答結束後才放在最後面（進行中放最後會夾在還在長的步驟下面，2026-11-30 使用者回報）；
  // 同一個檔案改了好幾次只放一個（停止的那一步也算：做成的那幾個已經在了）
  const files = [
    ...new Set(
      (props.live ? [] : parts).flatMap((p) =>
        p.kind === 'tools'
          ? p.steps.flatMap((x) => (x.state === 'ok' || x.state === 'stop' ? (x.files ?? []) : []))
          : [],
      ),
    ),
  ];
  // MCP 工具產生的圖片（UI-20）：跟存好的檔案同一個規則，回答結束後放在最後面（存好的紀錄才有）
  const images = (props.live ? [] : parts).flatMap((p) =>
    p.kind === 'tools' ? p.steps.flatMap((x) => x.images ?? []) : [],
  );
  const usedTools = [
    ...(props.priorTools ?? []),
    ...parts.flatMap((p) => (p.kind === 'tools' ? p.steps.map((x) => x.toolName) : [])),
  ];
  const tail =
    n?.reason ||
    props.stopped ||
    props.cut ||
    images.length ||
    files.length ||
    (!props.live && props.text) ||
    showAt ? (
      <>
        <ToolImages items={images} />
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
            <Act on={props.act?.continue} label="繼續" />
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
            <Act on={props.act?.continue} label="繼續" />
          </div>
        )}
        {n?.reason === 'contentFilter' && <div className="endnote">回答被模型的內容過濾擋下，沒有說完</div>}
        {props.stopped && (
          <div className="endnote">
            已停止
            <Act on={props.act?.retry} label="重試" />
          </div>
        )}
        {props.cut && (
          <div className="endnote">
            沒回答完
            <Act on={props.act?.retry} label="重試" />
          </div>
        )}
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
      {parts.map((p, i) =>
        p.kind === 'organize' ? (
          <OrganizeLine key={i} o={p} />
        ) : p.kind === 'reasoning' ? (
          <Think
            key={i}
            text={p.text}
            live={p.live}
            {...(p.sec ? { sec: p.sec } : {})}
            {...(p.wait ? { wait: p.wait } : {})}
          />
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
          act={props.act}
          onSettings={props.onSettings}
          onModelSettings={props.onModelSettings}
        />
      )}
    </div>
  );
}

/** 存好的紀錄 → 照順序的內容（工具步驟的秒數、確認的決定記在紀錄的 timing 裡） */
export function storedParts(m: ThreadMessage): ViewPart[] {
  const out: ViewPart[] = [];
  for (const p of m.parts ?? []) {
    if (p.type === 'text') out.push({ kind: 'text', text: p.text });
    else if (p.type === 'reasoning') out.push({ kind: 'reasoning', text: p.text, live: false });
    else if (p.type === 'organize') out.push({ kind: 'organize', live: false, sec: p.sec });
    else {
      const { step: st, sec } = storedStep(p, m.timing);
      const step: StepView = { ...st, ...(sec !== undefined ? { sec } : {}) };
      const last = out.at(-1);
      if (last?.kind === 'tools') last.steps.push(step);
      else out.push({ kind: 'tools', steps: [step], live: false });
    }
  }
  return out;
}

/** 進行中的回答 → 照順序的內容（回答結束時還沒整理完的「正在整理」拿掉，例如按了停止） */
export function liveParts(r: LiveRun): ViewPart[] {
  // 還沒有內容：先放一段「思考中…」（UI-28）；開了深度思考的，思考內容來了接著是同一段，沒開的到出現步驟或回答為止
  if (!r.parts.length && !r.finished && !r.error)
    return [{ kind: 'reasoning', text: '', live: true, ...(r.mcpWait ? { wait: r.mcpWait } : {}) }];
  return r.parts.flatMap((p): ViewPart[] => {
    if (p.kind === 'organize')
      return p.ms !== undefined
        ? [{ kind: 'organize', live: false, sec: Math.max(1, Math.round(p.ms / 1000)) }]
        : r.finished
          ? []
          : [{ kind: 'organize', live: true }];
    if (p.kind === 'text') return [{ kind: 'text', text: p.text }];
    if (p.kind === 'reasoning')
      return [
        {
          kind: 'reasoning',
          text: p.text,
          live: p.to === undefined && !r.finished,
          ...(p.to !== undefined ? { sec: Math.max(1, Math.round((p.to - p.from) / 1000)) } : {}),
        },
      ];
    return [
      {
        kind: 'tools',
        live: !r.finished,
        steps: p.steps.map(({ from, to, ...x }) => ({
          ...x,
          ...(to !== undefined ? { sec: (to - from) / 1000 } : {}),
        })),
      },
    ];
  });
}

/** 整理之前的對話（UI-16）：排在實際整理的位置；整理時「正在整理之前的對話…」閃動，完成後留一行「整理過之前的對話 · N 秒」，不能展開 */
function OrganizeLine({ o }: { o: { live: boolean; sec?: number | undefined } }) {
  return (
    <div className={'think plain' + (o.live ? ' live' : '')}>
      <div className="th0">
        <span>{o.live ? '正在整理之前的對話…' : `整理過之前的對話${o.sec ? ` · ${o.sec} 秒` : ''}`}</span>
      </div>
    </div>
  );
}

/** 回答最上面「執行任務：名稱 ›」（09 §19 決定 ⑤，跟「使用了 Skill」同一種）；點開看任務的指令 */
function TaskCardLine({ info }: { info?: TaskCardInfo | undefined }) {
  if (!info) return null;
  return <Fold title={`執行任務：${info.name}`}>{() => <div className="tb skdoc">{info.prompt}</div>}</Fold>;
}

/** 回答最上面「使用了 Skill：名稱 ›」（10 §8，跟附件那一行同一種樣子）；點開看做法 */
function SkillLine({ ids }: { ids: string[] }) {
  const [docs, setDocs] = useState<Record<string, string>>({});
  // 點開時才讀做法（讀過的不再讀）
  const load = () => {
    for (const id of ids)
      if (docs[id] === undefined)
        void api.skills.get(id).then(
          (d) => setDocs((x) => ({ ...x, [id]: d.instructions })),
          () => setDocs((x) => ({ ...x, [id]: '（這個 Skill 已經刪除）' })),
        );
  };
  if (!ids.length) return null;
  return (
    <Fold
      title={
        ids.length === 1
          ? `使用了 Skill：${skillName(ids[0]!)}`
          : `使用了 ${ids.length} 個 Skill：${ids.map(skillName).join('、')}`
      }
      onOpen={load}
    >
      {() => (
        <div className="tb skdoc">
          {ids.map((id) => (
            <div key={id}>
              {ids.length > 1 && <b>{skillName(id)}</b>}
              <div>{docs[id] ?? '讀取中…'}</div>
            </div>
          ))}
        </div>
      )}
    </Fold>
  );
}

/**
 * 附件：照 Skill 的做法放在助理那邊（10 §6.3，2026-11-26）——一行灰字「讀了附件：檔名 ›」，
 * 點開是檔案標籤和圖片縮圖；點標籤開啟 App 保存的複本，右鍵「在資料夾中顯示」。
 * 讀不到的（有密碼、壞掉）：跟工具步驟一樣，標題後面寫「· 讀不到」「· N 個讀不到」，點開每個一行紅字寫原因（全面檢查）
 */
export function AttachLine({ items }: { items?: AttachmentInfo[] | undefined }) {
  if (!items?.length) return null;
  const bad = items.filter((a) => a.unreadable !== undefined);
  const title =
    items.length === 1
      ? `讀了附件：${items[0]!.name}${bad.length ? ' · 讀不到' : ''}`
      : `讀了 ${items.length} 個附件${bad.length ? ` · ${bad.length} 個讀不到` : ''}`;
  return (
    <Fold title={title}>
      {() => (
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
          {bad.map((a, i) => (
            <div key={i} className="attbad">
              <IcStepBad />
              {a.name}：{a.unreadable}
            </div>
          ))}
        </div>
      )}
    </Fold>
  );
}
