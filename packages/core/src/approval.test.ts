// 執行前的確認（09 §21）：要不要問（Mastra 的 requireToolApproval）、一律允許、預先允許；確認卡的內容
import { describe, expect, it } from 'vitest';
import type { Describe } from '@projecta/tools';
import {
  afterExternal,
  approvalCard,
  askCard,
  Confirmations,
  describeWith,
  EXTERNAL_DRAFT_NOTE,
  EXTERNAL_NOTE,
  toolGuard,
} from './approval.js';
import { memoryThreads } from './testing/memory-threads.js';

/** 搬移是需確認、刪除是危險，其他不問 */
const describeTool: Describe = (toolName) =>
  toolName === 'moveFiles'
    ? { level: 'confirm', reason: '搬移' }
    : toolName === 'deleteFiles'
      ? { level: 'danger', reason: '刪除' }
      : undefined;
const gate = (c: Confirmations, threadId = 't', allow: string[] = []) => {
  const g = c.gate(threadId, allow, describeTool);
  return (toolName: string) => g({ toolName, args: {} });
};

describe('要不要問', () => {
  it('安全（沒有說明）不問；需確認、危險要問', async () => {
    const ask = gate(new Confirmations(memoryThreads()));
    expect(await ask('readDocument')).toBe(false);
    expect(await ask('moveFiles')).toBe(true);
    expect(await ask('deleteFiles')).toBe(true);
  });

  it('需確認等級按過「一律允許」：這個對話之後不問，別的對話照問；存在對話的 metadata（全面檢查 08C-26）', async () => {
    const threads = memoryThreads(['t', 'other']);
    await new Confirmations(threads).remember('t', 'moveFiles');
    expect((await threads.getThreadById({ threadId: 't' }))?.metadata).toEqual({ allowAlways: ['moveFiles'] });
    // 重新建一個（Agent 重新啟動）：照樣記得
    const c = new Confirmations(threads);
    expect(await gate(c)('moveFiles')).toBe(false);
    expect(await gate(c, 'other')('moveFiles')).toBe(true);
    // 同一個工具按兩次不重複記；其他 metadata 不動
    await threads.updateThread({ id: 't', title: '', metadata: { preview: '你好', allowAlways: ['moveFiles'] } });
    await c.remember('t', 'moveFiles');
    await c.remember('t', 'mastra_workspace_mkdir');
    expect((await threads.getThreadById({ threadId: 't' }))?.metadata).toEqual({
      preview: '你好',
      allowAlways: ['moveFiles', 'mastra_workspace_mkdir'],
    });
  });

  it('危險等級每次都問：就算記了「一律允許」、在任務的預先允許裡', async () => {
    const c = new Confirmations(memoryThreads());
    await c.remember('t', 'deleteFiles');
    expect(await gate(c, 't', ['deleteFiles'])('deleteFiles')).toBe(true);
  });

  it('預先允許（任務執行，09 §19 決定 ③）：需確認等級、在裡面的不問；不在裡面的照問', async () => {
    const c = new Confirmations(memoryThreads());
    expect(await gate(c, 't', ['moveFiles'])('moveFiles')).toBe(false);
    expect(await gate(c, 't', ['mastra_workspace_write_file'])('moveFiles')).toBe(true);
  });

  it('預先允許 MCP 工具（09 §34）：用說明給的 allowKey 比對，不用 Agent 裡的工具名稱', async () => {
    const mcp: Describe = () => ({ level: 'confirm', reason: 'GitHub：create_issue', allowKey: 'mcp:s1/create_issue' });
    const g = (allow: string[]) =>
      new Confirmations(memoryThreads()).gate('t', allow, mcp)({ toolName: 'github_create_issue', args: {} });
    expect(await g(['mcp:s1/create_issue'])).toBe(false);
    expect(await g(['github_create_issue'])).toBe(true);
    expect(await g(['mcp:s2/create_issue'])).toBe(true);
  });
});

