/**
 * Swarm: a person's message whose skills block names `/swarm` starts the swarm of its thread (shared swarm-start.ts),
 * once, when it is written (a later rewrite of it never turns a swarm the person turned off back on). Never words the
 * person's assistant passed on (inbox-assistant-relay.ts); a coordinator's tell starts one as the person's message does.
 * The server's store subscriber (inbox.ts) runs this for every message line it sees.
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { startSwarm } from "@plannotator/shared/inbox/swarm";
import { inboxWrittenMessageStartsSwarm } from "@plannotator/shared/inbox/swarm-start";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export function swarmOnWrite(store: InboxStore, swarmOn: () => boolean, line: { at: string; record: InboxMessage }): void {
  const record = line.record;
  if (line.at !== record.created_at || !swarmOn() || !inboxWrittenMessageStartsSwarm(record) || store.swarmOf(record.thread_id)) return;
  queueMicrotask(() => {
    try {
      startSwarm(store, record.thread_id);
    } catch (error) {
      process.stderr.write(`Inbox: the swarm of ${record.thread_id} did not start (${error instanceof Error ? error.message : String(error)})\n`);
    }
  });
}
