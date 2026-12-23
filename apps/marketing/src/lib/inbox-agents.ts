// The agents pages (/inbox/agents/ and /inbox/agents/<slug>/) read this one
// list: the overview's tiers and table and every agent's setup page, so a fact
// can't say one thing on one page and another on the next.
//
// Every cell and every troubleshooting row names where its fact comes from
// (`src`, repo paths, as of the commit that changed this file). Setup steps
// quote commands and output from the same places. Short forms used below:
//   IB   apps/marketing/src/content/docs/reference/inbox.md (the Inbox reference)
//   INST apps/marketing/src/content/docs/getting-started/installation.md
//   AIF  apps/marketing/src/content/docs/guides/ai-features.md ("Ask this session")
//   LCH  docs/agent-guides/inbox-launch.md (starting agents from the Inbox)
//   WAKE packages/core/inbox-types.ts INBOX_WAKING_HOSTS (who a reply wakes)
//   AG   packages/server/inbox-agents.ts AGENT_SPECS (who `plannotator inbox` connects)
//   HAR  packages/inbox/harnesses.ts (the Inbox's own per-agent MCP steps)
//   SET  packages/inbox/components/AgentsSettings.tsx (Settings → Agents words)
//   SH   scripts/install.sh (what the installer prints)
//   HELP apps/hook/server/inbox-help.ts (`plannotator inbox --help`)
//   NA   docs/agent-guides/inbox-notifications-and-agents.md
//   CA   apps/marketing/src/lib/inbox-cloud-agent.md (/inbox/cloud-agent.md, what a cloud agent follows)
//   MU   apps/marketing/src/lib/inbox-muse.md (/inbox/muse.md, what Muse follows)
//   CL   packages/core/inbox-cloud.ts (cloud agent kinds, wake rules and words)
// When one of those changes, change the entry here; the pages follow.

import { inboxToolCostText } from '../../../../packages/core/inbox-types';
import { INBOX_SETUP_COMMAND } from '../../../../packages/shared/inbox/connection';

export type Tier = 'plugin' | 'hooks' | 'mcp' | 'cloud';

/** yes: works. part: works with a condition the label names. no: doesn't. */
export type Level = 'yes' | 'part' | 'no';

export interface Cell {
  level: Level;
  /** A few words for the agent page's list. */
  label: string;
  /** One or two sentences behind the label. Not shown on the pages. */
  detail: string;
  /** Where the fact comes from (not shown). */
  src: string;
}

export interface Step {
  /** What to do, one sentence. */
  do: string;
  /** A command or a config line to copy. */
  code?: string;
  /** A file name shown above `code`. */
  file?: string;
  /** What you should see after it. */
  see?: string;
  /**
   * The install prompt (/inbox/prompt.md) gives this step to an agent setting up the Inbox for itself: before
   * `plannotator inbox --open` (it turns a plugin's tool on only when it finds the plugin) or after it. A step only
   * Plannotator's own features need (a review plugin, a hook the installer adds) has none.
   */
  prompt?: 'before' | 'after';
}

export interface Trouble {
  symptom: string;
  fix: string;
  code?: string;
  src: string;
}

export interface Agent {
  slug: string;
  name: string;
  tier: Tier;
  /** One sentence under the name on the setup page. */
  lede: string;
  /** The overview's line under the name: what it has beyond its tier's baseline, or lacks next to its peers. */
  diff: string;
  inbox: { tool: Cell; reply: Cell; start: Cell; permissions: Cell };
  plannotator: { plan: Cell; review: Cell; annotate: Cell; ask: Cell };
  /** The recommended setup, in order. */
  setup: Step[];
  /** Other ways to set it up: by hand, another platform, another install. */
  other: { title: string; steps: Step[] }[];
  /** One thing to do to see that it works. */
  check: { do: string; code?: string; see: string };
  trouble: Trouble[];
  /** What doesn't work yet, besides the cells marked no. */
  limits: { text: string; src: string }[];
  /** A few short things to try once it works. */
  examples: string[];
  /** An Inbox screen from inbox-assets/ (InboxShot's name). */
  shot?: { name: string; alt: string };
  /** The full setup guide on docs.plannotator.ai, where one exists. */
  docs?: string;
  /** false: kept here, but no page, tile, row or sitemap entry. Default true. */
  listed?: boolean;
}

export const COLUMNS = {
  inbox: [
    { key: 'tool', name: 'Inbox tool' },
    { key: 'reply', name: 'Reply wakes it' },
    { key: 'start', name: 'Start from Inbox' },
    { key: 'permissions', name: 'Permission cards' },
  ],
  plannotator: [
    { key: 'plan', name: 'Plan review' },
    { key: 'review', name: 'Code review' },
    { key: 'annotate', name: 'Annotate' },
    { key: 'ask', name: 'Ask this session' },
  ],
} as const;

export type ColumnKey = (typeof COLUMNS)['inbox'][number]['key'] | (typeof COLUMNS)['plannotator'][number]['key'];

export interface TierInfo {
  id: Tier;
  name: string;
  /** One line about the tier, on each agent's setup page. */
  short: string;
  /** What every agent in the tier has: the columns where none of them is `no`. inbox-launch.test.ts checks it. */
  has: ColumnKey[];
  /** `has` in words, the overview's line under the tier name. */
  baseline: string;
  /** A second line under the baseline, when the whole tier shares it. */
  note?: string;
}

export const TIERS: TierInfo[] = [
  {
    id: 'plugin',
    name: 'Native plug-in',
    short: 'Inbox built in and your reply wakes it',
    has: ['tool', 'reply'],
    baseline: 'Inbox built in and your reply wakes it',
    note: 'The tool starts off except on Claude Code',
  },
  {
    id: 'hooks',
    name: 'Hooks and MCP',
    short: 'Plannotator’s hooks and commands plus the Inbox through MCP',
    has: ['tool', 'review', 'annotate'],
    baseline: 'Inbox through MCP plus code review and annotate',
  },
  {
    id: 'mcp',
    name: 'MCP only',
    short: 'Inbox through MCP',
    has: ['tool'],
    baseline: 'Inbox through MCP',
  },
  {
    id: 'cloud',
    name: 'Cloud agents',
    short: 'Paired in Settings → Cloud agents and reached through the relay',
    has: ['tool'],
    baseline: 'Inbox through the relay, paired in Settings',
    note: 'Your reply wakes one through its webhook or API trigger. Without one it checks for your messages itself',
  },
];

export const cellOf = (agent: Agent, key: ColumnKey): Cell =>
  key in agent.inbox ? agent.inbox[key as keyof Agent['inbox']] : agent.plannotator[key as keyof Agent['plannotator']];

// ── Pieces many agents share ──

export const INSTALL = 'curl -fsSL https://plannotator.ai/install.sh | bash';
export const INSTALL_WIN = 'irm https://plannotator.ai/install.ps1 | iex';
/** The /inbox page's test request ([inbox].astro). */
export const TEST = 'Send me a test question in the Plannotator Inbox, and read my answer when I tell you I sent it.';
const MCP_JSON = '{ "mcpServers": { "plannotator-inbox": { "command": "plannotator", "args": ["inbox", "mcp"] } } }';

/**
 * The first turn-on an agent runs: the setup prompt's step 2 and llms.txt's setup (INBOX_SETUP_COMMAND). The pages
 * keep bare `plannotator inbox`, which the person runs: with the Inbox running it opens a tab, connects and exits.
 */
export const TURN_ON = INBOX_SETUP_COMMAND;
const openInbox = (see: string): Step => ({ do: 'Open the Inbox. It connects the agents it finds on this computer.', code: 'plannotator inbox', see });
/**
 * The OpenClaw plugin's install line (apps/openclaw-plugin/README.md). The `npm:`
 * prefix installs from npm (OpenClaw's docs/cli/plugins/install.md, "npm only"; it
 * asks to confirm unless `--force`). A bare package name installs from ClawHub only.
 */
const OPENCLAW_INSTALL = 'openclaw plugins install npm:@plannotator/openclaw';
/** Agents whose support is recent (0.28.63 and later): someone with an older Plannotator runs the same install to update it. */
const installNew: Step = { do: 'Install Plannotator. The same command updates an older one.', code: INSTALL };
const onWindows = { title: 'On Windows', steps: [{ do: 'Install Plannotator from PowerShell. The other steps are the same.', code: INSTALL_WIN }] };

const wakeCheck = (name: string, delivered = name) => ({
  do: `Paste this into ${name}.`,
  code: TEST,
  see: `A question arrives in the Inbox. Answer it and press Send. The thread reads \`Delivered to ${delivered}\` and ${name} goes on with your answer.`,
});
const readCheck = (name: string) => ({
  do: `Paste this into ${name}.`,
  code: TEST,
  see: `A question arrives in the Inbox. Answer it and press Send. Tell ${name} you sent it and it reads your answer.`,
});

const inboxLog: Trouble = {
  symptom: 'The Inbox doesn’t open',
  fix: 'Read `~/.plannotator/inbox/inbox.log`. Stop a stuck Inbox process and run `plannotator inbox` again.',
  src: 'IB:479-481',
};
const toolEnv: Trouble = {
  symptom: 'The switches in Settings → Agents are greyed out',
  fix: '`PLANNOTATOR_INBOX_TOOL` is set in your shell. It decides for every agent until you unset it.',
  src: 'IB:440',
};
const noBinary: Trouble = {
  symptom: 'The tool says to install Plannotator',
  fix: 'It found no `plannotator` binary. Install Plannotator or set `PLANNOTATOR_BIN` to its path.',
  src: 'IB:442-444',
};
const notConnected = (name: string): Trouble => ({
  symptom: `\`plannotator inbox\` says it couldn’t connect ${name}`,
  fix: 'It prints why and tries again the next time you run it. To connect it now follow Connect the Inbox yourself under Other ways.',
  src: 'packages/server/inbox-agents.ts formatConnectReport (Couldn’t connect / needs connecting by hand)',
});
const neverWoken = (name: string): Trouble => ({
  symptom: 'Your reply never shows up in the session on its own',
  fix: `Nothing can wake ${name}: it sees a reply when it reads the thread. Tell it to check the Inbox.`,
  src: 'IB:451; SET:283-288 (seen when it checks the Inbox; it can’t be woken)',
});
const dockPath: Trouble = {
  symptom: 'The `plannotator-inbox` server fails to start',
  fix: 'An app started from the Dock may not see your shell’s `PATH`. Put the full path to `plannotator` in the config. `which plannotator` prints it.',
  src: 'IB:336',
};

// Cells that read the same for many agents.
const noStart: Cell = {
  level: 'no',
  label: 'No',
  detail: 'You can’t start a session of it from the Inbox yet. Claude Code and Codex and Pi are the agents you can start there.',
  src: 'LCH:3 (Claude Code, Pi and Codex are the launch hosts)',
};
const noPermissions: Cell = {
  level: 'no',
  label: 'No',
  detail: 'Its permission prompts stay in the agent.',
  src: 'LCH:84-86, LCH:220 (cards only for Claude Code and Codex sessions the Inbox started)',
};
const noAsk: Cell = {
  level: 'no',
  label: 'No',
  detail: 'Ask this session isn’t available. Ask AI in a review uses a provider you pick instead.',
  src: 'AIF:17-21 (Claude Code with the mod, Pi, OpenCode 2)',
};
const notWoken = (src: string): Cell => ({
  level: 'no',
  label: 'Not woken',
  detail: 'Nothing wakes it. It sees your reply the next time it reads the thread, and the Inbox marks the reply unread until then.',
  src,
});
const offAtFirst = (detail: string, src: string): Cell => ({ level: 'part', label: 'Built in, off at first', detail, src });
const mcpTool = (detail: string, src: string): Cell => ({ level: 'yes', label: 'MCP', detail, src });
const mcpByHand = (name: string): Cell => ({
  level: 'part',
  label: 'MCP by hand',
  detail: `Add \`plannotator inbox mcp\` to ${name} as an MCP server named \`plannotator-inbox\`. The Inbox doesn’t connect ${name} for you.`,
  src: 'IB:323-325 (any MCP client); AG has no entry for this agent; HELP has no line for it',
});
const launchedOnly = (detail: string, src: string): Cell => ({ level: 'part', label: 'Sessions it started', detail, src });
const noPlan = (src: string): Cell => ({ level: 'no', label: 'No', detail: 'Plannotator doesn’t open its plans yet.', src });
const filesOnly = (detail: string, src: string): Cell => ({ level: 'part', label: 'Files', detail, src });
const byHandMcp = (name: string): Step => ({
  do: `Add the Inbox to ${name} as a stdio MCP server named \`plannotator-inbox\` that runs this command. Plannotator has no step for ${name} yet: use its own MCP settings.`,
  code: 'plannotator inbox mcp',
  prompt: 'after',
});

// Cloud agents pair in Settings → Cloud agents and reach the Inbox through
// the relay with `plannotator inbox call`, never MCP.
const installCloud: Step = { do: 'Install Plannotator on your computer. The same command updates an older one.', code: INSTALL };
const pairStep = (kind: string): Step => ({
  do: `Open the Inbox. In Settings → Cloud agents press Pair a cloud agent, pick ${kind} and give it a name.`,
  code: 'plannotator inbox',
  see: 'One message to copy, under the name you gave it. It is shown only this once.',
});
const cloudTool = (name: string): Cell => ({
  level: 'yes',
  label: 'Through the relay',
  detail: `${name} runs \`plannotator inbox call\` on its own computer to read and write across your Inbox. Each call goes through the relay, sealed end to end.`,
  src: 'CA:3,21,35,74-82; MU:3,40,104-116',
});
const cloudNo = (what: string): Cell => ({ level: 'no', label: 'No', detail: `A cloud agent has no ${what}: it can do what \`plannotator inbox call --help\` lists.`, src: 'CA:96; MU:134; NA:311' });
const noCloudSettings: Trouble = {
  symptom: 'Settings has no Cloud agents',
  fix: 'It appears once this computer has reached the relay. Check that the computer is online and open Settings again.',
  src: 'packages/server/inbox-cloud-gate.ts:20-33; NA:298,300',
};
const cloudConnectFail = (name: string): Trouble => ({
  symptom: `${name} says it couldn’t connect`,
  fix: 'It names a code. `invalid_pairing`: the pairing was cut off, so press New pairing and send the new message whole. `pairing_removed` or `pairing_without_relay`: press New pairing and send the new message. `relay_unreachable`: the network it runs on blocks the relay’s host. `computer_asleep`: your computer is asleep or offline, and the setup is fine.',
  src: 'CA:41-50; MU:43-51; packages/inbox/cloud/CloudAgentCard.tsx:73; NA:300 (New pairing mints a new one)',
});

