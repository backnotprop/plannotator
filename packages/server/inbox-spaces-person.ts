/**
 * What the person may write to a local space from the window (inbox-spaces-routes.ts): only events this Inbox can
 * honour now and a later sync can push as they are. No files here yet, so no `file.put`, `file.approved`,
 * attachments or comments anchored on a file; actors only as they are on record, so no `plan.handed` or
 * `comments.sent` naming an agent the window made up, and every tag is someone already in the space.
 */
import type { Actor, Event, PlanState } from "@plannotator/shared/inbox/spaces/store";
import { InboxError } from "@plannotator/shared/inbox/schema";

export const PERSON_EVENT_TYPES = [
  "plan.started",
  "plan.sent_back",
  "question.answered",
  "message.posted",
  "comment.added",
  "comment.replied",
  "comment.resolved",
  "comment.reopened",
  "plan.done",
] as const;

const refuse = (message: string) => new InboxError("event_not_allowed", message);

/** The person's event as it is recorded (actors as on record), or `event_not_allowed`. */
export function personEvent(event: Event, state: PlanState, onRecord: (id: string) => boolean): Event {
  if (!(PERSON_EVENT_TYPES as readonly string[]).includes(event.type)) throw refuse(`${event.type}: not taken from the window. It takes ${PERSON_EVENT_TYPES.join(", ")}.`);
  const known = (actor: Actor): Actor => {
    const kept = state.people[actor.id];
    if (!kept || !onRecord(actor.id)) throw refuse(`${actor.id}: not someone in this space.`);
    return kept;
  };
  const tags = (list: Actor[] | undefined) => (list === undefined ? {} : { tags: list.map(known) });
  const comments = <C extends { anchor: { kind: string }; tags?: Actor[] }>(list: C[]): C[] =>
    list.map((c) => {
      if (c.anchor.kind === "file") throw refuse("A comment on a file: spaces here keep no files yet.");
      return { ...c, ...tags(c.tags) };
    });
  switch (event.type) {
    case "plan.started": {
      // The agent that writes the space: its author, when an agent made it; else an agent already in it.
      const author = state.author;
      if (event.agent.kind !== "agent" || (author?.kind === "agent" && event.agent.id !== author.id)) throw refuse("agent: the space's own agent.");
      // As kept, not as sent: an id the space knows as the person is never started as an agent.
      const agent = known(event.agent);
      if (agent.kind !== "agent") throw refuse("agent: the space's own agent.");
      return { ...event, agent, comments: comments(event.comments) };
    }
    case "plan.sent_back":
      return { ...event, comments: comments(event.comments) };
    case "message.posted":
      if (event.attachments?.length) throw refuse("attachments: spaces here keep no files yet.");
      return { ...event, ...tags(event.tags) };
    case "comment.added":
      return { ...event, comment: comments([event.comment])[0]! };
    case "comment.replied":
      return { ...event, ...tags(event.tags) };
    default:
      return event;
  }
}
