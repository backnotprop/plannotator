/**
 * The threads the person's own writes named, from the press until a little after the answer: a row that leaves its
 * place or comes back meanwhile did so by their hand, whichever read, record or patch draws it (listWindow.tsx).
 * Told by the one way every write goes (api.ts `post`), so a new action needs nothing here. A look is no act on the list.
 */
const AFTER_MS = 10_000;
const until = new Map<string, number>();

/** Named now; call what it returns once the answer is in. */
export function actOn(ids: readonly string[]): () => void {
  for (const id of ids) until.set(id, Infinity);
  return () => {
    for (const id of ids) until.set(id, performance.now() + AFTER_MS);
  };
}

const NAMED = /\/(?:threads|messages)\/([^/?]+)\/(?!seen\b|acted\b|draft\b)/;
export function actOnPath(path: string): () => void {
  const id = NAMED.exec(path)?.[1];
  return actOn(id ? [decodeURIComponent(id)] : []);
}

export function ownThreads(): string[] {
  const now = performance.now();
  for (const [id, end] of until) if (end < now) until.delete(id);
  return [...until.keys()];
}
