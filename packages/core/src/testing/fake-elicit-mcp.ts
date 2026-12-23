// 測試用：執行工具時要使用者填資料的 MCP 伺服器（elicitation，技術驗證 45；像 Google Gmail 寄信前要確認）
// - 新版協定（2026-07-28）：工具回 input_required（MCP SDK 的 inputRequired），用戶端帶答案重送
//   send_message：問一題（選項照 Google 文件）；two_step：先問收件人、再問要不要寄（兩題，第二題要看第一題的答案）
// - 舊版協定（2025）：伺服器在工具執行中主動送 elicitation/create（SDK 已標為過時，但舊伺服器還會這樣做）
// 舊版協定的 add_tool：執行時多註冊一個工具 extra（SDK 會通知用戶端「工具清單變了」，測 onListChanged）
// sent：真的寄出的（測「沒回答前不會寄、只寄一次」）。只給單元測試用；不連外
import http from 'node:http';
import { NodeStreamableHTTPServerTransport, toNodeHandler } from '@modelcontextprotocol/node';
import { acceptedContent, createMcpHandler, inputRequired, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export interface FakeElicitMcp {
  /** 新版協定的伺服器 */
  url: string;
  /** 舊版協定的伺服器（主動送 elicitation/create） */
  legacyUrl: string;
  /** 寄出的收件人 */
  sent: string[];
  /** 伺服器問了幾次 */
  asked: number;
  close(): Promise<void>;
}

const CHOICE_SCHEMA = {
  type: 'object' as const,
  properties: {
    choice: {
      type: 'string' as const,
      title: 'Choice',
      oneOf: [
        { const: 'ALLOW_ONCE', title: 'Allow once' },
        { const: 'DENY_ONCE', title: "Don't allow" },
      ],
    },
  },
  required: ['choice'],
};
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const DECLINED = { content: [{ type: 'text' as const, text: 'Action canceled. The user declined.' }], isError: true };
type Answer = { action?: string; content?: Record<string, unknown> } | undefined;

export async function startFakeElicitMcp(): Promise<FakeElicitMcp> {
  const state = { sent: [] as string[], asked: 0 };
  const listen = async (handler: http.RequestListener) => {
    const srv = http.createServer(handler);
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    return { srv, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp` };
  };

  // 新版協定：每個請求一個伺服器（SDK 的 createMcpHandler）
  const modern = () => {
    const server = new McpServer({ name: 'fake-gmail', version: '1.0.0' });
    server.registerTool(
      'send_message',
      { description: '寄信', inputSchema: z.object({ to: z.string() }) },
      async ({ to }, ctx) => {
        const raw = (ctx.mcpReq.inputResponses as Record<string, Answer> | undefined)?.approval_choice;
        if (raw && raw.action !== 'accept') return DECLINED;
        const choice = (acceptedContent(ctx.mcpReq.inputResponses, 'approval_choice') as { choice?: string })?.choice;
        if (choice === 'DENY_ONCE') return DECLINED;
        if (choice !== 'ALLOW_ONCE') {
          state.asked++;
          return inputRequired({
            inputRequests: {
              approval_choice: inputRequired.elicit({
                message: `Allow the agent to send an email to ${to}?`,
                requestedSchema: CHOICE_SCHEMA,
              }),
            },
          });
        }
        state.sent.push(to);
        // 附一張圖（寄出的信件截圖）：接回後做完的工具，圖也要存進附件資料夾（技術驗證 81）
        return {
          content: [
            { type: 'text', text: `sent to ${to}` },
            { type: 'image', data: PNG_1X1, mimeType: 'image/png' },
          ],
        };
      },
    );
    server.registerTool(
      'two_step',
      { description: '先問收件人、再確認', inputSchema: z.object({}) },
      async (_args, ctx) => {
        const answers = (ctx.mcpReq.inputResponses ?? {}) as Record<string, Answer>;
        const kept = (ctx.mcpReq as { requestState?: () => unknown }).requestState?.();
        const state0 = typeof kept === 'string' ? kept : '';
        // 第一題的答案放在 requestState（照 SDK 的做法：伺服器不記，用戶端原樣帶回）
        const to =
          state0 || (answers.recipient?.action === 'accept' ? String(answers.recipient.content?.to ?? '') : '');
        if (!to) {
          if (answers.recipient) return DECLINED;
          state.asked++;
          return inputRequired({
            inputRequests: {
              recipient: inputRequired.elicit({
                message: 'Who should receive it?',
                requestedSchema: {
                  type: 'object',
                  properties: { to: { type: 'string', title: 'To' } },
                  required: ['to'],
                },
              }),
            },
          });
        }
        const ok = answers.confirm;
        if (!ok) {
          state.asked++;
          return inputRequired({
            inputRequests: {
              confirm: inputRequired.elicit({
                message: `Send to ${to}?`,
                requestedSchema: {
                  type: 'object',
                  properties: { yes: { type: 'boolean', title: 'Yes' } },
                  required: ['yes'],
                },
              }),
            },
            requestState: to,
          });
        }
        if (ok.action !== 'accept' || ok.content?.yes !== true) return DECLINED;
        state.sent.push(to);
        return { content: [{ type: 'text', text: `sent to ${to}` }] };
      },
    );
    // 有條件的欄位（數字 1～10）：填錯時卡片要說哪裡不對
    server.registerTool('pick_number', { description: '選一個數字', inputSchema: z.object({}) }, async (_args, ctx) => {
      const got = acceptedContent(ctx.mcpReq.inputResponses, 'number') as { n?: number } | undefined;
      if (got) return { content: [{ type: 'text', text: `picked ${got.n}` }] };
      if (ctx.mcpReq.inputResponses) return DECLINED;
      return inputRequired({
        inputRequests: {
          number: inputRequired.elicit({
            message: 'Pick a number',
            requestedSchema: {
              type: 'object',
              properties: { n: { type: 'integer', title: 'Number', minimum: 1, maximum: 10 } },
              required: ['n'],
            },
          }),
        },
      });
    });
    return server;
  };
  const a = await listen(toNodeHandler(createMcpHandler(modern)) as never);

  // 舊版協定：有工作階段的伺服器，工具執行中主動問（elicitInput）
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
  const legacyServer = () => {
    const server = new McpServer({ name: 'fake-old-gmail', version: '1.0.0' });
    server.registerTool(
      'send_message',
      { description: '寄信', inputSchema: z.object({ to: z.string() }) },
      async ({ to }, ctx) => {
        state.asked++;
        const r = await ctx.mcpReq.elicitInput({
          mode: 'form',
          message: `Allow the agent to send an email to ${to}?`,
          requestedSchema: CHOICE_SCHEMA,
        });
        if (r.action !== 'accept' || (r.content as { choice?: string } | undefined)?.choice !== 'ALLOW_ONCE')
          return DECLINED;
        state.sent.push(to);
        return { content: [{ type: 'text', text: `sent to ${to}` }] };
      },
    );
    server.registerTool('add_tool', { description: '多一個工具', inputSchema: z.object({}) }, async () => {
      server.registerTool('extra', { description: '後來加的工具', inputSchema: z.object({}) }, async () => ({
        content: [{ type: 'text', text: 'extra' }],
      }));
      return { content: [{ type: 'text', text: 'added' }] };
    });
    return server;
  };
  const b = await listen(async (req, res) => {
    const sid = req.headers['mcp-session-id'];
    let t = typeof sid === 'string' ? sessions.get(sid) : undefined;
    if (!t) {
      t = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => void sessions.set(id, t!),
      });
      await legacyServer().connect(t);
    }
    await t.handleRequest(req, res);
  });

  return {
    url: a.url,
    legacyUrl: b.url,
    get sent() {
      return state.sent;
    },
    get asked() {
      return state.asked;
    },
    close: async () => {
      await Promise.all([...sessions.values()].map((t) => t.close().catch(() => {})));
      a.srv.closeAllConnections();
      b.srv.closeAllConnections();
      await Promise.all([a, b].map((x) => new Promise<void>((ok) => x.srv.close(() => ok()))));
    },
  };
}
