// 工具步驟（10 §2、§6.3、UI-02）：一行灰色小字「執行了 N 個步驟 · X 秒 ›」，展開是時間軸
// 需要確認時，確認卡出現在那一步底下（拒絕在左邊、紅色）；回覆後收成一行小字。
// 卡片的回覆都走 cardReply（UI-31）：送不出去就留在卡片上、按鈕上方一行原因
import { useEffect, useState } from 'react';
import {
  MCP_TASK_MAX_WAIT_MIN,
  type ApprovalDecision,
  type ApprovalLogin,
  type ApprovalShow,
  type McpStatus,
} from '@projecta/shared';
import { api, type LiveStep } from '../state';
import { useErr } from './useErr';
import { CardNote, useReply, type Respond } from './cardReply';
import { Fold } from './Fold';
import { IcFile, IcStepBad, IcStepOk, IcStepStop, IcStepWait, IcWarn } from './icons';
import { InputCard } from './InputCard';
import { SkillDraftCard } from './SkillDraftCard';
import { TaskDraftCard } from './TaskDraftCard';
import { ToolImages } from './ToolImages';
import { allowedText, stepDesc, stepResult, toolLabel, toolSource, waitingText } from './toolText';

/**
 * 畫面顯示的一步：跟進行中的一樣，只是時間換成花了幾秒（存好的紀錄沒有開始、結束時間）；
 * images：MCP 工具產生的圖片（存好的紀錄才有，UI-20）
 */
export type StepView = Omit<LiveStep, 'from' | 'to'> & { sec?: number };

/** 經過時間：「45 秒」「3 分 12 秒」 */
const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
};

/** 遠端工作進行中：一行小字，經過時間每秒更新（工作狀態只在改變時送，時間要自己算，spikes/17） */
function RemoteLine({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="note">
      遠端工作進行中 · {elapsed(now - since)}（最多等 {MCP_TASK_MAX_WAIT_MIN} 分鐘）
    </div>
  );
}

const ICON: Record<StepView['state'], { icon: React.ReactNode; color?: string }> = {
  ok: { icon: <IcStepOk />, color: 'var(--ok)' },
  bad: { icon: <IcStepBad />, color: 'var(--danger)' },
  wait: { icon: <IcStepWait />, color: 'var(--warn-ink)' },
  stop: { icon: <IcStepStop />, color: 'var(--ink-3)' },
  run: { icon: <span className="spin" /> },
};

export function Steps(props: {
  steps: StepView[];
  /** 回答還在進行：預設展開；結束後自動收合 */
  live: boolean;
  onRespond?: (toolCallId: string, decision: ApprovalDecision, content?: unknown) => Promise<void>;
  /** 這段對話用過的工具名稱（存成 Skill 的確認卡預先選好用過的 MCP 伺服器） */
  usedTools?: readonly string[];
}) {
  const waiting = props.steps.find((s) => s.state === 'wait');
  const running = props.steps.some((s) => s.state === 'run');
  const total = props.steps.reduce((a, s) => a + (s.sec ?? 0), 0);
  const stopped = props.steps.some((s) => s.state === 'stop');
  const n = props.steps.length;
  // 等你的那一步：登入、回答、確認都寫是這一組的第幾步（全面檢查 07-67，原本回答卡沒寫）
  const title = waiting
    ? `${waitingText(waiting.approval)} · 第 ${props.steps.indexOf(waiting) + 1} 步`
    : props.live && running
      ? `正在執行 · 第 ${n} 步`
      : stopped && !props.live
        ? `已停止 · ${n} 個步驟`
        : `執行了 ${n} 個步驟${total ? ` · ${total.toFixed(1)} 秒` : ''}`;
  return (
    <Fold title={title} className="tsteps" live={props.live} pinned={!!waiting}>
      {(show) =>
        show && (
          <div className="sl">
            {props.steps.map((s) => (
              <Step
                key={s.toolCallId}
                s={s}
                usedTools={props.usedTools ?? []}
                {...(props.onRespond ? { onRespond: props.onRespond } : {})}
              />
            ))}
          </div>
        )
      }
    </Fold>
  );
}

