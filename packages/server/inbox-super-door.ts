/**
 * Super threads through the door (mark `super`; docs/agent-guides/inbox-super-threads.md, "Linked computers and the
 * phone"). A super thread lives, polls and starts its agents on the computer that made it; a linked computer's window
 * and a paired phone read and change it there through these routes, which are the window's own (the same switch, the
 * same checks: a write only from a person, a phone or a press in a linked window). Switched off here, they are not
 * there at all (`needs: "super"`): hidden stays hidden.
 *
 * The door's command log keeps only a write's status (`logs: "status"`: event titles, prompts and connect links stay
 * out of it for good); a replay is answered by the route again without doing it again (inbox-super-routes.ts).
 *
 * Never on the door: the Composio key (`sources/composio/key`: a key stays on the computer that holds it), an app's
 * disconnect, GitHub's Sign in (it opens a Terminal on this computer), and a local agent's two calls (`verdict`,
 * `watch/composio`).
 */

const ID = "(sch_[A-Za-z0-9_-]{1,80})";
const re = (source: string) => new RegExp(`^${source}$`);

export const SUPER_DOOR_ROUTES: { method: "GET" | "POST"; route: RegExp; window: (m: RegExpExecArray) => string; needs: "super"; logs?: "status" }[] = [
  { method: "GET", route: /^super$/, window: () => "/api/inbox/super", needs: "super" },
  { method: "GET", route: /^super\/sources\/github\/status$/, window: () => "/api/inbox/super/sources/github/status", needs: "super" },
  { method: "GET", route: /^super\/sources\/composio\/(status|toolkits)$/, window: (m) => `/api/inbox/super/sources/composio/${m[1]}`, needs: "super" },
  { method: "GET", route: /^super\/sources\/composio\/toolkits\/([^/]+)\/(triggers|options|logo)$/, window: (m) => `/api/inbox/super/sources/composio/toolkits/${m[1]}/${m[2]}`, needs: "super" },
  { method: "GET", route: re(`super\\/${ID}`), window: (m) => `/api/inbox/super/${m[1]}`, needs: "super" },
  { method: "GET", route: re(`super\\/${ID}\\/quiet`), window: (m) => `/api/inbox/super/${m[1]}/quiet`, needs: "super" },
  { method: "POST", route: /^super$/, window: () => "/api/inbox/super", needs: "super", logs: "status" },
  { method: "POST", route: /^super\/try$/, window: () => "/api/inbox/super/try", needs: "super", logs: "status" },
  { method: "POST", route: /^super\/sources\/composio\/connect\/([^/]+)$/, window: (m) => `/api/inbox/super/sources/composio/connect/${m[1]}`, needs: "super", logs: "status" },
  { method: "POST", route: re(`super\\/${ID}`), window: (m) => `/api/inbox/super/${m[1]}`, needs: "super", logs: "status" },
  { method: "POST", route: re(`super\\/${ID}\\/(on|off|delete|restore|test|read-now|poll)`), window: (m) => `/api/inbox/super/${m[1]}/${m[2]}`, needs: "super", logs: "status" },
  { method: "POST", route: re(`super\\/${ID}\\/quiet\\/([^/]+)\\/bring`), window: (m) => `/api/inbox/super/${m[1]}/quiet/${m[2]}/bring`, needs: "super", logs: "status" },
];
