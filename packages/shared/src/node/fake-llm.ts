// 測試用的假 LLM 伺服器（OpenAI 相容）：自動測試走「真的」路徑（提供者設定 → Key → Agent → Mastra → HTTP），但不連外部
// 只在本機 127.0.0.1；只給單元測試和 --selftest 用
import http from 'node:http';

export interface FakeLlm {
  url: string;
  /** 收到的請求（用來檢查：Key 有帶、時間和稱呼有附上） */
  requests: { path: string; auth: string; headers: Record<string, string>; body: Record<string, unknown> }[];
  close(): Promise<void>;
}

export const FAKE_REPLY = '你好，這是假模型的回答。';
export const FAKE_TITLE = '測試標題';
/** 訊息有 MARKDOWN 時的回答：用來看畫面上的 Markdown（表格、清單、程式碼） */
export const FAKE_MARKDOWN =
  '11 月共有 **6 份報價單**，總金額是 **NT$ 128,400**。\n\n#### 前 3 名客戶\n\n| 客戶 | 報價單 | 金額 |\n|---|---|---|\n| ○○科技 | 2 份 | NT$ 52,000 |\n| △△貿易 | 1 份 | NT$ 31,500 |\n| □□工業 | 2 份 | NT$ 24,900 |\n\n- 第一點：`SUMIF` 可以分組加總\n- 第二點：記得用絕對參照\n\n```excel\n=SUMIF(A:A, "○○科技", C:C)\n```\n';

/** 數學和價格的顯示測試（10 §6.3）：中文粗體、箭頭、公式、各種價格 */
export const FAKE_MATH =
  String.raw`請到**設定頁面 $\rightarrow$ 模型 $\rightarrow$ 打開「看圖片」**功能。

面積是 $x^2 + y^2 = r^2$，平均值：

$$
\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i
$$

價格：從 $100 到 $200，總共 $1,250.50；台幣 NT$ 128,400、美金 US$30。

| 品項 | 金額 |
|---|---|
| 運費 | $60 |
| 合計 | NT$ 1,000 |

程式碼不動：` + '`echo $HOME`\n';

/**
 * 依模型名稱和最後一則訊息決定回覆：
 * - 模型 err-401 / err-404 / err-429 / err-500：回那個錯誤
 * - 訊息有「慢」：慢慢吐很長的字（測停止）
 * - 訊息有 TOOLLOOP：一直要求呼叫 ping 工具（測步數上限）
 * - 其他：FAKE_REPLY；不是串流的請求（產生標題）回 FAKE_TITLE
 * - 有設定 key 時，Authorization 不對就回 401
 */
