// 事件翻譯的測試：輸入是技術驗證錄下來的真實 chunk 順序（spikes/10-mastra-chunks）
import { describe, expect, it } from 'vitest';
import { classifyError, maskSecrets } from './errors.js';
import { STOP_REASON, STOPPED_RESULT } from '@projecta/tools';
import { toolResultForScreen, Translator } from './translate.js';
import fixtures from './__fixtures__/mastra-chunks.json' with { type: 'json' };

type Chunk = { type: string; payload?: Record<string, unknown> };
const F = fixtures as unknown as Record<string, Chunk[]>;

function translate(name: string, ctx = {}) {
  const t = new Translator(ctx);
  const events = (F[name] ?? []).flatMap((c) => t.push(c));
  return { events, outcome: t.outcome(), types: events.map((e) => (e.type === 'state' ? 'state:' + e.state : e.type)) };
}

/** 做完的工具結果給畫面的樣子 */
const shown = (r: unknown) => toolResultForScreen({ ok: r }).result;

it('工具結果給畫面：做完的不算失敗、失敗是那句話、拒絕算失敗、停止是「已停止」不算失敗', () => {
  expect(toolResultForScreen({ ok: { a: 1 } })).toEqual({ result: { a: 1 }, isError: false });
  expect(toolResultForScreen({ error: '找不到檔案' })).toEqual({ result: '找不到檔案', isError: true });
  expect(toolResultForScreen({ declined: '使用者拒絕了這個操作，沒有執行' })).toEqual({
    result: '使用者拒絕了這個操作，沒有執行',
    isError: true,
  });
  expect(toolResultForScreen({ declined: STOP_REASON })).toEqual({ result: STOPPED_RESULT, isError: false });
  // 結果寫著 success: false 的算失敗（計算的程式出錯、load_tool 失敗）；true、沒有這一欄的照舊
  const bad = { success: false, logs: [], error: { message: "'require' is not defined", name: 'ReferenceError' } };
  expect(toolResultForScreen({ ok: bad })).toEqual({ result: bad, isError: true });
  expect(toolResultForScreen({ ok: { success: true, result: 3 } })).toEqual({
    result: { success: true, result: 3 },
    isError: false,
  });
  expect(toolResultForScreen({ ok: 'success: false' }).isError).toBe(false);
});

