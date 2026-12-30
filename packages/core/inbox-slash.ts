/** `/name args`: the name, then everything after it (later lines included). */
const SLASH_RE = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:\s+([\s\S]*))?$/;

/** The Inbox's own commands (thread/shipCommand.ts, ask/sideCommand.tsx), read in any case as the window reads them. */
const INBOX_OWN_COMMANDS = ["ship", "side", "btw"];

/** The slash command the person's words are, or null: none, or one of the Inbox's own, which win over a skill that shares the name. */
export function inboxSlashOf(words: string): { name: string; args: string } | null {
  const [, name, args = ""] = SLASH_RE.exec(words.trim()) ?? [];
  return name && !INBOX_OWN_COMMANDS.includes(name.toLowerCase()) ? { name, args } : null;
}
