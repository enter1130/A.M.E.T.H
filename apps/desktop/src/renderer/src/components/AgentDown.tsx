// 助理無法啟動、重新啟動中（10 §6.5）：對話頁（輸入膠囊上方）、設定精靈、設定頁（內容區最上面）同一行、同一個元件（全面檢查）。
// 重新啟動不了的原因寫在同一行，不另外找地方放
import type { AgentStatus } from '@projecta/shared';
import { api } from '../state';
import { IcAlert } from './icons';
import { useErr } from './useErr';

/** 這個狀態要顯示這一行（對話頁照它決定那一行放什麼） */
export const agentDown = (status: AgentStatus) => status === 'restarting' || status === 'failed';

export function AgentDown({ status }: { status: AgentStatus }) {
  const restart = useErr();
  const logs = useErr();
  if (status === 'restarting')
    return (
      <div className="agst on">
        <i className="sp2" />
        助理重新啟動中…
      </div>
    );
  if (status !== 'failed') return null;
  return (
    <div className="agst on">
      <IcAlert />
      {restart.err ? `重新啟動不了：${restart.err}` : logs.err ? `打不開日誌資料夾：${logs.err}` : '助理無法啟動。'}
      <span className="dot">·</span>
      <button className="lnk2" disabled={restart.busy} onClick={() => void restart.run(api.app.restartAgent)}>
        重新啟動
      </button>
      <span className="dot">·</span>
      <button className="lnk2" onClick={() => void logs.run(api.app.openLogsFolder)}>
        打開日誌資料夾
      </button>
    </div>
  );
}