describe('Translator（真實 chunk 順序）', () => {
  it('一般回答：只有文字，結束原因「完成」，有用量', () => {
    const r = translate('normal');
    expect(new Set(r.types)).toEqual(new Set(['text']));
    expect(r.events.map((e) => (e.type === 'text' ? e.text : '')).join('')).toBe('你好，這是測試回答。');
    expect(r.outcome).toMatchObject({ state: 'done', reason: 'complete', usage: { totalTokens: 8 } });
  });

  it('真的模型（gemma4-26b）：文字接起來就是回答', () => {
    const r = translate('real-normal');
    expect(r.types.every((t) => t === 'text')).toBe(true);
    expect(r.outcome).toMatchObject({ reason: 'complete' });
  });

  it('深度思考：先思考過程，再文字', () => {
    const r = translate('reasoning');
    expect(r.types).toEqual(['reasoning', 'text']);
  });

  it('停止：結束原因「已停止」', () => {
    expect(translate('abort').outcome).toMatchObject({ state: 'stopped', reason: 'stopped' });
    expect(translate('real-abort').outcome).toMatchObject({ state: 'stopped', reason: 'stopped' });
  });

  it('步數上限：工具 → 結束原因「步數上限」，狀態是完成不是失敗', () => {
    const r = translate('stepLimit');
    expect(r.types).toEqual(['state:usingTool', 'toolCall', 'toolResult', 'toolCall', 'toolResult']);
    expect(r.outcome).toMatchObject({ state: 'done', reason: 'stepLimit' });
  });

  it.each([
    ['length', 'length'],
    ['content-filter', 'contentFilter'],
    // 伺服器用不認得的原因結束（SGLang 的 abort，AI SDK 歸成 other；技術驗證 51）
    ['other', 'incomplete'],
  ])('模型切掉回答（finishReason %s）：狀態完成，結束原因 %s，不是「完成」', (raw, reason) => {
    // 照真實的 finish chunk（normal）只換 stepResult.reason：Mastra 整理過的 AI SDK finishReason
    const t = new Translator();
    for (const c of F.normal!)
      t.push(
        c.type === 'finish'
          ? { ...c, payload: { ...c.payload, stepResult: { ...(c.payload?.stepResult as object), reason: raw } } }
          : c,
      );
    expect(t.outcome()).toMatchObject({ state: 'done', reason });
  });

  it('還沒寫出文字就到輸出上限（Mastra 轉成錯誤，details.finishReason length；技術驗證 51）：不報錯，結束原因 length', () => {
    const t = new Translator();
    const ev = [
      { type: 'reasoning-delta', payload: { text: '想到一半' } },
      { type: 'error', payload: { error: { message: 'maximum output length', details: { finishReason: 'length' } } } },
      { type: 'finish', payload: { stepResult: { reason: 'error', rawReason: 'length' } } },
    ].flatMap((c) => t.push(c));
    expect(ev.some((e) => e.type === 'error')).toBe(false);
    expect(t.outcome()).toMatchObject({ state: 'done', reason: 'length' });
  });

  it.each([
    ['http401', 'apiKey', false],
    ['http404', 'modelConfig', false],
    ['http429', 'rateLimit', true],
    ['http500', 'providerDown', true],
    ['refused', 'network', true],
  ])('%s → 錯誤分類 %s，只報一次，結束原因「錯誤」', (name, category, retryable) => {
    const r = translate(name);
    const errs = r.events.filter((e) => e.type === 'error');
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ category, retryable });
    expect(r.outcome).toMatchObject({ state: 'failed', reason: 'error' });
  });

  it('錯誤的詳細資訊沒有 stack、沒有請求內容', () => {
    const e = translate('http401').events.find((x) => x.type === 'error');
    // 2026-11-27 起附上伺服器的回應內容（真正的原因常在這裡）
    expect(e?.type === 'error' && e.detail).toBe(
      'HTTP 401 · AI_APICallError · fake 401 error · 伺服器回應：{"error":{"message":"fake 401 error","type":"fake","code":"401"}}',
    );
    expect(e?.type === 'error' && e.detail).not.toContain('    at ');
  });

  it('工具結果不在這裡截（只在畫面截）：長文字、物件結構照原樣', () => {
    const t = new Translator();
    const result = { content: 'y'.repeat(9000), stopped: true };
    const [ev] = t.push({ type: 'tool-result', payload: { toolCallId: 'c', result } });
    expect(ev).toEqual({ type: 'toolResult', toolCallId: 'c', result, isError: false });
  });

  it('工具之後又出現文字：狀態回到思考中', () => {
    const t = new Translator();
    const out = [
      { type: 'tool-call', payload: { toolCallId: 'c', toolName: 'x', args: {} } },
      { type: 'tool-result', payload: { toolCallId: 'c', result: 1 } },
      { type: 'text-delta', payload: { text: '好' } },
    ].flatMap((c) => t.push(c));
    expect(out.map((e) => (e.type === 'state' ? e.state : e.type))).toEqual([
      'usingTool',
      'toolCall',
      'toolResult',
      'thinking',
      'text',
    ]);
  });

  it('整理之前的對話（觀察記憶）：開始、結束、失敗；還會重試的失敗不顯示（技術驗證 52）', () => {
    const t = new Translator({});
    const out = [
      { type: 'data-om-observation-start', data: { operationType: 'observation' } },
      { type: 'data-om-observation-failed', data: { retrying: true } },
      { type: 'data-om-observation-end', data: { durationMs: 1200 } },
      { type: 'data-om-observation-start', data: { operationType: 'reflection' } },
      { type: 'data-om-observation-failed', data: {} },
    ].flatMap((c) => t.push(c as unknown as Chunk));
    expect(out).toEqual([
      { type: 'organize', phase: 'start' },
      { type: 'organize', phase: 'end' },
      { type: 'organize', phase: 'start' },
      { type: 'organize', phase: 'failed' },
    ]);
  });
});