function Step({
  s,
  onRespond,
  usedTools,
}: {
  s: StepView;
  onRespond?: (id: string, d: ApprovalDecision, content?: unknown) => Promise<void>;
  usedTools: readonly string[];
}) {
  const [showRes, setShowRes] = useState(false);
  const decided = s.approval?.decided;
  // 在卡片上拒絕、取消的：結果是寫給助理的指示，不給你看（下面那一行已經寫了你的決定，全面檢查 38b）
  const res =
    (s.state === 'ok' || s.state === 'bad' || s.state === 'stop') && decided !== 'deny'
      ? stepResult(s.toolName, s.result)
      : null;
  const login = s.approval?.login;
  const input = s.approval?.input;
  const respond: Respond | undefined = onRespond && ((d, content) => onRespond(s.toolCallId, d, content));
  const allowed =
    decided === 'allow' && allowedText(s.toolName, login ? 'login' : input ? 'input' : 'confirm', s.state === 'ok');
  return (
    <div className={'st' + (showRes ? ' show' : '')}>
      <span className="ic" style={{ color: ICON[s.state].color }}>
        {ICON[s.state].icon}
      </span>
      <div className="row" onClick={() => res && setShowRes(!showRes)}>
        <span className="nm">{toolLabel(s.toolName)}</span>
        {toolSource(s.toolName) && <span className="src">{toolSource(s.toolName)}</span>}
        <span className="ds">
          {stepDesc(s.toolName, s.args, decided === 'deny' ? undefined : s.result, s.state === 'bad')}
        </span>
        {s.sec !== undefined && <span className="tm">{s.sec.toFixed(1)} 秒</span>}
      </div>
      {res && (
        <div className="res">
          {res.text}
          {res.cut && <span className="cut">{res.cut}</span>}
        </div>
      )}
      {/* MCP 工具產生的圖片（UI-20）：結果的文字下面，點開那一步才有 */}
      {showRes && s.images && <ToolImages items={s.images} />}
      {s.state === 'run' && s.remote?.status === 'working' && <RemoteLine since={s.remote.since} />}
      {s.state === 'bad' && !decided && <div className="note">已交給助理處理</div>}
      {/* 回覆後：一行結果小字（10 §2） */}
      {decided === 'deny' && (
        <span className="result no">
          {login
            ? '你沒有登入，這一步沒有執行'
            : input
              ? '你拒絕回答'
              : s.toolName === 'skill_create'
                ? '已取消，沒有新增'
                : s.toolName === 'skill_update'
                  ? '已取消，沒有修改'
                  : s.toolName === 'createTask'
                    ? '已取消，沒有新增'
                    : s.toolName === 'updateTask'
                      ? '已取消，沒有修改'
                      : '你拒絕了這個操作'}
        </span>
      )}
      {allowed && <span className="result">{allowed}</span>}
      {decided === 'allowAlways' && <span className="result">已一律允許（這個對話）</span>}
      {s.state === 'wait' && s.approval && respond && (
        <>
          {/* 存成 Skill（09 §17 步驟 6）、建立任務（09 §19 步驟 4）、修改任務（09 §29）：可以改的確認卡，
              按了把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③） */}
          {s.toolName === 'skill_create' || s.toolName === 'skill_update' ? (
            <SkillDraftCard
              toolCallId={s.toolCallId}
              args={s.approval.args}
              usedTools={usedTools}
              edit={s.toolName === 'skill_update'}
              {...(s.approval.note ? { note: s.approval.note } : {})}
              {...(s.approval.problem ? { problem: s.approval.problem } : {})}
              onRespond={respond}
            />
          ) : s.toolName === 'createTask' || s.toolName === 'updateTask' ? (
            <TaskDraftCard
              toolCallId={s.toolCallId}
              args={s.approval.args}
              edit={s.toolName === 'updateTask'}
              {...(s.approval.note ? { note: s.approval.note } : {})}
              {...(s.approval.problem ? { problem: s.approval.problem } : {})}
              onRespond={respond}
            />
          ) : login ? (
            // MCP 伺服器的登入過期（UI-14）：在瀏覽器登入，登入完 Main 自動接回
            <LoginCard toolCallId={s.toolCallId} login={login} reason={s.approval.reason} onRespond={respond} />
          ) : input ? (
            // MCP 伺服器要你填資料（技術驗證 45）：照伺服器的表單填，送出把填好的內容回覆給助理
            <InputCard toolCallId={s.toolCallId} reason={s.approval.reason} input={input} onRespond={respond} />
          ) : (
            <ConfirmCard approval={s.approval} onRespond={respond} />
          )}
        </>
      )}
    </div>
  );
}

/** 參數值放得下一列的長度；更長或有換行的那一列改成上下排（UI-33） */
const FIELD_INLINE_MAX = 40;

/**
 * 確認卡上這一步要做什麼（UI-33）：確認機制算好的，照種類顯示——
 * 參數一列一個（MCP）、檔案一列一個（搬到哪裡、在哪個資料夾）、內容框（寫入的內容、長期記憶；修改的原本和改成）
 */
function CardShow({ show }: { show: ApprovalShow }) {
  switch (show.kind) {
    case 'fields':
      return (
        <div className="cbody group">
          {show.fields.map((f, i) =>
            f.value.length > FIELD_INLINE_MAX || f.value.includes('\n') ? (
              <div key={i} className="gr col">
                <span>{f.label}</span>
                <div className="v">{f.value}</div>
              </div>
            ) : (
              <div key={i} className="gr">
                <span className="lbl">{f.label}</span>
                <span className="val">{f.value}</span>
              </div>
            ),
          )}
        </div>
      );
    case 'items':
      return (
        <div className="cbody group scroll">
          {show.items.map((x, i) => (
            <div key={i} className="gr cap">
              <IcFile />
              <span className="lbl">
                {x.name}
                {x.sub && <small>{x.sub}</small>}
              </span>
            </div>
          ))}
        </div>
      );
    case 'text':
      return <div className="cbody res">{show.text}</div>;
    case 'edit':
      return (
        <div className="cbody">
          <p className="cap2">原本</p>
          <div className="res">{show.before}</div>
          <p className="cap2">改成</p>
          <div className="res">{show.after}</div>
        </div>
      );
  }
}

