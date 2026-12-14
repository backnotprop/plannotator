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
  const form = data.form as Record<string, unknown>;
  const first = Array.isArray(form.fields) && form.fields[0] && typeof form.fields[0] === "object" ? (form.fields[0] as Record<string, unknown>) : null;
  return { ...form, ...(first && typeof first.description === "string" && first.description ? { question: first.description } : {}) };
}

/**
 * What the Inbox answers a form OpenCode shows in a session it launched, where nobody sees OpenCode's own screen: the
 * form is cancelled with these words, which OpenCode hands the model as the tool's result, and the turn goes on
 * (without them a cancel ends the turn). Read by the model, not the person.
 */
export const OPENCODE_FORM_ELSEWHERE =
  "Nobody sees this question here: the person follows this session in the Plannotator Inbox. Ask it there with the plannotator_inbox tool (send_message, one :::question block per question), go on with what doesn't need the answer, and end your turn if nothing is left: their answer comes back as your next message.";
