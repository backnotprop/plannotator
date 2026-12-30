/**
 * "Connect an agent": one verified way to add the Inbox's MCP server per
 * harness, from each vendor's docs (read 2026-10-07), in the shape of the
 * Workspaces app's connect-an-agent sheet. Every
 * artefact names the stdio entry with the CLI's absolute path, which the
 * server reports (`mcp_command`), so apps started from the Dock that do not
 * see the shell PATH still find it. Pure.
 */

import { HERMES_APPLIES, HERMES_PLUGIN_INSTALL, HERMES_WAKE_GRANT_LINE } from '@plannotator/core/inbox-hermes';

export type HarnessId =
  | 'claude-code'
  | 'claude-app'
  | 'codex'
  | 'cursor'
  | 'vscode'
  | 'windsurf'
  | 'gemini'
  | 'antigravity'
  | 'qwen'
  | 'goose'
  | 'amp'
  | 'cline'
  | 'pi'
  | 'opencode'
  | 'dsh'
  | 'openclaw'
  | 'hermes'
  | 'zed'
  | 'kiro'
  | 'grok'
  | 'muse'
  | 'jetbrains'
  | 'other';

export interface Harness {
  id: HarnessId;
  label: string;
}

/** The picker's order (the research record's), Claude Code first. */
export const HARNESSES: readonly Harness[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'claude-app', label: 'Claude app' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'windsurf', label: 'Windsurf / Devin' },
  { id: 'gemini', label: 'Gemini CLI' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'qwen', label: 'Qwen Code' },
  { id: 'goose', label: 'Goose' },
  { id: 'amp', label: 'Amp' },
  { id: 'cline', label: 'Cline' },
  { id: 'pi', label: 'Pi' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'dsh', label: 'DeepSeek Harness' },
  { id: 'openclaw', label: 'OpenClaw' },
  { id: 'hermes', label: 'Hermes Agent' },
  { id: 'zed', label: 'Zed' },
  { id: 'kiro', label: 'Kiro' },
  { id: 'grok', label: 'Grok Build' },
  { id: 'muse', label: 'Muse Code' },
  { id: 'jetbrains', label: 'JetBrains' },
  { id: 'other', label: 'Other MCP client' },
];

/** The empty state's "Any other agent" tabs: the three Plannotator hosts have their own cards above. */
export const OTHER_HARNESSES: readonly Harness[] = HARNESSES.filter(
  (h) => h.id !== 'claude-code' && h.id !== 'pi' && h.id !== 'opencode',
);

export type Artefact =
  | { kind: 'code'; text: string; label?: string }
  | { kind: 'link'; label: string; href: string };

/** What a selected tab shows: the artefact, one short note, and the folded "Another way". */
export interface HarnessPanel {
  artefacts: Artefact[];
  note?: string;
  another?: { summary: string; body?: Artefact };
}

export interface ConnectContext {
  /** The stdio entry as argv: `[<absolute CLI>, "inbox", "mcp"]`. */
  command: readonly string[];
  /** `http://127.0.0.1:<port>/mcp`. */
  mcpUrl: string;
  /** For the Claude app's config path. */
  platform: 'mac' | 'windows' | 'linux';
}

const SERVER = 'plannotator-inbox';
/** Plannotator's Cline plugin package (apps/cline-plugin). */
const CLINE_PLUGIN = '@plannotator/cline';
/** Plannotator's DeepSeek Harness plugin package (apps/dsh-plugin). */
const DSH_PLUGIN = '@plannotator/dsh';
const OPENCLAW_PLUGIN = '@plannotator/openclaw';

/** When a DSH tool switch takes effect: the plugin decides once, when DSH starts, never per session. */
export const DSH_APPLIES = 'It applies when DeepSeek Harness next starts.';

/** When Cline's tool switch takes effect: the plugin decides at each session's setup, never in a running one. */
export const CLINE_APPLIES = 'It applies to Cline sessions started from now on.';

export const OPENCLAW_APPLIES = 'It applies from the next message in each OpenClaw chat.';

/** Plannotator's Amp plugin (apps/amp-plugin): one file in Amp's plugins folder. */
const AMP_PLUGIN_INSTALL = 'mkdir -p ~/.config/amp/plugins\ncurl -fsSL https://raw.githubusercontent.com/backnotprop/plannotator/main/apps/amp-plugin/plannotator.ts -o ~/.config/amp/plugins/plannotator.ts';