describe('錯誤分類和遮掉 Key', () => {
  it('Key 依「值」遮掉，不管長什麼樣子', () => {
    expect(maskSecrets('bad key: test-KEY-123 rejected', ['test-KEY-123'])).toBe('bad key: [已遮掉] rejected');
  });

  it('錯誤訊息裡的 Key 會被遮掉', () => {
    const c = classifyError(
      { statusCode: 401, message: 'invalid key myCompanyKey99' },
      { secrets: ['myCompanyKey99'] },
    );
    expect(c.detail).not.toContain('myCompanyKey99');
  });

  // 2026-11-27：400 原本一律顯示「模型設定有誤」，真正的原因（伺服器的回應內容）也沒出現在詳細資訊
  // 2026-12-08：分成自己一類、不能重試（同一個對話重試一定再失敗），畫面給「在新對話重問」「設定上下文長度」
  it('400 內容太長：分類「內容太長」、不能重試，詳細資訊有伺服器的原因', () => {
    const c = classifyError({
      statusCode: 400,
      name: 'AI_APICallError',
      message: 'Bad Request',
      responseBody:
        '{"error":"This model\'s maximum context length is 131072 tokens. However, you requested 300000 tokens."}',
    });
    expect(c).toMatchObject({
      category: 'contextTooLong',
      message: '這個對話的內容超過模型能處理的長度',
      retryable: false,
    });
    expect(c.detail).toContain('伺服器回應：');
    expect(c.detail).toContain('131072');
  });

  it('400 其他原因：伺服器拒絕請求，不是模型設定；確定是模型不存在才是模型設定', () => {
    expect(classifyError({ statusCode: 400, message: 'Bad Request', responseBody: 'something odd' }).category).toBe(
      'requestRejected',
    );
    expect(
      classifyError({ statusCode: 400, message: 'x', responseBody: 'Image input is not supported' }),
    ).toMatchObject({
      category: 'requestRejected',
      message: '目前的模型不接受圖片',
    });
    expect(
      classifyError({ statusCode: 400, message: 'x', responseBody: 'This model does not support image input' }).message,
    ).toBe('目前的模型不接受圖片');
    // 只是提到圖片（例如圖片太大、格式不對）不算「不接受圖片」
    expect(
      classifyError({ statusCode: 400, message: 'x', responseBody: 'image_url: invalid base64 data' }).message,
    ).not.toBe('目前的模型不接受圖片');
    expect(
      classifyError({ statusCode: 400, message: 'x', responseBody: 'The model `gemma9` does not exist' }).category,
    ).toBe('modelConfig');
  });

  it.each([
    [400, 'registry.ollama.ai/library/gemma:2b does not support tools'],
    [400, '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set'],
    [404, 'No endpoints found that support tool use'],
  ])('模型不支援工具（%s %s）：模型設定錯誤、前往設定，不給重試', (statusCode, body) => {
    expect(classifyError({ statusCode, message: 'Bad Request', responseBody: `{"error":"${body}"}` })).toMatchObject({
      category: 'modelConfig',
      retryable: false,
      message: '目前的模型不支援工具，請在設定換一個模型',
    });
  });

  it('伺服器回應裡的 Key 會被遮掉', () => {
    const c = classifyError(
      { statusCode: 400, message: 'Bad Request', responseBody: 'bad header secretABC123' },
      { secrets: ['secretABC123'] },
    );
    expect(c.detail).not.toContain('secretABC123');
  });

  it('自訂網址沒有 /v1 又回 404：提示加 /v1', () => {
    expect(classifyError({ statusCode: 404, message: 'x' }, { customUrl: 'http://h:8001' }).message).toContain('/v1');
    expect(classifyError({ statusCode: 404, message: 'x' }, { customUrl: 'http://h:8001/v1' }).message).not.toContain(
      '/v1',
    );
  });
});

