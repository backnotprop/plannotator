/**
 * Centralized agent configuration — single source of truth for all supported agents.
 *
 * To add a new agent:
 *   1. Add an entry to AGENT_CONFIG below (origin key, display name, badge CSS classes,
 *      optional AI provider types)
 *   2. If detection is via environment variable, add it to the detection chain
 *      in apps/hook/server/detect-origin.ts (detectOrigin)
 *   3. That's it — all UI components read from this config automatically
 */

type AgentConfigEntry = {
  name: string;
  badge: string;
  /** AI provider type(s) that naturally match this origin, in preference order. */
  aiProviderTypes?: readonly string[];
};

export const AGENT_CONFIG = {
  'claude-code': { name: 'Claude Code', badge: 'bg-orange-500/15 text-orange-400', aiProviderTypes: ['claude-agent-sdk'] },
  'amp':         { name: 'Amp',         badge: 'bg-lime-500/15 text-lime-400' },
  'droid':       { name: 'Droid',       badge: 'bg-cyan-500/15 text-cyan-400' },
  'kiro-cli':    { name: 'Kiro CLI',    badge: 'bg-amber-500/15 text-amber-400' },
  'opencode':    { name: 'OpenCode',    badge: 'bg-emerald-500/15 text-emerald-400', aiProviderTypes: ['opencode-sdk'] },
  'copilot-cli': { name: 'GitHub Copilot', badge: 'bg-blue-500/15 text-blue-400' },
  'pi':          { name: 'Pi',          badge: 'bg-violet-500/15 text-violet-400', aiProviderTypes: ['pi-sdk'] },
  'codex':       { name: 'Codex',       badge: 'bg-purple-500/15 text-purple-400', aiProviderTypes: ['codex-sdk'] },
  'gemini-cli':  { name: 'Gemini CLI', badge: 'bg-sky-500/15 text-sky-400' },
  'oh-my-pi':    { name: 'Oh My Pi',    badge: 'bg-fuchsia-500/15 text-fuchsia-400' },
  'mistral-vibe': { name: 'Mistral Vibe', badge: 'bg-rose-500/15 text-rose-400' },
  'qwen-code':   { name: 'Qwen Code',   badge: 'bg-indigo-500/15 text-indigo-400', aiProviderTypes: ['qwen-sdk'] },
  'dsh':         { name: 'DeepSeek Harness', badge: 'bg-teal-500/15 text-teal-400' },
  'zcode':       { name: 'ZCode',       badge: 'bg-red-500/15 text-red-400' },
  'antigravity': { name: 'Antigravity', badge: 'bg-yellow-500/15 text-yellow-400' },
} as const satisfies Record<string, AgentConfigEntry>;

/** All recognized origin values. */
export type Origin = keyof typeof AGENT_CONFIG;

/** Resolve an origin to a human-readable agent name. */
export function getAgentName(origin: Origin | null | undefined): string {
  if (origin && origin in AGENT_CONFIG) return AGENT_CONFIG[origin as Origin].name;
  return 'Coding Agent';
}

/** Resolve an origin to Tailwind badge classes. */
export function getAgentBadge(origin: Origin | null | undefined): string {
  if (origin && origin in AGENT_CONFIG) return AGENT_CONFIG[origin as Origin].badge;
  return 'bg-zinc-500/20 text-zinc-400';
}

/**
 * The host whose mark an Inbox agent draws: `oh-my-pi` for a Pi session that runs in Oh My Pi (its `runtime`, as
 * inbox-types `INBOX_OH_MY_PI_RUNTIME`, or the name "Oh My Pi" its messages are stored under, `inboxRuntimeAgentName`),
 * else its host as it is. Here and not in inbox-types.ts so the shared UI's icons do not import that file's values.
 */
export function inboxMarkHost<H extends string | null | undefined>(host: H, runtime?: unknown, name?: unknown): H | 'oh-my-pi' {
  if (host !== 'pi') return host;
  return runtime === 'oh-my-pi' || name === AGENT_CONFIG['oh-my-pi'].name ? 'oh-my-pi' : host;
}

/** Resolve an origin to matching AI provider types, in preference order. */
export function getAgentAIProviderTypes(origin: Origin | null | undefined): readonly string[] {
  if (origin && origin in AGENT_CONFIG) {
    const config = AGENT_CONFIG[origin as Origin];
    return 'aiProviderTypes' in config ? config.aiProviderTypes : [];
  }
  return [];
}
