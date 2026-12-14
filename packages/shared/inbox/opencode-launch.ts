import { isAbsolute } from "node:path";

export const OPENCODE_LAUNCH_ENV = "PLANNOTATOR_INBOX_LAUNCHED";
export const OPENCODE_LAUNCH_SESSION_ENV = "PLANNOTATOR_INBOX_LAUNCHED_SESSION";

const SESSION_ID = /^ses_[A-Za-z0-9]{1,64}$/;

export const openCodeSessionIdOk = (value: unknown): value is string => typeof value === "string" && SESSION_ID.test(value);

export function openCodeLaunchWatch(env: Readonly<Record<string, string | undefined>>): { created: boolean; session: string | null } {
  const session = env[OPENCODE_LAUNCH_SESSION_ENV];
  return { created: env[OPENCODE_LAUNCH_ENV] === "1", session: openCodeSessionIdOk(session) ? session : null };
}

/**
 * An OpenCode 2 event's data with `form.created` read flat. OpenCode 2.3 sends it nested,
 * `{ form: { id, sessionID, title, fields: [{ title, description, options }] } }` (its `Form.Event.Created`), while
 * `form.replied` / `form.cancelled` are flat (`{ id, sessionID }`). A flat `form.created` (an older build) passes as it is.
 */
export function openCodeEventData(type: unknown, data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (type !== "form.created" || !data || typeof data.form !== "object" || data.form === null) return data;
  return { ...(data.form as Record<string, unknown>) };
}

/**
 * What the Inbox answers a form OpenCode shows in a session it launched, where nobody sees OpenCode's own screen: the
 * form is cancelled with these words, which OpenCode hands the model as the tool's result, and the turn goes on
 * (without them a cancel ends the turn). Read by the model, not the person.
 */
export const OPENCODE_FORM_ELSEWHERE =
  "Nobody sees this question here: the person follows this session in the Plannotator Inbox. Ask it there with the plannotator_inbox tool (send_message, one :::question block per question), go on with what doesn't need the answer, and end your turn if nothing is left: their answer comes back as your next message.";

/**
 * Where an Inbox's shared OpenCode server finds the sessions it hosts (an absolute file path): the Inbox writes the
 * list (`{ "sessions": [<id>, ...] }`) and the plugin there watches each listed session, polls for it and wakes it,
 * also one that has not run on this server yet (a session made on an earlier server, continued here). A session
 * taken off the list is let go (stopped, or opened in Terminal).
 */
export const OPENCODE_LAUNCH_WATCH_ENV = "PLANNOTATOR_INBOX_LAUNCHED_WATCH";

/** The sessions a watch list names (valid ids only, each once); none for anything unreadable. */
export function parseOpenCodeWatchList(text: string | null): string[] {
  try {
    const sessions = (JSON.parse(text ?? "") as { sessions?: unknown }).sessions;
    return Array.isArray(sessions) ? [...new Set(sessions.filter(openCodeSessionIdOk))] : [];
  } catch {
    return [];
  }
}

/**
 * Where the shared server's plugin says which sessions it watches now (the same `{ "sessions": [...] }`), written
 * each time it applied the list: the Inbox waits on it before it counts a session let go (no poll of it follows).
 */
export const openCodeWatchSeenFile = (watchFile: string) => `${watchFile}.seen`;

/** The watch list a launched plugin follows, from its env: null unless an absolute path. */
export function openCodeWatchFile(env: Readonly<Record<string, string | undefined>>): string | null {
  const file = env[OPENCODE_LAUNCH_WATCH_ENV];
  return typeof file === "string" && isAbsolute(file) ? file : null;
}