export const AMP_APPLIES = 'It applies from the next message in each Amp thread.';

/** POSIX single-quoting where a word needs it; plain words stay bare. A `~` is quoted: bare, a shell expands it to a home folder. */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_\-./:=@%+,]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

export function shellLine(words: readonly string[]): string {
  return words.map(shellWord).join(' ');
}

function stdio(ctx: ConnectContext): { command: string; args: string[] } {
  const [command = 'plannotator', ...args] = ctx.command;
  return { command, args };
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function mcpServersSnippet(ctx: ConnectContext): string {
  return json({ mcpServers: { [SERVER]: stdio(ctx) } });
}

/** Grok Build's TOML table for the server (a JSON string is a valid TOML basic string). */
function grokConfigSnippet(ctx: ConnectContext): string {
  const { command, args } = stdio(ctx);
  return `[mcp_servers.${SERVER}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args).replace(/","/g, '", "')}`;
}

/** The file the Devin CLI and Devin Desktop read MCP servers from (Devin CLI 3000.3 and later). */
function devinMcpConfig(ctx: ConnectContext): string {
  return ctx.platform === 'windows' ? '%APPDATA%\\devin\\mcp_config.json' : '~/.config/devin/mcp_config.json';
}

/** base64 of UTF-8 text, browser and Bun alike. */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Cursor's documented install link: the single server's JSON, base64, no mcpServers wrapper. */
export function cursorInstallLink(ctx: ConnectContext): string {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER}&config=${encodeURIComponent(base64(JSON.stringify(stdio(ctx))))}`;
}

/** VS Code's documented install link: `{ name, ...server config }`, URI-encoded. */
export function vscodeInstallLink(ctx: ConnectContext): string {
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER, type: 'stdio', ...stdio(ctx) }))}`;
}

/** Goose's documented extension link: `cmd` plus one `arg` per argument. */
export function gooseInstallLink(ctx: ConnectContext): string {
  const { command, args } = stdio(ctx);
  const params = [`cmd=${encodeURIComponent(command)}`, ...args.map((a) => `arg=${encodeURIComponent(a)}`)];
  params.push(`id=${SERVER}`, 'name=Plannotator%20Inbox', 'description=Plannotator%20Inbox', 'timeout=300');
  return `goose://extension?${params.join('&')}`;
}

/** What "Use MCP instead" reveals under each Plannotator host's card. */
export function hostMcpSnippet(host: 'claude-code' | 'pi' | 'opencode', ctx: ConnectContext): string {
  const cmd = shellLine(ctx.command);
  if (host === 'claude-code') return `claude mcp add --scope user ${SERVER} -- ${cmd}`;
  if (host === 'pi') return `pi mcp add ${SERVER} -- ${cmd}`;
  return `opencode.json: "mcp": { "${SERVER}": { "type": "local", "command": ${JSON.stringify([...ctx.command])}, "enabled": true } }`;
}

