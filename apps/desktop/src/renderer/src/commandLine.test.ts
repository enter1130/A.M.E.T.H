// 「指令」欄的一行字 ↔ 指令＋參數
import { describe, expect, it } from 'vitest';
import { joinCommand, splitCommand } from './commandLine';

describe('指令欄', () => {
  it('接成一行再切開是同一組：空白、空的、雙引號、結尾反斜線、JSON 都不會壞', () => {
    for (const c of [
      { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
      { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\my tools\\', '--name', '', 'C:\\dir\\'] },
      { command: 'node', args: ['-e', 'console.log("a b")', '--x="1 2"', '{"a": 1, "b": ""}', '"', '""', ' '] },
      { command: 'uvx', args: [] },
    ]) {
      expect(splitCommand(joinCommand(c.command, c.args))).toEqual(c);
    }
    expect(joinCommand('node', ['a b', '', 'say "hi"'])).toBe('node "a b" "" "say ""hi"""');
    expect(joinCommand()).toBe('');
  });

  it('使用者打的一行：前後、中間多的空白不算；雙引號可以只包一段（--name="a b"）', () => {
    expect(splitCommand('  npx   -y  @x/server ')).toEqual({ command: 'npx', args: ['-y', '@x/server'] });
    expect(splitCommand('node --name="a b" "C:\\my tools\\s.js"')).toEqual({
      command: 'node',
      args: ['--name=a b', 'C:\\my tools\\s.js'],
    });
    expect(splitCommand('')).toEqual({ command: '', args: [] });
  });
});
