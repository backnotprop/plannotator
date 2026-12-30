/**
 * The window's stream for local spaces: `event: spaces` `{ id, seq }` when a space took an event, and `null` when the
 * stream (re)connects, after which every open space asks for what it missed (eventFrames.ts calls `spacesHeard`).
 */
export type SpaceHeard = { id: string; seq: number } | null;

const listeners = new Set<(heard: SpaceHeard) => void>();

export function onSpacesHeard(listener: (heard: SpaceHeard) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function spacesHeard(data: string | null): void {
  if (listeners.size === 0) return;
  let heard: SpaceHeard = null;
  if (data !== null) {
    try {
      const parsed = JSON.parse(data) as { id?: unknown; seq?: unknown };
      if (typeof parsed.id !== 'string' || typeof parsed.seq !== 'number') return;
      heard = { id: parsed.id, seq: parsed.seq };
    } catch {
      return;
    }
  }
  for (const listener of listeners) listener(heard);
}
