// 任務的預先允許可以選的 MCP 工具（09 §34、UI-22、UI-36 ⑥）：所有伺服器都列，每台寫它現在的狀況；
// 工具清單是 Main 存著的上次連上時讀到的，權限是「詢問」的才能打開。連線狀態一變就重讀
import { useEffect, useState } from 'react';
import { api } from '../state';

export interface McpAskServer {
  id: string;
  name: string;
  /** 權限是「詢問」的工具（可以打開）；沒啟用、需要登入、沒讀過工具清單時是空的 */
  tools: string[];
  /** 沒有工具可以打開時那一列的說明；err：紅字 */
  note?: { text: string; err?: boolean };
}

export function useMcpAsk(): McpAskServer[] {
  const [list, setList] = useState<McpAskServer[]>([]);
  useEffect(() => {
    // 連線狀態一下變好幾次：只用最後一次讀的
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [servers, profile] = await Promise.all([api.mcp.list(), api.profiles.getCurrent()]);
      const out = await Promise.all(
        servers.map(async (s): Promise<McpAskServer> => {
          const base = { id: s.id, name: s.name, tools: [] };
          if (!s.enabled) return { ...base, note: { text: `在「${profile.name}」中已關閉` } };
          if (s.status?.state === 'needsLogin')
            return { ...base, note: { text: '需要登入，登入後才能設定', err: true } };
          const all = await api.mcp.listTools(s.id);
          // 從來沒連上過（沒有工具清單）：寫連線現在的狀況，跟伺服器頁同一句
          if (!all.length)
            return {
              ...base,
              note:
                s.status?.state === 'error'
                  ? { text: s.status.error ?? '連不上伺服器', err: true }
                  : { text: s.status ? '連線中…' : '助理沒在運作' },
            };
          const tools = all.filter((t) => t.permission === 'ask').map((t) => t.name);
          return tools.length ? { ...base, tools } : { ...base, note: { text: '工具都設成允許或拒絕，不用再開' } };
        }),
      );
      if (mine === seq) setList(out);
    };
    const reload = () => void load().catch(() => {});
    reload();
    const off = api.mcp.onStatusChanged(reload);
    return () => {
      seq = -1;
      off();
    };
  }, []);
  return list;
}
