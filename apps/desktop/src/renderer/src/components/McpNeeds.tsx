// Skill 需要的 MCP 伺服器（07 §5.9 ⑤、UI-11）：設定頁的編輯 Skill、從對話存成的確認卡共用同一種選取清單；
// 清單和「/」用的紅色標籤「缺少 MCP」（不寫伺服器名稱，可能好幾個；滑鼠移上去才列出）
import { useEffect, useState } from 'react';
import type { McpServerInfo, SkillMcpNeed } from '@projecta/shared';
import { api } from '../state';
import { IcCheck, IcMcp, IcWarn } from './icons';

/** 紅色標籤：這個 Skill 需要的伺服器，目前的個人檔案沒開啟 */
export function McpMissingTag({ names }: { names: string[] }) {
  return (
    <span className="stag need" title={`這個個人檔案沒開啟：${names.join('、')}`}>
      <IcWarn />
      缺少 MCP
    </span>
  );
}

/**
 * 選取清單（系統設定的寫法）：整列點一下選取，選中的右邊藍色 ✓；第二行是這個個人檔案有沒有開，選了但沒開的紅字。
 * 列出所有已設定的伺服器，加上 Skill 裡記著、這台電腦沒有的（例如別台電腦匯入的），點一下可以拿掉
 */
export function McpNeedRows(props: {
  value: SkillMcpNeed[];
  onChange: (v: SkillMcpNeed[]) => void;
  /** 還沒有任何伺服器時，多一列「前往 MCP 伺服器…」（設定頁才有） */
  onGoMcp?: () => void;
}) {
  const [servers, setServers] = useState<McpServerInfo[] | null>(null);
  useEffect(() => {
    void api.mcp.list().then(setServers, () => setServers([]));
  }, []);
  if (!servers) return null;
  const chosen = new Set(props.value.map((v) => v.id));
  const gone = props.value.filter((v) => !servers.some((s) => s.id === v.id));
  if (!servers.length && !gone.length)
    return (
      <>
        <div className="gr">
          <span className="lbl val">還沒有 MCP 伺服器</span>
        </div>
        {props.onGoMcp && (
          <div className="gr link" onClick={props.onGoMcp}>
            前往 MCP 伺服器…
          </div>
        )}
      </>
    );
  const toggle = (id: string, name: string) =>
    props.onChange(chosen.has(id) ? props.value.filter((v) => v.id !== id) : [...props.value, { id, name }]);
  const row = (id: string, name: string, status: 'on' | 'off' | 'gone') => {
    const on = chosen.has(id);
    const warn = on && status !== 'on';
    return (
      <div
        key={id}
        className={'gr mcpneed' + (on ? ' on' : '')}
        role="checkbox"
        aria-checked={on}
        tabIndex={0}
        onClick={() => toggle(id, name)}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            toggle(id, name);
          }
        }}
      >
        <span className="mi">
          <IcMcp />
        </span>
        <span className="lbl">
          {name}
          <small className={warn ? 'warnt' : undefined}>
            {warn && <IcWarn />}
            {status === 'gone'
              ? '這台電腦沒有這個伺服器'
              : warn
                ? '需要，但這個個人檔案沒開啟'
                : status === 'on'
                  ? '這個個人檔案已開啟'
                  : '這個個人檔案沒開啟'}
          </small>
        </span>
        <IcCheck />
      </div>
    );
  };
  return (
    <>
      {servers.map((s) => row(s.id, s.name, s.enabled ? 'on' : 'off'))}
      {gone.map((g) => row(g.id, g.name, 'gone'))}
    </>
  );
}
