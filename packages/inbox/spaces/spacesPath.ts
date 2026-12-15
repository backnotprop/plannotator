/**
 * The Spaces page's own address, as hosted Spaces has it: `/spaces` (the list) and `/spaces/<id>` (one space). Every
 * other page keeps its hash route; the router reads this path as the hash `#spaces` / `#spaces=<id>` would read
 * (a hash, when there is one, wins), and writes it with history.pushState. The server answers these paths with the
 * window's page only while the `spaces` switch is on (packages/server/inbox.ts).
 */
const PATH = /^\/spaces(?:\/([^/]+))?\/?$/;

/** The hash this path stands for (`#spaces`, `#spaces=<id>`), or '' for any other path. */
export function spacesHashOfPath(pathname: string): string {
  const match = PATH.exec(pathname);
  if (!match) return '';
  let id = '';
  try {
    id = match[1] ? decodeURIComponent(match[1]) : '';
  } catch {}
  return id ? `#spaces=${encodeURIComponent(id)}` : '#spaces';
}

/** The path a Spaces route is written to. */
export const spacesPathOf = (space: string | null | undefined): string => (space ? `/spaces/${encodeURIComponent(space)}` : '/spaces');

/** The window is at a Spaces path now. */
export const onSpacesPath = (): boolean => typeof window !== 'undefined' && PATH.test(window.location.pathname);
