// 任務的預先允許可以選的 MCP 工具（09 §34、UI-22）：這個個人檔案啟用的伺服器，權限是「詢問」的工具。
// 工具清單要連上才拿得到（跟 MCP 頁一樣）；連線狀態一變就重讀
import { useEffect, useState } from 'react';
import { api } from '../state';

export interface McpAskServer {
  id: string;
  name: string;
  /** 權限是「詢問」的工具；沒有連線（不知道有哪些工具）是 null */
  tools: string[] | null;
}

export function useMcpAsk(): McpAskServer[] {
  const [list, setList] = useState<McpAskServer[]>([]);
  useEffect(() => {
    // 連線狀態一下變好幾次：只用最後一次讀的
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const servers = (await api.mcp.list()).filter((s) => s.enabled);
      const out = await Promise.all(
        servers.map(async (s) => ({
          id: s.id,
          name: s.name,
          tools:
            s.status.state === 'connected'
              ? (await api.mcp.listTools(s.id)).filter((t) => t.permission === 'ask').map((t) => t.name)
              : null,
        })),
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
