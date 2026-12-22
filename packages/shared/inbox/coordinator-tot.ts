import { isInboxReactionEmoji } from "@plannotator/core/inbox-types";

/** The fallback indexes into the original twelve. Keep their keys and order stable. */
export const ORIGINAL_TOTS = [
  "classic-totman",
  "release-captain",
  "mail-carrier",
  "pr-reviewer",
  "security-guard",
  "librarian",
  "build-engineer",
  "detective",
  "artist",
  "night-owl",
  "rocket-pilot",
  "photographer",
] as const;

export const AGENT_TOTS = [
  "claude-code",
  "codex",
  "antigravity",
  "opencode",
  "pi",
  "oh-my-pi",
  "mistral-vibe",
  "muse-code",
  "cline",
  "openclaw",
  "hermes-agent",
  "qwen-code",
  "deepseek-harness",
  "t3-code",
  "cursor",
  "gemini-cli",
  "vs-code",
  "zed",
  "claude-app",
  "orca",
  "devin",
  "amp",
  "kiro",
] as const;

export const COORDINATOR_TOTS = [...AGENT_TOTS, ...ORIGINAL_TOTS] as const;

export type CoordinatorTot = (typeof COORDINATOR_TOTS)[number];

export const isCoordinatorTot = (value: unknown): value is CoordinatorTot => typeof value === "string" && (COORDINATOR_TOTS as readonly string[]).includes(value);

/** Picked in the face picker: show its agent's own icon (the agents' faces: its mark, a colour, a set's icon, its own picture). */
export const AGENT_FACE_PICK = "agent";
/** An emoji picked as its face, kept as itself. */
export type CoordinatorEmoji = string & { readonly emoji: true };
export const isCoordinatorEmoji = (value: unknown): value is CoordinatorEmoji => isInboxReactionEmoji(value);
export type CoordinatorFacePick = CoordinatorTot | typeof AGENT_FACE_PICK | CoordinatorEmoji;
export const isCoordinatorFacePick = (value: unknown): value is CoordinatorFacePick => value === AGENT_FACE_PICK || isCoordinatorTot(value) || isCoordinatorEmoji(value);

// Most Inbox hosts already use the Tot's key. Include the shorter host names and the corresponding cloud agents.
const byHost = new Map<string, (typeof AGENT_TOTS)[number]>([
  ...AGENT_TOTS.map(key => [key, key] as const),
  ["claude", "claude-code"],
  ["cloud-claude", "claude-code"],
  ["muse", "muse-code"],
  ["cloud-muse", "muse-code"],
  ["hermes", "hermes-agent"],
  ["cloud-hermes", "hermes-agent"],
  ["cloud-openclaw", "openclaw"],
  ["qwen", "qwen-code"],
  ["dsh", "deepseek-harness"],
  ["t3", "t3-code"],
  ["gemini", "gemini-cli"],
  ["vscode", "vs-code"],
  ["windsurf", "devin"],
  ["cloud-devin", "devin"],
  ["kiro-cli", "kiro"],
]);

/** Follow the current agent. For a host without art, keep the original chat-id choice across renames and switches. */
export function automaticTot(chat: string, host?: string | null): CoordinatorTot {
  const agent = host && byHost.get(host);
  if (agent) return agent;
  let hash = 0;
  for (let i = 0; i < chat.length; i++) hash = (Math.imul(hash, 31) + chat.charCodeAt(i)) >>> 0;
  return ORIGINAL_TOTS[hash % ORIGINAL_TOTS.length]!;
}

/** The Tot the person picked for it; null without a pick, or for one this version does not know (a newer linked computer's). */
export const pickedTot = (coordinator: { tot?: string | null } | null | undefined): CoordinatorTot | null =>
  isCoordinatorTot(coordinator?.tot) ? coordinator.tot : null;

/** The emoji the person picked for it, else null. */
export const pickedEmoji = (coordinator: { tot?: string | null } | null | undefined): CoordinatorEmoji | null =>
  isCoordinatorEmoji(coordinator?.tot) ? coordinator.tot : null;
