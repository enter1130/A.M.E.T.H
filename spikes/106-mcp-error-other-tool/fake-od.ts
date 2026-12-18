// 技術驗證 106 的假 od-mcp（stdio）：工具和「至少要帶一個查詢條件」的錯誤照真的伺服器的樣子。
// 工具說明在執行時從使用者的 mcp.json 讀（環境變數 OD_DESC），公司的說明不寫進 repo。
// VARIANT：A 照原本；B get_order_items 的說明改成跟伺服器一樣（模擬 od-mcp 修好）；
//          C 說明照原本，錯誤後面多一句（模擬 App 在 MCP 工具失敗時加一行）
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const VARIANT = process.env.VARIANT ?? 'A';
const stored = JSON.parse(fs.readFileSync(String(process.env.OD_DESC), 'utf8')) as {
  servers: { prefix?: string; tools?: { name: string; description: string }[] }[];
};
const desc = Object.fromEntries(
  (stored.servers.find((s) => s.prefix === 'od_mcp')?.tools ?? []).map((t) => [t.name, t.description]),
);
const ORIGINAL = '必須帶 order_no，或帶 page_size（最多 200）分頁';
if (!desc.get_order_items?.includes(ORIGINAL)) throw new Error('get_order_items 的說明跟預期的不一樣');
if (VARIANT === 'B')
  desc.get_order_items = desc.get_order_items!.replace(
    ORIGINAL,
    '條件至少帶一個（order_no、project_no、vendor_code 等）；page_size（最多 200）是分頁用的，不能單獨用',
  );
const APP_LINE = '（同一台伺服器的其他工具可能也有一樣的限制）';

// 假資料：40 家廠商，要找的那家是 V027
const TARGET = '福成實業有限';
const vendors = Array.from({ length: 40 }, (_, i) => ({
  vendor_code: `V${String(i + 1).padStart(3, '0')}`,
  vendor_name: i === 26 ? TARGET : `測試廠商${i + 1}號股份有限`,
  order_amount: `${(i + 1) * 12345}.00`,
}));

const FILTERS = [
  'project_no',
  'device_project_no',
  'vendor_code',
  'order_no',
  'ordered_at_from',
  'ordered_at_to',
  'inspected_at_from',
  'inspected_at_to',
  'delivery_due_at_from',
  'delivery_due_at_to',
] as const;
const filterShape = Object.fromEntries(FILTERS.map((f) => [f, z.string().optional()]));
let req = 0;
/** 沒帶條件：照真的伺服器的錯誤（工具丟錯，MCP 回 isError） */
function needFilter(tool: string, a: Record<string, unknown>) {
  if (FILTERS.some((f) => a[f] !== undefined && a[f] !== '')) return;
  const msg = `至少要帶一個查詢條件（例如指番 project_no、廠商 vendor_code、注文番號 order_no）。（MISSING_FILTER: 至少要帶一個查詢條件，不開放無條件查詢整個視圖；request_id=req-${++req}）`;
  throw new Error(VARIANT === 'C' ? `${msg}${APP_LINE}` : msg);
}
const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });

const server = new McpServer({ name: 'order-detail-mcp', version: '1.0.0' });
server.registerTool(
  'get_order_items',
  {
    description: desc.get_order_items!,
    inputSchema: z.object({
      ...filterShape,
      part_no: z.string().optional(),
      page: z.number().optional(),
      page_size: z.number().optional(),
      fields: z.array(z.string()).optional(),
    }),
  },
  async (a) => {
    needFilter('get_order_items', a);
    const rows =
      a.vendor_code === 'V027'
        ? [
            ['PO2026-0101', 1, 'ME25-4718-0', '軸承座', 'V027', 20, 'TWD', '18000'],
            ['PO2026-0102', 1, 'ME25-4718-0', '固定板', 'V027', 5, 'TWD', '7500'],
            ['PO2026-0133', 2, 'ME25-5002-0', '墊片', 'V027', 100, 'TWD', '2300'],
          ]
        : [];
    return json({
      columns: ['order_no', 'line_no', 'project_no', 'item_name', 'vendor_code', 'qty', 'currency', 'local_amount'],
      rows,
      total: rows.length,
      result_id: 'r-items',
    });
  },
);
server.registerTool(
  'summarize_amounts',
  {
    description: desc.summarize_amounts!,
    inputSchema: z.object({
      ...filterShape,
      group_by: z.array(z.enum(['project_no', 'device_name', 'vendor_code', 'order_status', 'currency'])).optional(),
      period: z.enum(['month', 'year']).optional(),
      period_date: z.enum(['ordered_at', 'inspected_at']).optional(),
    }),
  },
  async (a) => {
    needFilter('summarize_amounts', a);
    const list = a.vendor_code ? vendors.filter((v) => v.vendor_code === a.vendor_code) : vendors;
    return json(
      a.group_by?.includes('vendor_code')
        ? { rows: list, result_id: 'r-sum' }
        : { rows: [{ order_amount: list.reduce((s, v) => s + Number(v.order_amount), 0).toFixed(2) }], result_id: 'r-sum' },
    );
  },
);
for (const name of ['get_shortages', 'get_arrival_rates'] as const)
  server.registerTool(name, { description: desc[name]!, inputSchema: z.object(filterShape) }, async (a) => {
    needFilter(name, a);
    return json({ total: 0, rows: [], result_id: 'r-x' });
  });
server.registerTool(
  'export_csv',
  { description: desc.export_csv!, inputSchema: z.object({ result_id: z.string() }) },
  async () => json({ rows: 3, csv_path: '/tmp/export.csv' }),
);
server.registerTool(
  'job_status',
  { description: desc.job_status!, inputSchema: z.object({ job_id: z.string() }) },
  async () => json({ status: 'done' }),
);
await server.connect(new StdioServerTransport());