export async function startFakeLlm(
  opts: { key?: string; models?: string[]; contextLen?: Record<string, unknown> } = {},
): Promise<FakeLlm> {
  const requests: FakeLlm['requests'] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const auth = String(req.headers.authorization ?? '');
    const path = (req.url ?? '').replace(/\?.*$/, '');
    requests.push({
      path,
      auth,
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
      body,
    });
    const json = (code: number, obj: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    // 401 時像真的提供者一樣，把收到的 Key 放進錯誤訊息（測試 Key 不會被存進資料庫或事件）
    const fail = (code: number) =>
      code === 401
        ? json(401, {
            error: {
              message: `Incorrect API key provided: ${auth.replace(/^Bearer /, '')}`,
              type: 'invalid_request_error',
              code: 'invalid_api_key',
            },
          })
        : json(code, { error: { message: `fake ${code} error`, type: 'fake', code: String(code) } });
    if (opts.key && auth !== `Bearer ${opts.key}`) return fail(401);
    if (req.method === 'GET' && path.endsWith('/v1/models'))
      return json(200, {
        object: 'list',
        data: (opts.models ?? ['fake-model']).map((id) => ({
          id,
          object: 'model',
          ...(opts.contextLen && id in opts.contextLen ? { max_model_len: opts.contextLen[id] } : {}),
        })),
      });
    if (req.method !== 'POST' || !path.endsWith('/v1/chat/completions')) return fail(404);
    const model = String(body.model ?? '');
    const m = /^err-(\d{3})$/.exec(model);
    if (m) return fail(Number(m[1]));
    const messages = (body.messages ?? []) as { role: string; content: unknown }[];
    const lastUser = [...messages].reverse().find((x) => x.role === 'user');
    // 好幾段的（附件＋提問）：文字段接起來，TOOLCALLS 的 JSON 才不會被跳脫
    const lastText =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : Array.isArray(lastUser?.content) &&
            (lastUser.content as { type?: string }[]).every((p) => p.type === 'text' || p.type === 'image_url')
          ? (lastUser.content as { type: string; text?: string }[]).map((p) => p.text ?? '').join('')
          : JSON.stringify(lastUser?.content ?? '');
    if (!body.stream)
      return json(200, {
        id: 'x',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: FAKE_TITLE }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) =>
      res.write(
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`,
      );
    const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
    // 訊息有「TOOLCALLS [{"name":…,"args":…}, …]」：每一步呼叫清單裡的下一個工具，都呼叫完再回文字（測試檔案工具用）
    const scripted = /TOOLCALLS (\[.*\])/s.exec(lastText);
    if (scripted && Array.isArray(body.tools)) {
      // 清單的一項是一步：一個工具，或 { parallel: [...] } 同一步呼叫好幾個（技術驗證 21 第 3 段）
      type Call = { name: string; args: unknown };
      const steps = (JSON.parse(scripted[1]!) as (Call | { parallel: Call[] })[]).map((s) =>
        'parallel' in s ? s.parallel : [s],
      );
      const userIdx = messages.lastIndexOf(lastUser!);
      const toolMsgs = messages.slice(userIdx + 1).filter((x) => x.role === 'tool');
      let done = toolMsgs.length;
      let i = 0;
      while (i < steps.length && done >= steps[i]!.length) done -= steps[i++]!.length;
      const next = steps[i];
      if (next) {
        send({
          role: 'assistant',
          tool_calls: next.map((c, k) => ({
            index: k,
            id: `call_${requests.length}_${k}`,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
          })),
        });
        send({}, 'tool_calls', usage);
        res.end('data: [DONE]\n\n');
        return;
      }
      const last = toolMsgs.at(-1);
      send({
        role: 'assistant',
        content: `工具都做完了。最後的結果：${typeof last?.content === 'string' ? last.content.slice(0, 200) : JSON.stringify(last?.content ?? '').slice(0, 200)}`,
      });
      send({}, 'stop', usage);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (lastText.includes('TOOLLOOP') && Array.isArray(body.tools)) {
      send({
        role: 'assistant',
        tool_calls: [
          { index: 0, id: 'call_' + requests.length, type: 'function', function: { name: 'ping', arguments: '{}' } },
        ],
      });
      send({}, 'tool_calls', usage);
      res.end('data: [DONE]\n\n');
      return;
    }
    // NOANSWER：只送思考就用 stop 結束；ABORTEND：思考到一半用 abort 結束（SGLang 中止請求時用的，技術驗證 51）
    if (lastText.includes('NOANSWER') || lastText.includes('ABORTEND')) {
      send({ role: 'assistant', reasoning_content: '先看一下問題，想到一半' });
      send({}, lastText.includes('ABORTEND') ? 'abort' : 'stop', usage);
      res.end('data: [DONE]\n\n');
      return;
    }
    const slow = lastText.includes('慢');
    const text = slow
      ? '這是一段很長的回答。'.repeat(60)
      : lastText.includes('MATHTEST')
        ? FAKE_MATH
        : lastText.includes('MARKDOWN')
          ? FAKE_MARKDOWN
          : FAKE_REPLY;
    const parts = text.match(/.{1,4}/gsu) ?? [];
    send({ role: 'assistant', content: '' });
    // 訊息有 THINK：先送思考過程（OpenAI 相容的 reasoning_content）
    if (lastText.includes('THINK'))
      for (const r of ['先看一下問題，', '再整理成重點。']) {
        send({ reasoning_content: r });
        await new Promise((x) => setTimeout(x, 400));
      }
    for (const p of parts) {
      if (res.destroyed) return;
      send({ content: p });
      if (slow) await new Promise((r) => setTimeout(r, 50));
    }
    send({}, 'stop', usage);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
