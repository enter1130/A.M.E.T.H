// 執行前的確認（09 §21）：要不要問（Mastra 的 requireToolApproval）、一律允許、預先允許；確認卡的內容
import { describe, expect, it } from 'vitest';
import type { Describe } from '@projecta/tools';
import { approvalCard, askCard, Confirmations, describeWith, toolGuard } from './approval.js';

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
    const ask = gate(new Confirmations());
    expect(await ask('readDocument')).toBe(false);
    expect(await ask('moveFiles')).toBe(true);
    expect(await ask('deleteFiles')).toBe(true);
  });

  it('需確認等級按過「一律允許」：這個對話之後不問，別的對話照問；刪除對話就忘掉', async () => {
    const c = new Confirmations();
    c.remember('t', 'moveFiles');
    expect(await gate(c)('moveFiles')).toBe(false);
    expect(await gate(c, 'other')('moveFiles')).toBe(true);
    c.forgetThread('t');
    expect(await gate(c)('moveFiles')).toBe(true);
  });

  it('危險等級每次都問：就算記了「一律允許」、在任務的預先允許裡', async () => {
    const c = new Confirmations();
    c.remember('t', 'deleteFiles');
    expect(await gate(c, 't', ['deleteFiles'])('deleteFiles')).toBe(true);
  });

  it('預先允許（任務執行，09 §19 決定 ③）：需確認等級、在裡面的不問；不在裡面的照問', async () => {
    const c = new Confirmations();
    expect(await gate(c, 't', ['moveFiles'])('moveFiles')).toBe(false);
    expect(await gate(c, 't', ['mastra_workspace_write_file'])('moveFiles')).toBe(true);
  });
});

describe('確認卡的內容', () => {
  it('好幾種工具的說明：照順序，第一個認得的算', async () => {
    const d = describeWith([() => undefined, describeTool, () => ({ level: 'danger', reason: '不會到這裡' })]);
    expect(await d('moveFiles', {})).toEqual({ level: 'confirm', reason: '搬移' });
    expect(await describeWith([describeTool])('readDocument', {})).toBeUndefined();
  });

  it('執行前的確認：等級、標題從工具呼叫算；要顯示的參數另外給的用那個；算不出來的當成危險', () => {
    const call = { toolName: 'cancelReminder', args: { id: 'r1' } };
    expect(askCard({ level: 'confirm', reason: '取消提醒「開會」' }, call)).toEqual({
      toolName: 'cancelReminder',
      args: { id: 'r1' },
      reason: '取消提醒「開會」',
      level: 'confirm',
    });
    expect(askCard({ level: 'confirm', reason: 'x', args: { id: 'r1', text: '開會' } }, call).args).toEqual({
      id: 'r1',
      text: '開會',
    });
    expect(askCard(undefined, call)).toEqual({ ...call, reason: '', level: 'danger' });
  });

  it('工具執行中的卡：從暫停時存的內容取（驗證身分、填資料的也帶著）；沒寫等級的當成危險', () => {
    const login = { serverId: 'hr', profileId: 'work', server: 'HR' };
    expect(
      approvalCard(
        { toolName: 'hr_salary', args: { n: 1 }, level: 'login', reason: 'HR 需要重新驗證身分', login, keep: { x: 1 } },
        { toolName: 'hr_salary' },
      ),
    ).toEqual({ toolName: 'hr_salary', args: { n: 1 }, level: 'login', reason: 'HR 需要重新驗證身分', login });
    expect(approvalCard(undefined, { toolName: 'x', args: { a: 1 } })).toEqual({
      toolName: 'x',
      args: { a: 1 },
      reason: '',
      level: 'danger',
    });
  });
});

describe('不能執行的工具呼叫（Mastra 的 beforeToolCall）', () => {
  const describeMove: Describe = (name) => (name === 'moveFiles' ? { level: 'confirm', reason: '搬移' } : undefined);
  // hook 拿到的 context：接回時 resumeData、suspendPayload 直接在上面（技術驗證 66 之 15）
  const resumed = (decision: string, card: unknown) => ({ resumeData: { decision }, suspendPayload: card });
  const call = (signal: AbortSignal, toolName: string, context: unknown) =>
    toolGuard(signal, describeMove)({ toolName, input: {}, context });
  const live = new AbortController().signal;

  it('已經按了停止：不執行，結果是「使用者已停止」', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await call(ac.signal, 'readFiles', {})).toEqual({
      proceed: false,
      output: { stopped: true, note: '使用者已停止' },
    });
  });

  it('一般的工具呼叫、允許過的：照常執行', async () => {
    expect(await call(live, 'moveFiles', {})).toBeUndefined();
    expect(await call(live, 'moveFiles', resumed('allow', { level: 'confirm' }))).toBeUndefined();
  });

  it('舊版留下的確認卡（工具裡的 suspend）按拒絕：執行前確認的工具不執行，原因交給模型', async () => {
    const denied = { proceed: false, output: '使用者拒絕了這個操作，沒有執行' };
    expect(await call(live, 'moveFiles', resumed('deny', { level: 'confirm' }))).toEqual(denied);
    // 舊的危險等級（刪除）存的也是 danger，沒寫等級的一樣
    expect(await call(live, 'moveFiles', resumed('deny', { level: 'danger' }))).toEqual(denied);
    expect(await call(live, 'moveFiles', resumed('deny', {}))).toEqual(denied);
  });

  it('工具自己處理回覆的卡按取消：照常執行（新增 Skill、建立任務；驗證身分、填資料）', async () => {
    expect(await call(live, 'createTask', resumed('deny', { level: 'danger' }))).toBeUndefined();
    expect(await call(live, 'moveFiles', resumed('deny', { level: 'login' }))).toBeUndefined();
    expect(await call(live, 'moveFiles', resumed('deny', { level: 'input' }))).toBeUndefined();
  });
});
