/**
 * The connect snippets are commands a person pastes into a shell or a config
 * file. Whatever path the CLI lives at (spaces, quotes, non-ASCII), each must
 * come back as exactly that path: a wrong quote is a command that fails on
 * someone's machine with nothing on screen to say why.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import { cursorInstallLink, gooseInstallLink, harnessPanel, HARNESSES, shellLine, shellWord, vscodeInstallLink, type ConnectContext } from './harnesses';

const ctx = (binary: string): ConnectContext => ({ command: [binary, 'inbox', 'mcp'], mcpUrl: 'http://127.0.0.1:52817/mcp', platform: 'mac' });

describe('connect snippets', () => {
  test.skipIf(process.platform === 'win32')('a quoted word reads back as the same word in a POSIX shell, for any text', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 40, unit: 'grapheme' }).filter((s) => !s.includes('\0')), (word) => {
        const out = spawnSync('/bin/sh', ['-c', `printf '%s' ${shellWord(word)}`], { encoding: 'utf8' });
        expect(out.stdout).toBe(word);
      }),
      { numRuns: 60 },
    );
  });

  test.skipIf(process.platform === 'win32')('a word a shell would expand to a home folder reads back as itself', () => {
    for (const word of ['~', '~/bin/plannotator', '~root', 'a=~/x']) {
      const out = spawnSync('/bin/sh', ['-c', `printf '%s' ${shellWord(word)}`], { encoding: 'utf8' });
      expect(out.stdout).toBe(word);
    }
  });

  test('a path with spaces stays one word in every command line', () => {
    expect(shellLine(['/Users/a b/.local/bin/plannotator', 'inbox', 'mcp'])).toBe("'/Users/a b/.local/bin/plannotator' inbox mcp");
  });

  test('the install links carry the exact command and arguments', () => {
    const binary = '/Users/a b/.local/bin/plannotator';
    const cursor = new URL(cursorInstallLink(ctx(binary)));
    expect(cursor.searchParams.get('name')).toBe('plannotator-inbox');
    expect(JSON.parse(Buffer.from(cursor.searchParams.get('config')!, 'base64').toString('utf8'))).toEqual({ command: binary, args: ['inbox', 'mcp'] });
    const vscode = vscodeInstallLink(ctx(binary));
    expect(JSON.parse(decodeURIComponent(vscode.slice('vscode:mcp/install?'.length)))).toEqual({ name: 'plannotator-inbox', type: 'stdio', command: binary, args: ['inbox', 'mcp'] });
    const goose = new URL(gooseInstallLink(ctx(binary)));
    expect(goose.searchParams.get('cmd')).toBe(binary);
    expect(goose.searchParams.getAll('arg')).toEqual(['inbox', 'mcp']);
  });

  // After NonoElRobot's fork (c6a02a0): the settings.json entry, never `qwen mcp add` (it writes the other servers' ${VAR} values out).
  test('the Qwen Code panel gives the settings.json entry with the stdio command, and no qwen mcp add', () => {
    const panel = harnessPanel('qwen', ctx('/Users/a b/.local/bin/plannotator'));
    const entry = panel.artefacts[0];
    expect(entry?.kind).toBe('code');
    if (entry?.kind === 'code') {
      expect(JSON.parse(entry.text)).toEqual({ mcpServers: { 'plannotator-inbox': { command: '/Users/a b/.local/bin/plannotator', args: ['inbox', 'mcp'] } } });
    }
    expect(JSON.stringify(panel)).not.toContain('qwen mcp add');
  });

  // Devin CLI 3000.3 and later (and Devin Desktop's Devin Local) read MCP servers from mcp_config.json, not config.json.
  test("the Devin panel's by-hand entry names the file Devin reads MCP servers from, on each platform", () => {
    const by = (platform: ConnectContext['platform']) => harnessPanel('windsurf', { ...ctx('/opt/plannotator'), platform }).another;
    expect(by('mac')?.body).toMatchObject({ kind: 'code', label: '~/.config/devin/mcp_config.json' });
    expect(by('windows')?.body).toMatchObject({ kind: 'code', label: '%APPDATA%\\devin\\mcp_config.json' });
  });

  // Over MCP the Inbox cannot tell DSH sessions apart (DSH strips DSH_* from MCP servers), and a reply never wakes one.
  test('the DeepSeek Harness panel installs Plannotator\'s plugin and never offers the MCP command', () => {
    expect(HARNESSES.some((h) => h.id === 'dsh' && h.label === 'DeepSeek Harness')).toBe(true);
    const panel = harnessPanel('dsh', ctx('/opt/plannotator'));
    const text = JSON.stringify(panel);
    expect(panel.artefacts[0]).toEqual({ kind: 'code', text: 'dsh plugin --profile <profile> add @plannotator/dsh' });
    expect(text).not.toContain('inbox mcp');
    expect(text).not.toContain('/opt/plannotator');
  });

  test("the Cline panel installs Plannotator's plugin first, and keeps the MCP server for the extension's Legacy version", () => {
    expect(HARNESSES.some((h) => h.id === 'cline' && h.label === 'Cline')).toBe(true);
    const panel = harnessPanel('cline', ctx('/opt/plannotator'));
    expect(panel.artefacts[0]).toEqual({ kind: 'code', text: 'cline plugin install npm:@plannotator/cline' });
    const another = JSON.stringify(panel.another);
    expect(another).toContain('mcpServers');
    expect(another).toContain('/opt/plannotator');
  });

  test("the Hermes Agent panel installs Plannotator's plugin and lets it start a turn with the reply, as two commands", () => {
    expect(HARNESSES.some((h) => h.id === 'hermes' && h.label === 'Hermes Agent')).toBe(true);
    expect(harnessPanel('hermes', ctx('/opt/plannotator')).artefacts).toEqual([
      { kind: 'code', text: 'hermes plugins install backnotprop/plannotator/apps/hermes-plugin --enable' },
      { kind: 'code', text: 'hermes config set plugins.entries.plannotator.allow_gateway_injection true' },
    ]);
  });

  test("the Grok Build panel adds the server with grok mcp add, and its config.toml entry parses back to the exact command", () => {
    const binary = 'C:\\Users\\Ada "N" Novak\\plannotator.exe';
    const panel = harnessPanel('grok', ctx(binary));
    expect(panel.artefacts[0]).toEqual({ kind: 'code', text: `grok mcp add plannotator-inbox -- ${shellLine([binary, 'inbox', 'mcp'])}` });
    const body = panel.another?.body;
    expect(body).toMatchObject({ kind: 'code', label: '~/.grok/config.toml' });
    const parsed = Bun.TOML.parse(body && body.kind === 'code' ? body.text : '') as { mcp_servers: Record<string, unknown> };
    expect(parsed.mcp_servers['plannotator-inbox']).toEqual({ command: binary, args: ['inbox', 'mcp'] });
  });

  test('every harness has a panel, and every JSON snippet parses', () => {
    for (const harness of HARNESSES) {
      const panel = harnessPanel(harness.id, ctx('/opt/plannotator'));
      expect(panel.artefacts.length).toBeGreaterThan(0);
      for (const artefact of [...panel.artefacts, ...(panel.another?.body ? [panel.another.body] : [])]) {
        if (artefact.kind === 'code' && artefact.text.trimStart().startsWith('{')) expect(() => JSON.parse(artefact.text)).not.toThrow();
      }
    }
  });
});
