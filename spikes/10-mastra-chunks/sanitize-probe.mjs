// 實驗：用 AI SDK middleware 在錯誤進到 Mastra 之前清掉（Key 不會被存進資料庫）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Agent } from '@mastra/core/agent'; import { ModelRouterLanguageModel } from '@mastra/core/llm';
import { noopLogger } from '@mastra/core/logger'; import { Memory } from '@mastra/memory'; import { LibSQLStore } from '@mastra/libsql';
import { wrapLanguageModel, APICallError } from 'ai';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.ts';
const KEY='leaky-key-8842';
const llm = await startFakeLlm({ key: 'right' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'san-'));
const memory = new Memory({ storage: new LibSQLStore({ id:'s', url:'file:'+path.join(dir,'a.db').split(path.sep).join('/') }) });
const clean = (e) => APICallError.isInstance(e) ? new APICallError({ message: String(e.message).split(KEY).join('[已遮掉]'), url: '', requestBodyValues: {}, statusCode: e.statusCode, isRetryable: e.isRetryable }) : e;
const base = new ModelRouterLanguageModel({ id:'custom/fake-model', url: llm.url, apiKey: KEY });
console.log('spec', base.specificationVersion);
const model = wrapLanguageModel({ model: base, middleware: {
  wrapStream: async ({ doStream }) => { try { const r = await doStream(); return { ...r, stream: r.stream.pipeThrough(new TransformStream({ transform(p, c) { c.enqueue(p.type==='error' ? { ...p, error: clean(p.error) } : p); } })) }; } catch (e) { throw clean(e); } },
  wrapGenerate: async ({ doGenerate }) => { try { return await doGenerate(); } catch (e) { throw clean(e); } },
}});
const agent = new Agent({ id:'a', name:'a', instructions:'x', model, memory }); agent.__setLogger(noopLogger);
const s = await agent.stream('hi', { memory: { thread:'t1', resource:'r' } });
const types=[]; let err; for await (const c of s.fullStream) { types.push(c.type); if (c.type==='error') err=c.payload.error; }
console.log(types.join(' '), '| err', err?.statusCode, err?.message);
const s2 = new Agent({ id:'b', name:'b', instructions:'x', model: wrapLanguageModel({ model: new ModelRouterLanguageModel({ id:'custom/fake-model', url: llm.url, apiKey:'right' }), middleware:{} }), memory });
s2.__setLogger(noopLogger); const o2 = await s2.stream('hi', { memory:{thread:'t2',resource:'r'} }); let txt=''; for await (const c of o2.fullStream) if(c.type==='text-delta') txt+=c.payload.text; console.log('normal ok:', txt);
await llm.close();
for (const f of fs.readdirSync(dir)) console.log(f, 'contains key:', fs.readFileSync(path.join(dir,f)).includes(KEY));
