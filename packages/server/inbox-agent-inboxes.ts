/**
 * What an agent says of the person's several Inboxes: the one a new thread or card is for, and `plannotator inbox join`
 * (`POST /api/inbox/join`). None of it is there with one Inbox. An agent joins by itself and never leaves by itself; it
 * makes, renames and moves nothing. The words are agent-inbox-words.ts.
 */
import { INBOX_AGENT_READER_HEADER } from "@plannotator/shared/inbox/agent-pairing";
import { alreadyInInbox, cardNotLinked, INBOX_NEW_THREAD_ONLY, inboxesListed, joinedInbox, noInboxNamed } from "@plannotator/shared/inbox/agent-inbox-words";
import type { InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import * as z from "zod";

export const INBOX_JOIN_PATH = "/api/inbox/join";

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
  return inboxNamed(store, name, "Nothing was sent.");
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
    if (body.name !== undefined && typeof body.name !== "string") throw new InboxError("validation_error", "name: an Inbox's name.", { field: "name" });
    const project = typeof body.folder === "string" ? await deps.projectAt(body.folder) : null;
    const inbox = inboxNamed(store, body.name, "Nothing changed.");
    const was = store.inboxes.seenOf(session, project);
    if (inbox && !was.includes(inbox)) {
      store.inboxes.joinItself(session, inbox, project);
      deps.changed();
    }
    const now = store.inboxes.seenOf(session, project);
    const inboxes = store.inboxes.places.list().map((one) => ({ name: one.name, in: now.includes(one.id) }));
    const text = !inbox ? inboxesListed(inboxes) : was.includes(inbox) ? alreadyInInbox(nameOf(store, inbox)) : joinedInbox(nameOf(store, inbox), was.map((one) => nameOf(store, one)));
    return json({ text, inboxes, ...(inbox ? { joined: !was.includes(inbox) } : {}) });
  };
}
