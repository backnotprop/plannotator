/** Saved Inbox list choices follow all linked machines; no thread records are modified. */
import { readThreadVisibility, mergeThreadVisibility, THREAD_VISIBILITY_REV_MAX, type ThreadKind, type ThreadVisibilityState } from '@plannotator/core/inbox-thread-visibility';

interface Host {
  load: () => unknown;
  save: (state: ThreadVisibilityState) => boolean;
  self: () => string | null;
  far: () => readonly ThreadVisibilityState[];
}

export function createThreadVisibility(host: Host) {
  const listeners = new Set<(value: ThreadVisibilityState) => void>();
  const state = () => readThreadVisibility(host.load());
  const write = (value: ThreadVisibilityState) => {
    if (!host.save(value) || JSON.stringify(state()) !== JSON.stringify(readThreadVisibility(value))) {
      throw new Error('config.json could not be saved; nothing changed.');
    }
    for (const listener of listeners) listener(value);
    return value;
  };
  return {
    state,
    set(kind: ThreadKind, on: boolean) {
      // Adopt every other kind seen on a linked machine before this write. Only this kind receives a new revision.
      const held = host.far().reduce(mergeThreadVisibility, state());
      const rev = (held[kind]?.rev ?? 0) + 1;
      if (rev > THREAD_VISIBILITY_REV_MAX) throw new Error('Thread visibility revision exhausted.');
      return write({ ...held, [kind]: { on, rev, by: host.self() } });
    },
    adopt(value: ThreadVisibilityState) {
      const held = state();
      const next = mergeThreadVisibility(held, value);
      if (next === held) return false;
      write(next);
      return true;
    },
    subscribe(listener: (value: ThreadVisibilityState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
