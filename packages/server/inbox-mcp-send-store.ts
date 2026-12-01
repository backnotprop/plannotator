/**
 * Multiple Inboxes: the store an agent's send_message writes in, read right before the write. A send awaits before it
 * writes (its project, a branch plan, PR checks, the wakes), and the person may move the thread meanwhile, so the
 * thread's Inbox is read again then. A thread name with no `reply_to` reaches the open thread of that name in whichever
 * Inbox holds it: one thread name is one conversation per project, wherever the person moved it. A name no Inbox has
 * open starts a thread where the send would have (`fallback`, the first Inbox until placement writes elsewhere).
 *
 * With one Inbox: `fallback` itself, no lookup (inbox-mcp-send-store.test.ts).
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { storeOfId, type InboxRoutedContext } from "./inbox-mcp-route";

export function sendStoreNow(
  context: InboxRoutedContext,
  input: { reply_to?: string | undefined; thread?: string | undefined; idempotency_key?: string | undefined },
  projectId: string,
  fallback: InboxStore,
): InboxStore {
  const stores = context.stores;
  if (!stores || stores.everywhere("agent").length === 1) return fallback;
  // A retry (plan §4.2 step 0): the Inbox holding the first send's message answers it, wherever the person moved its
  // thread since, so a retry never starts a second thread in the Inbox the first send was placed in.
  const key = input.idempotency_key?.trim();
  if (key) {
    for (const store of stores.everywhere("agent")) {
      const sent = store.projectGroup(projectId).map((id) => store.agentMessageByKey(id, key)).find((found) => found !== null);
      if (sent && stores.holds(store, sent.thread_id)) return store;
    }
  }
  if (input.reply_to?.trim()) return storeOfId(context, input.reply_to);
  const name = input.thread?.trim();
  if (!name) return fallback;
  // The newest open thread of that name among the Inboxes holding one (each store's own rule picks its newest).
  let best: { store: InboxStore; at: string } | null = null;
  for (const store of stores.everywhere("agent")) {
    const root = store.threadRoutedBy(projectId, name);
    if (!root || !stores.holds(store, root)) continue;
    const at = store.message(root)?.created_at ?? "";
    if (!best || at > best.at) best = { store, at };
  }
  return best?.store ?? fallback;
}
