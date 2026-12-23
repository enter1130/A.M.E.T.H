// 點開步驟看到的結果（04 §7 規則 6）：工具結果只在這裡截
import { describe, expect, it } from 'vitest';
import { allowedText, setMcpServers, setTaskNames, stepDesc, stepResult } from './toolText';

describe('stepResult', () => {
  it('沒有結果回 null；短的照原樣', () => {
    expect(stepResult('x', undefined)).toBeNull();
    expect(stepResult('x', 'ok')).toEqual({ text: 'ok' });
  });

  it('長文字截在 5,000 字，說明原本多長', () => {
    const r = stepResult('x', 'a'.repeat(6000));
    expect(r?.text).toHaveLength(5000);
    expect(r?.cut).toBe('已截斷：只顯示前 5,000 字（共 6,000 字）');
  });

  it('很多筆短資料（每一筆都不長）也截得到', () => {
    const r = stepResult('list', { files: Array.from({ length: 2000 }, (_, i) => `f${i}.txt`) });
    expect(r?.text).toHaveLength(5000);
    expect(r?.cut).toMatch(/^已截斷：只顯示前 5,000 字（共 [\d,]+ 字）$/);
  });

  it('讀文件只顯示內容本身', () => {
    expect(stepResult('readDocument', { content: '第一頁', page: 1 })).toEqual({ text: '第一頁' });
  });
});

describe('allowedText：按了允許之後那一步下面的結果小字', () => {
  it('一般確認卡：寫你的決定，那一步後來失敗也寫', () => {
    expect(allowedText('mastra_workspace_write_file', 'confirm', true)).toBe('已允許這一次');
    expect(allowedText('mastra_workspace_write_file', 'confirm', false)).toBe('已允許這一次');
  });

  it('新增、儲存、回答、登入：那一步做成了才寫', () => {
    expect(allowedText('createTask', 'confirm', true)).toBe('已新增');
    expect(allowedText('updateTask', 'confirm', true)).toBe('已儲存');
    expect(allowedText('skill_create', 'confirm', true)).toBe('已新增');
    expect(allowedText('mcp_x', 'input', true)).toBe('已回答');
    expect(allowedText('mcp_x', 'login', true)).toBe('已重新登入');
    for (const [name, card] of [
      ['createTask', 'confirm'],
      ['skill_create', 'confirm'],
      ['mcp_x', 'input'],
      ['mcp_x', 'login'],
    ] as const)
      expect(allowedText(name, card, false)).toBeNull();
  });
});

describe('stepDesc：MCP 工具那一步的說明（UI-36 ⑦）', () => {
  it('寫第一個參數；有圖片再加張數；內建、不認得的工具不寫參數', () => {
    setMcpServers([{ id: 's1', prefix: 'github', name: 'GitHub' }]);
    expect(stepDesc('github_list_issues', { repo: 'projectA', state: 'open' }, {})).toBe('repo: projectA');
    expect(stepDesc('github_search', { query: { q: 'x' } }, {})).toBe('query: {"q":"x"}');
    expect(
      stepDesc('github_shot', { url: 'a' }, { content: [{ type: 'image', data: '', mimeType: 'image/png' }] }),
    ).toBe('url: a · 1 張圖片');
    expect(stepDesc('other_tool', { repo: 'x' }, {})).toBe('');
  });
});

describe('stepDesc：修改、刪除任務是哪一筆（全面檢查）', () => {
  it('做成了寫工具回的名稱和時間；拒絕、還沒做成的照任務清單寫名稱；任務已經不在了不寫', () => {
    setTaskNames([{ id: 'task-1', name: '週報' }]);
    expect(stepDesc('deleteTask', { id: 'task-1' }, { ok: '已刪除', name: '週報', time: '每週五 16:00' })).toBe(
      '週報 · 每週五 16:00',
    );
    expect(stepDesc('deleteTask', { id: 'task-1' }, undefined)).toBe('週報');
    expect(stepDesc('updateTask', { id: 'task-1', name: '月報' }, undefined)).toBe('週報');
    expect(stepDesc('deleteTask', { id: 'task-9' }, undefined)).toBe('');
    expect(stepDesc('createTask', { name: '日報' }, undefined)).toBe('日報');
  });
});

describe('stepDesc：計算失敗的原因（08E-13）', () => {
  it('逾時、沒有回傳結果寫中文；程式本身的錯照原文；成功寫幾行程式', () => {
    const fail = (name: string, message: string) => ({ success: false, error: { name, message } });
    const code = { code: 'a\nb' };
    expect(stepDesc('execute_typescript', code, fail('TimeoutError', 'Code Mode execution timed out'), true)).toBe(
      '計算超過時間上限，停下來了',
    );
    expect(stepDesc('execute_typescript', code, fail('NoResultError', 'Program exited'), true)).toBe(
      '程式沒有回傳結果',
    );
    expect(stepDesc('execute_typescript', code, fail('ReferenceError', 'x is not defined'), true)).toBe(
      '程式出錯：x is not defined',
    );
    expect(stepDesc('execute_typescript', code, { success: true, result: 1 })).toBe('2 行程式');
  });
});
