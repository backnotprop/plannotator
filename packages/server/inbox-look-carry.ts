/**
 * The window's look, carried once from this computer's localhost window to its tailnet address. The tailnet address is
 * another origin, so its cookies start empty: theme, sidebar width, list filters, groups, sort and folds would start
 * fresh there. The localhost window's requests carry its look cookies; the Inbox keeps their latest values (memory
 * only), and a page load of the tailnet address opened on this computer (`ownNode`) that carries none of them gets them
 * set on its answer, before its first paint. Once it holds any, nothing is set again: later changes on either address
 * stay their own. Only the names below, all the Inbox window's own look; never a session, token or sign-in.
 */

/** The look cookies the Inbox window writes (packages/inbox: theme, sidebar, list, sort and fold keys). */
export const INBOX_LOOK_COOKIES: readonly string[] = [
  "plannotator-theme",
  "plannotator-light-theme",
  "plannotator-dark-theme",
  "plannotator-color-theme",
  "plannotator-inbox-sidebar-width",
  "plannotator-inbox-sidebar-open",
  "plannotator-inbox-sidebar-layout",
  "plannotator-inbox-sidebar-closed",
  "plannotator-inbox-list-filter",
  "plannotator-inbox-list-groups",
  "plannotator-inbox-list-view",
  "plannotator-inbox-rows",
  "plannotator-inbox-projects-sort",
  "plannotator-inbox-search-sort",
  "plannotator-inbox-tags-sort",
  "plannotator-inbox-agent-folds",
  "plannotator-inbox-agents-folded",
  "plannotator-inbox-hide-offline-machines",
  "plannotator-inbox-starred-above",
  "plannotator-inbox-super-open",
  "plannotator-inbox-board-layout",
  "plannotator-inbox-contents",
  "plannotator-inbox-contents-dots",
  "plannotator-inbox-file-view",
  "plannotator-inbox-thread-panel",
  "plannotator-inbox-font",
  "plannotator-inbox-text-size",
];

const NAMES = new Set(INBOX_LOOK_COOKIES);
/** A value as the window writes it (encodeURIComponent): cookie-safe, so it goes back out as it came. */
const SAFE_VALUE = /^[A-Za-z0-9%._~!*'()-]{1,4000}$/;
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function lookCookies(header: string | null): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (NAMES.has(name) && SAFE_VALUE.test(value)) found.set(name, value);
  }
  return found;
}

export function createInboxLookCarry() {
  const latest = new Map<string, string>();
  return {
    /** A request from the localhost window: keep the latest values of its look cookies. */
    note(req: Request): void {
      for (const [name, value] of lookCookies(req.headers.get("cookie"))) latest.set(name, value);
    },
    /** The tailnet page's answer for this computer's own browser: the look set on it, when that browser holds none yet. */
    carry(req: Request, res: Response): Response {
      if (latest.size === 0 || lookCookies(req.headers.get("cookie")).size > 0) return res;
      for (const [name, value] of latest) res.headers.append("Set-Cookie", `${name}=${value}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax`);
      return res;
    },
  };
}