describe('MCP 遠端工作（Tasks，09 §15）', () => {
  it('Mastra 的 tool-output（mcp-task）→ 工具進度事件；其他的 tool-output 不送', () => {
    const t = new Translator();
    const ev = [
      {
        type: 'tool-output',
        payload: {
          toolCallId: 'c1',
          output: {
            type: 'mcp-task',
            status: 'working',
            createdAt: '2026-11-30T05:00:00Z',
            taskId: 'x',
            serverName: 'rba',
          },
        },
      },
      { type: 'tool-output', payload: { toolCallId: 'c1', output: { type: 'something-else' } } },
      {
        type: 'tool-output',
        payload: {
          toolCallId: 'c1',
          output: { type: 'mcp-task', status: 'completed', createdAt: '2026-11-30T05:00:00Z' },
        },
      },
    ].flatMap((c) => t.push(c));
    expect(ev).toEqual([
      { type: 'toolProgress', toolCallId: 'c1', status: 'working', since: '2026-11-30T05:00:00Z' },
      { type: 'toolProgress', toolCallId: 'c1', status: 'completed', since: '2026-11-30T05:00:00Z' },
    ]);
  });
});

it('畫面不放圖片本身：read_file 的圖片拿掉 data，讀文件的掃描頁換成張數；其他不動', () => {
  expect(shown({ __workspaceMedia: true, text: 'a.png', mediaType: 'image/png', data: 'AAAA' })).toEqual({
    __workspaceMedia: true,
    text: 'a.png',
    mediaType: 'image/png',
  });
  expect(shown({ content: '掃描檔', images: ['AAAA', 'BBBB'] })).toEqual({
    content: '掃描檔',
    images: '2 張圖片',
  });
  const plain = { content: 'x' };
  expect(shown(plain)).toBe(plain);
  expect(shown('text')).toBe('text');
});

it('MCP 工具結果的圖片（UI-20）：畫面拿掉 data、留種類', () => {
  const r = {
    content: [
      { type: 'text', text: '畫好了' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
    ],
  };
  expect(shown(r)).toEqual({
    content: [
      { type: 'text', text: '畫好了' },
      { type: 'image', mimeType: 'image/png' },
    ],
  });
});

describe('執行前的確認（Mastra 原生，技術驗證 66）', () => {
  it('要問使用者：狀態變成等待確認、送確認卡；這一段以「暫停」結束', () => {
    const t = new Translator();
    t.push({ type: 'tool-call', payload: { toolCallId: 'c1', toolName: 'moveFiles', args: {} } });
    const card = { toolName: 'moveFiles', args: {}, reason: '搬移 1 個項目', level: 'confirm' as const };
    expect(t.ask('c1', card)).toEqual([
      { type: 'state', state: 'awaitingApproval' },
      { type: 'approvalRequired', toolCallId: 'c1', ...card },
    ]);
    expect(t.outcome()).toEqual({ state: 'suspended', toolCallId: 'c1' });
  });

  it('使用者拒絕（tool-output-denied）：那一步是失敗，結果是給模型的原因；等確認時按停止的是「已停止」，不算失敗', () => {
    const denied = new Translator();
    denied.declineReason = '使用者拒絕了這個操作，沒有執行';
    expect(denied.push({ type: 'tool-output-denied', payload: { toolCallId: 'c1' } })).toEqual([
      { type: 'toolResult', toolCallId: 'c1', result: '使用者拒絕了這個操作，沒有執行', isError: true },
    ]);
    const stopped = new Translator();
    stopped.declineReason = '使用者已停止';
    expect(stopped.push({ type: 'tool-output-denied', payload: { toolCallId: 'c1' } })).toEqual([
      { type: 'toolResult', toolCallId: 'c1', result: { stopped: true, note: '使用者已停止' }, isError: false },
    ]);
  });
});
