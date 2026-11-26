import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger, redact, rotateIfNeeded } from './logger.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'logger-test-'));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('redact 遮掉敏感內容', () => {
  it.each([
    ['Anthropic Key', 'key is sk-ant-api03-ABCDEFGHIJKLMNOP1234', 'sk-ant-api03-ABCDEFGHIJKLMNOP1234'],
    ['OpenAI Key', 'sk-proj-abcdefghijklmnop', 'abcdefghijklmnop'],
    ['Google Key', 'AIzaSyD-abcdefghijklmnopqrstuvwxyz12', 'abcdefghijklmnopqrstuvwxyz12'],
    ['GitHub Token', 'ghp_abcdefghijklmnopqrstuv', 'abcdefghijklmnopqrstuv'],
    ['Bearer', 'Authorization: Bearer abc.def.ghi-jkl', 'abc.def.ghi-jkl'],
    ['JSON 欄位', '{"apiKey":"my-secret-value"}', 'my-secret-value'],
    ['等號', 'token=xyz123456', 'xyz123456'],
  ])('%s', (_name, input, secret) => {
    const out = redact(input);
    expect(out).not.toContain(secret);
    expect(out).toContain('已遮掉');
  });

  it('一般文字不會被改', () => {
    expect(redact('Agent 已重新啟動，pid 1234')).toBe('Agent 已重新啟動，pid 1234');
  });
});

describe('日誌檔', () => {
  it('每一行是一筆 JSON，Key 會被遮掉', () => {
    const d = tmp();
    dirs.push(d);
    const log = createLogger(d, 'main');
    log.error('錯誤', { detail: 'request failed with key sk-ant-api03-SECRETSECRETSECRET' });
    const line = fs.readFileSync(log.file, 'utf8').trim();
    const obj = JSON.parse(line);
    expect(obj.level).toBe('error');
    expect(obj.event).toBe('錯誤');
    expect(line).not.toContain('SECRETSECRETSECRET');
  });

  it('超過大小就輪替，最多保留 5 份', () => {
    const d = tmp();
    dirs.push(d);
    const log = createLogger(d, 'agent', { maxBytes: 200, maxFiles: 5 });
    for (let i = 0; i < 100; i++) log.info('一筆比較長的日誌，用來測試輪替', { i });
    const files = fs.readdirSync(d).sort();
    expect(files).toEqual(['agent.1.log', 'agent.2.log', 'agent.3.log', 'agent.4.log', 'agent.log']);
    // 最新的一筆在 agent.log
    expect(fs.readFileSync(path.join(d, 'agent.log'), 'utf8')).toContain('"i":99');
  });

  it('檔案沒超過大小時不輪替', () => {
    const d = tmp();
    dirs.push(d);
    const f = path.join(d, 'main.log');
    fs.writeFileSync(f, 'x');
    expect(rotateIfNeeded(f, 100)).toBe(false);
    expect(fs.existsSync(path.join(d, 'main.1.log'))).toBe(false);
  });
});
