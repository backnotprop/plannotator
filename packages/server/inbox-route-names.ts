/**
 * A request's address as the debug log names it: the route's own pattern as the server's code writes it
 * (`/api/inbox/threads/:id/seen`), so a slow line says which route it was and never which thread. The table is read
 * from that code (inbox-window-routes.ts) when the Inbox is built, so a new route is named with no list to keep.
 *
 * A module that splits its own paths, or an address no route matches under a word our routes start with, is that word
 * and `*` (`/api/inbox/scheduled/*`). Anything else is `/api/inbox/*`. Outside `/api/`, `debugRoute` names it as before.
 */
import { debugRoute } from "@plannotator/shared/inbox/debug-log";
import { windowRoutesFromCode } from "./inbox-window-routes.ts" with { type: "macro" };

const TABLE: { routes: string[]; families: string[] } = windowRoutesFromCode();
const INBOX = "/api/inbox/";
const PARAM = ":id";

const literals = (segments: string[]) => segments.filter((segment) => segment !== PARAM).length;
const bySize = new Map<number, string[][]>();
for (const route of TABLE.routes) {
  const segments = route.split("/");
  const same = bySize.get(segments.length);
  if (same) same.push(segments);
  else bySize.set(segments.length, [segments]);
}
// `/launch/settings` before `/launch/:id`.
for (const same of bySize.values()) same.sort((a, b) => literals(b) - literals(a));

const headOf = (path: string) => path.split("/", path.startsWith(INBOX) ? 4 : 3).join("/");
const heads = new Set([...TABLE.routes, ...TABLE.families].map(headOf).filter((head) => !head.includes(PARAM)));

/** The two doors that hand the rest of the address to this Inbox's own routes, here or on a linked computer. */
const DOOR = /^\/api\/inbox\/(?:(device)|m\/[^/]+)\/(?=[^/])/;

export function inboxRouteName(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  if (!pathname.startsWith("/api/")) return debugRoute(pathname);
  const door = DOOR.exec(pathname);
  if (door) return `${INBOX}${door[1] ?? `m/${PARAM}`}/${inboxRouteName(INBOX + pathname.slice(door[0].length)).slice(INBOX.length)}`;
  const segments = pathname.split("/");
  const route = bySize.get(segments.length)?.find((known) => known.every((segment, i) => (segment === PARAM ? segments[i] !== "" : segment === segments[i])));
  if (route) return route.join("/");
  const head = headOf(pathname);
  if (heads.has(head)) return `${head}/*`;
  return pathname.startsWith(INBOX) ? `${INBOX}*` : "/api/*";
}
