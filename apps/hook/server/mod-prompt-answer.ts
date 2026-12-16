/**
 * A delete prompt the Claude Code mod answers itself in an agent the Inbox
 * launched, as the person's own skip-permissions export asks
 * (`hooks/mod/skip-rm-prompts.ts`): the Inbox's card hook stays silent for it.
 *
 * The mod lets every PermissionRequest hook run before it answers, and this
 * launch's card hook is one of them: it would raise the card the person asked
 * not to get, and wait. So while the hooks run, the mod leaves a word in
 * `<data dir>/claude-code-mod/<session>/prompt-answers/<call>.json`. The card
 * hook takes it (deletes it, so it counts once) and prints nothing. The word
 * allows nothing: without the mod's own answer Claude Code's dialog decides.
 *
 * The mod keeps a copy of the names below (a hooks module may import only its
 * own files); `inbox-permission-hook.test.ts` writes the word with the mod's.
 */

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export const MOD_PROMPT_ANSWERS_DIR = "prompt-answers";
export const MOD_PROMPT_ANSWER_VERSION = 1;
/** The mod writes the word just before the hooks start; an older one is left from a call that is long over. */
export const MOD_PROMPT_ANSWER_MAX_AGE_MS = 30_000;

/** Whether the mod answers this very prompt (same session, loop and command, in bypass mode); takes the word. */
export function takeModPromptAnswer(raw: unknown, options: { dataDir: string; now: number }): boolean {
  if (!raw || typeof raw !== "object") return false;
  const event = raw as { tool_name?: unknown; permission_mode?: unknown; session_id?: unknown; agent_id?: unknown; tool_input?: { command?: unknown } | null };
  const command = event.tool_input?.command;
  if (event.tool_name !== "Bash" || event.permission_mode !== "bypassPermissions" || typeof command !== "string" || typeof event.session_id !== "string") return false;
  const session = event.session_id.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!session || /^\.+$/.test(session)) return false;
  const call = createHash("sha256").update(`${typeof event.agent_id === "string" ? event.agent_id : ""}\u0000${command}`, "utf8").digest("hex");
  const path = join(options.dataDir, "claude-code-mod", session, MOD_PROMPT_ANSWERS_DIR, `${call}.json`);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 || (typeof process.getuid === "function" && stat.uid !== process.getuid())) return false;
    const word = JSON.parse(readFileSync(path, "utf8")) as { v?: unknown; at?: unknown } | null;
    if (word?.v !== MOD_PROMPT_ANSWER_VERSION || typeof word.at !== "number") return false;
    const age = options.now - word.at;
    if (age > MOD_PROMPT_ANSWER_MAX_AGE_MS || age < -5_000) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
