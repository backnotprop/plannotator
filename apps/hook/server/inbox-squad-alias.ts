/**
 * Which argv runs `plannotator inbox squad …` (inbox-swarm-command.ts). LEGACY ALIAS: `swarm` was the feature's name
 * before it was renamed Squad (2026-12-01); `plannotator inbox swarm …` still runs the same command, silently (no help
 * names it), so an agent that learned the old word keeps working.
 */
export const INBOX_SQUAD_COMMAND_WORDS: readonly string[] = ["squad", "swarm"];

export function isInboxSquadCommand(args: readonly string[]): boolean {
  return args[0] === "inbox" && INBOX_SQUAD_COMMAND_WORDS.includes(args[1] ?? "");
}
