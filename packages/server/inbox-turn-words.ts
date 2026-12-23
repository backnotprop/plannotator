/**
 * An agent's last words of a turn the Inbox began, as its message in that thread, when it sent nothing there that
 * turn (docs/agent-guides/inbox-launch.md, "The turn's last words"). One rule for every agent and path: the bridge's
 * `words` event (Claude Code, Pi, OpenCode and the other plugin-fed agents) and the hosts that read the turn's end
 * themselves (Codex, the ACP agents).
 */
import { inboxHostName } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export interface TurnWords {
  /** The Inbox item that began the turn. None: the turn was not the Inbox's, so its words stay where they were said. */
  item: string | null | undefined;
  /** When the turn began (ms): any message of the session in the thread since then is its answer. */
  since: number;
  author: { host: string; session: string; name?: string };
  text: string;
}

/** Off: held out of 0.29.48 until the owner approves it. Every path posts through `postTurnWords`. */
const TURN_WORDS_ON = false;

export function postTurnWords(context: { store: Pick<InboxStore, "message" | "threadMessageIds" | "sendMessage">; onChange: () => void }, words: TurnWords, log: (line: string) => void): boolean {
  if (!TURN_WORDS_ON) return false;
  const text = words.text.trim();
  const item = words.item ? context.store.message(words.item) : null;
  if (!text || !item) return false;
  const { store } = context;
  const ids = store.threadMessageIds(item.thread_id);
  let name: string | undefined;
  for (const id of ids) {
    const m = store.message(id);
    if (m?.author.kind !== "agent" || m.author.session !== words.author.session) continue;
    if (Date.parse(m.created_at) >= words.since) return false;
    name = m.author.name ?? name;
  }
  try {
    store.sendMessage({
      project_id: item.project_id,
      author: { kind: "agent", host: words.author.host, session: words.author.session, name: words.author.name ?? name ?? inboxHostName(words.author.host) },
      body: text,
      reply_to: ids.at(-1) ?? item.id,
      idempotency_key: `turn-words:${words.author.session}:${item.id}`,
    });
    context.onChange();
    return true;
  } catch (error) {
    log(`Inbox: ${words.author.host} ${words.author.session}'s last words were not written: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
