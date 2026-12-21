// 已設定的 MCP 伺服器清單（全面檢查 24、03-31）：打開的時候讀一次，連線狀態、設定（開關、新增、刪除）一改就重讀，
// 表單開著時在設定頁改了也跟著變。null：還沒讀到
import { useEffect, useState } from 'react';
import type { McpServerInfo } from '@projecta/shared';
import { api } from '../state';

export function useMcpList(): McpServerInfo[] | null {
  const [list, setList] = useState<McpServerInfo[] | null>(null);
  useEffect(() => {
    // 一下變好幾次：只用最後一次讀的
    let seq = 0;
    const reload = () => {
      const mine = ++seq;
      void api.mcp.list().then(
        (l) => mine === seq && setList(l),
        () => mine === seq && setList((old) => old ?? []),
      );
    };
    reload();
    const offStatus = api.mcp.onStatusChanged(reload);
    const offConfig = api.app.onConfigChanged(reload);
    return () => {
      seq = -1;
      offStatus();
      offConfig();
    };
  }, []);
  return list;
}
