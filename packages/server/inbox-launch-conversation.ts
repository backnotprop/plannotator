/**
 * Whether a started agent's conversation is gone from this computer. Only what was seen can be missed: the launch's own
 * folder keeps which store (Claude Code's `projects`, Codex's `sessions`) held it, and that folder's identity. Another store
 * now (a changed CLAUDE_CONFIG_DIR or CODEX_HOME, a disk not mounted, a folder put back from a copy) says nothing of it.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { writeAgentFileAtomic } from "./agent-files";
import { folderIdentity } from "./inbox-home-folders";

interface Seen {
  session: string;
  store: string;
  identity: string;
}

const fileIn = (launchDir: string) => join(launchDir, "conversation.json");

const seenIn = (launchDir: string): Seen | null => {
  try {
    return JSON.parse(readFileSync(fileIn(launchDir), "utf8")) as Seen;
  } catch {
    return null;
  }
};

const identityOf = (store: string): string | null => {
  try {
    return folderIdentity(realpathSync(store));
  } catch {
    return null;
  }
};

const same = (seen: Seen | null, session: string, store: string, identity: string | null): boolean => !!seen && !!identity && seen.session === session && seen.store === store && seen.identity === identity;

/** `session`'s conversation is in `store` now. */
export function sawConversation(launchDir: string, session: string, store: string): void {
  const identity = identityOf(store);
  if (!identity || same(seenIn(launchDir), session, store, identity)) return;
  try {
    writeAgentFileAtomic(fileIn(launchDir), JSON.stringify({ session, store, identity } satisfies Seen), 0o600);
  } catch {
    // Not known then: a later loss is in doubt, and counts as none.
  }
}

/** Whether `store`, as it is now, is the one `session`'s conversation was seen in. */
export const sameConversationStore = (launchDir: string, session: string, store: string): boolean => same(seenIn(launchDir), session, store, identityOf(store));

/**
 * Whether a file that `is` one of the conversation's may be in `folder`, at most `deep` folders down. Only what could
 * be read counts as empty: a link to nowhere, a folder that refuses, anything else that fails is a maybe.
 */
export function mayHold(folder: string, is: (name: string) => boolean, deep: number): boolean {
  try {
    return readdirSync(folder, { withFileTypes: true }).some((entry) => is(entry.name) || (deep > 0 && !entry.isFile() && mayHold(join(folder, entry.name), is, deep - 1)));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOTDIR";
  }
}
