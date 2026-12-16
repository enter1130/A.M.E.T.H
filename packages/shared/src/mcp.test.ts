// 「貼上 JSON」的解析（07 §7.2）
import { describe, expect, it } from 'vitest';
import { MCP_ALL_TOOLS, mcpPermissionOf, parseMcpConfig, parseMcpJson } from './mcp.js';

describe('parseMcpJson', () => {
  it('Claude Desktop 的 mcpServers 格式：本機程式和網址；畫面只拿到機密的名稱', () => {
    const text = JSON.stringify({
      mcpServers: {
        github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'ghp_x' } },
        search: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer y' } },
      },
    });
    const r = parseMcpJson(text);
    expect(r).toEqual({
      ok: true,
      servers: [
        {
          name: 'github',
          type: 'local',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          secretNames: ['GITHUB_TOKEN'],
        },
        { name: 'search', type: 'url', url: 'https://example.com/mcp', secretNames: ['Authorization'] },
      ],
    });
    expect(JSON.stringify(r)).not.toContain('ghp_x');
    // 按「新增」時畫面自己取值
    const full = parseMcpConfig(text);
    expect(full.ok && full.servers.map((s) => s.secrets)).toEqual([
      { GITHUB_TOKEN: 'ghp_x' },
      { Authorization: 'Bearer y' },
    ]);
  });

  it('網址可以寫 type "http" / "sse"、本機程式可以寫 "stdio"（Claude Code 的寫法）', () => {
    const r = parseMcpJson(
      JSON.stringify({
        mcpServers: {
          a: { type: 'stdio', command: 'uvx', args: ['t'] },
          b: { type: 'sse', url: 'http://localhost:8000/sse' },
        },
      }),
    );
    expect(r).toMatchObject({
      ok: true,
      servers: [
        { name: 'a', type: 'local' },
        { name: 'b', type: 'url' },
      ],
    });
  });

  it('只收 {"mcpServers": {...}}：單一伺服器、沒有外層、servers 都不收（2026-12-03 使用者決定）', () => {
    const fmt = { ok: false, reason: '格式要是 {"mcpServers": {"名稱": {…}}}' };
    expect(parseMcpJson('{"command": "uvx", "args": ["mcp-server-time"]}')).toEqual(fmt);
    expect(parseMcpJson('{"fs": {"command": "node"}}')).toEqual(fmt);
    expect(parseMcpJson('{"servers": {"fs": {"command": "node"}}}')).toEqual(fmt);
    // 使用者回報的那段：單一伺服器、多了 name 和 type "local"
    expect(parseMcpJson('{"name": "rba", "type": "local", "command": "C:\\\\x\\\\rba-mcp.exe", "args": []}')).toEqual(
      fmt,
    );
    expect(parseMcpJson('{"mcpServers": {"a": {"command": "x"}}, "globalShortcut": "x"}')).toEqual({
      ok: false,
      reason: '格式要是 {"mcpServers": {"名稱": {…}}}；不認得最外層的 globalShortcut',
    });
    expect(parseMcpJson('{"mcpServers": {}}')).toEqual({ ok: false, reason: 'mcpServers 裡沒有伺服器' });
  });

  it('每個伺服器嚴格檢查：不認得的欄位、值不對都整份不收，訊息指出是哪一個', () => {
    const one = (v: unknown) => parseMcpJson(JSON.stringify({ mcpServers: { rba: v } }));
    const no = (reason: string) => ({ ok: false, reason: '「rba」：' + reason });
    expect(one({ type: 'local', command: 'x' })).toEqual(no('type 只能是 "stdio"'));
    expect(one({ command: 'x', disabled: false, autoApprove: [] })).toEqual(no('不認得的欄位 disabled、autoApprove'));
    expect(one({ command: 'x', url: 'https://a' })).toEqual(
      no('要有 command（本機程式）或 url（網址），而且只能有一個'),
    );
    expect(one({ args: [] })).toEqual(no('要有 command（本機程式）或 url（網址），而且只能有一個'));
    expect(one({ command: ' ' })).toEqual(no('command 要是文字'));
    expect(one({ command: 'x', args: ['a', 1] })).toEqual(no('args 要是文字的陣列，例如 ["-y", "套件名稱"]'));
    expect(one({ command: 'x', env: { A: 1 } })).toEqual(no('env 要是 {"名稱": "值"}'));
    expect(one({ url: 'ftp://a' })).toEqual(no('url 要是 http:// 或 https:// 開頭的網址'));
    expect(one({ url: 'https://a', type: 'streamable' })).toEqual(no('type 只能是 "http" 或 "sse"'));
    expect(one({ url: 'https://a', headers: { A: true } })).toEqual(no('headers 要是 {"名稱": "值"}'));
    expect(one('npx')).toEqual(no('要是 {…}'));
    // 好幾個錯：全部列出來
    const two = parseMcpJson(JSON.stringify({ mcpServers: { a: { command: 'x', name: 'a' }, b: { url: 'x' } } }));
    expect(two).toEqual({
      ok: false,
      reason: '「a」：不認得的欄位 name；「b」：url 要是 http:// 或 https:// 開頭的網址',
    });
  });

  it('格式錯誤', () => {
    expect(parseMcpJson('{不是 json')).toEqual({ ok: false, reason: '不是正確的 JSON' });
    expect(parseMcpJson('[1]')).toEqual({ ok: false, reason: '格式要是 {"mcpServers": {"名稱": {…}}}' });
  });
});

describe('mcpPermissionOf', () => {
  it('跟內建檔案工具重複的預設拒絕；「全部工具」不影響它；個別設定為準（UI-24，技術驗證 90）', () => {
    expect(mcpPermissionOf({}, 'write_file')).toBe('deny');
    expect(mcpPermissionOf({}, 'browser_click')).toBe('ask');
    expect(mcpPermissionOf({ [MCP_ALL_TOOLS]: 'allow' }, 'write_file')).toBe('deny');
    expect(mcpPermissionOf({ [MCP_ALL_TOOLS]: 'allow' }, 'browser_click')).toBe('allow');
    expect(mcpPermissionOf({ write_file: 'ask' }, 'write_file')).toBe('ask');
    expect(mcpPermissionOf({ write_file: 'allow' }, 'write_file')).toBe('allow');
  });
});
