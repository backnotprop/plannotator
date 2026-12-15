/**
 * What the Inbox itself says in the thread of an agent on boat (`BoatSay`): files that stayed on one side, work that
 * could not come back or did not start from the person's folder. A quiet note, as a launch's others are
 * (`writeLaunchNote`), by its agent's session. Said before that is known (the first files go over before the agent
 * starts), it waits for it on the store's news.
 */
import { INBOX_HOST_NAMES } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { BoatSay } from "./inbox-launch-boat";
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
