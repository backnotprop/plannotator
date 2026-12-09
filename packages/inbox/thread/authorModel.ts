/**
 * The model a message shows after its author's name in a thread with more than one agent ("Claude Code 2 · Sonnet
 * 5"), in the sidebar hover card's words (agents/model.ts `modelName`, the model alone).
 *
 * The Inbox records no model with a message: it knows only what a live session runs on now (a Claude Code session's
 * poll says it; a session it started in T3 Code or Orca runs on the model it was started with, `launch.inner`). So a
 * message shows a model only when this window saw its session running that model when the message was written:
 *
 * - `since` is the moment this window first saw the session on that model (the agents' list read that reported it,
 *   else the first time a message asked); a change of model, or the session ending and coming back, starts it again;
 * - a message shows the model only when it was written at or after `since`. After a reload, or on first opening a
 *   thread, what was written before shows nothing;
 * - an ended session's messages show none (the list drops its model), and a host that says nothing shows nothing:
 *   no placeholder.
 *
 * What a session runs on now: agents/model.ts `sessionModel`.
 */
import { inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { sessionModel } from '../agents/model';

/** What this window saw each session run on, and since when. */
const seen = new Map<string, { model: string; since: number }>();

/** Note a session's model as read at `now`: a new model (or one seen again after none) starts its `since` then. */
export function noteSessionModel(session: string, model: string | null, now: number = Date.now()): void {
  if (!model) {
    seen.delete(session);
    return;
  }
  if (seen.get(session)?.model !== model) seen.set(session, { model, since: now });
}

/** The model a message of `session` written at `createdAt` shows, given what the session runs on now. */
export function authorModelOn(session: string, model: string | null, createdAt: string, now: number = Date.now()): string | null {
  if (!model) return null;
  if (seen.get(session)?.model !== model) noteSessionModel(session, model, now);
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && at >= seen.get(session)!.since ? model : null;
}

/** Forget what this window saw (tests). */
export function forgetSessionModelsForTests(): void {
  seen.clear();
}

// Each list read: when this window first saw each session on its model (every id it went by, `continues`).
onInboxAgentsSet(() => {
  const now = Date.now();
  for (const group of inboxAgentsNow() ?? []) {
    for (const agent of group.agents) {
      const model = sessionModel(agent);
      for (const id of [agent.session, ...(agent.continues ?? [])]) if (id) noteSessionModel(id, model, now);
    }
  }
});
