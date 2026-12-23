// 提問同步到每個視窗（2026-11-30 使用者回報：主視窗送的提問，懸浮球小面板看不到）
import { describe, expect, it } from 'vitest';
import type { LiveRun } from './state';
import { storedStep, waitingOf, withSent } from './runs';

const sent = { runId: 'r1', threadId: 't1', text: '幫我整理報價單' };
const started: LiveRun = {
  runId: 'r1',
  threadId: 't1',
  userText: '',
  sentAt: 100,
  queued: false,
  started: true,
  answer: '好',
  parts: [],
  toolSteps: 0,
  provider: 'p',
  model: 'm',
};

describe('withSent', () => {
  it('還沒有這次回答：建立一個有提問文字的', () => {
    const rs = withSent([], sent, 200);
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({
      runId: 'r1',
      threadId: 't1',
      userText: '幫我整理報價單',
      sentAt: 200,
      started: false,
    });
  });

  it('「開始」事件先到（另一個視窗）：補上提問，回答的內容不動', () => {
    const rs = withSent([started], sent, 300);
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({
      userText: '幫我整理報價單',
      sentAt: 300,
      started: true,
      answer: '好',
      provider: 'p',
    });
  });

  it('收到兩次（chat.live 補上時又收到一次）：不重複、提問和送出時間都不變（04-1：任務卡不打字時不會被空字串蓋掉）', () => {
    const once = withSent([], { ...sent, text: '執行「週報」' }, 200);
    const twice = withSent(once, { ...sent, text: '' }, 900);
    expect(twice).toHaveLength(1);
    expect(twice[0]).toMatchObject({ userText: '執行「週報」', sentAt: 200 });
  });

  it('附件一起帶過來；別的回答不受影響', () => {
    const other = { ...started, runId: 'r0' };
    const att = [{ name: 'a.pdf', kind: 'pdf' as const, file: 'a.pdf', path: 'C:/x/a.pdf' }];
    const rs = withSent([other], { ...sent, attachments: att }, 200);
    expect(rs).toHaveLength(2);
    expect(rs[0]).toBe(other);
    expect(rs[1]!.attachments).toEqual(att);
  });

  it('「有附件讀不到」比提問先到（另一個視窗）：補上附件時標上原因', () => {
    const att = [
      { name: 'a.pdf', kind: 'pdf' as const, file: '1-0-a.pdf', path: 'C:/x/a.pdf' },
      { name: 'b.txt', kind: 'text' as const, file: '1-1-b.txt', path: 'C:/x/b.txt' },
    ];
    const bad = { ...started, unreadable: [{ file: '1-0-a.pdf', reason: '有密碼' }] };
    const rs = withSent([bad], { ...sent, attachments: att }, 200);
    expect(rs[0]!.attachments).toEqual([{ ...att[0], unreadable: '有密碼' }, att[1]]);
  });

  it('App 重開後補上的暫停中回答（2026-12-15）：暫停前存好的內容放在前面，秒數、確認的決定照存好的；收到兩次不重複', () => {
    const stored = {
      parts: [
        { type: 'reasoning' as const, text: '想一下' },
        { type: 'tool' as const, toolCallId: 'c1', toolName: 'ping', args: {}, result: { pong: true } },
        { type: 'tool' as const, toolCallId: 'c2', toolName: 'moveFiles', args: {}, result: { ok: 1 } },
        { type: 'text' as const, text: '接著做' },
      ],
      timing: { thinkSecs: [3], steps: { c1: { sec: 1.5 }, c2: { sec: 4, decided: 'allow' as const } } },
    };
    const s = { ...sent, at: '2026-12-15T01:00:00.000Z', taskCard: { id: 'task-1', name: '新聞', prompt: '附上連結' } };
    const once = withSent([], { ...s, stored }, 900);
    const twice = withSent(once, { ...s, stored }, 950);
    expect(twice).toHaveLength(1);
    const r = twice[0]!;
    expect(r).toMatchObject({ sentAt: Date.parse(s.at), taskCard: s.taskCard, answer: '接著做', toolSteps: 2 });
    expect(r.parts).toEqual([
      { kind: 'reasoning', text: '想一下', from: 0, to: 3000 },
      {
        kind: 'tools',
        steps: [
          { toolCallId: 'c1', toolName: 'ping', args: {}, result: { pong: true }, state: 'ok', from: 0, to: 1500 },
          {
            toolCallId: 'c2',
            toolName: 'moveFiles',
            args: {},
            result: { ok: 1 },
            state: 'ok',
            from: 0,
            to: 4000,
            approval: { reason: '', decided: 'allow' },
          },
        ],
      },
      { kind: 'text', text: '接著做' },
    ]);
    // 事件先到（等確認的那一步）：存好的內容放在前面，前後的工具步驟合成一組
    const wait = { toolCallId: 'c3', toolName: 'mkdir', args: {}, state: 'wait' as const, from: 5 };
    const noText = { ...stored, parts: stored.parts.slice(0, 3) };
    const early = withSent(
      [{ ...started, answer: '', parts: [{ kind: 'tools', steps: [wait] }] }],
      { ...s, stored: noText },
      900,
    );
    expect(early[0]!.parts).toHaveLength(2);
    expect(early[0]!.parts[1]).toMatchObject({
      kind: 'tools',
      steps: [{ toolCallId: 'c1' }, { toolCallId: 'c2' }, wait],
    });
  });
});

