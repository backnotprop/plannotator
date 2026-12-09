/**
 * The model a message shows after its author's name in a thread with more than one agent ("Claude Code 2 · Sonnet
 * 5"), in the sidebar hover card's words (agents/model.ts `modelName`, the model alone).
 *
 * The Inbox records no model with a message: it knows only what a session runs on now, and only while it is live (a
 * Claude Code session's poll says it; a session it started in T3 Code or Orca runs on the model it was started with,
 * `launch.inner`). So a message shows that model only while it is honest:
 *
 * - its session is live (an ended session's messages show none: the list drops its model, and an old message is
 *   never given a model it may not have had);
 * - and the window has not seen the session change model after the message was written: a session that reported
 *   another model earlier in this window shows the new one only on what it wrote since the change was seen.
 *
 * A host that says nothing shows nothing: no placeholder. What a session runs on now: agents/model.ts `sessionModel`.
 */

/** What this window saw each session run on, and since when it has (null: since the window first saw it). */
const seen = new Map<string, { model: string; since: number | null }>();

/** Note a session's model as read now; a change is dated so older messages stop showing the new one. */
export function noteSessionModel(session: string, model: string | null, now: number = Date.now()): void {
  if (!model) return;
  const was = seen.get(session);
  if (!was) seen.set(session, { model, since: null });
  else if (was.model !== model) seen.set(session, { model, since: now });
}

/** The model a message of `session` written at `createdAt` shows, given what the session runs on now. */
export function authorModelOn(session: string, model: string | null, createdAt: string): string | null {
  if (!model) return null;
  noteSessionModel(session, model);
  const since = seen.get(session)?.since ?? null;
  if (since === null) return model;
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && at >= since ? model : null;
}