describe('讀過外部內容之後（UI-27、技術驗證 97）', () => {
  it('讀過：需確認的改成危險、卡上說原因；一律允許這次不算；危險、不問的不變', async () => {
    let read = false;
    const d = afterExternal(describeTool, () => read);
    expect(await d('moveFiles', {})).toEqual({ level: 'confirm', reason: '搬移' });
    read = true;
    expect(await d('moveFiles', {})).toEqual({ level: 'danger', reason: '搬移', note: EXTERNAL_NOTE });
    expect(await d('deleteFiles', {})).toEqual({ level: 'danger', reason: '刪除' });
    expect(await d('readDocument', {})).toBeUndefined();
    const c = new Confirmations(memoryThreads());
    await c.remember('t', 'moveFiles');
    expect(await c.gate('t', [], d)({ toolName: 'moveFiles', args: {} })).toBe(true);
    read = false;
    expect(await c.gate('t', [], d)({ toolName: 'moveFiles', args: {} })).toBe(false);
  });

  it('任務打開的工具：讀過也不改成危險，照樣不問（UI-41）', async () => {
    const d = afterExternal(describeTool, () => true, ['moveFiles']);
    expect(await d('moveFiles', {})).toEqual({ level: 'confirm', reason: '搬移' });
    expect(
      await new Confirmations(memoryThreads()).gate('t', ['moveFiles'], d)({ toolName: 'moveFiles', args: {} }),
    ).toBe(false);
  });
});

describe('確認卡的內容', () => {
  it('好幾種工具的說明：照順序，第一個認得的算', async () => {
    const d = describeWith([() => undefined, describeTool, () => ({ level: 'danger', reason: '不會到這裡' })]);
    expect(await d('moveFiles', {})).toEqual({ level: 'confirm', reason: '搬移' });
    expect(await describeWith([describeTool])('readDocument', {})).toBeUndefined();
  });

  it('執行前的確認：等級、標題從工具呼叫算；要顯示的參數另外給的用那個；算不出來的當成危險', () => {
    const call = { toolName: 'deleteTask', args: { id: 'r1' } };
    expect(askCard({ level: 'danger', reason: '刪除提醒「開會」', warn: '刪除每次都會問' }, call)).toEqual({
      toolName: 'deleteTask',
      args: { id: 'r1' },
      reason: '刪除提醒「開會」',
      level: 'danger',
      warn: '刪除每次都會問',
    });
    expect(askCard({ level: 'danger', reason: 'x', args: { id: 'r1', name: '開會' } }, call).args).toEqual({
      id: 'r1',
      name: '開會',
    });
    // 算不出來：標題用工具的中文名稱、MCP 工具用工具名稱（全面檢查 08C-9）
    expect(askCard(undefined, call)).toEqual({ ...call, reason: '刪除任務', level: 'danger' });
    expect(askCard(undefined, { toolName: 'hr_salary' }).reason).toBe('hr_salary');
    // 讀過外部內容的卡帶著原因（UI-27）；要做什麼照說明給的（UI-33）
    expect(askCard({ level: 'danger', reason: 'x', note: EXTERNAL_NOTE }, call).note).toBe(EXTERNAL_NOTE);
    const show = { kind: 'items' as const, items: [{ name: 'a.txt', sub: '文件' }] };
    expect(askCard({ level: 'confirm', reason: 'x', show }, call).show).toEqual(show);
  });

  it('工具執行中的卡：讀過外部內容後，可以改內容的卡說原因（UI-33）；登入、填資料的不說', () => {
    const card = { toolName: 'createTask', args: {}, level: 'danger', reason: '新增任務「x」' };
    expect(approvalCard(card, {}, true).note).toBe(EXTERNAL_DRAFT_NOTE);
    expect(approvalCard(card, {}, false).note).toBeUndefined();
    expect(approvalCard({ ...card, level: 'input' }, {}, true).note).toBeUndefined();
  });

  it('工具執行中的卡：從暫停時存的內容取（登入、填資料的也帶著）；沒寫等級的當成危險', () => {
    const login = { serverId: 'hr', profileId: 'work', server: 'HR' };
    expect(
      approvalCard(
        { toolName: 'hr_salary', args: { n: 1 }, level: 'login', reason: 'HR 需要重新登入', login, keep: { x: 1 } },
        { toolName: 'hr_salary' },
        true,
      ),
    ).toEqual({ toolName: 'hr_salary', args: { n: 1 }, level: 'login', reason: 'HR 需要重新登入', login });
    expect(approvalCard(undefined, { toolName: 'x', args: { a: 1 } }, false)).toEqual({
      toolName: 'x',
      args: { a: 1 },
      reason: 'x',
      level: 'danger',
    });
  });
});

describe('按了停止之後的工具呼叫（Mastra 的 beforeToolCall）', () => {
  it('已經按了停止：不執行，結果是「使用者已停止」', () => {
    const ac = new AbortController();
    ac.abort();
    expect(toolGuard(ac.signal)()).toEqual({ proceed: false, output: { stopped: true, note: '使用者已停止' } });
  });

  it('還沒停止：照常執行', () => {
    expect(toolGuard(new AbortController().signal)()).toBeUndefined();
  });
});