describe('storedStep：存好的工具步驟（存好的回答、App 重開後補上的暫停中回答共用，06-10）', () => {
  const tool = { type: 'tool' as const, toolCallId: 'c1', toolName: 'mastra_workspace_write_file', args: {} };
  it('狀態、確認的決定、檔案、圖片照存好的；0 秒也是秒數', () => {
    const img = [{ name: 'a.png', kind: 'image' as const, file: 'a.png' }];
    const r = storedStep(
      { ...tool, result: 'ok', files: ['C:/f/a.txt'], images: img },
      {
        steps: { c1: { sec: 0, decided: 'allow' } },
      },
    );
    expect(r).toEqual({
      step: {
        toolCallId: 'c1',
        toolName: 'mastra_workspace_write_file',
        args: {},
        result: 'ok',
        state: 'ok',
        approval: { reason: '', decided: 'allow' },
        files: ['C:/f/a.txt'],
        images: img,
      },
      sec: 0,
    });
  });
  it('停止的、失敗的', () => {
    expect(storedStep({ ...tool, result: { stopped: true } }, undefined).step.state).toBe('stop');
    expect(storedStep(tool, { steps: { c1: { stopped: true } } }).step.state).toBe('stop');
    expect(storedStep({ ...tool, isError: true }, undefined).step.state).toBe('bad');
  });
  it('在卡片上拒絕、取消的：重開對話後還是失敗（跟進行中一樣，全面檢查 38b）', () => {
    const cancel = { ...tool, toolName: 'createTask', result: '使用者在確認卡上按了取消，任務沒有建立。' };
    expect(storedStep(cancel, { steps: { c1: { decided: 'deny' } } }).step.state).toBe('bad');
    expect(storedStep(cancel, { steps: { c1: { decided: 'allow' } } }).step.state).toBe('ok');
  });
});

describe('waitingOf：側欄看得出在等你的對話（全面檢查）', () => {
  const step = (state: 'wait' | 'run', approval?: { reason: string; login?: never; input?: never }) => ({
    toolCallId: 'c1',
    toolName: 'deleteFiles',
    args: {},
    state,
    from: 0,
    ...(approval ? { approval } : {}),
  });
  it('等確認的寫卡片的標題；在跑、結束的不算', () => {
    const rs: LiveRun[] = [
      {
        ...started,
        runId: 'a',
        threadId: 't1',
        parts: [{ kind: 'tools', steps: [step('wait', { reason: '刪除 12 個項目' })] }],
      },
      { ...started, runId: 'b', threadId: 't2', parts: [{ kind: 'tools', steps: [step('run')] }] },
      {
        ...started,
        runId: 'c',
        threadId: 't3',
        finished: 'complete' as const,
        parts: [{ kind: 'tools', steps: [step('wait', { reason: 'x' })] }],
      },
    ];
    expect([...waitingOf(rs)]).toEqual([['t1', '等待你確認：刪除 12 個項目']]);
  });
});
