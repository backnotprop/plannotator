/**
 * The person's ticks for an agent's Inboxes (`POST /api/inbox/agents/inboxes`), and what an agent says of the person's several Inboxes: the one a new thread or card is for, and `plannotator inbox join`
 * (`POST /api/inbox/join`). None of it is there with one Inbox. An agent joins by itself and never leaves by itself; it
 * makes, renames and moves nothing. The words are agent-inbox-words.ts.
 */
import { INBOX_AGENT_READER_HEADER } from "@plannotator/shared/inbox/agent-pairing";
import { alreadyInInbox, cardNotLinked, INBOX_NEW_THREAD_ONLY, INBOX_NOT_SENT, inboxesListed, joinedInbox, joinUnknownSession, noInboxNamed } from "@plannotator/shared/inbox/agent-inbox-words";
import { INBOX_FIRST_ID, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import * as z from "zod";
import { commandByOf } from "./inbox-command-by";

export const INBOX_JOIN_PATH = "/api/inbox/join";
export const AGENT_INBOXES_PATH = "/api/inbox/agents/inboxes";

/** The `inbox` field of a tool, while there are several. */
export const inboxField = (several: boolean | undefined, description: string): { inbox?: z.ZodOptional<z.ZodString> } => (several ? { inbox: z.string().optional().describe(description) } : {});

const nameOf = (store: InboxStore, id: InboxBoxId): string => store.inboxes.places.list().find((one) => one.id === store.inboxes.means(id))!.name;

/** The Inbox an agent names; none for no name. `after`: what a refusal says was not done. */
export function inboxNamed(store: InboxStore, name: unknown, after: string): InboxBoxId | undefined {
  if (typeof name !== "string" || !name.trim()) return undefined;
  const found = store.inboxes.places.named(name);
  if (!found) throw new InboxError("inbox_not_found", noInboxNamed(name.trim(), store.inboxes.places.list().map((one) => one.name), after), { field: "inbox" });
  return found.id;
}

/** Where a message to be sent starts its thread. `into`: the thread it would land in. */
export function sendInbox(store: InboxStore, name: unknown, into: string | null): InboxBoxId | undefined {
  if (typeof name === "string" && name.trim() && into !== null) throw new InboxError("validation_error", INBOX_NEW_THREAD_ONLY, { field: "inbox" });
  return inboxNamed(store, name, INBOX_NOT_SENT);
}

/** An agent links a thread to a card of the same Inbox only. */
export function refuseLinkAcross(store: InboxStore, card: { title: string; inbox: InboxBoxId; threads?: readonly string[] }, threadOrMessage: string): void {
  const thread = store.message(threadOrMessage.trim())?.thread_id;
  if (!thread || card.threads?.includes(thread) || !store.inboxes.several()) return;
  const [here, there] = [store.inboxes.means(card.inbox), store.inboxes.inboxOf(thread)];
  if (here !== there) throw new InboxError("card_other_inbox", cardNotLinked(card.title, nameOf(store, here), nameOf(store, there)), { field: "thread_id" });
}

export function createInboxJoin(deps: {
  store: InboxStore;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** A linked computer's agent joins on its own computer. */
  fromDoor: (req: Request) => boolean;
  /** The project of the folder an agent works in, never made here. */
  projectAt: (folder: string) => Promise<string | null>;
  /** Whether an agent that wrote nothing yet is there. */
  listed: (session: string) => boolean;
  /** The lists are read again: windows and linked computers. */
  changed: () => void;
}) {
  const { store, json } = deps;
  return async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== INBOX_JOIN_PATH) return null;
    if (!store.inboxes.several() || deps.fromDoor(req)) return json({ error: "Not found", code: "not_found" }, 404);
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    // The command's own header, which no page of another site can send.
    if (!req.headers.has(INBOX_AGENT_READER_HEADER)) return json({ error: "An agent joins an Inbox with 'plannotator inbox join'.", code: "agent_only" }, 403);
    const body = await deps.readBody(req);
    const by = body.by as { session?: unknown } | null | undefined;
    const session = typeof by?.session === "string" ? by.session.trim() : "";
    if (!session) throw new InboxError("validation_error", "by.session: the agent's session.", { field: "by" });
    // Its own shell's session may be new here; one typed after --session may be anybody's, or nobody's.
    if (body.session_typed === true && store.inboxes.agents.of(session).length === 0 && !deps.listed(session)) throw new InboxError("session_unknown", joinUnknownSession(session), { field: "by" });
    if (body.name !== undefined && typeof body.name !== "string") throw new InboxError("validation_error", "name: an Inbox's name.", { field: "name" });
    const project = typeof body.folder === "string" ? await deps.projectAt(body.folder) : null;
    const inbox = inboxNamed(store, body.name, "Nothing changed.");
    const was = store.inboxes.seenOf(session, project);
    if (inbox && !was.includes(inbox)) {
      store.inboxes.put(session, inbox, true, was);
      deps.changed();
    }
    const now = store.inboxes.seenOf(session, project);
    const inboxes = store.inboxes.places.list().map((one) => ({ name: one.name, in: now.includes(one.id) }));
    const starts = nameOf(store, store.inboxes.agents.of(session).length > 0 ? store.inboxes.lookIn(session)[0]! : was[0]!);
    const text = !inbox ? inboxesListed(inboxes) : was.includes(inbox) ? alreadyInInbox(nameOf(store, inbox), starts) : joinedInbox(nameOf(store, inbox), was.map((one) => nameOf(store, one)), starts);
    return json({ text, inboxes, ...(inbox ? { joined: !was.includes(inbox), starts_in: starts } : {}) });
  };
}

/** `{ session, inbox, in }`: the person puts an agent of this computer in an Inbox, or takes it out. Answers `{ session, inboxes }`. */
export function createAgentInboxes(deps: {
  store: InboxStore;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** A press in this Inbox's window, or in a linked computer's through its forward. */
  fromWindow: (req: Request, body: Record<string, unknown>) => boolean;
  /** The Inboxes the lists show an agent in; none for one they do not have. */
  seen: (session: string) => readonly InboxBoxId[] | null;
  changed: () => void;
}) {
  const { store, json } = deps;
  return async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== AGENT_INBOXES_PATH) return null;
    if (!store.inboxes.said()) return json({ error: "Not found", code: "not_found" }, 404);
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (commandByOf(body) || !deps.fromWindow(req, body)) return json({ error: "An agent's Inboxes are changed from the Inbox window only.", code: "window_only" }, 403);
    const session = typeof body.session === "string" ? body.session.trim() : "";
    const inbox = store.inboxes.asked(body.inbox);
    if (!session) throw new InboxError("validation_error", "session: the agent's session.", { field: "session" });
    if (!inbox) throw new InboxError("validation_error", "inbox: an Inbox's id.", { field: "inbox" });
    if (typeof body.in !== "boolean") throw new InboxError("validation_error", "in: true or false.", { field: "in" });
    // A start's placeholder is not the conversation it becomes: what is kept for it would be lost.
    if (session.startsWith("launch:")) throw new InboxError("agent_starting", "That agent is still starting. Try again in a moment.", { field: "session" });
    const known = store.inboxes.agents.of(session);
    const seen = known.length > 0 ? known : deps.seen(session);
    if (!seen) throw new InboxError("session_not_live", "That agent is not here any more.", { field: "session" });
    store.inboxes.put(session, inbox, body.in, seen.length > 0 ? seen : [INBOX_FIRST_ID]);
    deps.changed();
    return json({ session, inboxes: store.inboxes.agents.of(session) });
  };
}