/** 一般的確認卡：橘色「需要確認」、標題、這一步要做什麼（UI-33）；拒絕在左邊、紅色 */
function ConfirmCard(props: { approval: NonNullable<StepView['approval']>; onRespond: Respond }) {
  const { approval } = props;
  const show = approval.show;
  const reply = useReply(props.onRespond);
  return (
    <div className="card">
      <span className="k">需要確認</span>
      <b>{approval.reason}</b>
      {/* 讀過外部內容後才有：為什麼這次要問、沒有「一律允許」（UI-27） */}
      {approval.note && <p>{approval.note}</p>}
      {/* 本來就每次都問的（刪除）：為什麼沒有「一律允許」，跟「會蓋掉舊檔」同一種橘字（全面檢查） */}
      {approval.warn && (
        <p className="over">
          <IcWarn />
          {approval.warn}
        </p>
      )}
      {show?.kind === 'text' && show.overwrite && (
        <p className="over">
          <IcWarn />
          已經有這個檔案，會蓋掉原本的內容，不會放進資源回收筒。
        </p>
      )}
      {show && <CardShow show={show} />}
      <CardNote text={reply.err} />
      <div className="acts">
        <button className="btn txt" disabled={reply.busy} onClick={() => void reply.send('deny')}>
          拒絕
        </button>
        {/* 危險等級（例如刪除）每次都問，沒有「一律允許」：等級由工具決定、跟著事件來（07 §3.2） */}
        {approval.level === 'confirm' && (
          <button className="btn" disabled={reply.busy} onClick={() => void reply.send('allowAlways')}>
            一律允許
          </button>
        )}
        <button className="btn pri" disabled={reply.busy} onClick={() => void reply.send('allow')}>
          允許
        </button>
      </div>
    </div>
  );
}

/** 那個伺服器、那個個人檔案這條連線現在的狀態：先拿目前的，之後跟著狀態事件更新 */
function useMcpStatus(serverId: string, profileId: string | undefined): McpStatus | undefined {
  const [st, setSt] = useState<McpStatus>();
  useEffect(() => {
    const mine = (x: McpStatus) => x.serverId === serverId && (!profileId || x.profileId === profileId);
    void api.mcp.list().then(
      (l) => {
        const now = l.find((m) => m.id === serverId)?.status;
        if (now && mine(now)) setSt((old) => old ?? now);
      },
      () => {},
    );
    return api.mcp.onStatusChanged((x) => mine(x) && setSt(x));
  }, [serverId, profileId]);
  return st;
}

/**
 * 「需要登入」的卡（UI-14 ①②、UI-36 ②）：按「在瀏覽器登入」打開那個伺服器的登入頁。
 * 等不等瀏覽器、取消和逾時的原因都看伺服器的狀態（設定頁、主視窗、小面板同一個），等的時候按鈕是「等待瀏覽器…」；
 * 登入好了 Main 接回回答（卡片收成「已重新登入」），卡片也跟 Main 要一次接回的結果（chat.verifyLogin，Main 同時只接一次），
 * 接不回就說原因（UI-31）
 */
function LoginCard(props: { toolCallId: string; login: ApprovalLogin; reason: string; onRespond: Respond }) {
  const { err, run } = useErr();
  const reply = useReply(props.onRespond);
  const { toolCallId } = props;
  const st = useMcpStatus(props.login.serverId, props.login.profileId);
  const waiting = !!st?.loggingIn;
  const verify = (reopen = false) => void run(() => api.chat.verifyLogin(toolCallId, reopen));
  useEffect(() => {
    if (st?.state === 'connected' && !st.loggingIn) verify();
  }, [st?.state, st?.loggingIn]);
  const failed = st?.state === 'needsLogin' ? (st.error ?? '') : '';
  return (
    <div className="card">
      <span className="k">需要登入</span>
      <b>{props.reason}</b>
      <p>
        {waiting
          ? '請在瀏覽器完成登入。'
          : `登入已過期。會在瀏覽器打開 ${props.login.server} 的登入頁，登入完回答會接著進行。`}
      </p>
      {!waiting && <CardNote text={reply.err || err || failed} />}
      <div className="acts">
        <button className="btn txt" disabled={reply.busy} onClick={() => void reply.send('deny')}>
          取消
        </button>
        {waiting && (
          <button className="btn txt again" onClick={() => verify(true)}>
            重新打開
          </button>
        )}
        <button className="btn pri" disabled={waiting} onClick={() => verify()}>
          {waiting ? (
            <span className="wait">
              <span className="spin" />
              等待瀏覽器…
            </span>
          ) : (
            '在瀏覽器登入'
          )}
        </button>
      </div>
    </div>
  );
}
