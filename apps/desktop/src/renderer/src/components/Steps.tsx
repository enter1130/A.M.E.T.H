// 工具步驟（10 §2、§6.3、UI-02）：一行灰色小字「執行了 N 個步驟 · X 秒 ›」，展開是時間軸
// 需要確認時，確認卡出現在那一步底下（拒絕在左邊、紅色）；回覆後收成一行小字
import { useEffect, useState } from 'react';
import type { ApprovalLogin, AttachmentInfo } from '@projecta/shared';
import { api, type LiveStep } from '../state';
import { useErr } from './useErr';
import { Fold } from './Fold';
import { IcStepBad, IcStepOk, IcStepStop, IcStepWait } from './icons';
import { InputCard } from './InputCard';
import { SkillDraftCard } from './SkillDraftCard';
import { TaskDraftCard } from './TaskDraftCard';
import { ToolImages } from './ToolImages';
import { approvalItems, stepDesc, stepResult, toolLabel, toolSource } from './toolText';

/** 有自己的確認卡（內容可以改）的工具 */
const OWN_CARD = ['skill_create', 'createTask', 'updateTask'];

/**
 * 畫面顯示的一步：跟進行中的一樣，只是時間換成花了幾秒（存好的紀錄沒有開始、結束時間）；
 * images：MCP 工具產生的圖片（存好的紀錄才有，UI-20）
 */
