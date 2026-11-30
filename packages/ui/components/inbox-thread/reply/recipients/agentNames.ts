/**
 * An agent's name for a person, and a list of names in words: what the recipient chip, its list and a phone's sheet
 * say. The Inbox's `tags.ts` re-exports these.
 */
import { INBOX_AGENT_LABELS, INBOX_HOST_NAMES } from '@plannotator/core/inbox-types';

/** The person's name for an agent: an MCP agent's own name, else its host's, else "An agent". */
export function agentName(host: string | null | undefined, name?: string | null): string {
  // An agent that named itself by its host's id ("gemini") reads by its product's name ("Gemini CLI").
  if (name) return knownAgentLabel(name) ?? name;
  // Own keys only: a host string like "constructor" is its own name, never Object's.
  if (host) return Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : (knownAgentLabel(host) ?? host);
  return 'An agent';
}

/** The product name of a known agent id in any case ("gemini" → "Gemini CLI"), else null. */
function knownAgentLabel(id: string): string | null {
  const key = id.toLowerCase();
  if (Object.hasOwn(INBOX_AGENT_LABELS, key)) return INBOX_AGENT_LABELS[key as keyof typeof INBOX_AGENT_LABELS] ?? null;
  return null;
}

/** The words between names in a list: ", " between the first ones, " and " before the last. */
export interface NamesJoiners {
  namesComma: string;
  namesAnd: string;
}

const JOINERS: NamesJoiners = { namesComma: ', ', namesAnd: ' and ' };

/** "Pi", "Pi and Codex", "Pi, Codex and OpenCode". */
export function namesList(names: readonly string[], joiners: NamesJoiners = JOINERS): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(joiners.namesComma)}${joiners.namesAnd}${names[names.length - 1]}`;
}
