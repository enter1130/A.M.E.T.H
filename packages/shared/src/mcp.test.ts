// 「貼上 JSON」的解析（07 §7.2）
import { describe, expect, it } from 'vitest';
import { parseMcpConfig, parseMcpJson } from './mcp.js';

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

  it('只有伺服器那一層、單一伺服器', () => {
    expect(parseMcpJson('{"fs": {"command": "node", "args": ["a.js"]}}')).toMatchObject({
      ok: true,
      servers: [{ name: 'fs', command: 'node' }],
    });
    expect(parseMcpJson('{"command": "uvx", "args": ["mcp-server-time"]}')).toMatchObject({
      ok: true,
      servers: [{ name: 'MCP 伺服器', command: 'uvx' }],
    });
  });

  it('格式錯誤、找不到伺服器', () => {
    expect(parseMcpJson('{不是 json')).toEqual({ ok: false, reason: '不是正確的 JSON' });
    expect(parseMcpJson('{"a": 1}')).toEqual({ ok: false, reason: '找不到伺服器設定（需要 command 或 url）' });
  });
});
