/**
 * What the Inbox itself says in the thread of an agent on boat (`BoatSay`): files that stayed on one side, and where its
 * work is when it isn't simply in the folder. A quiet note, as a launch's others are (`writeLaunchNote`), by its agent's
 * session. Said before that is known (the first files go over before the agent starts), it waits for it on the store's
 * news. With the thread gone, where the person's work is (`always`) gets a thread of its own.
 */
import { basename } from "node:path";
import { INBOX_HOST_NAMES } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { BoatSay } from "./inbox-launch-boat";
import { writeLaunchNote } from "./inbox-launch-host";

/** The notes that say its work is gone, stays on one side or lies beside the person's own: a coordinator hears of them. */
const TROUBLE = /^(lost|stuck|apart|waits|aside|beside)-/;

export function boatSay(store: InboxStore, log: (line: string) => void): BoatSay {
  return (place, key, words, always) => {
    const { launchId } = place;
    const idempotency_key = `boat-${key}-${launchId}`;
    const rootOf = () => store.launchedRoots().find((message) => message.launch?.id === launchId);
    const alone = () => {
      const host = place.agent ?? "codex";
      try {
        const project = store.projectByRoot(place.here) ?? store.ensureProject({ name: basename(place.here), root: place.here });
        const author = { kind: "agent" as const, host, session: `boat:${launchId}`, name: INBOX_HOST_NAMES[host] ?? host };
        store.sendMessage({ project_id: project.id, author, subject: "Work of a deleted agent on boat", thread: `Work of a deleted agent on boat (${launchId.slice(-6).toLowerCase()})`, body: words, idempotency_key, launch_note: true });
      } catch (error) {
        log(`Inbox launch ${launchId}: ${words} (not written in a thread: ${error instanceof Error ? error.message : String(error)})`);
      }
    };
    /** True once there is nothing left to do: said, or no thread to say it in. */
    const now = (): boolean => {
      const root = rootOf();
      if (!root?.launch) return always && alone(), true;
      if (root.launch.deleted_at && !always) return true;
      const to = root.to;
      if (!to || !root.launch.session_ref || to.session.startsWith("launch:")) return always ? (alone(), true) : false;
      writeLaunchNote({ store, onChange: () => {} }, root, { author: { host: to.host, session: to.session, name: INBOX_HOST_NAMES[to.host] ?? to.host }, body: words, key: idempotency_key, machine: TROUBLE.test(key) }, log);
      return true;
    };
    if (now()) return;
    let done = false;
    const off = store.subscribe(() => {
      if (done) return;
      // Out of the store's own news: a note is a write.
      done = true;
      queueMicrotask(() => {
        done = now();
        if (done) off();
      });
    });
  };
}
