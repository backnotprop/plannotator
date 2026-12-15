/**
 * What the Inbox itself says in the thread of an agent on boat (`BoatSay`): files that stayed on one side, work that
 * could not come back or did not start from the person's folder. A quiet note, as a launch's others are
 * (`writeLaunchNote`), by its agent's session. Said before that is known (the first files go over before the agent
 * starts), it waits for it on the store's news.
 */
import { INBOX_HOST_NAMES } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { basename } from "node:path";
import type { BoatSay, BoatTell } from "./inbox-launch-boat";
import { writeLaunchNote } from "./inbox-launch-host";

export function boatSay(store: InboxStore, onChange: () => void, log: (line: string) => void): BoatSay {
  return (launchId, key, words) => {
    /** True once there is nothing left to do: said, or no thread to say it in. */
    const now = (): boolean => {
      const root = store.launchedRoots().find((message) => message.launch?.id === launchId);
      if (!root?.launch || root.launch.deleted_at) return true;
      const to = root.to;
      if (!to || !root.launch.session_ref || to.session.startsWith("launch:")) return false;
      writeLaunchNote({ store, onChange }, root, { author: { host: to.host, session: to.session, name: INBOX_HOST_NAMES[to.host] ?? to.host }, body: words, key: `boat-${key}-${launchId}` }, log);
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

/** The same of an agent that is deleted: in its thread while that is there, else in a thread of its own, so it is not lost with it. */
export function boatTell(store: InboxStore, onChange: () => void, log: (line: string) => void): BoatTell {
  return (place, key, words) => {
    const root = store.launchedRoots().find((message) => message.launch?.id === place.launchId);
    const host = place.agent ?? "codex";
    const author = { host, session: root?.to && !root.to.session.startsWith("launch:") ? root.to.session : `boat:${place.launchId}`, name: INBOX_HOST_NAMES[host] ?? host };
    if (root) return writeLaunchNote({ store, onChange }, root, { author, body: words, key: `boat-${key}-${place.launchId}` }, log);
    try {
      const project = store.projectByRoot(place.here) ?? store.ensureProject({ name: basename(place.here), root: place.here });
      store.sendMessage({ project_id: project.id, author: { kind: "agent", ...author }, subject: "Work of a deleted agent on boat", thread: `Work of a deleted agent on boat (${place.launchId.slice(-6).toLowerCase()})`, body: words, idempotency_key: `boat-${key}-${place.launchId}`, launch_note: true });
      onChange();
    } catch (error) {
      log(`Inbox launch ${place.launchId}: ${words} (not written in a thread: ${error instanceof Error ? error.message : String(error)})`);
    }
  };
}
