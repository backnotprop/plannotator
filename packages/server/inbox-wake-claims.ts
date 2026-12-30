import type { InboxStore } from "@plannotator/shared/inbox/store";

/**
 * Whether a wake keeps its claim on an item that no longer waits for `session`: a ghost thread's message whose tag for
 * that session has no delivery yet. It may be hidden only for a moment (the other agent stopped polling past the
 * restart grace and comes back), and a claim dropped meanwhile would hand it a second time. Every wake that keeps
 * claims (Codex, its T3 route, Antigravity, Qwen, Vibe and the launched agents that share it, T3) asks this.
 */
export function ghostTagUnsettled(store: InboxStore, itemId: string, session: string): boolean {
  const item = store.message(itemId);
  if (!item || item.taken_back_at || !store.ghostParentOf(item.thread_id)) return false;
  const tag = item.tags?.find((t) => t.session === session);
  return !!tag && !tag.delivery;
}