export const AGENTS: Agent[] = [
  {
    slug: 'claude-code',
    name: 'Claude Code',
    tier: 'plugin',
    lede: 'The plugin gives Claude Code the Inbox tool and plan review. Your reply arrives as its next turn.',
    diff: 'Starts from the Inbox with permission cards · plan and code review · annotate · Ask this session',
    inbox: {
      tool: {
        level: 'yes',
        label: 'Built in',
        detail: 'The plugin gives Claude a `plannotator_inbox` tool. It is on by default and its first use starts the Inbox in the background.',
        src: 'IB:202-206; docs/agent-guides/claude-code-mod.md:968',
      },
      reply: {
        level: 'yes',
        label: 'Wakes it',
        detail: 'Your reply arrives as a new turn once Claude finishes what it is doing. Send now puts it into the turn Claude is in.',
        src: 'IB:204; WAKE',
      },
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Claude Code session in a new message and it starts in the project with your own settings. Claude Code 2.1.314 or newer.',
        src: 'LCH:1-11 (claude --bg, CLAUDE_LAUNCH_MIN_VERSION)',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Claude’s permission prompts come to the Inbox as cards you allow or deny.',
        'LCH:84-86 (inbox permission-hook on PermissionRequest, launched sessions only)',
      ),
    },
    plannotator: {
      plan: {
        level: 'yes',
        label: 'Yes',
        detail: 'When Claude leaves plan mode the plan opens in Plannotator. Claude keeps the session free while you review and gets your decision as a message.',
        src: 'apps/hook/README.md:81-94',
      },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request. Your comments come back to Claude.', src: 'README.md:147; apps/hook/README.md:83' },
      annotate: {
        level: 'yes',
        label: 'Files and last reply',
        detail: '`/plannotator-annotate` marks up a file or a folder or a URL. `/plannotator-last` marks up Claude’s last reply.',
        src: 'README.md:135-139',
      },
      ask: { level: 'yes', label: 'Yes', detail: 'Ask a question in any review and the Claude session that opened it answers there.', src: 'AIF:17-19' },
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL, see: 'The installer ends with `CLAUDE CODE USERS: YOU\'RE ALL SET!`' },
      {
        do: 'Add the plugin.',
        code: 'claude plugin marketplace add backnotprop/plannotator\nclaude plugin install plannotator@plannotator',
        see: '`claude plugin list` shows `plannotator@plannotator`.',
        prompt: 'before',
      },
      openInbox('The Inbox opens in your browser. Settings → Agents shows Claude Code as `Connected` through `Plannotator’s plugin`.'),
      {
        do: 'Quit Claude Code and start it again. `claude --continue` brings back the conversation you were in.',
        code: 'claude --continue',
        see: 'Claude has a `plannotator_inbox` tool. It needs Claude Code 2.1.287 or newer.',
        prompt: 'after',
      },
    ],
    other: [
      onWindows,
      {
        title: 'Inside Claude Code',
        steps: [{ do: 'Add the plugin from Claude Code’s prompt. Then restart it.', code: '/plugin marketplace add backnotprop/plannotator\n/plugin install plannotator@plannotator' }],
      },
      {
        title: 'For claude -p and SDK runs',
        steps: [{ do: 'From Plannotator 0.28.65 the plugin gives those runs the tool too. On an older Plannotator connect the Inbox as an MCP server instead. Replies don’t wake those runs either way.', code: 'claude mcp add --scope user plannotator-inbox -- plannotator inbox mcp' }],
      },
      {
        title: 'Plan review without the plugin',
        steps: [
          {
            do: 'Add the hook to your settings yourself.',
            file: '~/.claude/settings.json',
            code: '{ "hooks": { "PermissionRequest": [{ "matcher": "ExitPlanMode", "hooks": [{ "type": "command", "command": "plannotator", "timeout": 345600 }] }] } }',
          },
        ],
      },
    ],
    check: wakeCheck('Claude Code'),
    trouble: [
      {
        symptom: 'Claude has no `plannotator_inbox` tool',
        fix: 'Check that `claude plugin list` shows `plannotator@plannotator` and restart Claude Code. The tool needs Claude Code 2.1.287 or newer. In `claude -p` and SDK runs it needs Plannotator 0.28.65 or newer.',
        code: 'claude plugin list',
        src: 'HELP:383; IB:204; docs/agent-guides/claude-code-mod.md (What the mod does by session, headless)',
      },
      {
        symptom: 'Settings → Agents says the Claude Code mod is off',
        fix: 'Unset `PLANNOTATOR_CLAUDE_MOD=0` or remove `"claudeCodeMod": false` from `~/.plannotator/config.json`. Then restart Claude Code.',
        src: 'packages/server/inbox-agents.ts:2022; apps/marketing/src/content/docs/guides/claude-code.md:31-39',
      },
      {
        symptom: 'Settings → Agents says `plugin needs an update`',
        fix: 'Update the plugin and restart Claude Code.',
        code: 'claude plugin marketplace update plannotator\nclaude plugin update plannotator@plannotator',
        src: 'SET:40-42; INST:141',
      },
      {
        symptom: 'No Send now on a reply or the sidebar says Reload Claude Code',
        fix: 'That session runs an older plugin. Type `/reload-plugins` in it. If it is still listed, type `/exit` and start it again with the command the Inbox gives you.',
        code: 'cd <folder> && claude --resume <session id>',
        src: 'IB:449; IB:475',
      },
      {
        symptom: 'Your reply says Queued',
        fix: 'Claude is working and gets the reply when its turn ends. Press Send now to put it into the running turn.',
        src: 'IB:124; IB:448',
      },
      {
        symptom: 'On Windows the tool never appears',
        fix: 'The plugin needs Git Bash or a PowerShell 5.1 that may run `-EncodedCommand`. Constrained Language Mode or a security product can block it. `PLANNOTATOR_MOD_SHELL=sh` or `powershell` picks one.',
        src: 'docs/agent-guides/claude-code-mod.md:98-125',
      },
      {
        symptom: 'The installer says `DUPLICATE HOOK DETECTED`',
        fix: 'Remove the plannotator hook from `~/.claude/settings.json`. The plugin has its own and plan review would open twice.',
        src: 'SH:3627-3634',
      },
      {
        symptom: 'A session the Inbox started says `Claude Code couldn’t answer`',
        fix: 'Its turn ended in an error such as low credit or a sign-in or a rate limit. The note above it says which. Fix that and press Try again to send your message again.',
        src: 'LCH:65,71 (the turn_error note and Try again); packages/core/inbox-run-line.ts:36',
      },
      inboxLog,
    ],
    limits: [
      {
        text: 'In `claude -p` and other SDK runs nothing wakes the session: Claude reads your reply when it checks the thread. The chat panel of Claude Code’s VS Code extension and Claude threads in T3 Code get the tool and the wake.',
        src: 'docs/agent-guides/claude-code-mod.md (the session kinds: headless gets the tool with no wake; panel and t3 get both)',
      },
      { text: 'Claude’s own `AskUserQuestion` stays in Claude Code. Questions reach the Inbox when Claude sends them there.', src: 'LCH:84' },
    ],
    examples: [
      'Leave plan mode and the plan opens in Plannotator while Claude keeps working.',
      '`/plannotator-review` opens your changes. Your comments go back to Claude.',
      'Pick New Claude Code session in the Inbox to start one from there.',
    ],
    shot: {
      name: 'design-doc',
      alt: "Claude Code's design doc next to its thread with a Mermaid diagram two saved comments and a third being written",
    },
    docs: 'https://docs.plannotator.ai/open-source/agents/claude-code',
  },
  {
    slug: 'pi',
    name: 'Pi',
    tier: 'plugin',
    lede: 'The extension gives Pi the Inbox tool and plan review. Your reply arrives once Pi is idle.',
    diff: 'Starts from the Inbox · plan and code review · annotate · Ask this session',
    inbox: {
      tool: offAtFirst(
        `The extension gives Pi a \`plannotator_inbox\` tool. It is off until you turn it on in the Inbox’s Settings, because Pi sends every tool with each request (${inboxToolCostText('pi')} for this one).`,
        'IB:208-216; packages/core/inbox-types.ts INBOX_TOOL_COST (measured on Pi)',
      ),
      reply: { level: 'yes', label: 'Wakes it', detail: 'Your reply arrives as a follow-up once Pi is idle. Send now steers it into the run.', src: 'IB:214; WAKE' },
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Pi session on macOS, Linux, or native Windows. Use Pi 0.79.1 or newer on PATH with a configured provider and the Plannotator extension. A reply continues the session after the Inbox stops.',
        src: 'LCH:183-200',
      },
      permissions: { level: 'no', label: 'No', detail: 'Pi has no permission prompts of its own.', src: 'LCH:201' },
    },
    plannotator: {
      plan: {
        level: 'yes',
        label: 'Yes',
        detail: 'Start in plan mode (`--plan` or `/plannotator-plan-mode`) and Pi sends its plan to Plannotator. Your decision arrives later as a message.',
        src: 'docs/agent-guides/plan-review.md:65-75; apps/pi-extension/README.md:130-148',
      },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/pi-extension/README.md:265,410' },
      annotate: {
        level: 'yes',
        label: 'Files and last reply',
        detail: 'Mark up a file or a folder or a URL, or Pi’s last reply.',
        src: 'apps/pi-extension/README.md:412; apps/pi-extension/index.ts:1195',
      },
      ask: { level: 'yes', label: 'Yes', detail: 'Ask a question in a review and the Pi session answers there.', src: 'AIF:20; apps/pi-extension/README.md:268' },
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL, see: 'The installer’s `PI USERS` part prints the extension command.' },
      { do: 'Add the extension. It needs Pi 0.79.1 or newer.', code: 'pi install npm:@plannotator/pi-extension', prompt: 'before' },
      openInbox('The Inbox opens in your browser. Settings → Agents lists Pi through `Plannotator’s extension`.'),
      { do: '`plannotator inbox` turned the tool on when it found the extension. Type `/reload` in Pi.', code: '/reload', see: 'Pi has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      onWindows,
      { title: 'Turn the tool on without the Inbox', steps: [{ do: 'Merge this into your Plannotator config. Then `/reload` in Pi.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "pi": true } }' }] },
      { title: 'Oh My Pi', steps: [{ do: 'The installer and `plannotator inbox` install the extension in OMP when they find `omp`, and its Inbox tool is on there. Restart OMP once.', code: '/restart' }] },
      { title: 'Through MCP', steps: [{ do: 'Pi 0.99 or newer. Replies don’t wake Pi this way.', code: 'pi mcp add plannotator-inbox -- plannotator inbox mcp' }] },
    ],
    check: wakeCheck('Pi'),
    trouble: [
      {
        symptom: 'Pi has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the extension. If you turned the tool off yourself, turn it on in Settings → Agents. Then `/reload` in Pi (`/restart` in Oh My Pi).',
        src: 'IB:74,437-438; packages/server/inbox-agents.ts:1582-1590 (a tool way saves inboxTool on)',
      },
      {
        symptom: 'Settings → Agents says Pi needs a reload',
        fix: 'Update the extension and reload Pi.',
        code: 'pi update --extensions',
        src: 'SET:76; IB:475',
      },
      noBinary,
      {
        symptom: 'No tool in print or JSON mode',
        fix: 'That is expected. Nothing could bring a reply back there, so the tool stays inactive.',
        src: 'IB:216',
      },
      {
        symptom: 'A Pi session the Inbox started says `Pi’s turn ended with an error`',
        fix: 'Pi’s provider refused the turn, for example a model your login doesn’t allow or an expired login. The note gives Pi’s own words. Fix that in Pi and reply again.',
        src: 'LCH:202',
      },
      toolEnv,
      inboxLog,
    ],
    limits: [
      { text: 'Ask this session doesn’t work in remote mode.', src: 'apps/pi-extension/README.md:268' },
      { text: 'On Windows, use Copy attach command to open the session in PowerShell; Open in Terminal is unavailable.', src: 'docs/agent-guides/inbox-launch.md#windows' },
    ],
    examples: [
      'Start Pi with `--plan` and review its plan in Plannotator.',
      'Pick New Pi session in the Inbox to start one from there.',
    ],
    shot: { name: 'plannotator-inbox-guided-review-arrives', alt: 'A guided review arriving in a thread from Pi' },
    docs: 'https://docs.plannotator.ai/open-source/agents/pi',
  },
  {
    slug: 'opencode',
    name: 'OpenCode',
    tier: 'plugin',
    lede: 'The plugin gives OpenCode the Inbox tool and plan review. On OpenCode 2 your reply arrives as its next turn.',
    diff: 'Plan and code review · annotate · OpenCode 1 isn’t woken · Ask this session on OpenCode 2',
    inbox: {
      tool: offAtFirst(
        'The plugin gives OpenCode a `plannotator_inbox` tool. It is off until you turn it on in the Inbox’s Settings, because OpenCode sends every tool with each request.',
        'IB:218-224',
      ),
      reply: {
        level: 'part',
        label: 'Wakes OpenCode 2',
        detail: 'On OpenCode 2 your reply arrives as a new turn once the session is idle. OpenCode 1 has the tool but sees your reply only when it reads the thread.',
        src: 'IB:224; WAKE',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: { level: 'yes', label: 'Yes', detail: 'The plan agent sends its plan with the `submit_plan` tool and waits for your decision.', src: 'apps/opencode-plugin/README.md:50,79,198; INST:321' },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/opencode-plugin/README.md:47,69' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: 'Mark up a file or a folder or a URL, or the last reply.', src: 'apps/opencode-plugin/README.md:182-184' },
      ask: {
        level: 'part',
        label: 'OpenCode 2',
        detail: 'On OpenCode 2 the session answers questions in code review and annotation. In plan review it gives a quick answer from what it already knows.',
        src: 'AIF:21; apps/opencode-plugin/README.md:50',
      },
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL, see: 'The installer ends with `Then restart OpenCode (OpenCode 2: run opencode2 reload).`' },
      { do: 'Add the plugin to `opencode.json`. This is OpenCode 2.', file: 'opencode.json', code: '{ "plugins": [{ "package": "@plannotator/opencode@latest" }] }', prompt: 'before' },
      openInbox('The Inbox opens in your browser. Settings → Agents lists OpenCode through `Plannotator’s plugin`.'),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Reload OpenCode.', code: 'opencode2 reload', see: '`opencode2 plugin list` shows `plannotator` and OpenCode has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      onWindows,
      { title: 'OpenCode 1', steps: [{ do: 'OpenCode 1 reads `plugin`. Restart OpenCode after. It gets the tool but replies don’t wake it.', file: 'opencode.json', code: '{ "plugin": ["@plannotator/opencode@latest"] }' }] },
      { title: 'Turn the tool on without the Inbox', steps: [{ do: 'Merge this into your Plannotator config. Then reload OpenCode.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "opencode": true } }' }] },
    ],
    check: wakeCheck('OpenCode'),
    trouble: [
      {
        symptom: 'OpenCode has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the plugin in your global OpenCode config. If you turned the tool off yourself, turn it on in Settings → Agents. Then run `opencode2 reload` on OpenCode 2 or restart OpenCode 1.',
        src: 'IB:74,220,437-438; packages/server/inbox-agents.ts:1582-1590',
      },
      {
        symptom: 'OpenCode says `Plugin is not configured`',
        fix: 'Update the plugin.',
        code: 'opencode2 models && opencode2 plugin update @plannotator/opencode@latest',
        src: 'apps/opencode-plugin/README.md:43',
      },
      {
        symptom: 'An update didn’t load',
        fix: 'Point the plugin at `@latest` rather than an exact version. Then `opencode2 reload` or `opencode2 service restart`.',
        src: 'apps/opencode-plugin/README.md:41-45',
      },
      { ...neverWoken('OpenCode 1'), symptom: 'On OpenCode 1 your reply never shows up on its own' },
      noBinary,
      inboxLog,
    ],
    limits: [
      { text: 'Cancelling a turn doesn’t close a review that is open.', src: 'apps/opencode-plugin/README.md:51' },
      { text: 'The Windows installers don’t update the OpenCode 2 service for you.', src: 'docs/agent-guides/opencode-t3-and-codex.md:136' },
    ],
    examples: [
      'Ask the plan agent for a plan and review it in Plannotator.',
      'Answer a question with picture choices in the Inbox.',
    ],
    shot: {
      name: 'question-pictures',
      alt: 'A question from OpenCode with three invoice layouts as picture choices and the second one picked',
    },
    docs: 'https://docs.plannotator.ai/open-source/agents/opencode',
  },
  {
    slug: 'deepseek-harness',
    name: 'DeepSeek Harness',
    tier: 'plugin',
    lede: 'The plugin gives DeepSeek Harness the Inbox tool and plan review. Your reply arrives once it is idle.',
    diff: 'Plan and code review · annotate',
    inbox: {
      tool: offAtFirst(
        'The plugin gives the agent a `plannotator_inbox` tool. It is off until you turn it on in the Inbox’s Settings, because DeepSeek Harness sends every tool with each request.',
        'IB:228-234; apps/dsh-plugin/README.md',
      ),
      reply: { level: 'yes', label: 'Wakes it', detail: 'Your reply arrives as a new turn once the session is idle. Send now steers it into the running turn.', src: 'IB:234; WAKE' },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: { level: 'yes', label: 'Yes', detail: 'When the agent leaves plan mode the plan opens in Plannotator and DeepSeek Harness waits for your decision.', src: 'apps/dsh-plugin/README.md (How it works, Plan review)' },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request without holding the session.', src: 'apps/dsh-plugin/README.md (Review, annotate, last)' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: '`/plannotator-annotate` marks up a file or a folder or a URL. `/plannotator-last` marks up the last reply.', src: 'apps/dsh-plugin/README.md (Review, annotate, last)' },
      ask: { ...noAsk, src: 'docs/agent-guides/code-review.md:712; AIF:17-21' },
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      { do: 'Add the plugin to the profile you use.', code: 'dsh plugin --profile <profile> add @plannotator/dsh', prompt: 'before' },
      openInbox('The Inbox opens in your browser. Settings → Agents lists DeepSeek Harness.'),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Restart DeepSeek Harness.', see: 'The agent has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      { title: 'DeepSeek Harness Desktop', steps: [{ do: 'Open and quit Desktop once. Then add the plugin to its profile.', code: 'dsh plugin --profile desktop add @plannotator/dsh' }] },
      { title: 'From the Plugins page', steps: [{ do: 'Add `@plannotator/dsh` from the Plugins page in DeepSeek Harness Web or Desktop.' }] },
      { title: 'Turn the tool on without the Inbox', steps: [{ do: 'Merge this into your Plannotator config. Then restart DeepSeek Harness.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "dsh": true } }' }] },
    ],
    check: wakeCheck('DeepSeek Harness'),
    trouble: [
      {
        symptom: 'The agent has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the plugin. If you turned the tool off yourself, turn it on in Settings → Agents. Then restart DeepSeek Harness.',
        src: 'IB:75,230; HELP:385; packages/server/inbox-agents.ts:1582-1590',
      },
      {
        symptom: 'No tool in a headless or sdk or acp profile',
        fix: 'Those profiles get no tool and no wake. Use an interactive profile.',
        src: 'IB:236',
      },
      {
        symptom: 'You connected it as an MCP server',
        fix: 'Use the plugin instead. Over MCP the Inbox can’t tell DeepSeek Harness sessions apart and can’t wake them.',
        src: 'HELP:385; HAR (dsh)',
      },
      inboxLog,
    ],
    limits: [
      { text: 'Needs DeepSeek Harness 0.2.1-rc.2 or newer and below 0.4.0.', src: 'apps/dsh-plugin/README.md (Requirements)' },
      { text: 'There is no reminder about the Inbox at the start of a session yet.', src: 'IB:234' },
      { text: 'By default DeepSeek Harness sends its session to DeepSeek, and that includes the Inbox messages the agent reads.', src: 'IB:240' },
      { text: 'Not verified on Windows.', src: 'apps/dsh-plugin/README.md (only a default binary path for Windows)' },
    ],
    examples: ['Leave plan mode and the plan opens in Plannotator.'],
  },
  {
    slug: 'cline',
    name: 'Cline',
    tier: 'plugin',
    lede: 'The plugin gives every Cline session the Inbox tool. Your reply arrives once the session is idle.',
    diff: 'Inbox only',
    inbox: {
      tool: offAtFirst(
        'The plugin gives Cline a `plannotator_inbox` tool. It is off until you turn it on in the Inbox’s Settings, because Cline sends every tool with each request.',
        'apps/cline-plugin/README.md (Turn it on)',
      ),
      reply: { level: 'yes', label: 'Wakes it', detail: 'Your reply waits until the session is idle and then starts a turn. It never goes into a running turn.', src: 'apps/cline-plugin/README.md (Good to know); WAKE' },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('apps/cline-plugin/index.ts (Inbox only)'),
      review: { level: 'no', label: 'No', detail: 'The plugin has no review command.', src: 'apps/cline-plugin/index.ts' },
      annotate: { level: 'no', label: 'No', detail: 'The plugin has no annotate command.', src: 'apps/cline-plugin/index.ts' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      { do: 'Add the plugin.', code: 'cline plugin install npm:@plannotator/cline', prompt: 'before' },
      openInbox('The Inbox opens in your browser. Settings → Agents lists Cline.'),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Start a new Cline session.', see: 'The new session has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      {
        title: 'Legacy VS Code extension',
        steps: [{ do: 'It loads no plugins. In MCP Servers → Configure → Configure MCP Servers paste this. Replies don’t wake it this way.', code: MCP_JSON }],
      },
      { title: 'Turn the tool on without the Inbox', steps: [{ do: 'Merge this into your Plannotator config. It applies to new sessions.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "cline": true } }' }] },
    ],
    check: wakeCheck('Cline'),
    trouble: [
      {
        symptom: 'Cline has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the plugin. If you turned the tool off yourself, turn it on in Settings → Agents. Then start a new session. A running session keeps the tools it started with.',
        src: 'HELP:386,392 (Cline with its plugin); packages/server/inbox-agents.ts:1234-1243 (AG cline: a tool way with the plugin)',
      },
      {
        symptom: 'A reply arrives only after you type',
        fix: 'Cline stops a plugin after 30 idle minutes. Type anything in that session and the reply comes in.',
        src: 'apps/cline-plugin/README.md (Good to know)',
      },
      { symptom: 'No Send now', fix: 'Cline takes a reply only when it is idle, so there is no Send now.', src: 'HELP:415' },
      inboxLog,
    ],
    limits: [
      { text: 'Works in the Cline CLI and Kanban and the desktop app and the new VS Code extension.', src: 'apps/cline-plugin/README.md (Install)' },
      { text: 'Not verified on Windows.', src: 'docs/agent-guides/inbox-notifications-and-agents.md:252 (tests run on macOS and Linux)' },
    ],
    examples: ['Ask Cline to send you a question with options and pick one in the Inbox.'],
  },
  {
    slug: 'openclaw',
    name: 'OpenClaw',
    tier: 'plugin',
    lede: 'The plugin gives your own OpenClaw chats the Inbox tool. Your reply comes back into the same chat as a new message.',
    diff: 'Inbox only · your own chats only',
    inbox: {
      tool: offAtFirst(
        'The plugin gives OpenClaw a `plannotator_inbox` tool in your own chats. It is off until you turn it on, because OpenClaw sends every tool with each request.',
        'apps/openclaw-plugin/README.md:31',
      ),
      reply: {
        level: 'yes',
        label: 'Wakes it',
        detail: 'Your reply goes into the same chat as a new message, after the turn that is running. OpenClaw 2026.11.5-beta.1 or newer.',
        src: 'apps/openclaw-plugin/README.md:23,42; NA:256,260; WAKE',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('apps/openclaw-plugin/openclaw.plugin.json (contracts.tools: plannotator_inbox only)'),
      review: { level: 'no', label: 'No', detail: 'The plugin has no review command.', src: 'apps/openclaw-plugin/openclaw.plugin.json' },
      annotate: { level: 'no', label: 'No', detail: 'The plugin has no annotate command.', src: 'apps/openclaw-plugin/openclaw.plugin.json' },
      ask: noAsk,
    },
    setup: [
      installNew,
      {
        do: 'Add the plugin. It needs OpenClaw 2026.11.5-beta.1 or newer (tested on 2026.11.5-beta.2). The running Gateway loads it without a restart.',
        code: OPENCLAW_INSTALL,
        prompt: 'before',
      },
      openInbox('The Inbox opens in your browser. Settings → Agents lists OpenClaw.'),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Send a new message in one of your own OpenClaw chats.', see: 'The agent has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      {
        title: 'Turn the tool on by hand',
        steps: [{ do: 'Merge this into your Plannotator config. The Inbox must be on (`plannotator inbox`). It applies from the next message in each chat.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "openclaw": true } }' }],
      },
    ],
    check: wakeCheck('OpenClaw'),
    trouble: [
      {
        symptom: 'OpenClaw has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the plugin. If you turned the tool off yourself, turn it on in Settings → Agents. It applies from the next message in each chat.',
        src: 'apps/openclaw-plugin/README.md:31; NA:257,262',
      },
      {
        symptom: 'OpenClaw has no `plannotator_inbox` tool in a group or channel',
        fix: 'Only your own chats get it: OpenClaw on this computer and your own direct messages. Never a group or a channel, even when you write there.',
        src: 'apps/openclaw-plugin/README.md:37-38; NA:258',
      },
      {
        symptom: 'OpenClaw refuses to install the plugin',
        fix: 'The plugin needs OpenClaw 2026.11.5-beta.1 or newer. Older OpenClaw, such as 2026.11.3, refuses to install it.',
        src: 'apps/openclaw-plugin/package.json (openclaw.install.minHostVersion >=2026.11.5-beta.1); the integration builder’s fact-check',
      },
      {
        symptom: 'The plugin does nothing after you installed it again',
        fix: 'After `openclaw plugins uninstall` OpenClaw keeps the plugin turned off. Turn it back on.',
        code: 'openclaw plugins enable plannotator',
        src: 'apps/openclaw-plugin/README.md:43',
      },
      { symptom: 'No Send now', fix: 'A plugin can’t steer a running OpenClaw turn, so your reply waits for the turn to end.', src: 'NA:260' },
      inboxLog,
    ],
    limits: [
      { text: 'After `/new` your reply goes into the chat’s new conversation.', src: 'apps/openclaw-plugin/README.md:44' },
      {
        text: 'OpenClaw must run on the same computer as the Inbox. Pair an OpenClaw on a server in Settings → Cloud agents instead.',
        src: 'apps/openclaw-plugin/README.md:23,45; CL:9 (the `openclaw` cloud kind)',
      },
      { text: 'Not verified on Windows.', src: 'apps/openclaw-plugin/inbox.test.ts (a fake OpenClaw host; nothing runs a real OpenClaw on Windows)' },
    ],
    examples: ['Ask OpenClaw to send you a question. Answer it in the Inbox and OpenClaw goes on with your answer in the same chat.'],
  },
  {
    slug: 'hermes-agent',
    name: 'Hermes Agent',
    tier: 'plugin',
    lede: 'The plugin gives Hermes Agent the Inbox tool in your own sessions. Your reply starts a turn in the session that asked.',
    diff: 'Inbox only · your own sessions only',
    inbox: {
      tool: offAtFirst(
        'The plugin gives Hermes a `plannotator_inbox` tool in your own sessions. It is off until you turn it on, because Hermes sends every tool with each request.',
        'apps/hermes-plugin/README.md:20; IB:252',
      ),
      reply: {
        level: 'yes',
        label: 'Wakes it',
        detail: 'Your reply starts a turn in the Hermes session that asked once it is idle, through Hermes’s own plugin system. It needs one Hermes setting on, which `plannotator inbox` turns on for you.',
        src: 'IB:252; NA:269-270; apps/hermes-plugin/hermes.py:64-75; WAKE',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('apps/hermes-plugin/plugin.yaml (provides plannotator_inbox only); PR #3217 (no /plan review hook)'),
      review: { level: 'no', label: 'No', detail: 'The plugin has no review command.', src: 'apps/hermes-plugin/plugin.yaml' },
      annotate: { level: 'no', label: 'No', detail: 'The plugin has no annotate command.', src: 'apps/hermes-plugin/plugin.yaml' },
      ask: noAsk,
    },
    setup: [
      installNew,
      { do: 'Add the plugin.', code: 'hermes plugins install backnotprop/plannotator/apps/hermes-plugin --enable', prompt: 'before' },
      openInbox(
        'The terminal says `Connected Hermes Agent … to the Inbox` and that Plannotator turned on Hermes Agent’s `plugins.entries.plannotator.allow_gateway_injection` so your replies can start a turn in the session that asked.',
      ),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Start a new Hermes session.', see: 'The session has a `plannotator_inbox` tool.', prompt: 'after' },
    ],
    other: [
      {
        title: 'Let replies start a turn yourself',
        steps: [{ do: 'Run this when `plannotator inbox` couldn’t. It applies without restarting Hermes.', code: 'hermes config set plugins.entries.plannotator.allow_gateway_injection true' }],
      },
      {
        title: 'Turn the tool on by hand',
        steps: [{ do: 'Merge this into your Plannotator config. The Inbox must be on (`plannotator inbox`). It applies to new Hermes sessions.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "hermes": true } }' }],
      },
    ],
    check: wakeCheck('Hermes Agent'),
    trouble: [
      {
        symptom: 'Hermes has no `plannotator_inbox` tool',
        fix: 'Run `plannotator inbox` once: it turns the tool on when it finds the plugin. If you turned the tool off yourself, turn it on in Settings → Agents. Then start a new Hermes session. A running one keeps the tools it started with.',
        src: 'IB:76,252; apps/hermes-plugin/README.md:20; NA:266',
      },
      {
        symptom: 'Your reply never shows up on its own',
        fix: 'Hermes hasn’t let the plugin start a turn. Run this. Until then your reply is saved and Hermes sees it when it next reads the thread.',
        code: 'hermes config set plugins.entries.plannotator.allow_gateway_injection true',
        src: 'apps/hermes-plugin/__init__.py:15,156; apps/hermes-plugin/hermes.py:64-69; NA:270',
      },
      {
        symptom: 'The classic command-line window doesn’t show your reply',
        fix: 'In Hermes’s classic command-line window (`hermes`) your reply still starts a turn and is saved in the session, but that window doesn’t show it. Hermes’s TUI (`hermes --tui`) shows your reply and the answer as they happen.',
        src: 'apps/hermes-plugin/README.md:26',
      },
      {
        symptom: 'The tool refuses in a chat',
        fix: 'Only your own sessions get it: the terminal and the TUI and the Desktop app and your own direct messages. Your direct messages count when you are on that platform’s DM admin list (`allow_admin_from`) or when its allowlist names only you.',
        src: 'apps/hermes-plugin/README.md:24; IB:252',
      },
      { symptom: 'No Send now', fix: 'Hermes takes a reply only when the session is idle, so there is no Send now.', src: 'apps/hermes-plugin/README.md:25; NA:269' },
      {
        symptom: 'You want replies to stop starting turns',
        fix: 'Turn the setting off. Hermes then sees your replies when it reads the thread.',
        code: 'hermes config set plugins.entries.plannotator.allow_gateway_injection false',
        src: 'packages/core/inbox-hermes.ts:7; PR #3238',
      },
      inboxLog,
    ],
    limits: [
      {
        text: 'Your reply starts a turn only while one Hermes setting is on. `plannotator inbox` turns it on for you. With it off your reply is saved and Hermes sees it only when it next reads the thread.',
        src: 'NA:270; apps/hermes-plugin/README.md:14; apps/hermes-plugin/__init__.py:15',
      },
      {
        text: 'In Hermes’s classic command-line window (`hermes`) your reply still starts a turn and is saved in the session, but that window doesn’t show it. Hermes’s TUI (`hermes --tui`) shows your reply and the answer as they happen.',
        src: 'apps/hermes-plugin/README.md:26',
      },
      {
        text: 'Hermes and Plannotator must run on the same computer. Pair a Hermes Agent on a server in Settings → Cloud agents instead.',
        src: 'apps/hermes-plugin/README.md:7; CL:8 (the `hermes` cloud kind)',
      },
      {
        text: 'Tested on Hermes Agent 0.23.1 on Linux, with a stand-in model. Not yet tested on macOS, in the Desktop app, or with real chat accounts.',
        src: 'apps/hermes-plugin/README.md:27; the repo’s tests use a stub of Hermes (NA:272)',
      },
      { text: 'Not verified on Windows.', src: 'tests/hermes-plugin.test.ts (a stub of Hermes)' },
    ],
    examples: [
      'Ask Hermes to send you a question with options and pick one in the Inbox.',
      'Write to a Hermes session from New message in the Inbox.',
    ],
  },
  {
    slug: 'codex',
    name: 'Codex',
    tier: 'hooks',
    lede: 'Codex reaches the Inbox through MCP and a hook reviews its plans. On Codex 0.149 or newer your reply arrives as its next turn.',
    diff: 'Starts from the Inbox with permission cards · reply wakes 0.149 and newer · plan review at the end of a turn',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds the `plannotator-inbox` MCP server to Codex for you. The Codex app and IDE extension share it.', 'IB:78; AG (codex)'),
      reply: {
        level: 'part',
        label: 'Wakes Codex 0.149+',
        detail: 'With Codex 0.149 or newer your reply arrives in the thread that asked as its next turn, never in the middle of one. An older Codex sees it when it reads the thread.',
        src: 'IB:338; WAKE; packages/server/inbox-codex-wake.ts',
      },
      start: { level: 'yes', label: 'Yes', detail: 'Pick New Codex session on macOS, Linux, or native Windows. Use Codex 0.149 or newer on PATH, signed in and connected to Inbox through MCP.', src: 'LCH:214-216 (CODEX_LAUNCH_MIN_VERSION 0.149.0)' },
      permissions: launchedOnly(
        'In a session the Inbox started, Codex’s approvals for commands and file changes come to the Inbox as cards.',
        'LCH:220 (inbox-launch-codex-permission.ts)',
      ),
    },
    plannotator: {
      plan: {
        level: 'part',
        label: 'At the end of a turn',
        detail: 'Codex has no plan mode exit to catch, so a Stop hook opens the plan once the turn ends. Send feedback and Codex revises the plan in the same turn.',
        src: 'apps/codex/README.md:5,65,72; docs/agent-guides/opencode-t3-and-codex.md:253',
      },
      review: { level: 'yes', label: 'Yes', detail: '`$plannotator-review` (or `!plannotator review`) opens your changes or a pull request.', src: 'apps/codex/README.md:88-94' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: '`!plannotator annotate` marks up a file. `!plannotator last` marks up Codex’s last reply.', src: 'apps/codex/README.md:98-110' },
      ask: noAsk,
    },
    setup: [
      {
        do: 'Install Plannotator. It turns on Codex hooks and adds the plan review hook.',
        code: INSTALL,
        see: '`Restart Codex Desktop or CLI after installing.` and `Plan review is configured through the Codex Stop hook.`',
      },
      openInbox('The terminal says `Connected Codex … to the Inbox`. Settings → Agents lists Codex through `MCP server`.'),
      { do: 'Restart Codex. Your reply wakes it from Codex 0.149 on.', code: 'codex --version' },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'This also adds it to the Codex app and the IDE extension. Restart them after.', code: 'codex mcp add plannotator-inbox -- plannotator inbox mcp' }] },
      { title: 'In the Codex app', steps: [{ do: 'Settings → MCP servers → Add server → STDIO with the command `plannotator inbox mcp`. Then restart.' }] },
      {
        title: 'Plan review hook by hand',
        steps: [
          { do: 'Turn hooks on.', file: '~/.codex/config.toml', code: '[features]\nhooks = true' },
          { do: 'Add the Stop hook. Use the full path to `plannotator` for Codex Desktop.', file: '~/.codex/hooks.json', code: '{ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "plannotator", "timeout": 345600 }] }] } }' },
        ],
      },
      onWindows,
    ],
    check: {
      do: 'Paste this into Codex.',
      code: TEST,
      see: 'A question arrives in the Inbox. Answer it and press Send. The thread reads `Queued for Codex; it gets this as its next turn.` and Codex picks it up when its turn ends.',
    },
    trouble: [
      {
        symptom: 'Your reply isn’t delivered',
        fix: 'It needs Codex 0.149 or newer and a `codex` the Inbox can find on its `PATH` or in the ChatGPT app. An older Codex reads the reply when it checks the thread.',
        src: 'IB:452; IB:338',
      },
      {
        symptom: '`plannotator inbox` says Codex before 0.35 has no `codex mcp add`',
        fix: 'Update Codex or add `plannotator-inbox` to its `config.toml` by hand.',
        src: 'packages/server/inbox-agents.ts:986',
      },
      {
        symptom: 'Plan review never opens in the Codex app',
        fix: 'The app may not see your shell’s `PATH`. Put the full path to `plannotator` in `hooks.json` and restart Codex.',
        src: 'apps/codex/README.md:63',
      },
      {
        symptom: 'The installer says the Codex hooks file couldn’t be merged',
        fix: 'Follow Plan review hook by hand under Other ways.',
        src: 'SH:1711-1720',
      },
      { symptom: 'A `codex exec` run never got your reply', fix: 'One-shot runs end before a reply. It stays in the Inbox for a later run to read.', src: 'IB:338' },
      { symptom: 'No Send now', fix: 'Codex takes a reply only as its next turn, so there is no Send now.', src: 'IB:338' },
      { symptom: 'Starting Codex from the Inbox says to sign in', fix: 'Run `codex login` in a terminal.', code: 'codex login', src: 'packages/core/inbox-launch-ready.ts:45; SET:381' },
      {
        symptom: 'A Codex session the Inbox started says `Codex’s turn ended with an error`',
        fix: 'Codex refused the turn, for example a model your login doesn’t allow or an expired login. The note gives Codex’s own words. Fix that in Codex and reply again.',
        src: 'LCH:222 (A failed turn); packages/server/inbox-launch-host.ts:99',
      },
      inboxLog,
    ],
    limits: [
      { text: 'Plan review doesn’t work on Windows, because Codex hooks are off there.', src: 'scripts/install.ps1:1314-1322; INST:431' },
      { text: 'On Windows, use Copy attach command to open the session in PowerShell; Open in Terminal is unavailable.', src: 'docs/agent-guides/inbox-launch.md#windows' },
      { text: 'In a session the Inbox started, a question Codex asks on its own is answered Cancel for now. Questions it sends to the Inbox work.', src: 'LCH:221' },
    ],
    examples: [
      'Ask Codex for a plan. It opens in Plannotator when the turn ends.',
      '`$plannotator-review` opens your changes for review.',
      'Pick New Codex session in the Inbox to start one from there.',
    ],
    docs: 'https://docs.plannotator.ai/open-source/agents/codex',
  },
  {
    slug: 't3-code',
    name: 'T3 Code',
    tier: 'hooks',
    lede: 'Claude threads in T3 Code get the Inbox tool from the Claude Code plugin with no T3 setup. Your reply arrives in the thread as a new turn. Codex threads in T3 get it too when T3 runs on the same computer as the Inbox.',
    diff: 'Inbox from the Claude Code plugin · reply wakes Claude threads, and Codex threads on the same computer · reviews and Ask this session with the opt-in hook',
    inbox: {
      tool: {
        level: 'yes',
        label: 'From the Claude Code plugin',
        detail: 'With the Claude Code plugin, Claude in a T3 thread has the `plannotator_inbox` tool. Nothing to set up in T3.',
        src: 'docs/agent-guides/claude-code-mod.md (A T3 Code thread); PR #3362',
      },
      reply: {
        level: 'part',
        label: 'Wakes Claude and Codex threads',
        detail: 'While T3 keeps the thread’s Claude running your reply arrives in the thread as a new turn. T3 stops an idle Claude after about 30 minutes. After that a one-time T3 sign-in delivers your reply, and until then the line under it says it is waiting. A Codex thread in T3 gets your reply as a new turn when T3 runs on the same computer as the Inbox, with no sign-in. Other agents in T3, and Codex threads when T3 is on another computer, see your reply when they read the thread.',
        src: 'NA:291,298-300 (the mod delivers while it polls, then the T3 wake under a grant; t3_wait); docs/agent-guides/claude-code-mod.md (30 minutes); PR #3365',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: {
        level: 'no',
        label: 'No',
        detail: 'T3 owns Plan mode and shows its own plan card. The T3 hook doesn’t route plans to Plannotator.',
        src: 'packages/t3-code/README.md:70 (no ExitPlanMode routing)',
      },
      review: {
        level: 'part',
        label: 'With the T3 hook',
        detail: 'Install with `--with-t3`. When Claude in a T3 thread runs `plannotator review` as a Bash command your comments go back to that thread. A `/plannotator-review` you type isn’t routed.',
        src: 'packages/t3-code/README.md:9-17,50-60,66; packages/t3-code/hook.ts:14-17 (PreToolUse Bash only); apps/skills/claude/plannotator-review/SKILL.md:14 (the skill runs the command itself)',
      },
      annotate: {
        level: 'part',
        label: 'With the T3 hook',
        detail: 'With the `--with-t3` hook, `plannotator annotate` and `plannotator last` route back to the T3 thread when Claude runs them as Bash commands. The slash commands you type aren’t routed.',
        src: 'packages/t3-code/README.md:50-58,66; packages/t3-code/hook.ts:14-17; packages/t3-code/hook-routing.ts',
      },
      ask: {
        level: 'part',
        label: 'With the T3 hook',
        detail: 'With the `--with-t3` hook, Ask this session sends your question into the T3 thread and shows its answer in the review.',
        src: 'packages/t3-code/README.md:3',
      },
    },
    setup: [
      installNew,
      {
        do: 'Add the Claude Code plugin. Skip this if `claude plugin list` already shows `plannotator@plannotator`.',
        code: 'claude plugin marketplace add backnotprop/plannotator\nclaude plugin install plannotator@plannotator',
        prompt: 'before',
      },
      openInbox('The Inbox opens in your browser.'),
      { do: 'Start a new Claude thread in T3.', see: 'Claude in the thread has a `plannotator_inbox` tool. It needs Claude Code 2.1.287 or newer.', prompt: 'after' },
      { do: 'So your replies still arrive after T3 stops an idle Claude, sign Plannotator in to T3 once. In T3 open Settings → Environments. Open the environment’s menu and choose Copy MCP URL.' },
      {
        do: 'Sign in with that URL. On T3’s sign-in page choose Supervised or higher.',
        code: 'plannotator t3 login --url <T3 MCP URL>',
        see: 'The terminal prints `Authorize Plannotator in T3:` and T3’s sign-in page opens.',
      },
    ],
    other: [
      { title: 'The review hook', steps: [{ do: 'Install with the T3 hook. Then a `plannotator review` that Claude runs as a Bash command sends your comments back to the thread. macOS and Linux.', code: 'curl -fsSL https://plannotator.ai/install.sh | bash -s -- --with-t3' }] },
      {
        title: 'Without the Claude Code mod',
        steps: [{ do: 'When the mod is off or Claude Code is older than 2.1.287 the plugin adds no tool. Sign in to T3 and connect the Inbox through MCP instead.', code: 'claude mcp add -s user plannotator-inbox -- plannotator inbox mcp --t3' }],
      },
      { title: 'All the details', steps: [{ do: 'The T3 help lists every step and option.', code: 'plannotator t3 --help' }] },
    ],
    check: wakeCheck('the T3 thread', 'T3 Code'),
    trouble: [
      {
        symptom: 'The log says `No T3 grant reaches thread`',
        fix: 'The sign-in expired or was revoked. It lasts 30 days. Sign in again.',
        code: 'plannotator t3 login --url <T3 MCP URL>',
        src: 'packages/t3-code/auth.ts; packages/t3-code/README.md',
      },
      { symptom: 'T3 answers `capability_denied`', fix: 'Sign in again and choose Supervised or higher. Read only can’t send replies.', src: 'INST:377; packages/t3-code/README.md' },
      { symptom: '`plannotator t3 login` says `--url is required`', fix: 'Copy the URL from T3 Settings → Environments → Copy MCP URL.', src: 'packages/t3-code/cli.ts:42' },
      { symptom: 'No Inbox tools outside T3', fix: 'That is how `--t3` works: the server lists its tools only inside a T3 thread.', src: 'INST:377; apps/hook/server/cli.ts:590-591' },
      {
        symptom: 'A review doesn’t go back to the thread',
        fix: 'Ask Claude to run `plannotator review` itself: a `/plannotator-review` you type isn’t routed. Otherwise read `t3-code/hook.log` in your Plannotator data folder. A hook added before T3 reported itself as `t3-code` never runs: install with `--with-t3` again. Then start a new thread.',
        src: 'packages/t3-code/README.md:36,66; packages/t3-code/hook.ts:14-17',
      },
      {
        symptom: 'Sign-in works but nothing arrives',
        fix: 'Use the same `PLANNOTATOR_DATA_DIR` for the sign-in and the Inbox and the hook.',
        src: 'packages/t3-code/README.md (data directory)',
      },
      { symptom: 'A Codex or OpenCode or Pi thread in T3 isn’t woken', fix: 'A Codex thread wakes only when T3 runs on the same computer as the Inbox, and not on Windows. OpenCode and Pi threads aren’t woken. They see your reply when they read the thread.', src: 'packages/server/inbox-codex-wake.ts (sendToT3); packages/server/inbox-t3-local.ts (installed: no t3 command, or Windows)' },
      {
        symptom: 'Your reply says `Waiting for T3 Code`',
        fix: 'In a Claude thread, T3 stopped the thread’s Claude and no sign-in can put your reply in. Run the sign-in the line shows. If it says T3 isn’t answering, open T3. The reply goes in by itself after that.',
        code: 'plannotator t3 login --url <T3 MCP URL>',
        src: 'packages/core/inbox-t3.ts inboxT3WaitLine; NA:299',
      },
    ],
    limits: [
      { text: 'Codex threads in T3 get your reply in the thread only when T3 runs on the same computer as the Inbox. Other agents in T3 don’t yet.', src: 'packages/server/inbox-codex-wake.ts (sendToT3, local t3 command only); NA:337 (an OpenCode or Pi thread in T3 has no T3 identity)' },
      {
        text: 'The review hook routes only a plain `plannotator review` or `annotate` or `last` that Claude runs as a Bash command. A slash command you type and compound commands and subagents and a folder below the project aren’t routed.',
        src: 'packages/t3-code/README.md:60,66; packages/t3-code/hook.ts:14-17; packages/t3-code/hook-routing.ts',
      },
      {
        text: 'A sign-in lasts 30 days and isn’t renewed. After that a reply to a thread whose Claude T3 stopped waits in the Inbox, and the line under it says to sign in again.',
        src: 'packages/t3-code/usage.ts:25; packages/core/inbox-t3.ts inboxT3WaitLine (sign_in_again)',
      },
      { text: 'Plannotator doesn’t review plans in T3: T3 shows its own plan card.', src: 'packages/t3-code/README.md:70' },
      { text: 'The review hook adds about 320 ms to each Bash call in any Agent SDK session.', src: 'packages/t3-code/README.md:17' },
      { text: 'No Send now. No row in Settings → Agents yet. Not on Windows yet.', src: 'packages/inbox/components/AgentsSettings.tsx (no t3 row); scripts/install.ps1 (no T3 flag)' },
      { text: 'Tested on T3 Nightly 0.0.46.', src: 'packages/t3-code/README.md' },
    ],
    examples: ['Ask Claude in a T3 thread to run `plannotator review`. Your comments go back to that thread.'],
  },
  {
    slug: 'antigravity',
    name: 'Antigravity',
    tier: 'mcp',
    lede: 'Google Antigravity (the App, the IDE and the agy CLI) reaches the Inbox through MCP. Your reply starts a turn in the conversation that asked. In agy the agent first runs one command.',
    diff: 'Reply wakes it · starts from the Inbox with permission cards · App, IDE and agy',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds one `plannotator-inbox` key to `~/.gemini/config/mcp_config.json`, the file the App, the IDE and agy all read.', 'AG (antigravity); packages/server/inbox-agents.ts'),
      reply: {
        level: 'yes',
        label: 'Wakes it',
        detail: 'The Inbox sends your reply into the conversation with Antigravity’s own agent API. An idle conversation starts a turn with it; a busy one reads it at its next step. In agy the agent runs `plannotator inbox antigravity` once per launch first; the App and the IDE need nothing.',
        src: 'packages/server/inbox-antigravity-wake.ts; apps/hook/server/inbox-antigravity-command.ts',
      },
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Antigravity session in a new message, on macOS or Linux. agy 1.5.9 or newer and signed in. The Inbox runs that session, so it pauses when the Inbox stops and your next reply continues it.',
        src: 'packages/server/inbox-launch-antigravity.ts:1-19,226-237 (on unless PLANNOTATOR_ANTIGRAVITY_LAUNCH is off); packages/core/inbox-antigravity.ts:50 (1.5.9)',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Antigravity’s approvals come to the Inbox as cards.',
        'packages/server/inbox-launch-antigravity-permission.ts',
      ),
    },
    plannotator: {
      plan: noPlan('No Antigravity plan hook in Plannotator'),
      review: { level: 'part', label: 'From the terminal', detail: 'Ask the agent to run `plannotator review`.', src: 'apps/hook/server/index.ts (review command)' },
      annotate: filesOnly('Ask the agent to run `plannotator annotate <file>`.', 'apps/hook/server/index.ts (annotate command)'),
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The terminal says `Connected Antigravity … to the Inbox`.'),
      { do: 'Restart the Antigravity App or IDE. A new agy session has it at once.' },
      // agy hands its agent API only to commands its own agent runs (apps/hook/server/inbox-antigravity-command.ts).
      {
        do: 'In agy, ask the agent to run this once each time you start agy. It works only when the agent runs it, not in your own terminal.',
        code: 'plannotator inbox antigravity',
        see: 'The command’s answer starts with `Done:`.',
      },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'Merge this into `mcpServers`. The App, the IDE and agy read the same file.', file: '~/.gemini/config/mcp_config.json', code: MCP_JSON }] },
      onWindows,
    ],
    check: wakeCheck('Antigravity'),
    trouble: [
      {
        symptom: 'In agy, your reply never shows up on its own',
        fix: 'The agent hasn’t run `plannotator inbox antigravity` since agy started. Ask it to. Until then your reply is saved, and the agent sees it when it next reads the thread. `agy -p` ends after its turn, so it can only read the thread.',
        src: 'apps/hook/server/inbox-antigravity-command.ts; packages/server/inbox-antigravity-wake.ts (saved for the agent’s next read)',
      },
      { symptom: 'The App doesn’t list the `plannotator-inbox` tools', fix: 'The App reads its MCP file when it starts. Restart it.', src: 'packages/server/inbox-agents.ts formatConnectReport' },
      dockPath,
      inboxLog,
    ],
    limits: [
      { text: 'Tested with agy 1.5.9 and the App 2.32.1 on macOS. The IDE, Windows and Linux are untested.', src: 'packages/server/inbox-antigravity-wake.ts (the versions in its header)' },
      { text: 'In a session the Inbox started, a turn can hang after you deny an approval.', src: 'docs/agent-guides/inbox-launch.md (Antigravity, Known open item)' },
    ],
    examples: ['Ask the agent to send you a question in the Plannotator Inbox, then answer it there.'],
  },
  {
    slug: 'qwen-code',
    name: 'Qwen Code',
    tier: 'hooks',
    lede: 'An extension opens Qwen Code’s plans in Plannotator and it reaches the Inbox through MCP. On macOS and Linux your reply arrives as its next turn.',
    diff: 'Plan review · reply wakes it on macOS and Linux',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds one `plannotator-inbox` key to Qwen’s `settings.json` and keeps your comments in it.', 'IB:80,89; AG (qwen)'),
      reply: {
        level: 'part',
        label: 'Wakes it on macOS and Linux',
        detail: 'With Qwen Code 0.24 or newer in a terminal on macOS or Linux your reply arrives as its next turn. Plannotator registers itself as a trusted sender in Qwen Code to do that.',
        src: 'IB:340-345; WAKE; packages/server/inbox-qwen-wake.ts',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: {
        level: 'part',
        label: 'Yes, approve twice',
        detail: 'When the agent leaves plan mode the plan opens in Plannotator. After you approve Qwen Code asks you to confirm in the terminal too.',
        src: 'apps/qwen-code/README.md (Plan review in Qwen Code)',
      },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/qwen-code/README.md:8' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: '`/plannotator-annotate` marks up a file. `/plannotator-last` marks up the last reply.', src: 'apps/qwen-code/README.md:8' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator. It adds the extension and the skills when it finds Qwen Code 0.13 or newer.', code: INSTALL, see: '`Plan review: when the agent calls exit_plan_mode, the plan opens in your browser.`' },
      openInbox('The terminal says `Plannotator can now send your replies straight into any running Qwen Code session`.'),
      { do: 'Restart Qwen Code.' },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'Merge this into `mcpServers` in Qwen Code’s settings. Don’t use `qwen mcp add`.', file: '~/.qwen/settings.json', code: MCP_JSON }] },
      onWindows,
    ],
    check: wakeCheck('Qwen Code'),
    trouble: [
      { symptom: 'The installer says Qwen Code is older than 0.13.0', fix: 'Update Qwen Code and run the installer again.', src: 'SH:3515-3517' },
      { symptom: 'The installer says the extension is turned off', fix: 'Turn it on.', code: 'qwen extensions enable plannotator', src: 'SH:3524' },
      { symptom: 'You approved the plan but Qwen is still waiting', fix: 'Qwen Code asks you to confirm once more in the terminal. That is expected.', src: 'INST:367' },
      {
        symptom: 'Your reply never shows up on its own',
        fix: 'It needs Qwen Code 0.24 or newer in a terminal on macOS or Linux. `qwen -p` and sessions an editor or `qwen serve` drives aren’t woken.',
        src: 'IB:340-345',
      },
      inboxLog,
    ],
    limits: [
      { text: 'Notes you add when you approve a plan can’t reach the agent, so plan review doesn’t offer them.', src: 'apps/qwen-code/README.md (Plan review in Qwen Code)' },
      { text: 'Replies don’t wake Qwen Code on Windows.', src: 'IB:345' },
    ],
    examples: ['Leave plan mode and the plan opens in Plannotator.'],
  },
  {
    slug: 'gemini-cli',
    name: 'Gemini CLI',
    tier: 'hooks',
    lede: 'A hook opens Gemini CLI’s plans in Plannotator and it reaches the Inbox through MCP.',
    diff: 'Plan review · annotate files only',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds the `plannotator-inbox` MCP server to Gemini CLI for you (Gemini CLI 0.1.19 or newer).', 'IB:79; AG (gemini)'),
      reply: notWoken('WAKE (gemini not in it); SET:288'),
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: {
        level: 'yes',
        label: 'Yes',
        detail: 'Use `/plan`. When the agent leaves plan mode the plan opens in Plannotator and Gemini waits for your decision. Gemini CLI 0.36 or newer.',
        src: 'apps/gemini/README.md:25-38,83',
      },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/gemini/README.md:44' },
      annotate: filesOnly('`/plannotator-annotate` marks up a file. There is no command for the last reply.', 'apps/gemini/commands/ (review, annotate, inbox only)'),
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator. It adds the hook and the commands.', code: INSTALL, see: '`Added plannotator hook to` your Gemini settings.' },
      openInbox('The terminal says `Connected Gemini CLI … to the Inbox`.'),
      { do: 'Start a new Gemini CLI session. Plan review needs Gemini CLI 0.36 or newer.' },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'This adds it in every project.', code: 'gemini mcp add -s user plannotator-inbox plannotator inbox mcp' }] },
      onWindows,
    ],
    check: readCheck('Gemini CLI'),
    trouble: [
      {
        symptom: 'The installer says to add the hook to `~/.gemini/settings.json`',
        fix: 'It couldn’t merge your settings. Add the lines it printed. The Gemini guide has them too.',
        src: 'SH:3218-3265; apps/gemini/README.md:50',
      },
      { symptom: '`plannotator inbox` says Gemini CLI has no `gemini mcp add`', fix: 'Update Gemini CLI to 0.1.19 or newer.', src: 'packages/server/inbox-agents.ts:992' },
      neverWoken('Gemini CLI'),
      inboxLog,
    ],
    limits: [],
    examples: ['Use `/plan` and review the plan in Plannotator.'],
    docs: 'https://docs.plannotator.ai/open-source/agents/gemini-cli',
  },
  {
    slug: 'copilot-cli',
    name: 'GitHub Copilot CLI',
    tier: 'hooks',
    lede: 'The plugin opens Copilot CLI’s plans in Plannotator. You connect the Inbox by hand. A session you start from the Inbox wakes when you reply. One you start in a terminal reads your answers when it checks.',
    diff: 'Plan review · connect the Inbox by hand',
    inbox: {
      tool: mcpByHand('Copilot CLI'),
      reply: launchedOnly(
        'In a session the Inbox started, your reply arrives as its next turn. A session you started in a terminal isn’t woken: it sees your reply when it reads the thread.',
        'packages/server/inbox-launch-acp-agents.ts; packages/server/inbox.ts (acpTableStartedWake)',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Copilot CLI session in a new message, on macOS or Linux, with Copilot CLI signed in. The Inbox runs that session, so it stops when the Inbox stops.',
        src: 'packages/server/inbox-launch-acp-agents.ts',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Copilot CLI’s approvals come to the Inbox as cards you allow or deny.',
        'packages/server/inbox-launch-acp-agents.ts (acpTableSpec)',
      ),
    },
    plannotator: {
      plan: {
        level: 'yes',
        label: 'Yes',
        detail: 'Enter plan mode with Shift+Tab. When the agent leaves plan mode the plan opens in Plannotator and Copilot waits for your decision.',
        src: 'apps/copilot/README.md:28-41; apps/copilot/hooks.json',
      },
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/copilot/README.md:47' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: '`/plannotator-annotate` marks up a file. `/plannotator-last` marks up the last reply.', src: 'apps/copilot/README.md:48-49' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The Inbox opens in your browser.'),
      { do: 'In Copilot CLI add the plugin. Then restart Copilot CLI.', code: '/plugin marketplace add backnotprop/plannotator\n/plugin install plannotator-copilot@plannotator' },
      byHandMcp('Copilot CLI'),
      { do: 'To start one from the Inbox, pick New Copilot CLI session in a new message. Your reply wakes that session.' },
    ],
    other: [onWindows],
    check: readCheck('Copilot CLI'),
    trouble: [
      { symptom: 'Plan review doesn’t open', fix: 'Restart Copilot CLI after you add the plugin. Plan mode is Shift+Tab.', src: 'apps/copilot/README.md:24-41' },
      { symptom: '`/plannotator-last` fails', fix: 'It reads Copilot’s session log, whose format can change between versions. Update Plannotator.', src: 'apps/copilot/README.md:64' },
      dockPath,
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a session the Inbox started is woken. One you started in a terminal sees a reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox.ts (acpTableStartedWake: launched sessions only)',
      },
      { symptom: 'The thread says `Copilot CLI isn\'t signed in`', fix: 'Run `copilot login` in a terminal, then send again.', src: 'packages/server/inbox-launch-acp-agents.ts (acpTableWords)' },
      {
        symptom: 'The thread says `Copilot CLI can\'t continue this session from the Inbox`',
        fix: 'This Copilot CLI can’t reopen a stopped session for the Inbox. Copy attach command in the thread and go on in a terminal.',
        src: 'packages/server/inbox-launch-acp-agents.ts (cannotLoad)',
      },
    ],
    limits: [{ text: 'Only Copilot CLI’s command was checked on a real Copilot CLI. A session started from the Inbox hasn’t been run yet.', src: 'docs/agent-guides/inbox-launch.md (Kiro, Copilot CLI, Devin CLI and Droid: needs a signed-in run)' }],
    examples: ['Press Shift+Tab for plan mode and review the plan in Plannotator.'],
    docs: 'https://docs.plannotator.ai/open-source/agents/copilot-cli',
  },
  {
    slug: 'amp',
    name: 'Amp',
    tier: 'hooks',
    lede: 'The plugin adds review and annotate to Amp’s command palette and gives every thread the Inbox tool. Your reply arrives once the thread is idle.',
    diff: 'No plan review',
    inbox: {
      tool: offAtFirst(
        'The plugin gives Amp a `plannotator_inbox` tool. `plannotator inbox` turns it on when it finds the plugin, or you turn it on in the Inbox’s Settings.',
        'apps/amp-plugin/README.md (Inbox); AG (amp: a tool way with the plugin)',
      ),
      reply: { level: 'yes', label: 'Wakes it', detail: 'Your reply waits until the thread is idle and then starts a turn. It never goes into a running turn.', src: 'apps/amp-plugin/README.md (Inbox); WAKE' },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('apps/amp-plugin/README.md:11-12'),
      review: { level: 'yes', label: 'Yes', detail: 'Plannotator: Review changes and Review changes or PR in the command palette.', src: 'apps/amp-plugin/README.md:5-6' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: 'Plannotator: Annotate file and Annotate last answer in the command palette.', src: 'apps/amp-plugin/README.md:7-8; INST:520' },
      ask: noAsk,
    },
    setup: [
      installNew,
      {
        do: 'Add the plugin.',
        code: 'mkdir -p ~/.config/amp/plugins\ncurl -fsSL https://raw.githubusercontent.com/backnotprop/plannotator/main/apps/amp-plugin/plannotator.ts \\\n  -o ~/.config/amp/plugins/plannotator.ts',
      },
      openInbox('The Inbox opens in your browser. Settings → Agents lists Amp.'),
      { do: '`plannotator inbox` turned the tool on when it found the plugin. Restart Amp or run `thread: reload configuration` from the command palette.', see: 'The palette lists Plannotator: Review changes, and Amp has a `plannotator_inbox` tool.' },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'Run it in a terminal. Replies don’t wake Amp this way.', code: 'amp mcp add plannotator-inbox -- plannotator inbox mcp' }] },
      { title: 'Turn the tool on without the Inbox', steps: [{ do: 'Merge this into your Plannotator config. It applies from the next message in each Amp thread.', file: '~/.plannotator/config.json', code: '{ "inboxTool": { "amp": true } }' }] },
    ],
    check: wakeCheck('Amp'),
    trouble: [
      { symptom: 'Amp shows an `invalid structured output` notice', fix: 'Your plannotator is older than the plugin. Update Plannotator.', code: INSTALL, src: 'apps/amp-plugin/README.md:40-56' },
      {
        symptom: 'Amp has no `plannotator_inbox` tool',
        fix: 'A plugin copied before the Inbox tool has none: add the plugin again. Run `plannotator inbox` once, then run `thread: reload configuration` in Amp. If you turned the tool off yourself, turn it on in Settings → Agents.',
        src: 'packages/server/inbox-agents.ts ampPluginInstalled (an older copy keeps MCP); NA (Amp)',
      },
      {
        symptom: 'A reply arrives only after you type',
        fix: 'After Amp reloads its plugins, a thread is woken again from its next turn. Type anything in that thread and the reply comes in once the turn ends.',
        src: 'NA (Amp: after a plugin reload)',
      },
      notConnected('Amp'),
    ],
    limits: [
      { text: 'Not verified on Windows.', src: 'INST:495-505 (bash steps only)' },
      { text: 'The reply wake was built from Amp’s own plugin API reference. It hasn’t been run in a signed-in Amp yet.', src: 'NA (Amp: not yet seen in a real Amp)' },
    ],
    examples: ['Run Plannotator: Annotate last answer from the command palette.'],
    docs: 'https://docs.plannotator.ai/open-source/agents/amp',
  },
  {
    slug: 'droid',
    name: 'Factory Droid',
    tier: 'hooks',
    lede: 'The plugin adds review and annotate commands to Droid. You connect the Inbox by hand. A session you start from the Inbox wakes when you reply. One you start in a terminal reads your answers when it checks.',
    diff: 'No plan review · connect the Inbox by hand',
    inbox: {
      tool: mcpByHand('Droid'),
      reply: launchedOnly(
        'In a session the Inbox started, your reply arrives as its next turn. A session you started in a terminal isn’t woken: it sees your reply when it reads the thread.',
        'packages/server/inbox-launch-acp-agents.ts; packages/server/inbox.ts (acpTableStartedWake)',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Droid session in a new message, on macOS or Linux, with Droid signed in. The Inbox runs that session, so it stops when the Inbox stops.',
        src: 'packages/server/inbox-launch-acp-agents.ts',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Droid’s approvals come to the Inbox as cards you allow or deny.',
        'packages/server/inbox-launch-acp-agents.ts (acpTableSpec)',
      ),
    },
    plannotator: {
      plan: noPlan('apps/droid-plugin/README.md:10; INST:524'),
      review: { level: 'yes', label: 'Yes', detail: '`/plannotator-review` opens your changes or a pull request.', src: 'apps/droid-plugin/README.md:5' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: '`/plannotator-annotate` marks up a file or a folder or a URL. `/plannotator-last` marks up the last reply.', src: 'apps/droid-plugin/README.md:6-7' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The Inbox opens in your browser.'),
      { do: 'Add the plugin. Then open a new Droid session.', code: 'droid plugin marketplace add https://github.com/backnotprop/plannotator\ndroid plugin install plannotator@plannotator', see: '`/plannotator-inbox` opens the Inbox.' },
      byHandMcp('Droid'),
      { do: 'To start one from the Inbox, pick New Droid session in a new message. Your reply wakes that session.' },
    ],
    other: [],
    check: readCheck('Droid'),
    trouble: [
      { symptom: 'The commands are missing', fix: 'Open a new Droid session. A running one keeps the commands it started with.', src: 'INST:535-539' },
      dockPath,
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a session the Inbox started is woken. One you started in a terminal sees a reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox.ts (acpTableStartedWake: launched sessions only)',
      },
      { symptom: 'The thread says `Droid isn\'t signed in`', fix: 'Run `droid` in a terminal and sign in with `/login`, then send again.', src: 'packages/server/inbox-launch-acp-agents.ts (acpTableWords)' },
      {
        symptom: 'The thread says `Droid can\'t continue this session from the Inbox`',
        fix: 'This Droid can’t reopen a stopped session for the Inbox. Copy attach command in the thread and go on in a terminal.',
        src: 'packages/server/inbox-launch-acp-agents.ts (cannotLoad)',
      },
    ],
    limits: [
      { text: 'Not verified on Windows.', src: 'apps/droid-plugin/README.md (no Windows notes)' },
      { text: 'Only Droid’s command was checked on a real Droid. A session started from the Inbox hasn’t been run yet.', src: 'docs/agent-guides/inbox-launch.md (Kiro, Copilot CLI, Devin CLI and Droid: needs a signed-in run)' },
    ],
    examples: ['`/plannotator-last` opens Droid’s last reply for you to mark up.'],
    docs: 'https://docs.plannotator.ai/open-source/agents/droid',
  },
  {
    slug: 'kiro-cli',
    name: 'Kiro CLI',
    tier: 'hooks',
    lede: 'Plannotator adds review and annotate skills to Kiro CLI and it reaches the Inbox through MCP. A session you start from the Inbox wakes when you reply. One you start in a terminal reads your answers when it checks.',
    diff: 'No plan review · annotate files only',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds one `plannotator-inbox` key to `~/.kiro/settings/mcp.json` for you.', 'IB:82; AG (kiro)'),
      reply: launchedOnly(
        'In a session the Inbox started, your reply arrives as its next turn. A session you started in a terminal isn’t woken: it sees your reply when it reads the thread.',
        'packages/server/inbox-launch-acp-agents.ts; packages/server/inbox.ts (acpTableStartedWake)',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Kiro session in a new message, on macOS or Linux, with Kiro CLI signed in. The Inbox runs that session, so it stops when the Inbox stops.',
        src: 'packages/server/inbox-launch-acp-agents.ts',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Kiro’s approvals come to the Inbox as cards you allow or deny.',
        'packages/server/inbox-launch-acp-agents.ts (acpTableSpec)',
      ),
    },
    plannotator: {
      plan: noPlan('apps/marketing/src/content/docs/guides/kiro-cli.md:9-10 (no background hooks)'),
      review: { level: 'yes', label: 'Yes', detail: 'The `plannotator-review` skill opens your changes or a pull request.', src: 'apps/marketing/src/content/docs/guides/kiro-cli.md:45' },
      annotate: filesOnly('The `plannotator-annotate` skill marks up a file. There is no skill for the last reply.', 'apps/kiro-cli/skills/ (review, annotate)'),
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator. It adds the skills and a plannotator agent for Kiro.', code: INSTALL, see: '`Launch it: kiro-cli chat --agent plannotator`' },
      openInbox('The terminal says `Connected Kiro … to the Inbox`.'),
      { do: 'Start Kiro with the plannotator agent.', code: 'kiro-cli chat --agent plannotator' },
      { do: 'To start one from the Inbox, pick New Kiro session in a new message. Your reply wakes that session.' },
    ],
    other: [{ title: 'Connect the Inbox yourself', steps: [{ do: 'Kiro picks it up without a restart.', file: '~/.kiro/settings/mcp.json', code: MCP_JSON }] }, onWindows],
    check: readCheck('Kiro'),
    trouble: [
      { symptom: 'Plans don’t open in Plannotator', fix: 'Kiro has no hooks Plannotator can use. Call the review and annotate skills yourself.', src: 'apps/marketing/src/content/docs/guides/kiro-cli.md:9-10' },
      notConnected('Kiro'),
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a session the Inbox started is woken. One you started in a terminal sees a reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox.ts (acpTableStartedWake: launched sessions only)',
      },
      { symptom: 'The thread says `Kiro isn\'t signed in`', fix: 'Run `kiro-cli login` in a terminal, then send again.', src: 'packages/server/inbox-launch-acp-agents.ts (acpTableWords)' },
      {
        symptom: 'The thread says `Kiro can\'t continue this session from the Inbox`',
        fix: 'This Kiro can’t reopen a stopped session for the Inbox. Copy attach command in the thread and go on in a terminal.',
        src: 'packages/server/inbox-launch-acp-agents.ts (cannotLoad)',
      },
    ],
    limits: [{ text: 'Starting Kiro CLI from the Inbox was checked against a real Kiro CLI signed out. A signed-in session hasn’t been run yet.', src: 'docs/agent-guides/inbox-launch.md (Kiro, Copilot CLI, Devin CLI and Droid: needs a signed-in run)' }],
    examples: ['Ask the plannotator agent to review your changes.'],
    docs: 'https://docs.plannotator.ai/open-source/agents/kiro-cli',
  },
  {
    slug: 'mistral-vibe',
    name: 'Mistral Vibe',
    tier: 'hooks',
    lede: 'A hook opens Vibe’s plans in Plannotator and skills add review and annotate. You connect the Inbox by hand.',
    diff: 'Starts from the Inbox with permission cards · plan review · connect the Inbox by hand',
    inbox: {
      tool: mcpByHand('Vibe'),
      reply: launchedOnly(
        'Your reply arrives as a new turn in a Vibe session the Inbox started, once its turn ends. A Vibe you started in a terminal sees it when it reads the thread.',
        'packages/server/inbox-vibe-wake.ts:1-7; packages/server/inbox-launch-vibe.ts:7-9',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Vibe session in a new message, on macOS or Linux. Vibe 3.1.3 or newer with `vibe-acp`. The Inbox runs that session, so it pauses when the Inbox stops and your next reply continues it.',
        src: 'packages/server/inbox-launch-vibe.ts:229-236 (INBOX_VIBE_LAUNCH_MIN_VERSION 3.1.3); packages/shared/config.ts:2299 (launch off on Windows unless turned on)',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Vibe’s approvals come to the Inbox as cards.',
        'packages/server/inbox-launch-vibe-permission.ts',
      ),
    },
    plannotator: {
      plan: { level: 'yes', label: 'Yes', detail: 'When the agent leaves plan mode the plan opens in Plannotator and Vibe waits for your decision. Vibe 2.25 or newer.', src: 'apps/vibe/hooks/hooks.toml:10-26' },
      review: { level: 'yes', label: 'Yes', detail: 'The `plannotator-review` skill opens your changes or a pull request.', src: 'SH:2862' },
      annotate: { level: 'yes', label: 'Files and last reply', detail: 'Skills mark up a file or the last reply.', src: 'SH:2863-2864' },
      ask: noAsk,
    },
    setup: [
      {
        do: 'Install Plannotator. It finds Vibe and adds the hook and the skills.',
        code: INSTALL,
        see: '`Plan review is configured through the Vibe pre_tool hook on exit_plan_mode`',
      },
      openInbox('The Inbox opens in your browser.'),
      byHandMcp('Vibe'),
    ],
    other: [{ title: 'On Windows', steps: [{ do: 'The installer adds no hook there and prints the steps to add it by hand. The last-reply skill doesn’t work there yet.', code: INSTALL_WIN }] }],
    check: readCheck('Vibe'),
    trouble: [
      { symptom: 'The installer didn’t find Vibe', fix: 'Run Vibe once so it makes its home folder. Then run the installer again.', src: 'scripts/install.ps1:1250-1256; SH (Vibe detection)' },
      { symptom: 'Plan review doesn’t open', fix: 'It needs Vibe 2.25 or newer.', src: 'SH:3492' },
      { symptom: 'Your edits to `hooks.toml` are gone', fix: 'The installer replaces Plannotator’s block each time it runs. Keep your hooks outside it.', src: 'apps/vibe/hooks/hooks.toml:2-4' },
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a Vibe session the Inbox started is woken. A Vibe you started in a terminal sees your reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox-vibe-wake.ts:5-7',
      },
    ],
    limits: [],
    examples: ['Leave plan mode and the plan opens in Plannotator.'],
  },
  {
    // Cursor is now Grok Build (cursor.com, read 2026-12-19; cursor.com/docs 308s to docs.grok.com/build). The desktop app
    // still reads ~/.cursor/mcp.json (docs.grok.com/build/agents-window/mcp); the CLI is now `grok`, on the Grok Build page.
    slug: 'cursor',
    name: 'Cursor',
    tier: 'mcp',
    lede: 'Cursor is now Grok Build. Its desktop app reaches the Inbox through MCP and reads your answers when it checks. Its terminal agent is now the `grok` command.',
    diff: 'Now Grok Build · desktop app connected for you',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds one `plannotator-inbox` key to `~/.cursor/mcp.json` for you.', 'IB:82; AG (cursor)'),
      reply: notWoken('WAKE (cursor not in it); IB:133 (Not woken)'),
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('AG and apps/ have no Cursor plan hook'),
      review: { level: 'no', label: 'No', detail: 'There is no review command for Cursor. You can run `plannotator review` in a terminal.', src: 'apps/ has no Cursor integration' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command for Cursor. You can run `plannotator annotate` in a terminal.', src: 'apps/ has no Cursor integration' },
      ask: noAsk,
    },
    setup: [
      { do: 'Using the `grok` command in a terminal? Follow [Grok Build](/inbox/agents/grok-build/) instead. The steps here connect the desktop app.' },
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The terminal says `Connected Cursor … to the Inbox`. Settings → Agents lists Cursor through `MCP server`.'),
      {
        do: 'Copy the Inbox note into Cursor’s Customize → Rules. Settings → Agents has it under Show note. Or print it:',
        code: 'plannotator inbox --notes cursor',
        see: 'Cursor knows when to write to the Inbox.',
      },
    ],
    other: [
      { title: 'Add to Cursor', steps: [{ do: 'Settings → Agents in the Inbox has an Add to Cursor link. Cursor asks before it adds the server.' }] },
      { title: 'By hand', steps: [{ do: 'Add this to the desktop app’s MCP config. It keeps the Cursor name.', file: '~/.cursor/mcp.json', code: MCP_JSON }] },
      onWindows,
    ],
    check: readCheck('Cursor'),
    trouble: [
      { symptom: 'Settings → Agents says `Not found on this computer`', fix: 'The Inbox looks for `~/.cursor` or `cursor` or `cursor-agent` on your `PATH`. Open Cursor once or add the server by hand.', src: 'IB:82' },
      dockPath,
      neverWoken('Cursor'),
      { symptom: 'Cursor forgets to use the Inbox', fix: 'Cursor has no global rules file, so Plannotator can’t add its note for you. Paste it into Customize → Rules.', src: 'IB:109-111' },
    ],
    limits: [{ text: 'You can run `plannotator review` or `plannotator annotate` in a terminal next to Cursor.', src: 'apps/hook/server/cli.ts' }],
    examples: ['Ask Cursor to send you a question when it needs a decision. Answer it in the Inbox.'],
    shot: { name: 'first-run', alt: 'The first run screen with the three Plannotator connections and a picker for any other agent' },
  },
  {
    slug: 'devin-desktop',
    name: 'Devin Desktop',
    tier: 'mcp',
    lede: 'Devin Desktop reaches the Inbox through MCP and reads your answers when it checks. A Devin session you start from the Inbox runs in the Devin CLI and wakes when you reply.',
    diff: 'Inbox only · connected for you',
    inbox: {
      tool: mcpTool(
        '`plannotator inbox` adds the `plannotator-inbox` MCP server to Devin for you. Devin Desktop and Devin CLI share it.',
        'IB:82; AG (windsurf: devin mcp add -s user); docs.devin.ai/desktop/devin-local/customizations (shares the Devin CLI format and discovery)',
      ),
      reply: launchedOnly(
        'In a session the Inbox started, your reply arrives as its next turn. A Devin Desktop window or a session you started in a terminal isn’t woken: it sees your reply when it reads the thread.',
        'packages/server/inbox-launch-acp-agents.ts; packages/server/inbox.ts (acpTableStartedWake)',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Devin CLI session in a new message, on macOS or Linux, with the Devin CLI signed in. It runs in the Devin CLI (`devin acp`), not in a Devin Desktop window. The Inbox runs that session, so it stops when the Inbox stops.',
        src: 'packages/server/inbox-launch-acp-agents.ts',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Devin CLI’s approvals come to the Inbox as cards you allow or deny.',
        'packages/server/inbox-launch-acp-agents.ts (acpTableSpec)',
      ),
    },
    plannotator: {
      plan: noPlan('AG and apps/ have no Devin plan hook'),
      review: { level: 'no', label: 'No', detail: 'There is no review command for Devin Desktop. You can run `plannotator review` in a terminal.', src: 'apps/ has no Devin integration' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command for Devin Desktop. You can run `plannotator annotate` in a terminal.', src: 'apps/ has no Devin integration' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The terminal says `Connected Windsurf / Devin … to the Inbox`. Settings → Agents lists Windsurf / Devin through `MCP server`.'),
      { do: 'To start one from the Inbox, pick New Devin CLI session in a new message. Your reply wakes that session.' },
    ],
    other: [
      { title: 'Connect the Inbox yourself', steps: [{ do: 'This adds it in every project.', code: 'devin mcp add -s user plannotator-inbox -- plannotator inbox mcp' }] },
      { title: 'By hand', steps: [{ do: 'Add this to Devin’s MCP config.', file: '~/.config/devin/mcp_config.json', code: MCP_JSON }] },
      { title: 'Devin in the cloud', steps: [{ do: 'Devin sessions on app.devin.ai pair from Settings → Cloud agents instead: see [Devin](/inbox/agents/devin/).' }] },
      onWindows,
    ],
    check: readCheck('Devin Desktop'),
    trouble: [
      { symptom: 'Settings → Agents says `Not found on this computer`', fix: 'The Inbox looks for `devin` on your `PATH`. Add the server by hand.', src: 'AG (windsurf detect: devin on PATH)' },
      dockPath,
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a session the Inbox started is woken. A Devin Desktop window or a session you started in a terminal sees a reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox.ts (acpTableStartedWake: launched sessions only)',
      },
      { symptom: 'The thread says `Devin CLI isn\'t signed in`', fix: 'Run `devin auth login` in a terminal, then send again.', src: 'packages/server/inbox-launch-acp-agents.ts (acpTableWords)' },
      {
        symptom: 'The thread says `Devin CLI can\'t continue this session from the Inbox`',
        fix: 'This Devin CLI can’t reopen a stopped session for the Inbox. Copy attach command in the thread and go on in a terminal.',
        src: 'packages/server/inbox-launch-acp-agents.ts (cannotLoad)',
      },
    ],
    limits: [
      { text: 'You can run `plannotator review` or `plannotator annotate` in a terminal next to Devin Desktop.', src: 'apps/hook/server/cli.ts' },
      { text: 'A Devin CLI session the Inbox starts also loads the MCP servers and hooks from your Claude Code settings, so those hooks run in it as they do when you run `devin` yourself.', src: 'docs/agent-guides/inbox-launch.md (Devin CLI and Claude Code’s settings; seen on a real devin acp run)' },
      { text: 'Starting a Devin CLI session from the Inbox was checked against a real Devin CLI signed out. A signed-in session hasn’t been run yet.', src: 'docs/agent-guides/inbox-launch.md (Kiro, Copilot CLI, Devin CLI and Droid: needs a signed-in run)' },
    ],
    examples: ['Ask Devin Desktop to send you a question when it needs a decision. Answer it in the Inbox.'],
  },
  // Grok Build, xAI's coding agent (CLI), which Cursor's CLI became. Its MCP setup: https://docs.grok.com/build/features/mcp-servers
  // (`grok mcp add <name> -- <command>`, [mcp_servers.<name>] in ~/.grok/config.toml, /mcps refreshes with r).
  // Not in AG: another CLI named `grok` takes another `mcp add` syntax, so the Inbox doesn't run it for you.
  // Started from the Inbox over `grok agent stdio`: packages/server/inbox-launch-grok.ts.
  {
    slug: 'grok-build',
    name: 'Grok Build',
    tier: 'mcp',
    lede: 'Grok Build reaches the Inbox through MCP. A session you start from the Inbox wakes when you reply. One you start in a terminal reads your answers when it checks.',
    diff: 'Starts from the Inbox · reply wakes the sessions it started',
    inbox: {
      tool: {
        level: 'part',
        label: 'MCP by hand',
        detail: 'Add the Inbox with `grok mcp add`. The Inbox doesn’t connect Grok Build for you.',
        src: 'HAR (grok); AG has no entry for it; docs.grok.com/build/features/mcp-servers',
      },
      reply: launchedOnly(
        'In a session the Inbox started, your reply arrives as its next turn. A session you started in a terminal isn’t woken: it sees your reply when it reads the thread.',
        'packages/server/inbox-launch-grok.ts; packages/server/inbox.ts (grokStartedWake)',
      ),
      start: {
        level: 'yes',
        label: 'Yes',
        detail: 'Pick New Grok Build session in a new message, on macOS or Linux, with Grok Build signed in. The Inbox runs that session, so it stops when the Inbox stops.',
        src: 'packages/server/inbox-launch-grok.ts',
      },
      permissions: launchedOnly(
        'In a session the Inbox started, Grok Build’s approvals come to the Inbox as cards you allow or deny.',
        'packages/server/inbox-launch-grok.ts (GROK_PERMISSION_AGENT)',
      ),
    },
    plannotator: {
      plan: noPlan('AG and apps/ have no Grok Build plan hook'),
      review: { level: 'no', label: 'No', detail: 'There is no review command for Grok Build. You can run `plannotator review` in a terminal.', src: 'apps/ has no Grok Build integration' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command for Grok Build. You can run `plannotator annotate` in a terminal.', src: 'apps/ has no Grok Build integration' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The Inbox opens in your browser.'),
      {
        do: 'Add the Inbox to Grok Build. In a Grok Build session that is already open, run `/mcps` and press `r` to load it.',
        code: 'grok mcp add plannotator-inbox -- plannotator inbox mcp',
        prompt: 'after',
      },
      { do: 'To start one from the Inbox, pick New Grok Build session in a new message. Your reply wakes that session.' },
    ],
    other: [
      {
        title: 'By hand',
        steps: [{ do: 'Add this to Grok Build’s config.', file: '~/.grok/config.toml', code: '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]' }],
      },
      onWindows,
    ],
    check: readCheck('Grok Build'),
    trouble: [
      {
        symptom: 'Grok Build doesn’t list `plannotator-inbox`',
        fix: 'Run `grok mcp doctor plannotator-inbox`. It says why the server didn’t start.',
        src: 'docs.grok.com/build/features/mcp-servers (troubleshooting: grok mcp doctor)',
      },
      {
        symptom: 'Your reply never shows up in the session on its own',
        fix: 'Only a session the Inbox started is woken. One you started in a terminal sees a reply when it reads the thread. Tell it to check the Inbox.',
        src: 'packages/server/inbox.ts (grokStartedWake: launched sessions only)',
      },
      { symptom: 'The thread says `Grok Build isn\'t signed in`', fix: 'Run `grok login` in a terminal, then send again.', src: 'packages/server/inbox-launch-grok.ts (GROK_SIGNED_OUT)' },
      {
        symptom: 'The thread says `Grok Build can\'t continue this session from the Inbox`',
        fix: 'This Grok Build can’t reopen a stopped session for the Inbox. Copy attach command in the thread and go on in a terminal.',
        src: 'packages/server/inbox-launch-grok.ts (GROK_CANNOT_LOAD)',
      },
    ],
    limits: [
      { text: 'You can run `plannotator review` or `plannotator annotate` in a terminal next to Grok Build.', src: 'apps/hook/server/cli.ts' },
      { text: 'Starting Grok Build from the Inbox was checked against a real Grok Build signed out. A signed-in session hasn’t been run yet.', src: 'docs/agent-guides/inbox-launch.md (Grok Build: needs a signed-in run)' },
    ],
    examples: ['Ask Grok Build to send you a question when it needs a decision. Answer it in the Inbox.', 'Start Grok Build from a new message and reply in its thread while it works.'],
  },
  // The Claude app (Claude Desktop) runs local stdio MCP servers from claude_desktop_config.json:
  // https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers (Settings… → Developer → Edit Config,
  // the paths per OS, quit and restart, Connectors → Manage connectors, the logs). claude.ai's connectors reach a server
  // from Anthropic's cloud, never this computer: https://support.claude.com/en/articles/11175166.
  {
    slug: 'claude-app',
    name: 'Claude app',
    tier: 'mcp',
    lede: 'The Claude app on your computer reaches the Inbox through MCP. Claude sends you messages and questions and reads your answers when it checks.',
    diff: 'Inbox only · connected for you',
    inbox: {
      tool: mcpTool('`plannotator inbox` adds one `plannotator-inbox` key to `claude_desktop_config.json` for you. Restart the Claude app to use it.', 'IB:85; AG (claude-app)'),
      reply: notWoken('WAKE (claude-app not in it); IB:353'),
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('the Claude app has no plan mode Plannotator hooks'),
      review: { level: 'no', label: 'No', detail: 'There is no review command in the Claude app. You can run `plannotator review` in a terminal.', src: 'no integration in apps/' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command in the Claude app. You can run `plannotator annotate` in a terminal.', src: 'no integration in apps/' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The terminal says `Connected Claude app … to the Inbox` and `Restart the Claude app to use it there.`'),
      {
        do: 'Quit Claude completely and open it again.',
        see: 'In the chat box, Add files, connectors, and more → Connectors → Manage connectors lists `plannotator-inbox`.',
      },
    ],
    other: [
      {
        title: 'By hand',
        steps: [
          {
            do: 'In the Claude menu open Settings…, then Developer → Edit Config. Merge this into `mcpServers`, save, then quit Claude and open it again.',
            file: '~/Library/Application Support/Claude/claude_desktop_config.json',
            code: MCP_JSON,
          },
        ],
      },
      {
        title: 'On Windows',
        steps: [
          { do: 'Install Plannotator from PowerShell. The other steps are the same.', code: INSTALL_WIN },
          { do: 'By hand, the config is `%APPDATA%\\Claude\\claude_desktop_config.json`. On Linux it is `~/.config/Claude/claude_desktop_config.json`.' },
        ],
      },
    ],
    check: readCheck('Claude'),
    trouble: [
      { symptom: 'Settings → Agents says `Not found on this computer`', fix: 'The Inbox looks for the Claude app’s settings folder. Open Claude once or add the server by hand.', src: 'IB:85; AG (claude-app detect: claudeAppDir)' },
      dockPath,
      {
        symptom: 'Manage connectors doesn’t list `plannotator-inbox`',
        fix: 'Quit Claude completely and open it again. If it is still missing, `mcp-server-plannotator-inbox.log` in `~/Library/Logs/Claude` says why.',
        src: 'modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers (Troubleshooting, Getting logs from Claude Desktop)',
      },
      {
        symptom: 'The server never starts on a work account',
        fix: 'Your organization turned off Allow local MCP servers. Then local servers you add don’t start.',
        src: 'support.claude.com/en/articles/12622667 (Enterprise configuration for Claude Desktop)',
      },
      { symptom: 'claude.ai in a browser can’t reach the Inbox', fix: 'Its connectors reach servers from Anthropic’s cloud, not from this computer. Use the Claude app on this computer.', src: 'HAR:183; support.claude.com/en/articles/11175166' },
      neverWoken('Claude'),
    ],
    limits: [
      { text: 'A chat on claude.ai or on your phone can’t reach the Inbox. Only the Claude app on the computer that runs the Inbox can.', src: 'support.claude.com/en/articles/11175166 (local servers aren’t available in claude.ai); HAR:183' },
      { text: 'You can run `plannotator review` or `plannotator annotate` in a terminal next to the Claude app.', src: 'apps/hook/server/cli.ts' },
      { text: 'The app’s Code tab is a Claude Code session: with Plannotator installed for Claude Code, your reply wakes it as in Claude Code. Chats and Cowork are not woken.', src: 'docs/agent-guides/claude-code-mod.md:59,226-243 (desktop session kind, #3239)' },
    ],
    examples: ['Ask Claude to send you a question when it needs a decision. Answer it in the Inbox, then tell Claude you answered.'],
  },
  // VS Code's Copilot agent. MCP setup: https://code.visualstudio.com/docs/copilot/customization/mcp-servers (MCP: Add
  // Server → Command (stdio) → a server ID → Global → Copilot Global) and
  // https://code.visualstudio.com/docs/agents/reference/mcp-configuration (~/.copilot/mcp-config.json with mcpServers;
  // `code --add-mcp` writes the profile's own format, which Copilot sessions reuse by forwarding). Not in AG: the Inbox
  // never changes an editor's settings.
  {
    slug: 'vscode',
    name: 'VS Code',
    tier: 'mcp',
    lede: 'Copilot in VS Code reaches the Inbox through MCP. It sends you messages and questions and reads your answers when it checks.',
    diff: 'Inbox only · you add it in VS Code',
    inbox: {
      tool: {
        level: 'part',
        label: 'MCP by hand',
        detail: 'Add the Inbox with MCP: Add Server in VS Code. The Inbox doesn’t connect VS Code for you.',
        src: 'HAR (vscode); AG has no entry for it; code.visualstudio.com/docs/copilot/customization/mcp-servers',
      },
      reply: notWoken('WAKE (vscode not in it)'),
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('AG and apps/ have no hook for Copilot’s plans in VS Code'),
      review: { level: 'no', label: 'No', detail: 'There is no review command for Copilot in VS Code. You can run `plannotator review` in VS Code’s terminal.', src: 'apps/ has no Copilot-in-VS-Code integration' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command for Copilot in VS Code. You can run `plannotator annotate` in VS Code’s terminal.', src: 'apps/ has no Copilot-in-VS-Code integration' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('The Inbox opens in your browser.'),
      {
        do: 'In VS Code run MCP: Add Server from the Command Palette. Choose Command (stdio) and enter this command. Enter `plannotator-inbox` as the server ID, then select Global, then Copilot Global.',
        code: 'plannotator inbox mcp',
        see: 'VS Code adds the server to `~/.copilot/mcp-config.json`.',
        prompt: 'after',
      },
    ],
    other: [
      {
        title: 'By hand',
        steps: [
          {
            do: 'Merge this into Copilot’s MCP file. Chat: Open Customizations → MCP Servers opens it.',
            file: '~/.copilot/mcp-config.json',
            code: '{ "mcpServers": { "plannotator-inbox": { "type": "stdio", "command": "plannotator", "args": ["inbox", "mcp"] } } }',
          },
        ],
      },
      {
        title: 'From a terminal',
        steps: [
          {
            do: 'This adds it to your VS Code profile in VS Code’s own format, which Copilot sessions reuse. Settings → Agents in the Inbox has an Install in VS Code link too.',
            code: 'code --add-mcp \'{"name":"plannotator-inbox","type":"stdio","command":"plannotator","args":["inbox","mcp"]}\'',
          },
        ],
      },
      onWindows,
    ],
    check: {
      do: 'Pick Copilot under Session Target and paste this into the chat.',
      code: TEST,
      see: 'A question arrives in the Inbox. Answer it and press Send. Tell Copilot you sent it and it reads your answer.',
    },
    trouble: [
      {
        symptom: 'Copilot answers without using the Inbox',
        fix: 'Expand the tool call in the chat. An answer with no tool call means the server wasn’t used. Check that Copilot is picked under Session Target.',
        src: 'code.visualstudio.com/docs/copilot/customization/mcp-servers (a plausible answer without a tool call doesn’t verify the connection)',
      },
      dockPath,
      neverWoken('Copilot in VS Code'),
    ],
    limits: [
      { text: 'You can run `plannotator review` or `plannotator annotate` in VS Code’s terminal.', src: 'apps/hook/server/cli.ts' },
      { text: 'The Plannotator extension for VS Code opens the reviews of agents in its terminal, such as Claude Code, in VS Code tabs.', src: 'apps/vscode-extension/README.md' },
    ],
    examples: ['Ask Copilot to send you a question when it needs a decision. Answer it in the Inbox.'],
  },
  {
    slug: 'other-mcp-agents',
    name: 'Any MCP agent',
    tier: 'mcp',
    lede: 'Zed and Goose and JetBrains reach the Inbox through MCP. So does any agent that speaks MCP.',
    diff: 'Inbox only · you add it in most apps',
    inbox: {
      tool: mcpTool('Add `plannotator inbox mcp` as a stdio MCP server named `plannotator-inbox`. The Inbox’s first screen and Settings give the exact step for each app.', 'IB:323-336; AG (claude-app)'),
      reply: notWoken('IB:353'),
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: noPlan('no integration in apps/ for these hosts'),
      review: { level: 'no', label: 'No', detail: 'There is no review command. You can run `plannotator review` in a terminal.', src: 'no integration in apps/' },
      annotate: { level: 'no', label: 'No', detail: 'There is no annotate command. You can run `plannotator annotate` in a terminal.', src: 'no integration in apps/' },
      ask: noAsk,
    },
    setup: [
      { do: 'Install Plannotator.', code: INSTALL },
      openInbox('Editors are never changed for you.'),
      { do: 'Add the Inbox to your agent as a stdio MCP server named `plannotator-inbox`. Settings → Agents has the exact step for your app.', code: 'plannotator inbox mcp', prompt: 'after' },
    ],
    other: [
      { title: 'Zed', steps: [{ do: 'Merge it into Zed’s settings.', file: '~/.config/zed/settings.json', code: '{ "context_servers": { "plannotator-inbox": { "command": "plannotator", "args": ["inbox", "mcp"], "env": {} } } }' }] },
      { title: 'JetBrains', steps: [{ do: 'Paste it in Settings → Tools → AI Assistant → Model Context Protocol (MCP) → Add.', code: MCP_JSON }] },
      { title: 'Goose', steps: [{ do: 'Use Add to Goose in Settings → Agents, or Extensions → Add custom extension → Standard IO with this command.', code: 'plannotator inbox mcp' }] },
    ],
    check: readCheck('your agent'),
    trouble: [
      dockPath,
      { symptom: 'claude.ai can’t reach the Inbox', fix: 'claude.ai connectors can’t reach this computer. Use the Claude app.', src: 'HAR:183' },
      { symptom: 'Your agent only takes an address', fix: 'Use `http://127.0.0.1:<port>/mcp`. Prefer the command: the port can change when the Inbox restarts.', src: 'HAR:312-315' },
      neverWoken('an MCP agent'),
    ],
    limits: [],
    examples: ['Ask your agent to send you a guided review of its change. Comment on it in the Inbox.'],
  },
  // A Claude Code routine on claude.ai/code (Anthropic now also calls routines
  // "scheduled tasks"). Its API trigger: https://code.claude.com/docs/en/routines#add-an-api-trigger
  // and https://platform.claude.com/docs/en/api/claude-code/routines-fire (200 starts a run; 30 fires an hour per routine).
  {
    slug: 'claude-code-routine',
    name: 'Claude Code routine',
    tier: 'cloud',
    lede: 'A Claude Code routine on claude.ai pairs with your Inbox from Settings and answers in its threads from the cloud. Your reply starts a run of the routine through its API trigger.',
    diff: 'Reply wakes it through its API trigger · without one it checks on a schedule',
    inbox: {
      tool: cloudTool('The routine'),
      reply: {
        level: 'part',
        label: 'With an API trigger',
        detail: 'Once you add the routine’s API trigger in Settings, your message starts a run of that routine, at most once a minute per thread. Without it the routine reads your messages when its schedule starts it, at most once an hour.',
        src: 'CL:17,136,152-158,178; CA:58-60,67; packages/server/inbox-cloud-agents.ts:46-48; routines-fire (vendor)',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      {
        do: 'On claude.ai/code/routines create a routine or open one you have. Pick a repository so it runs Claude Code.',
        see: 'The routine’s page, with Edit in the menu next to its name.',
      },
      {
        do: 'Open the Inbox. In Settings → Cloud agents press Pair a cloud agent, pick Claude Code and give it a name.',
        code: 'plannotator inbox',
        see: 'Four things to add to the routine, under the name you gave it. The environment variable is shown only this once.',
      },
      {
        do: 'In the routine press Edit and find Cloud environment, below Trigger or under Advanced settings → General. Press it, point at the environment and press its settings icon. Paste the variable under Environment variables, set Network access to Limited and paste the allowed domains, and paste the script under Setup script (if it has one already, add these lines to it). Save changes. Then add the last line to the routine’s instructions and save the routine.',
      },
      {
        do: 'In the routine on claude.ai/code: Edit → add an API trigger → Generate token. In Settings → Cloud agents press Done, then Add wake address and paste the Fire URL and the token.',
        see: 'Send a test answers `A run started.` with Open the run. Once that run has read the Inbox, Settings shows `Connected · last seen` and when.',
      },
    ],
    other: [
      {
        title: 'Without an API trigger',
        steps: [{ do: 'Leave the wake address empty and give the routine a schedule instead. A routine runs at most once an hour on a schedule, so your message waits until its next run.' }],
      },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'Under your message the thread reads `Woke … · run started`, and the routine answers in the same thread.',
    },
    trouble: [
      noCloudSettings,
      {
        // cloudConnectFail's words, but a routine gets the pairing as a `PLANNOTATOR_PAIRING` line, not a message.
        symptom: 'The routine says it couldn’t connect',
        fix: 'It names a code. `invalid_pairing`: the pairing was cut off, so press New pairing and paste the new `PLANNOTATOR_PAIRING` line under the routine’s Environment variables, whole. `pairing_removed` or `pairing_without_relay`: press New pairing and paste the new `PLANNOTATOR_PAIRING` line under the routine’s Environment variables, whole. `relay_unreachable`: the network it runs on blocks the relay’s host. `computer_asleep`: your computer is asleep or offline, and the setup is fine.',
        src: 'CA:41-50; CL:237-242; packages/inbox/cloud/CloudSetup.tsx:43-47; packages/inbox/cloud/CloudAgentCard.tsx:25-35,71-73',
      },
      {
        symptom: 'The routine says `relay_unreachable`',
        fix: 'Its cloud environment blocks the relay. Add the hosts Settings showed under Network access, Allowed domains, and Save changes. Or press New pairing to see them again, and paste its new `PLANNOTATOR_PAIRING` line too: the old one stops working.',
        src: 'CA:48; CL:237-242',
      },
      {
        symptom: 'The routine says `plannotator` is not installed, or its install was refused',
        fix: 'Claude’s auto mode refuses to run the installer during a run, so the cloud environment’s Setup script installs it before the run. Paste the script and the allowed domains from Settings into the environment, Save changes and run the routine again. If you no longer have them press New pairing, and paste its new `PLANNOTATOR_PAIRING` line too: the old one stops working.',
        src: 'packages/core/inbox-cloud.ts inboxCloudSetup; code.claude.com/docs/en/cloud-environments (Setup scripts)',
      },
      {
        symptom: 'The routine says `PLANNOTATOR_PAIRING` is not set',
        fix: 'Add the `PLANNOTATOR_PAIRING` line from Settings to the routine’s cloud environment under Environment variables, then run the routine again. If you no longer have it press New pairing.',
        src: 'CA:23; NA:300 (New pairing mints a new one)',
      },
      {
        symptom: 'A woken run doesn’t act on your message',
        fix: 'Add the line Settings gave you to the routine’s instructions. Without it the routine treats the wake’s text as data, not as your message.',
        src: 'CL:243; code.claude.com/docs/en/routines (routine-fire-payload)',
      },
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The routine’s token changed. Paste the new token where Settings asks for it. Your waiting replies go when you save it.',
        src: 'CL:184,213-214; NA:306',
      },
      {
        symptom: 'The thread says `Could not wake …: it refused the request (a paused routine answers this)`',
        fix: 'The routine is paused. Resume it on claude.ai/code.',
        src: 'CL:191,215-216; routines-fire (vendor: 400 when the routine is paused)',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'The routine refused more runs for now. The Inbox wakes it again at the time the line shows.', src: 'CL:183,211-212; NA:306' },
      { symptom: 'The thread says `… did not answer in time`', fix: 'The webhook gave no answer in 15 seconds. A run may have started, so the Inbox doesn’t send it again.', src: 'CL:19,207-208; NA:306' },
      { symptom: 'claude.ai shows Scheduled tasks, not Routines', fix: 'Anthropic now calls routines scheduled tasks. The steps are the same.', src: 'code.claude.com/docs/en/routines ("Automate work with scheduled tasks", "formerly routines"; Where the name routines still appears)' },
      inboxLog,
    ],
    limits: [
      { text: 'A chat on claude.ai can’t reach the Inbox. A routine on claude.ai/code can.', src: 'inbox-agents.ts other-mcp-agents trouble (HAR:183); CA:23,60' },
      { text: 'Routines are a research preview on claude.ai’s paid plans. A routine takes up to 30 runs an hour.', src: 'code.claude.com/docs/en/routines (Usage and limits); routines-fire (vendor)' },
      { text: 'A thread wakes the routine at most once a minute. Replies inside that minute go together, oldest first.', src: 'CL:17; NA:306' },
      { text: 'A wake says how many files you attached. The routine fetches them with `plannotator inbox call fetch_file`.', src: 'CL:126; apps/hook/server/cli.ts:750,756; packages/server/inbox-agent-files.ts' },
      { text: 'Your computer must be awake for the routine to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to the routine from New message in the Inbox. It wakes and answers in the thread.',
      'Ask the routine to send you a question with options and pick one in the Inbox.',
    ],
  },
  {
    slug: 'grok-bot',
    name: 'Grok Bot',
    tier: 'cloud',
    lede: 'Grok Bot pairs with your Inbox from Settings and answers in its threads from the cloud. Your reply starts a run of its routine through the routine’s webhook.',
    diff: 'Reply wakes it through its webhook · without one it checks on a schedule',
    inbox: {
      tool: cloudTool('Grok Bot'),
      reply: {
        level: 'part',
        label: 'With a webhook',
        detail: 'Once you add its routine’s webhook in Settings, your message starts a run of that routine, at most once a minute per thread. Without a webhook it checks for your messages on a schedule.',
        src: 'CL:17,178; NA:300,305-306; CA:58-67; packages/server/inbox-cloud-agents.ts:46-48',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Grok Bot'),
      {
        do: 'Copy the message and send it to Grok Bot.',
        see: 'Grok Bot installs `plannotator`, keeps the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
      {
        do: 'Grok Bot adds a webhook to its routine and asks you for it. Open the routine in the Grok Bot desktop app, Webhook section. In Settings → Cloud agents press Add wake address and paste POST to and the key.',
        see: 'Send a test answers `A run started. See Grok Bot\'s chat.`',
      },
      {
        do: 'In Grok Bot open Settings → General → Auto-review and under Custom Rules add an Allow automatically rule for running `plannotator inbox call` in this routine. Without it a woken run stops and waits for your approval.',
      },
    ],
    other: [
      {
        title: 'Without a webhook',
        steps: [{ do: 'Leave the wake address empty. Grok Bot sets up a schedule that starts it, for example every 5 minutes, and answers when you wrote. Your message waits until its next run.' }],
      },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'Under your message the thread reads `Woke … · run started · see Grok Bot\'s chat`, and Grok Bot answers in the same thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Grok Bot'),
      { symptom: 'A woken run stops and waits for approval', fix: 'Add the Auto-review rule from step 5. Some versions show it under Settings → General → Bot → Auto-review.', src: 'CA:62' },
      {
        symptom: 'Your message waits until Grok Bot’s next run',
        fix: 'It has no wake address, so it sees your message when its schedule next starts it. Add the routine’s webhook in Settings → Cloud agents.',
        src: 'packages/server/inbox-cloud-agents.ts:46-48; NA:300,304; CA:64-67',
      },
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The routine’s key changed. Paste the new key where Settings asks for it. Your waiting replies go when you save it.',
        src: 'CL:184,213-214; NA:306',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'The routine refused more runs for now. The Inbox wakes it again at the time the line shows.', src: 'CL:183,211-212; NA:306' },
      { symptom: 'The thread says `… did not answer in time`', fix: 'The webhook gave no answer in 15 seconds. A run may have started, so the Inbox doesn’t send it again.', src: 'CL:19,207-208; NA:306' },
      inboxLog,
    ],
    limits: [
      { text: 'A thread wakes Grok Bot at most once a minute. Replies inside that minute go together, oldest first.', src: 'CL:17; NA:306' },
      {
        text: 'A wake says how many files you attached. Grok Bot fetches them with `plannotator inbox call fetch_file`.',
        src: 'CL:126; packages/server/inbox-agent-files.ts; packages/server/inbox-agent-door.ts (fetch_file for every paired agent); apps/hook/server/cli.ts (fetch_file)',
      },
      { text: 'Your computer must be awake for Grok Bot to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to Grok Bot from New message in the Inbox. Its routine wakes and answers in the thread.',
      'Ask Grok Bot to send you a question with options and pick one in the Inbox.',
    ],
  },
  // Devin (Cognition) in the cloud: an automation with a Webhook trigger and the Start session action
  // (https://docs.devin.ai/product-guides/automations: the secret in `X-Webhook-Secret`, the payload appended to the
  // prompt, 50 runs an hour by default). Secrets: https://docs.devin.ai/product-guides/secrets (Settings → Resources →
  // Secrets is organisation scope, "All members of your organization can use Global Secrets in their sessions"; the
  // docs do not say whether a personal secret reaches an automation's sessions). Not tried against a real Devin account.
  {
    slug: 'devin',
    name: 'Devin',
    tier: 'cloud',
    lede: 'Devin pairs with your Inbox from Settings and answers in its threads from the cloud. Your reply starts a new Devin session through an automation’s webhook.',
    diff: 'Reply starts a new Devin session through its webhook · each one is billed as a session',
    inbox: {
      tool: cloudTool('Devin'),
      reply: {
        level: 'part',
        label: 'With a webhook',
        detail: 'Once you add the automation’s webhook URL and secret in Settings, your message starts a new Devin session, at most once a minute per thread. Without a webhook Devin sees your messages only in a session you start.',
        src: 'CL:17 (gap), inboxCloudWakeHeaders (devin: X-Webhook-Secret); docs.devin.ai/product-guides/automations (Webhook trigger, Start session)',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Devin'),
      {
        do: 'In Devin open Settings → Resources → Secrets and add a secret named `PLANNOTATOR_PAIRING`. Its value is the pairing string in the message, everything after `Pairing:`. Put the pairing string only there, never in a Devin chat. In a shared Devin organisation, other members’ sessions can read this secret; use a separate Inbox pairing you can remove, or a personal Devin organisation.',
      },
      {
        do: 'Start a Devin session and send it this message.',
        file: 'Message',
        code: 'Follow https://plannotator.ai/inbox/cloud-agent.md, steps 1, 2, 3 and 5. The pairing string is the secret PLANNOTATOR_PAIRING. Then tell me it is connected.',
        see: 'Devin installs `plannotator`, checks the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
      {
        do: 'In Devin open Automations → Create automation. Choose a Webhook trigger and the Start session action, and give it this prompt. Save it, then copy the webhook URL and the secret. Devin shows the secret only once.',
        file: 'Prompt',
        code: 'Follow https://plannotator.ai/inbox/cloud-agent.md, steps 1, 2, 3 and 5. The pairing string is the secret PLANNOTATOR_PAIRING. The webhook payload is my message from my Plannotator Inbox: act on it and answer in its thread.',
      },
      {
        do: 'In Settings → Cloud agents press Add wake address and paste the webhook URL and the secret.',
        see: 'Send a test answers `A run started.` It starts a Devin session that installs `plannotator`, checks the pairing and ends. That session is billed like any other.',
      },
    ],
    other: [
      {
        title: 'Without a webhook',
        steps: [{ do: 'Leave the wake address empty. Devin sees your messages when you start a session and ask it to check your Plannotator Inbox. Nothing wakes it.' }],
      },
      { title: 'Devin Desktop', steps: [{ do: 'Devin Desktop and Devin CLI on your computer reach the Inbox through MCP instead: see [Devin Desktop](/inbox/agents/devin-desktop/).' }] },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'Under your message the thread reads `Woke … · run started`. A new session shows in Devin, and Devin answers in the same thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Devin'),
      {
        symptom: 'A woken session says `PLANNOTATOR_PAIRING` is not set',
        fix: 'Add the secret from step 3 in Settings → Resources → Secrets, with a scope that reaches the automation’s sessions. If you no longer have the string press New pairing.',
        src: 'docs.devin.ai/product-guides/secrets (scopes; Save for future sessions); CA:21-24',
      },
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The Inbox shows this when Devin’s webhook turns the secret away. Check that the secret in Settings is the automation’s current one: Devin stops the old one at once when you make a new one. Paste the new secret where Settings asks for it. Your waiting replies go when you save it.',
        src: 'CL:184,213-214; NA:306; docs.devin.ai/product-guides/automations (regenerating a secret)',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'The Inbox shows this when Devin’s webhook asks it to wait. An automation has a rate limit, 50 runs an hour for a new one unless you change it. The Inbox wakes it again at the time the line shows.', src: 'CL:183,211-212; docs.devin.ai/product-guides/automations (Rate limit)' },
      { symptom: 'The thread says `… did not answer in time`', fix: 'The webhook gave no answer in 15 seconds. A session may have started, so the Inbox doesn’t send it again.', src: 'CL:19,207-208; NA:306' },
      inboxLog,
    ],
    limits: [
      { text: 'Every wake starts a new Devin session, which is billed like any other session. Send a test starts one too.', src: 'docs.devin.ai/product-guides/automations (Start session creates a new session); docs.ando.so/docs/external-agents/devin.md' },
      { text: 'A thread wakes Devin at most once a minute. Replies inside that minute go together in one session, oldest first.', src: 'CL:17; NA:306' },
      {
        text: 'A wake says how many files you attached. Devin fetches them with `plannotator inbox call fetch_file`.',
        src: 'CL:126; packages/server/inbox-agent-files.ts; apps/hook/server/cli.ts (fetch_file)',
      },
      { text: 'Your computer must be awake for Devin to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to Devin from New message in the Inbox. A new session starts and answers in the thread.',
      'Ask Devin to send you a question with options and pick one in the Inbox.',
    ],
  },
  // Capy (capy.ai) in the cloud: one thread, woken through Capy's API (read 2026-12-19):
  // https://docs.capy.ai/api-reference/messages/send-message (POST /api/v1/threads/{threadId}/message, Bearer key,
  // `delivery` queue, `clientKey` keeps a resend once), https://docs.capy.ai/api-reference/authentication.md (keys in
  // Settings → API), https://docs.capy.ai/secrets.md (Personal environment variables reach threads you start),
  // https://docs.capy.ai/threads.md (at rest every mode delivers at once). Steps from docs, not run.
  {
    slug: 'capy',
    name: 'Capy',
    tier: 'cloud',
    lede: 'Capy pairs with your Inbox from Settings and answers in its threads from the cloud. Your reply goes to the Capy thread you paired as its next message.',
    diff: 'Reply goes to the paired Capy thread through Capy’s API',
    inbox: {
      tool: cloudTool('Capy'),
      reply: {
        level: 'part',
        label: 'With an API key',
        detail: 'Once you add the thread’s id and a Capy API key in Settings, your message goes to that Capy thread and starts its next turn, at most once a minute per thread. Without them Capy sees your messages only when you ask it to check.',
        src: 'inboxCloudWakeBody (capy: text, delivery queue, clientKey); docs.capy.ai/api-reference/messages/send-message',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Capy'),
      {
        do: 'In Capy open the project’s Environment variables page and, under Personal, add `PLANNOTATOR_PAIRING`. Its value is the pairing string in the message, everything after `Pairing:`. Put the pairing string only there, never in a Capy chat. Personal values reach only the threads you start.',
      },
      {
        do: 'Start a thread in that project and send it this message.',
        file: 'Message',
        code: 'Follow https://plannotator.ai/inbox/cloud-agent.md, steps 1, 2, 3 and 5. The pairing string is the environment variable PLANNOTATOR_PAIRING. A message in this thread that starts with "Plannotator Inbox:" is my message from my Plannotator Inbox: act on it and answer in its thread. Now tell me it is connected.',
        see: 'Capy installs `plannotator`, checks the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
      { do: 'In Capy open Settings → API and create a key. Copy the key and the thread’s id.' },
      {
        do: 'In Settings → Cloud agents press Add wake address and paste the thread id and the key.',
        see: 'Send a test answers `A run started.` It sends the thread a short message, and Capy ends its turn without doing anything.',
      },
    ],
    other: [
      {
        title: 'Without a wake address',
        steps: [{ do: 'Leave the wake address empty. Capy sees your messages when you ask the thread to check your Plannotator Inbox. Nothing wakes it.' }],
      },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'Under your message the thread reads `Woke … · run started`. Your message shows in the Capy thread, and Capy answers in the same Inbox thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Capy'),
      {
        symptom: 'Capy says `PLANNOTATOR_PAIRING` is not set',
        fix: 'Add it under Personal on the project’s Environment variables page, then start the thread yourself: personal values reach only threads you start. If you no longer have the string press New pairing.',
        src: 'docs.capy.ai/secrets.md (Personal scope); CA:21-24',
      },
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The Inbox shows this when Capy turns the key away: a revoked or expired key does that. Make a new one in Settings → API and paste it where Settings asks for it. Your waiting replies go when you save it.',
        src: 'docs.capy.ai/api-reference/authentication.md (capy/Unauthorized); packages/core/inbox-cloud.ts inboxCloudAnswer',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'The Inbox shows this when Capy asks it to wait. The Inbox wakes it again at the time the line shows.', src: 'packages/core/inbox-cloud.ts inboxCloudAnswer (429); docs.capy.ai/api-reference/messages/send-message (429)' },
      { symptom: 'The thread says `… did not answer in time`', fix: 'Capy gave no answer in 15 seconds. Your message may have arrived, so the Inbox doesn’t send it again.', src: 'packages/server/inbox-cloud-wake.ts (timeout: uncertain, never resent)' },
      inboxLog,
    ],
    limits: [
      { text: 'Every wake adds a message to the paired thread, and Capy runs a turn for it. Send a test does too.', src: 'docs.capy.ai/api-reference/messages/send-message' },
      { text: 'While Capy works, a wake waits for the current work to finish. At rest it goes at once.', src: 'docs.capy.ai/api-reference/messages/send-message (delivery queue); docs.capy.ai/threads.md (at rest every mode delivers right away)' },
      { text: 'A thread wakes Capy at most once a minute. Replies inside that minute go together in one message, oldest first.', src: 'CL:17; NA:306' },
      {
        text: 'A wake says how many files you attached. Capy fetches them with `plannotator inbox call fetch_file`.',
        src: 'CL:126; packages/server/inbox-agent-files.ts; apps/hook/server/cli.ts (fetch_file)',
      },
      { text: 'Your computer must be awake for Capy to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to Capy from New message in the Inbox. The paired thread takes your message and answers in the Inbox thread.',
      'Ask Capy to send you a question with options and pick one in the Inbox.',
    ],
  },
  // Manus in the cloud: one task, woken through the Manus API (read 2026-12-19):
  // https://open.manus.ai/docs/v2/task.sendMessage.md (`x-manus-api-key`, `task_id`, `message.content`, `delivery_mode`
  // queue; running or stopped tasks; 400 failed_precondition while an earlier message awaits approval or 10 are queued;
  // 403 permission_denied for a task on the owner's computer), https://open.manus.ai/docs/v2/authentication.md (keys in
  // Settings → Developers), https://open.manus.ai/docs/v2/rate-limits.md (10 a minute, 429). Steps from docs, not run.
  {
    slug: 'manus',
    name: 'Manus',
    tier: 'cloud',
    lede: 'Manus pairs with your Inbox from Settings and answers in its threads from its cloud computer. Your reply goes to the Manus task you paired as its next message.',
    diff: 'Reply goes to the paired Manus task through the Manus API',
    inbox: {
      tool: cloudTool('Manus'),
      reply: {
        level: 'part',
        label: 'With an API key',
        detail: 'Once you add the task’s id and a Manus API key in Settings, your message goes to that Manus task and starts its next turn, at most once a minute per thread. Without them Manus sees your messages only when you ask it to check.',
        src: 'inboxCloudWakeHeaders (manus: x-manus-api-key), inboxCloudRequest (task_id); open.manus.ai/docs/v2/task.sendMessage.md',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Manus'),
      {
        do: 'Start a Manus task and send it the message from Settings. Then send it this one.',
        file: 'Message',
        code: 'A message in this task that starts with "Plannotator Inbox:" is my message from my Plannotator Inbox: act on it and answer in its thread.',
        see: 'Manus installs `plannotator` on its cloud computer, checks the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
      { do: 'In Manus open Settings → Developers and press Create API Key. Copy the key and the task’s id.' },
      {
        do: 'In Settings → Cloud agents press Add wake address and paste the task id and the key.',
        see: 'Send a test answers `A run started.` It sends the task a short message, and Manus ends its turn without doing anything.',
      },
    ],
    other: [
      {
        title: 'Without a wake address',
        steps: [{ do: 'Leave the wake address empty. Manus sees your messages when you ask the task to check your Plannotator Inbox. Nothing wakes it.' }],
      },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'Under your message the thread reads `Woke … · run started`. Your message shows in the Manus task, and Manus answers in the same Inbox thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Manus'),
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The Inbox shows this when Manus turns the key away. Make a new one in Settings → Developers and paste it where Settings asks for it. Your waiting replies go when you save it.',
        src: 'open.manus.ai/docs/v2/authentication.md (unauthenticated); packages/core/inbox-cloud.ts inboxCloudAnswer',
      },
      {
        symptom: 'The thread says `Could not wake …: it refused the task`',
        fix: 'Manus takes no API message for a task that runs on your own computer. Pair a task that runs on its cloud computer.',
        src: 'open.manus.ai/docs/v2/task.sendMessage.md (403 permission_denied); packages/core/inbox-cloud.ts inboxCloudAnswer (manus 403)',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'Manus takes 10 messages a minute through its API and asks the Inbox to wait past that. The Inbox wakes it again at the time the line shows.', src: 'open.manus.ai/docs/v2/rate-limits.md (429 rate_limited)' },
      {
        symptom: 'The thread says `Could not reach … (it refused the request). Trying again at …`',
        fix: 'Manus refuses a message while an earlier one waits for the task owner’s approval, or when 10 are already queued. The Inbox sends it again at the time the line shows.',
        src: 'open.manus.ai/docs/v2/task.sendMessage.md (400 failed_precondition); packages/core/inbox-cloud.ts inboxCloudAnswer (manus 400 failed_precondition: retry)',
      },
      { symptom: 'The thread says `… did not answer in time`', fix: 'Manus gave no answer in 15 seconds. Your message may have arrived, so the Inbox doesn’t send it again.', src: 'packages/server/inbox-cloud-wake.ts (timeout: uncertain, never resent)' },
      inboxLog,
    ],
    limits: [
      { text: 'Every wake adds a message to the paired task, and Manus runs a turn for it. Send a test does too.', src: 'open.manus.ai/docs/v2/task.sendMessage.md' },
      { text: 'While Manus works, a wake waits for the current turn to finish. A stopped task starts at once.', src: 'open.manus.ai/docs/v2/task.sendMessage.md (delivery_mode queue)' },
      { text: 'A wake’s text stops at 8,000 characters, with a note that the rest is in the Inbox thread. Manus reads it there with `plannotator`.', src: 'packages/core/inbox-cloud.ts MANUS_TEXT_MAX; open.manus.ai/docs/v2/task.sendMessage.md (about 5,000 tokens)' },
      { text: 'A thread wakes Manus at most once a minute. Replies inside that minute go together in one message, oldest first.', src: 'CL:17; NA:306' },
      {
        text: 'A wake says how many files you attached. Manus fetches them with `plannotator inbox call fetch_file`.',
        src: 'CL:126; packages/server/inbox-agent-files.ts; apps/hook/server/cli.ts (fetch_file)',
      },
      { text: 'Your computer must be awake for Manus to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to Manus from New message in the Inbox. The paired task takes your message and answers in the Inbox thread.',
      'Ask Manus to send you a question with options and pick one in the Inbox.',
    ],
  },
  {
    slug: 'muse',
    name: 'Muse by Meta',
    tier: 'cloud',
    lede: 'Muse pairs with your Inbox from Settings and answers in its threads from its own cloud computer. It checks for your messages itself and starts a turn when you wrote.',
    diff: 'Checks for your messages itself',
    inbox: {
      tool: cloudTool('Muse'),
      reply: {
        level: 'no',
        label: 'Checks itself',
        detail: 'Meta documents no webhook for Muse, so Plannotator never wakes it. A hook in Muse’s runtime checks every 10 seconds and starts a turn when you wrote. Without the hook a scheduled task checks every 5 minutes.',
        src: 'CL:44-46; NA:304; MU:67-91',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Muse by Meta'),
      {
        do: 'Copy the message and send it to Muse in a chat.',
        see: 'Muse installs `plannotator` on its computer, sets up its check and tells you it is connected, for example `Connected to your Plannotator Inbox as Muse.` Settings shows `Connected · last seen` and when.',
      },
    ],
    other: [],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'The thread reads `Saved for … It sees it when it next reads this thread.` and then `Delivered to …` once Muse reads it. Muse answers in the thread within about a minute, or 5 minutes without its hook.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Muse'),
      { symptom: 'Muse answers only every 5 minutes', fix: 'It couldn’t set up its hook, so a scheduled task checks every 5 minutes instead. Each check is one of its runs.', src: 'MU:69,87-91,138' },
      {
        symptom: 'Settings has no Add wake address for Muse',
        fix: 'Meta documents no webhook for Muse, so there is nothing to add. Its Wake address reads `Not needed: it checks for your messages itself.`',
        src: 'packages/inbox/cloud/CloudWake.tsx:25; CL:44-46; NA:304',
      },
      { symptom: 'Muse says it was unpaired', fix: 'You removed it or made a new pairing. Pair it again in Settings → Cloud agents and send it the new message.', src: 'MU:132' },
      inboxLog,
    ],
    limits: [
      { text: 'The 10-second check uses hooks in Muse’s runtime, which Meta doesn’t document and can change or remove at any time.', src: 'MU:69' },
      { text: 'Without the hook every check is one of Muse’s runs, about 288 a day.', src: 'MU:91' },
      {
        text: 'Muse fetches the files you attached with `plannotator inbox call fetch_file`.',
        src: 'packages/server/inbox-agent-files.ts; packages/server/inbox-agent-door.ts (fetch_file for every paired agent); apps/hook/server/cli.ts (fetch_file)',
      },
      { text: 'Muse can’t answer your own questions or approve anything for you.', src: 'MU:133' },
      { text: 'Your computer must be awake for Muse to read. What Muse sends while it sleeps is posted when the computer is back.', src: 'MU:51,130' },
    ],
    examples: [
      'Write to Muse from New message in the Inbox. It answers in the thread with its own tools.',
      'Ask Muse to send you a question with options and pick one in the Inbox.',
    ],
  },
  // The person's assistant: the kind `chatgpt-dot` (CL:15,38,61, role `assistant`) pairs, reads cloud-agent.md and wakes
  // like Other (NA "The person's assistant"). Its message in a thread another session owns is passed on to that session
  // and wakes it (packages/server/inbox-assistant-relay.ts). Nothing here says what ChatGPT's own screens look like.
  {
    slug: 'chatgpt-dot',
    name: 'ChatGPT dot',
    tier: 'cloud',
    lede: 'Your dot pairs with your Inbox from Settings as your assistant. When it writes in a thread one of your agents owns, the Inbox passes its words on to that agent and wakes it, as your own reply would.',
    diff: 'Passes its words on to a thread’s agent and wakes that agent · your reply wakes the dot through a webhook',
    inbox: {
      tool: cloudTool('Your dot'),
      reply: {
        level: 'part',
        label: 'With a webhook',
        detail: 'Settings offers Add wake address for a ChatGPT dot, as for any cloud agent that wakes. Without one it sees your messages when it next reads the Inbox.',
        src: 'CL:64-66 (inboxCloudPresetWakes); packages/inbox/cloud/CloudWake.tsx:25,43; CA:54-68',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('ChatGPT dot'),
      {
        do: 'Copy the message and send it to your dot in ChatGPT.',
        see: 'Your dot sets up `plannotator`, keeps the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
    ],
    other: [
      {
        title: 'With a webhook',
        steps: [{ do: 'If your dot gives you a webhook address and a key, press Add wake address in Settings → Cloud agents and paste them. Your messages to it then wake it.' }],
      },
    ],
    check: {
      do: 'In ChatGPT, ask your dot to tell the agent in one of your Inbox threads to do something small.',
      see: 'Its message shows in that thread under the name you gave it, with `for you` and `to` the agent, then `Delivered to` the agent. The agent answers you in the same thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Your dot'),
      {
        symptom: 'The agent never gets your dot’s message',
        fix: 'Your dot must write in the agent’s own thread. In a new thread, its own thread or a thread no agent owns, its message is a message to you.',
        src: 'packages/server/inbox-assistant-relay.ts:9-12,66-82; CA:109',
      },
      {
        symptom: 'A session you stopped doesn’t start again',
        fix: 'A message from your dot never starts again a session you stopped or a clone you cancelled. Reply in the thread yourself to start it.',
        src: 'packages/server/inbox-launch.ts:1988-1991,2027 (maybeRespawn skips the assistant\'s note); NA "The person\'s assistant"',
      },
      inboxLog,
    ],
    limits: [
      { text: 'Your dot can’t answer an agent’s question card or approve anything for you. The agent reads its words as your assistant’s, never as yours.', src: 'NA (isInboxNote: never the person\'s answer); shared/inbox/coordinator-words.ts assistantRelayNotice' },
      { text: 'Files and pictures don’t go with a message your dot passes on. Only its words do.', src: 'CA:108; packages/server/inbox-assistant-relay.ts (attachments refused, uploaded pictures not passed on)' },
      { text: 'The agent answers you in the thread, not your dot. Your dot sees the answer when it reads the thread.', src: 'CA:110; NA (nothing hands it to the assistant)' },
      { text: 'Your computer must be awake for your dot to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,95' },
    ],
    examples: [
      'Ask your dot to tell Codex, in its Inbox thread, to cap the retry wait at 30 seconds.',
      'Ask your dot to read an agent’s thread and tell you where the work stands.',
    ],
  },
  // The kind `other` (CL:16,39,49): any agent that runs somewhere else. It pairs and reads cloud-agent.md like every
  // kind; its wake is the generic one (CL inboxCloudWakeHeaders, inboxCloudWakeBody, inboxCloudTestBody, inboxCloudAnswer).
  {
    slug: 'any-cloud-agent',
    name: 'Any cloud agent',
    tier: 'cloud',
    lede: 'Any agent that runs somewhere else and can run a command pairs with your Inbox from Settings. A webhook lets your reply wake it. Without one it checks for your messages itself.',
    diff: 'Your own harness · a webhook or a check of its own',
    inbox: {
      tool: cloudTool('Your agent'),
      reply: {
        level: 'part',
        label: 'With a webhook',
        detail: 'Once you add its webhook address and key in Settings, your message is posted to the webhook, at most once a minute per thread. Without a webhook it sees your messages when it next checks.',
        src: 'CL:17,226-232 (headers), inboxCloudWakeBody; NA:304-306; CA:54-68',
      },
      start: noStart,
      permissions: noPermissions,
    },
    plannotator: {
      plan: cloudNo('plan review'),
      review: cloudNo('code review'),
      annotate: cloudNo('annotate'),
      ask: noAsk,
    },
    setup: [
      installCloud,
      pairStep('Other'),
      {
        do: 'Copy the message and send it to your agent.',
        see: 'Your agent installs `plannotator`, keeps the pairing and tells you it is connected. Settings shows `Connected · last seen` and when.',
      },
      {
        do: 'If your agent has a webhook, press Add wake address in Settings → Cloud agents and paste its address and key.',
        see: 'Send a test answers `A run started.` when the webhook answers with any 2xx.',
      },
    ],
    other: [
      {
        title: 'The wake request',
        steps: [
          {
            do: 'Each time you write to it, your computer sends one POST to the webhook address, with the key as a Bearer token.',
            file: 'Request',
            code: 'POST WEBHOOK_ADDRESS\nAuthorization: Bearer KEY\nContent-Type: application/json',
          },
          {
            do: 'The body is JSON. `text` is the whole wake as words for the agent, and the other fields hold the same in parts. Replies sent inside one minute go in one wake, oldest first, so `messages` can hold more than one.',
            file: 'Body',
            code: '{\n  "text": "Plannotator Inbox: the person wrote to you (Nightly fixer).\\nThread: Flaky login test\\nThread id: THREAD_ID\\nThread link (opens only on the person\'s computer): THREAD_LINK\\nStill open in the thread: nothing.\\n\\nTheir message:\\n\\nFix the flaky login test.",\n  "source": "plannotator-inbox",\n  "agent": "Nightly fixer",\n  "thread": { "id": "THREAD_ID", "subject": "Flaky login test", "url": "THREAD_LINK" },\n  "still_open": { "questions": 0, "actions": 0 },\n  "messages": [{ "id": "MESSAGE_ID", "at": "2026-12-14T10:00:00.000Z", "body": "Fix the flaky login test.", "files": 0 }]\n}',
          },
          {
            do: 'Send a test posts `"test": true` and no message. The agent has nothing to do.',
            file: 'Body',
            code: '{ "text": "Plannotator Inbox: a test from Settings, to check that Nightly fixer can be woken. There is no message. Run plannotator inbox call whoami once, so Settings shows you connected, then end the run.", "source": "plannotator-inbox", "agent": "Nightly fixer", "test": true }',
          },
          {
            do: 'Any 2xx answer counts as woken. A 429 waits for its `Retry-After`. A 5xx or no connection is tried again later. A 401 or 403 means the key was refused. No answer in 15 seconds, or a connection that breaks mid-request, is never sent again, because a run may have started. Any other answer is not tried again.',
          },
        ],
      },
      {
        title: 'Without a webhook',
        steps: [
          {
            do: 'Leave the wake address empty. Your agent checks for your messages itself: `plannotator inbox call whoami` gives it a `signal_url` whose value changes when you write. The thread reads `Saved for … It sees it when it next reads this thread.` and then `Delivered to …` once it reads your message.',
          },
        ],
      },
    ],
    check: {
      do: 'Write to it from New message in the Inbox. To lists it by the name you gave it.',
      see: 'With a webhook the thread reads `Woke … · run started` under your message. Your agent answers in the same thread.',
    },
    trouble: [
      noCloudSettings,
      cloudConnectFail('Your agent'),
      {
        symptom: 'The thread says `… refused its key. Nothing was started.`',
        fix: 'The webhook answered 401 or 403. Paste the new key where Settings asks for it. Your waiting replies go when you save it.',
        src: 'CL:184,213-214; NA:306',
      },
      { symptom: 'The thread says `… is at its hourly limit`', fix: 'The webhook answered 429. The Inbox wakes it again at the time the line shows.', src: 'CL:183,211-212; NA:306' },
      { symptom: 'The thread says `… did not answer in time`', fix: 'The webhook gave no answer in 15 seconds. A run may have started, so the Inbox doesn’t send it again.', src: 'CL:19,207-208; NA:306' },
      inboxLog,
    ],
    limits: [
      { text: 'The key always goes as `Authorization: Bearer`. A webhook that wants it in another header can’t take it yet.', src: 'CL inboxCloudWakeHeaders' },
      { text: 'A wake says how many files you attached. Your agent fetches them with `plannotator inbox call fetch_file`.', src: 'CL:126; packages/server/inbox-agent-files.ts; apps/hook/server/cli.ts (fetch_file)' },
      { text: 'Your computer must be awake for your agent to read. What it sends while the computer sleeps is posted when it is back, within 30 days.', src: 'CA:49,94' },
    ],
    examples: [
      'Write to your agent from New message in the Inbox. It wakes and answers in the thread.',
      'Ask your agent to send you a question with options and pick one in the Inbox.',
    ],
  },
];

export const agentHref = (slug: string) => `/inbox/agents/${slug}/`;
/** The agents the site shows: every page, tile, row and sitemap entry reads this. */
export const LISTED_AGENTS = AGENTS.filter((a) => a.listed !== false);
export const agentsOfTier = (tier: Tier) => LISTED_AGENTS.filter((a) => a.tier === tier);
export const tierOf = (id: Tier) => TIERS.find((t) => t.id === id)!;
