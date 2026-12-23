import type { InboxThread } from "@plannotator/core/inbox-types";

// Only a hint. Losing a stamp (eviction, overlapping changes, restart or a different owner)
// always gives the reader a complete thread. No message content survives here.
type Snapshot = { stamp: string; hashes: string[] };

/** Shared by every window and linked computer that reads here; one window keeps 30 (packages/inbox/data/client.ts). */
const THREADS_REMEMBERED = 64;

export function createThreadUpdates() {
  const recent = new Map<string, Snapshot>();

  return <T extends { thread: InboxThread }>(read: T, known: string | null) => {
    const { thread_id: id, messages } = read.thread;
    // Small conversations cost less to send intact.
    if (messages.length < 32) return read;

    const previous = recent.get(id);
    // Hash what the window actually receives. A question, verdict, delivery, moved-to
    // name or writer's repository can change without changing the message's own seq.
    const hashes = messages.map((m) => Bun.SHA256.hash(JSON.stringify(m), "hex"));
    const same = previous && hashes.length === previous.hashes.length && hashes.every((hash, i) => previous.hashes[i] === hash);
    const next = same ? previous : { stamp: crypto.randomUUID(), hashes };
    recent.delete(id);
    recent.set(id, next);
    if (recent.size > THREADS_REMEMBERED) recent.delete(recent.keys().next().value!);

    if (!previous || known !== previous.stamp) return { ...read, message_stamp: next.stamp };

    const positions: number[] = [];
    const changed = messages.filter((_, index) => {
      if (hashes[index] === previous.hashes[index]) return false;
      positions.push(index);
      return true;
    });
    return {
      ...read,
      thread: { ...read.thread, messages: changed },
      message_stamp: next.stamp,
      message_patch: { from: known, length: messages.length, positions },
    };
  };
}
