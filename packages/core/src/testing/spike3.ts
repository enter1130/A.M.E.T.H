// 第 3a 階段的技術驗證（只有測試模式會用）：PDF 讀文字（unpdf）、MCP 連線（@mastra/mcp）在建置、打包、安裝後都能用
import fs from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { MCPClient } from '@mastra/mcp';
import { extractText, getDocumentProxy } from 'unpdf';

export interface Spike3Args {
  pdfPath: string;
  mcp: { command: string; args: string[]; env: Record<string, string> };
}

export async function spike3(a: Spike3Args) {
  const out: Record<string, unknown> = {};
  // 1. PDF
  try {
    const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(a.pdfPath)));
    const { text, totalPages } = await extractText(pdf, { mergePages: true });
    out.pdf = { ok: true, totalPages, text: String(text).trim() };
  } catch (e) {
    out.pdf = { ok: false, error: String((e as Error)?.message ?? e) };
  }
  // 2. MCP
  const client = new MCPClient({
    id: 'spike3',
    servers: { fake: { command: a.mcp.command, args: a.mcp.args, env: a.mcp.env } },
  });
  try {
    const tools = await client.listTools();
    const names = Object.keys(tools);
    const echo = tools[names.find((n) => n.endsWith('echo')) ?? ''];
    const direct = echo?.execute ? await echo.execute({ text: '你好' } as never, {} as never) : null;
    // 讓 Agent 用假模型呼叫 MCP 工具，記錄 chunk
    const { MockLanguageModelV2, simulateReadableStream } = await import('ai/test');
    let call = 0;
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    const model = new MockLanguageModelV2({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: (call++ === 0
            ? [
                { type: 'stream-start', warnings: [] },
                {
                  type: 'tool-call',
                  toolCallId: 'c1',
                  toolName: names.find((n) => n.endsWith('add')) ?? 'add',
                  input: '{"a":2,"b":3}',
                },
                { type: 'finish', finishReason: 'tool-calls', usage },
              ]
            : [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: '答案是 5' },
                { type: 'text-end', id: 't' },
                { type: 'finish', finishReason: 'stop', usage },
              ]) as never,
        }),
      }),
    });
    const agent = new Agent({ id: 's', name: 's', instructions: 'x', model, tools });
    agent.__setLogger(noopLogger);
    const s = await agent.stream('2+3', { maxSteps: 3 });
    const chunks: { type: string; payload?: unknown }[] = [];
    for await (const c of s.fullStream)
      if (['tool-call', 'tool-result', 'tool-error'].includes(c.type))
        chunks.push({ type: c.type, payload: (c as { payload?: unknown }).payload });
      else chunks.push({ type: c.type });
    out.mcp = { ok: true, tools: names, direct, chunks };
  } catch (e) {
    out.mcp = { ok: false, error: String((e as Error)?.stack ?? e).slice(0, 800) };
  } finally {
    await client.disconnect().catch(() => {});
  }
  return out;
}