export function harnessPanel(id: HarnessId, ctx: ConnectContext): HarnessPanel {
  const cmd = shellLine(ctx.command);
  switch (id) {
    case 'claude-code':
      return {
        artefacts: [{ kind: 'code', text: hostMcpSnippet('claude-code', ctx) }],
        note: "Not needed with Plannotator's Claude Code plugin, whose mod already writes here.",
        another: {
          summary: 'the HTTP address',
          body: { kind: 'code', text: `claude mcp add --scope user --transport http ${SERVER} ${ctx.mcpUrl}` },
        },
      };
    case 'claude-app':
      return {
        artefacts: [
          {
            kind: 'code',
            label:
              ctx.platform === 'windows'
                ? '%APPDATA%\\Claude\\claude_desktop_config.json'
                : '~/Library/Application Support/Claude/claude_desktop_config.json',
            text: mcpServersSnippet(ctx),
          },
        ],
        note: 'Merge it into mcpServers in Claude > Settings > Developer > Edit Config, then quit and reopen Claude. claude.ai connectors cannot reach this computer.',
      };
    case 'codex':
      return {
        artefacts: [{ kind: 'code', text: `codex mcp add ${SERVER} -- ${cmd}` }],
        note: 'Also adds it to the Codex app and the IDE extension. Restart them after. With Codex 0.149 or later, your replies come back into the Codex thread by themselves.',
        another: { summary: 'in the Codex app: Settings > MCP servers > Add server > STDIO then Restart' },
      };
    case 'cursor':
      return {
        artefacts: [{ kind: 'link', label: 'Add to Cursor', href: cursorInstallLink(ctx) }],
        note: 'Opens Cursor, which asks before it adds the server.',
        another: { summary: 'add it to ~/.cursor/mcp.json yourself', body: { kind: 'code', label: '~/.cursor/mcp.json', text: mcpServersSnippet(ctx) } },
      };
    case 'vscode':
      return {
        artefacts: [{ kind: 'link', label: 'Install in VS Code', href: vscodeInstallLink(ctx) }],
        note: 'Opens VS Code, which asks you to trust the server the first time it starts.',
        another: {
          summary: 'run code --add-mcp in a terminal',
          body: { kind: 'code', text: `code --add-mcp ${shellWord(JSON.stringify({ name: SERVER, type: 'stdio', ...stdio(ctx) }))}` },
        },
      };
    case 'windsurf':
      return {
        artefacts: [{ kind: 'code', text: `devin mcp add -s user ${SERVER} -- ${cmd}` }],
        note: 'Adds it to Devin Desktop (formerly Windsurf) in every project.',
        another: {
          summary: `add it to ${devinMcpConfig(ctx)} yourself`,
          body: { kind: 'code', label: devinMcpConfig(ctx), text: mcpServersSnippet(ctx) },
        },
      };
    case 'gemini':
      return {
        artefacts: [{ kind: 'code', text: `gemini mcp add -s user ${SERVER} ${cmd}` }],
        note: 'Adds it to Gemini CLI in every project.',
      };
    case 'antigravity':
      return {
        artefacts: [{ kind: 'code', label: '~/.gemini/config/mcp_config.json', text: mcpServersSnippet(ctx) }],
        note: 'Merge it into mcpServers. The Antigravity App, the IDE and agy all read this file; restart the App or the IDE.',
      };
    case 'qwen':
      // After NonoElRobot's fork (c6a02a0): the settings.json entry. Not `qwen mcp add`: it writes the
      // other servers back with their ${VAR} values filled in, so a token kept in the environment lands in the file.
      return {
        artefacts: [{ kind: 'code', label: '~/.qwen/settings.json', text: mcpServersSnippet(ctx) }],
        note: "Merge it into mcpServers in Qwen Code's settings.json ($QWEN_HOME/settings.json when you set QWEN_HOME). It applies in every project.",
      };
    case 'goose':
      return {
        artefacts: [{ kind: 'link', label: 'Add to Goose', href: gooseInstallLink(ctx) }],
        note: 'Opens Goose to add the extension.',
        another: {
          summary: 'in Goose: Extensions > Add custom extension > Standard IO with this command',
          body: { kind: 'code', text: cmd },
        },
      };
    case 'amp':
      // Plannotator's Amp plugin: its tool, and replies as turns (apps/amp-plugin); over MCP alone nothing wakes an Amp thread.
      return {
        artefacts: [{ kind: 'code', text: AMP_PLUGIN_INSTALL }],
        note: `Plannotator's Amp plugin. Its Inbox tool starts off: turn it on for Amp in Settings > Agents. ${AMP_APPLIES} Your replies then come back into each Amp thread by themselves.`,
        another: {
          summary: 'without the plugin: run this in a terminal',
          body: { kind: 'code', text: `amp mcp add ${SERVER} -- ${cmd}` },
        },
      };
    case 'cline':
      // Plannotator's Cline plugin: its tool, and replies as turns (apps/cline-plugin); over MCP alone nothing can
      // wake a Cline session. The VS Code extension's older ("Legacy") bundle loads no plugins: MCP stays its way.
      return {
        artefacts: [{ kind: 'code', text: `cline plugin install npm:${CLINE_PLUGIN}` }],
        note: "Plannotator's Cline plugin. Its Inbox tool starts off: turn it on for Cline in Settings > Agents. Your replies then come back into each Cline session by themselves.",
        another: {
          summary: 'in the Cline extension without the plugin: MCP Servers > Configure > Configure MCP Servers then paste this',
          body: { kind: 'code', text: mcpServersSnippet(ctx) },
        },
      };
    case 'pi':
      return {
        artefacts: [{ kind: 'code', text: hostMcpSnippet('pi', ctx) }],
        note: 'Then run /reload in a running Pi session.',
      };
    case 'opencode':
      return {
        artefacts: [
          {
            kind: 'code',
            label: 'opencode.json',
            text: json({ $schema: 'https://opencode.ai/config.json', mcp: { [SERVER]: { type: 'local', command: [...ctx.command], enabled: true } } }),
          },
        ],
        note: "Use the project's opencode.json or ~/.config/opencode/opencode.json.",
      };
    case 'dsh':
      // Plannotator's DSH plugin, not MCP: DSH's MCP client strips every DSH_* variable and sends no session,
      // so over MCP the Inbox cannot tell which DSH session wrote, and a reply can never wake it.
      return {
        artefacts: [{ kind: 'code', text: `dsh plugin --profile <profile> add ${DSH_PLUGIN}` }],
        note: `Plannotator's DeepSeek Harness plugin. Its Inbox tool starts off: turn it on for DeepSeek Harness in Settings > Agents. ${DSH_APPLIES} Your replies then come back into each DeepSeek Harness session by themselves.`,
        another: {
          // A summary is a label: no comma (house rule, tests/e2e/inbox.spec.ts). Wording: the owner's (#2529).
          summary: 'for DSH Desktop: open and quit it once before you run this',
          body: { kind: 'code', text: `dsh plugin --profile desktop add ${DSH_PLUGIN}` },
        },
      };
    case 'openclaw':
      return {
        artefacts: [{ kind: 'code', text: `openclaw plugins install ${OPENCLAW_PLUGIN}` }],
        note: `Plannotator's OpenClaw plugin. Its Inbox tool starts off: turn it on for OpenClaw in Settings > Agents. ${OPENCLAW_APPLIES} Only your own chats get it: OpenClaw on this computer and your direct messages, never a group. Your replies then come back into the same chat by themselves.`,
      };
    case 'hermes':
      return {
        artefacts: [
          { kind: 'code', text: HERMES_PLUGIN_INSTALL },
          { kind: 'code', text: HERMES_WAKE_GRANT_LINE },
        ],
        note: `Plannotator's Hermes Agent plugin, and Hermes's permission for it to start a turn with your reply. Its Inbox tool starts off: turn it on for Hermes Agent in Settings > Agents. ${HERMES_APPLIES} Your replies then come back into the Hermes session that asked: the terminal, the TUI, the Desktop app or your own direct messages.`,
      };
    case 'zed':
      return {
        artefacts: [{ kind: 'code', label: '~/.config/zed/settings.json', text: json({ context_servers: { [SERVER]: { ...stdio(ctx), env: {} } } }) }],
        note: "Merge it into Zed's settings.json.",
        another: { summary: 'in Zed: Settings > AI > MCP Servers > Add Server' },
      };
    case 'kiro':
      return {
        artefacts: [{ kind: 'code', label: '~/.kiro/settings/mcp.json', text: mcpServersSnippet(ctx) }],
        note: 'Kiro picks it up without a restart.',
      };
    case 'muse':
      return {
        artefacts: [{ kind: 'code', text: `muse mcp add ${SERVER} -- ${cmd}` }],
        note: "Run it in a terminal, then start a new Muse Code session in a folder Muse trusts: it starts MCP servers only there. Replies don't wake Muse Code: it reads them when it next checks the Inbox.",
      };
    case 'grok':
      // xAI's docs (docs.grok.com/build/features/mcp-servers): `grok mcp add <name> -- <command>`, or the server under
      // [mcp_servers.<name>] in ~/.grok/config.toml; /mcps reloads after an edit with r. Not connected for you: other
      // CLIs named `grok` take another `mcp add` syntax.
      return {
        artefacts: [{ kind: 'code', text: `grok mcp add ${SERVER} -- ${cmd}` }],
        note: 'Adds it to Grok Build. In a session that is already open, run /mcps and press r to load it.',
        another: {
          summary: 'add it to ~/.grok/config.toml yourself',
          body: { kind: 'code', label: '~/.grok/config.toml', text: grokConfigSnippet(ctx) },
        },
      };
    case 'jetbrains':
      return {
        artefacts: [{ kind: 'code', text: mcpServersSnippet(ctx) }],
        note: 'Paste it in Settings | Tools | AI Assistant | Model Context Protocol (MCP) > Add.',
      };
    case 'other':
      return {
        artefacts: [
          { kind: 'code', label: 'Command (stdio)', text: cmd },
          { kind: 'code', label: 'Address (Streamable HTTP)', text: ctx.mcpUrl },
        ],
        note: 'Prefer the command: the port can change when the Inbox restarts.',
      };
  }
}
