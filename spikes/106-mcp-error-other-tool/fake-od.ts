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
// N（第 3 項）：說明照 B 改對，再加上可以直接帶廠商名稱（模擬 od-mcp 改說明＋加名稱查詢）
if (VARIANT === 'B' || VARIANT === 'N')
  desc.get_order_items = desc.get_order_items!.replace(
    ORIGINAL,
    '條件至少帶一個（order_no、project_no、vendor_code 等）；page_size（最多 200）是分頁用的，不能單獨用',
  );
if (VARIANT === 'N') desc.get_order_items += '\n廠商可以直接帶名稱 vendor_name（部分名稱也可以），不用先查代號。';
const APP_LINE = '（同一台伺服器的其他工具可能也有一樣的限制）';

// 假資料：40 家廠商（第 2 部分 BIG=1：400 家，大範圍的查詢回大結果，照真的比例縮小），要找的那家是 V027
const BIG = process.env.BIG === '1';
const TARGET = '福成實業有限';
const vendors = Array.from({ length: BIG ? 400 : 40 }, (_, i) => ({
  vendor_code: `V${String(i + 1).padStart(3, '0')}`,
  vendor_name: i === 26 ? TARGET : `測試廠商${i + 1}號股份有限`,
  order_amount: `${(i + 1) * 12345}.00`,
  ...(BIG ? { inspected_amount: `${(i + 1) * 11111}.00`, currency: 'TWD', order_count: (i % 37) + 1 } : {}),
}));
const COLS = ['order_no', 'line_no', 'project_no', 'item_name', 'vendor_code', 'qty', 'currency', 'local_amount'];
/** BIG：大範圍的明細（沒指定廠商、訂單）照 page_size 回那麼多列，欄位照真的常用欄位的數量 */
const BIG_COLS = [...COLS, 'part_no', 'drawing_no', 'model', 'orderer_name', 'ordered_at', 'delivery_due_at', 'latest_delivery_due_at', 'received_at', 'inspected_at', 'status', 'foreign_amount', 'm', 's'];
const bigRow = (i: number) => {
  const v = vendors[(i * 7) % vendors.length]!;
  return [`PO2026-${String(1000 + i)}`, (i % 9) + 1, `ME25-${4000 + (i % 50)}-0`, `部品${i}`, v.vendor_code, (i % 30) + 1, 'TWD', `${(i + 3) * 997}`, `P-${10000 + i}`, `D-${20000 + i}`, `MD-${i % 80}`, `經手人${i % 12}`, '2026-03-02', '2026-04-15', '2026-04-20', '2026-04-18', '2026-04-22', '檢收完了', null, `M${i % 5}`, `S${i % 7}`];
};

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
  if ([...FILTERS, 'vendor_name'].some((f) => a[f] !== undefined && a[f] !== '')) return;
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
      ...(VARIANT === 'N' ? { vendor_name: z.string().optional() } : {}),
      part_no: z.string().optional(),
      page: z.number().optional(),
      page_size: z.number().optional(),
      fields: z.array(z.string()).optional(),
    }),
  },
  async (a: Record<string, unknown>) => {
    needFilter('get_order_items', a);
    // 名稱查詢：部分名稱對到的廠商換成代號
    if (a.vendor_name && !a.vendor_code) {
      const hit = vendors.filter((v) => v.vendor_name.includes(String(a.vendor_name)));
      a.vendor_code = hit.length === 1 ? hit[0]!.vendor_code : '-';
    }
    const broad = BIG && !a.vendor_code && !a.order_no;
    if (broad) {
      const rows = Array.from({ length: Math.min(Number(a.page_size ?? 200), 200) }, (_, i) => bigRow(i + (Number(a.page ?? 1) - 1) * 200));
      return json({ columns: BIG_COLS, rows, total: 52_000, page: a.page ?? 1, result_id: 'r-items' });
    }
    const rows =
      a.vendor_code === 'V027'
        ? [
            ['PO2026-0101', 1, 'ME25-4718-0', '軸承座', 'V027', 20, 'TWD', '18000'],
            ['PO2026-0102', 1, 'ME25-4718-0', '固定板', 'V027', 5, 'TWD', '7500'],
            ['PO2026-0133', 2, 'ME25-5002-0', '墊片', 'V027', 100, 'TWD', '2300'],
          ]
        : [];
    return json({
      columns: COLS,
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