export type StepView = Omit<LiveStep, 'from' | 'to'> & { sec?: number; images?: AttachmentInfo[] };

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
  return <div className="note">遠端工作進行中 · {elapsed(now - since)}</div>;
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
  onRespond?: (toolCallId: string, decision: 'allow' | 'allowAlways' | 'deny', content?: unknown) => void;
  /** 這段對話用過的工具名稱（存成 Skill 的確認卡預先選好用過的 MCP 伺服器） */
  usedTools?: readonly string[];
}) {
  const waiting = props.steps.find((s) => s.state === 'wait');
  const running = props.steps.some((s) => s.state === 'run');
  const total = props.steps.reduce((a, s) => a + (s.sec ?? 0), 0);
  const stopped = props.steps.some((s) => s.state === 'stop');
  const n = props.steps.length;
  const title = waiting
    ? waiting.approval?.login
      ? '等待你驗證身分'
      : waiting.approval?.input
        ? '等待你回答'
        : `等待你確認 · 第 ${props.steps.indexOf(waiting) + 1} 步`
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
  onRespond?: (id: string, d: 'allow' | 'allowAlways' | 'deny', content?: unknown) => void;
  usedTools: readonly string[];
}) {
  const [showRes, setShowRes] = useState(false);
  const res = s.state === 'ok' || s.state === 'bad' || s.state === 'stop' ? stepResult(s.toolName, s.result) : null;
  const items = s.approval ? approvalItems(s.args) : [];
  const decided = s.approval?.decided;
  const login = s.approval?.login;
  const input = s.approval?.input;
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
            ? '你沒有驗證身分，這一步沒有執行'
            : input
              ? '你拒絕回答'
              : s.toolName === 'skill_create'
                ? '已取消，沒有存'
                : s.toolName === 'createTask'
                  ? '已取消，沒有建立'
                  : s.toolName === 'updateTask'
                    ? '已取消，沒有修改'
                    : '你拒絕了這個操作'}
        </span>
      )}
      {decided === 'allow' && (
        <span className="result">
          {login
            ? '已重新驗證身分'
            : input
              ? '已回答'
              : s.toolName === 'skill_create' || s.toolName === 'updateTask'
                ? '已儲存'
                : s.toolName === 'createTask'
                  ? '已建立'
                  : '已允許這一次'}
        </span>
      )}
      {/* 存成 Skill（09 §17 步驟 6）：可以改的確認卡，按「儲存」把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③） */}
      {s.state === 'wait' && s.approval && onRespond && s.toolName === 'skill_create' && (
        <SkillDraftCard
          args={s.approval.args}
          usedTools={usedTools}
          onDone={(d, content) => onRespond(s.toolCallId, d, content)}
        />
      )}
      {/* 建立任務（09 §19 步驟 4）：可以改的確認卡，按「建立」把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③） */}
      {/* 修改任務（09 §29）：同一張卡，帶入原本的內容加上助理的修改，改過的欄位標出原本的 */}
      {s.state === 'wait' &&
        s.approval &&
        onRespond &&
        (s.toolName === 'createTask' || s.toolName === 'updateTask') && (
          <TaskDraftCard
            args={s.approval.args}
            edit={s.toolName === 'updateTask'}
            onDone={(d, content) => onRespond(s.toolCallId, d, content)}
          />
        )}
      {decided === 'allowAlways' && <span className="result">已一律允許（這個對話）</span>}
      {/* MCP 伺服器的登入過期（UI-14）：在瀏覽器驗證，驗證完 Main 自動接回 */}
      {s.state === 'wait' && login && onRespond && (
        <LoginCard
          toolCallId={s.toolCallId}
          login={login}
          reason={s.approval?.reason ?? ''}
          onCancel={() => onRespond(s.toolCallId, 'deny')}
        />
      )}
      {/* MCP 伺服器要你填資料（技術驗證 45）：照伺服器的表單填，送出把填好的內容回覆給助理 */}
      {s.state === 'wait' && input && onRespond && (
        <InputCard
          reason={s.approval?.reason ?? ''}
          input={input}
          onDone={(d, content) => onRespond(s.toolCallId, d, content)}
        />
      )}
      {/* 確認卡：橘色「需要確認」、標題、項目清單；拒絕在左邊、紅色 */}
      {s.state === 'wait' && s.approval && !login && !input && onRespond && !OWN_CARD.includes(s.toolName) && (
        <div className="card">
          <span className="k">需要確認</span>
          <b>{s.approval.reason}</b>
          {/* 讀過外部內容後才有：為什麼這次要問、沒有「一律允許」（UI-27） */}
          {s.approval.note && <p>{s.approval.note}</p>}
          {items.length > 0 && (
            <ul className="list">
              {items.slice(0, 8).map(([name, dir], i) => (
                <li key={i}>
                  {name}
                  <span>{dir}</span>
                </li>
              ))}
              {items.length > 8 && (
                <li>
                  還有 {items.length - 8} 個<span />
                </li>
              )}
            </ul>
          )}
          <div className="acts">
            <button className="btn txt" onClick={() => onRespond(s.toolCallId, 'deny')}>
              拒絕
            </button>
            {/* 危險等級（例如刪除）每次都問，沒有「一律允許」：等級由工具決定、跟著事件來（07 §3.2） */}
            {s.approval.level === 'confirm' && (
              <button className="btn" onClick={() => onRespond(s.toolCallId, 'allowAlways')}>
                一律允許
              </button>
            )}
            <button className="btn pri" onClick={() => onRespond(s.toolCallId, 'allow')}>
              允許
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 「需要驗證身分」的卡（UI-14 ①②）：按「在瀏覽器驗證」打開那個伺服器的登入頁，按鈕變成「等待瀏覽器…」；
 * 驗證完 Main 接回回答（卡片收成「已重新驗證身分」）。取消、逾時（5 分鐘）、登入失敗：那個伺服器回到「需要登入」→ 回到 ①
 */
function LoginCard(props: { toolCallId: string; login: ApprovalLogin; reason: string; onCancel: () => void }) {
  const [waiting, setWaiting] = useState(false);
  const { err, setErr, run } = useErr();
  const { serverId, profileId } = props.login;
  useEffect(() => {
    if (!waiting) return;
    return api.mcp.onStatusChanged((st) => {
      if (st.serverId !== serverId || (profileId && st.profileId !== profileId)) return;
      if (st.loggingIn || st.state === 'connecting' || st.state === 'connected') return;
      setWaiting(false);
      if (st.state === 'error' && st.error) setErr(st.error);
    });
  }, [waiting, serverId, profileId]);
  const verify = (reopen = false) => {
    setWaiting(true);
    void run(() => api.chat.verifyLogin(props.toolCallId, reopen)).then((ok) => ok || setWaiting(false));
  };
  return (
    <div className="card">
      <span className="k">需要驗證身分</span>
      <b>{props.reason}</b>
      <p>
        {waiting
          ? '請在瀏覽器完成驗證。'
          : `登入已過期。會在瀏覽器打開 ${props.login.server} 的登入頁，驗證完回答會接著進行。`}
      </p>
      {err && <p className="warnt">{err}</p>}
      <div className="acts">
        <button className="btn txt" onClick={props.onCancel}>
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
            '在瀏覽器驗證'
          )}
        </button>
      </div>
    </div>
  );
}
