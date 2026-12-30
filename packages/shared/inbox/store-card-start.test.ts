/**
 * A Board card sent to the agent the person chose. What regresses: a choice that sends twice or is lost at a restart, a
 * card on two computers or on none after it moved, an edit lost on the way, and two agents doing one card because the
 * first one's message was still waiting for it, or a card that says an agent has it when none got it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxCardCarried, inboxCardOldIds, inboxCardsTwice, inboxId, type InboxAuthor, type InboxCard } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PERSON: InboxAuthor = { kind: "person" };
const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const A = inboxId("ibx");
const B = inboxId("ibx");

function world(root = "/work/app") {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-card-start-"));
  roots.push(dir);
  let now = Date.parse("2026-12-20T12:00:00.000Z");
  const open = () => InboxStore.open(dir, { now: () => new Date((now += 1000)) });
  const store = open();
  return { store, open, project: store.ensureProject({ name: root.split("/").at(-1)!, root }) };
}
type World = ReturnType<typeof world>;

const made = (w: World, title = "Cap the retries", column = "todo") => w.store.createCard({ project_id: w.project.id, by: AGENT, title, column, notes: "Three at most.", refs: ["https://github.com/acme/ledger/pull/7"] }).card;
const to = (session: string) => ({ session, host: "claude-code", name: "Retry queue" });
const message = (w: World, session: string, key: string) => w.store.startPersonThread({ project_id: w.project.id, body: "Do it.", to: { host: "claude-code", session }, idempotency_key: key }).message;
const send = (w: World, id: string, session: string, key: string) => w.store.sendCard(id, { thread_id: message(w, session, key).id });
const shown = (store: InboxStore) => store.listCards().map((c) => c.id);

/** The card on `from` goes to `there`, as the window does it, up to the last step. */
function take(from: World, there: World, card: InboxCard, machines = { from: A, to: B }) {
  const routed = from.store.setCardRoute(card.id, { to: to("ses_far"), machine: machines.to, machine_name: "Laptop", instead: from.store.card(card.id)!.route?.key }, PERSON);
  const now = from.store.cardWire(from.store.card(card.id)!);
  const taken = there.store.takeCard({
    project_id: there.project.id, id: routed.route!.card, title: now.title, notes: now.notes, refs: now.refs, column: now.column,
    created_at: now.created_at, created_by: now.created_by, route: { key: routed.route!.key, to: routed.route!.to },
    moved_from: { machine: machines.from, machine_name: "Studio", card: card.id, before: inboxCardOldIds(now), threads: [], history: from.store.cardHistory(card.id) },
  }).card;
  const retire = () => from.store.retireCard(card.id, { machine: machines.to, machine_name: "Laptop", card: taken.id, was: inboxCardCarried(now) }, PERSON);
  return { taken, retire, routed };
}

describe("a card on its way to an agent", () => {
  test("keeps its key when the same agent is picked again, over a restart, and is only the person's to give", () => {
    const w = world();
    const card = made(w);
    const first = w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON).route!;
    expect(w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON).route!.key).toBe(first.key);
    expect(w.open().card(card.id)!.route).toEqual(first);
    expect(() => w.store.setCardRoute(card.id, { to: to("ses_a") }, AGENT)).toThrow(/Only the person/);
  });

  test("two windows give it to two agents: one gets it, whichever asked last", () => {
    const w = world();
    const card = made(w);
    const first = w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON).route!;
    expect(() => w.store.setCardRoute(card.id, { to: to("ses_c") }, PERSON)).toThrow(/another window/);
    const second = w.store.setCardRoute(card.id, { to: to("ses_c"), instead: first.key }, PERSON).route!;
    expect(() => w.store.checkCardGive({ id: card.id, key: first.key })).toThrow(/given already/);
    w.store.checkCardGive({ id: card.id, key: second.key });
    const sent = message(w, "ses_c", "k1");
    expect(w.store.cardGiven({ id: card.id, key: second.key }, sent)).toMatchObject({ column: "in_progress", route: null, agent: { session: "ses_c" } });
    // The same Send again, its answer lost: the card is that agent's, once.
    w.store.checkCardGive({ id: card.id, key: second.key });
    expect(w.store.cardGiven({ id: card.id, key: second.key }, sent)!.sent!.at).toBe(w.store.card(card.id)!.sent!.at);
    expect(() => w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON)).toThrow(/given already/);
  });

  test("moved by hand while its message waits, then given to another: the first agent gets nothing", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    w.store.updateCard(card.id, { by: PERSON, column: "todo" });
    w.store.setCardRoute(card.id, { to: to("ses_b"), sent: sent.at }, PERSON);
    expect(w.store.pendingReplies("ses_a")).toEqual([]);
  });
});

describe("a card that goes to another computer", () => {
  test("is on one Board, with what it held and who made it; asked twice it is one card", () => {
    const [a, b] = [world(), world("/far/ledger")];
    const card = made(a);
    const { taken, retire } = take(a, b, card);
    expect(take(a, b, card).taken.id).toBe(taken.id);
    retire();
    retire();
    expect(shown(a.store)).toEqual([]);
    expect(shown(b.store)).toEqual([taken.id]);
    expect(taken).toMatchObject({ title: "Cap the retries", notes: "Three at most.", created_at: card.created_at, created_by: AGENT, sent: null, agent: null });
    expect(taken.refs!.map((r) => r.url)).toEqual(["https://github.com/acme/ledger/pull/7"]);
    const kinds = b.open().cardHistory(taken.id).map((h) => h.kind);
    // Newest first: its own past stands under the move.
    expect(kinds.indexOf("created")).toBeGreaterThan(kinds.indexOf("moved_here"));
    // An agent here that still writes to the old id is told where the card is.
    expect(() => a.store.updateCard(card.id, { by: AGENT, said: "Half done" })).toThrow(/Laptop/);
  });

  test("a change made while it moves is not lost: the old card stays until the change was carried", () => {
    const [a, b] = [world(), world("/far/ledger")];
    const card = made(a);
    const { taken, retire } = take(a, b, card);
    a.store.updateCard(card.id, { by: PERSON, title: "Cap the retries at three" });
    expect(retire).toThrow(/changed/);
    expect(shown(a.store)).toEqual([card.id]);
    const again = take(a, b, card);
    expect(again.taken).toMatchObject({ id: taken.id, title: "Cap the retries at three" });
    again.retire();
    expect(shown(a.store)).toEqual([]);
  });

  test("given to another while it was on its way: it stays, and the copy goes back to it", () => {
    const [a, b] = [world(), world("/far/ledger")];
    const card = made(a);
    const { taken, retire, routed } = take(a, b, card);
    a.store.setCardRoute(card.id, { to: to("ses_b"), instead: routed.route!.key }, PERSON);
    expect(retire).toThrow(/given already/);
    b.store.retireCard(taken.id, { machine: A, machine_name: "Studio", card: card.id }, PERSON);
    expect([shown(a.store), shown(b.store)]).toEqual([[card.id], []]);
  });

  test("there and back again: one card, and every id it had leads to it", () => {
    const [a, b] = [world(), world("/far/ledger")];
    const card = made(a);
    const there = take(a, b, card);
    there.retire();
    const back = take(b, a, b.store.card(there.taken.id)!, { from: B, to: A });
    back.retire();
    expect(shown(b.store)).toEqual([]);
    expect(shown(a.store)).toEqual([back.taken.id]);
    expect(inboxCardOldIds(back.taken)).toEqual([there.taken.id, card.id]);
    expect(a.open().cardHistory(back.taken.id).filter((h) => h.kind === "moved_here")).toHaveLength(2);
  });
});

describe("a Board that shows both computers", () => {
  const board = (a: World, b: World) => {
    const cards = [...a.store.listCards(), ...b.store.listCards()];
    const twice = inboxCardsTwice(cards, (id) => a.store.card(id) ?? b.store.card(id));
    return cards.filter((card) => !twice.has(card.id)).map((card) => card.id);
  };

  test("a copy left there never hides a card that got its own agent here", () => {
    const [a, b] = [world(), world("/far/ledger")];
    const card = made(a);
    const { taken, routed } = take(a, b, card);
    expect(board(a, b)).toEqual([taken.id]);
    a.store.setCardRoute(card.id, { to: to("ses_b"), instead: routed.route!.key }, PERSON);
    expect(board(a, b)).toEqual([card.id]);
    send(a, card.id, "ses_b", "k1");
    expect(board(a, b)).toEqual([card.id]);
  });
});

describe("a card its agent has not picked up", () => {
  test("taken back, it stands as it did before and the agent gets nothing", () => {
    const w = world();
    const card = made(w, "Cap the retries", "backlog");
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const free = w.store.unsendCard(card.id, sent.at, PERSON);
    expect(free).toMatchObject({ column: "backlog", moved_at: card.moved_at, moved_by: AGENT, agent: AGENT, sent: null, threads: [] });
    expect(w.store.pendingReplies("ses_a")).toEqual([]);
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/given already/);
    expect(w.store.cardHistory(card.id).map((h) => h.kind)).toEqual(["taken_back", "sent", "created"]);
    send(w, card.id, "ses_b", "k2");
    expect(w.store.pendingReplies("ses_b")).toHaveLength(1);
    expect(w.open().pendingReplies("ses_a")).toEqual([]);
  });

  test("stays with it once it has the message", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    w.store.recordDelivery(sent.thread_id, { host: "claude-code", session: "ses_a" });
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/already has/);
    expect(w.store.returnUnsentCards(() => null)).toBe(0);
    expect(w.store.card(card.id)!.sent).toEqual(sent);
  });

  test("goes back to its column when that agent ended first, says so once, and its message is gone", () => {
    const w = world();
    const card = made(w);
    send(w, card.id, "ses_a", "k1");
    w.store.setDeliveryPresence({ connection: () => null, askerLive: () => true });
    expect(w.store.returnUnsentCards(() => null)).toBe(0);
    w.store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
    expect(w.store.returnUnsentCards(() => null)).toBe(1);
    expect(w.store.returnUnsentCards(() => null)).toBe(0);
    for (const store of [w.store, w.open()]) {
      expect(store.card(card.id)).toMatchObject({ column: "todo", sent: null, threads: [], unsent: { to: { session: "ses_a" }, why: null } });
      expect(store.pendingReplies("ses_a")).toEqual([]);
    }
    expect(w.store.updateCard(card.id, { by: PERSON, column: "backlog" }).unsent).toBeNull();
  });

  test("stays with a Codex that has it in its queue or may have it, also after a restart, and the Board is told", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const free = made(w, "Name the slow endpoint");
    send(w, free.id, "ses_a", "k2");
    const queue = join(w.store.dir, "codex-queue");
    mkdirSync(queue, { recursive: true });
    writeFileSync(join(queue, `${sent.thread_id}.ses_a`), "{}");
    for (const store of [w.store, w.open()]) {
      store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
      const told = (thread: string) => store.listRows().find((row) => row.thread_id === thread)!.delivery;
      expect(told(sent.thread_id)).toMatchObject({ reason: "undelivered", may_have_gone: true });
      expect(() => store.unsendCard(card.id, sent.at, PERSON)).toThrow(/already has/);
      store.returnUnsentCards(() => null);
      expect(store.card(card.id)!.sent).toEqual(sent);
    }
    expect(w.open().card(free.id)!.sent).toBeNull();
  });

  test("goes with its message when the thread sends that to another session", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    w.store.readdressMessage(sent.thread_id, { host: "codex", session: "ses_c" }, { sessionName: "Statement totals" });
    expect(w.store.card(card.id)).toMatchObject({ agent: { host: "codex", session: "ses_c", name: "Codex" }, sent: { to: { session: "ses_c" }, session_name: "Statement totals" } });
  });

  test("goes with its message when a later one in the thread is sent to another session", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const later = w.store.sendNewMessage(sent.thread_id, { body: "And the tests.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k2" }).message;
    w.store.readdressMessage(later.id, { host: "codex", session: "ses_c" });
    expect(w.store.pendingReplies("ses_c")).toHaveLength(2);
    expect(w.store.card(card.id)).toMatchObject({ agent: { session: "ses_c" }, sent: { to: { session: "ses_c" } } });
    w.store.setDeliveryPresence({ connection: () => null, askerLive: (session) => session === "ses_c" });
    expect(w.store.returnUnsentCards(() => null)).toBe(0);
  });

  test("is picked up, for the Board and for Take back alike, once a connection holds its message", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const picked = () => w.store.cardWire(w.store.card(card.id)!).picked_up;
    expect([picked(), w.store.cardsGiven()]).toEqual([false, [`${card.id} waits`]]);
    w.store.handover.hand(w.store.message(sent.thread_id)!, "ses_a", "poll");
    expect([picked(), w.store.cardsGiven()]).toEqual([true, [`${card.id} picked up`]]);
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/already has/);
    w.store.handover.giveBack(sent.thread_id, "ses_a");
    expect(picked()).toBe(false);
    w.store.updateCard(card.id, { by: AGENT, say: "Reading the queue" });
    expect(picked()).toBe(true);
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/already has/);
  });

  test("with a later message in its thread: Take back says what holds it, and it goes back with its thread when that agent ends", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    w.store.sendNewMessage(sent.thread_id, { body: "And the tests.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k2" });
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/Take back the later messages/);
    w.store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
    expect(w.store.returnUnsentCards(() => null)).toBe(1);
    expect(w.store.card(card.id)).toMatchObject({ column: "todo", sent: null, threads: [sent.thread_id], unsent: { to: { session: "ses_a" } } });
    w.store.readdressMessage(sent.thread_id, { host: "codex", session: "ses_c" });
    expect(w.store.card(card.id)).toMatchObject({ column: "in_progress", unsent: null, sent: { to: { session: "ses_c" } } });
  });

  test("given by an older Inbox, its agent ended: the card goes back and keeps its thread", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const { message_id: _id, ...old } = sent;
    (w.store as unknown as { appendCard(card: InboxCard, at: string): void }).appendCard({ ...w.store.card(card.id)!, sent: old }, sent.at);
    w.store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
    expect(w.store.returnUnsentCards(() => null)).toBe(1);
    expect(w.store.card(card.id)).toMatchObject({ column: "todo", threads: [sent.thread_id], sent: null });
    expect(w.store.message(sent.thread_id)!.taken_back_at).toBeUndefined();
    send(w, card.id, "ses_b", "k2");
    expect(w.store.card(card.id)!.threads).toContain(sent.thread_id);
  });

  test("an Inbox that stopped between the message and the card gives it to nobody else", () => {
    const w = world();
    const card = made(w);
    const { key } = w.store.setCardRoute(card.id, { to: to("ses_a") }, PERSON).route!;
    message(w, "ses_a", `card-start:${key}`);
    const again = w.open();
    expect(() => again.setCardRoute(card.id, { to: to("ses_b"), instead: key }, PERSON)).toThrow(/given already/);
    expect(again.card(card.id)!.sent!.to).toMatchObject({ session: "ses_a" });
  });
});

describe("the card is with whoever has the message that gave it", () => {
  const START = "Do it.";
  const SESSIONS = ["ses_a", "ses_b", "ses_c"];
  /** A card given to A, whose session then ended before it took the message; `why` its message stays. */
  function cameBack(why: "a later message" | "an older Inbox") {
    const w = world();
    const live = new Set(["ses_a", "ses_b", "ses_c"]);
    w.store.setDeliveryPresence({ connection: () => null, askerLive: (session) => live.has(session) });
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    if (why === "a later message") later(w.store, sent.thread_id, "ses_a", "k2");
    else asOlder(w.store, card.id);
    live.delete("ses_a");
    expect(w.store.returnUnsentCards(() => null)).toBe(1);
    expect(w.store.card(card.id)).toMatchObject({ column: "todo", agent: AGENT, sent: null });
    live.add("ses_a");
    return { ...w, live, id: card.id, first: sent.thread_id };
  }
  const later = (store: InboxStore, thread: string, session: string, key: string) => store.sendNewMessage(thread, { body: "And the tests.", to: { host: "claude-code", session }, idempotency_key: key });
  const asOlder = (store: InboxStore, id: string) => {
    const { message_id: _id, ...sent } = store.card(id)!.sent!;
    (store as unknown as { appendCard(card: InboxCard, at: string): void }).appendCard({ ...store.card(id)!, sent }, sent.at);
  };
  /** The session's connection takes all that waits for it. */
  const takes = (store: InboxStore, session: string) => {
    for (const one of store.pendingReplies(session)) if (store.handover.hand(one, session, "poll")) store.recordDelivery(one.id, { host: "claude-code", session });
  };
  const give = (store: InboxStore, id: string, session: string, project: string) => {
    const card = store.card(id)!;
    const { key } = store.setCardRoute(id, { to: to(session), ...(card.sent ? { sent: card.sent.at } : {}), ...(card.route ? { instead: card.route.key } : {}) }, PERSON).route!;
    store.checkCardGive({ id, key });
    store.cardGiven({ id, key }, store.startPersonThread({ project_id: project, body: START, to: { host: "claude-code", session }, idempotency_key: `card-start:${key}` }).message);
  };
  const owes = (store: InboxStore, session: string) => store.pendingReplies(session).filter((m) => m.body === START).length;

  for (const why of ["a later message", "an older Inbox"] as const) {
    test(`kept for ${why}: the same session comes back and takes it, and the card is its again`, () => {
      const w = cameBack(why);
      expect(w.store.handover.hand(w.store.message(w.first)!, "ses_a", "poll")).toBe(true);
      expect(w.store.card(w.id)).toMatchObject({ column: "in_progress", unsent: null, sent: { message_id: w.first, to: { session: "ses_a" } } });
      expect(() => give(w.store, w.id, "ses_b", w.project.id)).toThrow(/already/);
      expect(owes(w.store, "ses_b")).toBe(0);
    });

    test(`kept for ${why}: claimed by a session that is gone again, given to another and taken back: nobody has it`, () => {
      const w = cameBack(why);
      w.store.handover.hand(w.store.message(w.first)!, "ses_a", "poll");
      w.live.delete("ses_a");
      give(w.store, w.id, "ses_b", w.project.id);
      w.store.unsendCard(w.id, w.store.card(w.id)!.sent!.at, PERSON);
      expect(w.store.card(w.id)!.sent).toBeNull();
      expect(SESSIONS.map((session) => owes(w.store, session))).toEqual([0, 0, 0]);
    });

    test(`kept for ${why}: given to another first, the one that comes back gets no start message`, () => {
      const w = cameBack(why);
      give(w.store, w.id, "ses_b", w.project.id);
      takes(w.store, "ses_a");
      expect(w.store.message(w.first)!.delivery ?? null).toBeNull();
      expect([owes(w.store, "ses_a"), owes(w.store, "ses_b")]).toEqual([0, 1]);
      expect(w.store.card(w.id)!.sent!.to).toMatchObject({ session: "ses_b" });
      // What the person wrote after it still arrives.
      if (why === "a later message") expect(w.store.threadMessages(w.first).map((m) => [m.body, !!m.delivery])).toEqual([[START, false], ["And the tests.", true]]);
    });
  }

  test("picked up, given to another and taken back from it: the first agent has it still", () => {
    const w = world();
    const card = made(w);
    const { message_id } = send(w, card.id, "ses_a", "k1").sent!;
    takes(w.store, "ses_a");
    give(w.store, card.id, "ses_b", w.project.id);
    w.store.unsendCard(card.id, w.store.card(card.id)!.sent!.at, PERSON);
    expect(w.open().card(card.id)).toMatchObject({ column: "in_progress", agent: { session: "ses_a" }, sent: { message_id } });
    expect(w.store.cardHistory(card.id)[0]!.kind).toBe("taken_back");
  });

  for (const other of [null, "ses_b"]) {
    test(`Stop before it is taken, with a later message in its thread${other ? ", then given to another agent" : ""}: the stopped agent never gets it, whatever starts it again`, () => {
      const w = world();
      w.store.setDeliveryPresence({ connection: () => null, askerLive: () => true });
      const { id } = made(w);
      const thread = send(w, id, "ses_a", "k1").sent!.thread_id;
      const elsewhere = w.store.startPersonThread({ project_id: w.project.id, body: "Look around.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k3" }).message;
      later(w.store, thread, "ses_a", "k2");
      expect(w.store.returnUnsentCards(() => null, () => Infinity)).toBe(1);
      expect(w.store.card(id)).toMatchObject({ column: "todo", sent: null, unsent: {} });
      if (other) give(w.store, id, other, w.project.id);
      w.store.sendNewMessage(elsewhere.id, { body: "Go on.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k4" });
      expect(owes(w.store, "ses_a")).toBe(0);
      takes(w.store, "ses_a");
      expect(w.store.card(id)!.sent?.to).toEqual(other ? expect.objectContaining({ session: other }) : undefined);
      expect(owes(w.store, "ses_b")).toBe(other ? 1 : 0);
    });
  }

  /** A at work on a card, which is then given on to B; B has not taken it. */
  function givenOn() {
    const w = world();
    const live = new Set(["ses_a", "ses_b"]);
    const heirs: Record<string, string[]> = {};
    w.store.setDeliveryPresence({ connection: () => null, askerLive: (session) => live.has(session), standsInFor: (session) => heirs[session] ?? [] });
    const { id } = made(w);
    send(w, id, "ses_a", "k1");
    takes(w.store, "ses_a");
    w.store.updateCard(id, { by: AGENT, say: "Halfway" });
    give(w.store, id, "ses_b", w.project.id);
    const by = (session: string): InboxAuthor => ({ ...AGENT, session }) as InboxAuthor;
    const ends = () => (live.delete("ses_b"), w.store.returnUnsentCards(() => null));
    return { ...w, id, heirs, by, ends };
  }

  for (const [what, write, column] of [
    ["a word", { say: "Tests next" }, "in_progress"],
    ["a move to In review", { column: "in_review", you: "Merge it", say: "Tests next" }, "in_review"],
  ] as const) {
    test(`given on, and the first agent writes ${what} before the second takes it and ends: it is the first one's again, and its history says it could not be sent`, () => {
      const w = givenOn();
      w.store.updateCard(w.id, { by: AGENT, ...write });
      expect(w.store.cardWire(w.store.card(w.id)!).picked_up).toBe(false);
      expect(w.ends()).toBe(1);
      expect(w.open().card(w.id)).toMatchObject({ column, agent: { session: "ses_a" }, said: "Tests next", you: "you" in write ? write.you : null, sent: { to: { session: "ses_a" } }, unsent: "you" in write ? null : { to: { session: "ses_b" } } });
      expect(w.store.cardHistory(w.id)[0]).toMatchObject({ kind: "unsent", to: { session: "ses_b" } });
      expect(owes(w.store, "ses_b")).toBe(0);
    });
  }

  test("the word of the one it was given to counts, also under the session its conversation goes on under, and stays counted when others write", () => {
    for (const session of ["ses_b", "ses_b2"]) {
      const w = givenOn();
      w.heirs.ses_b2 = ["ses_b"];
      w.store.updateCard(w.id, { by: w.by(session), say: "On it" });
      w.store.updateCard(w.id, { by: AGENT, say: "Mine was halfway" });
      w.store.updateCard(w.id, { by: PERSON, title: "Cap them" });
      expect(w.store.cardWire(w.store.card(w.id)!).picked_up).toBe(true);
      expect(w.ends()).toBe(0);
      expect(w.store.card(w.id)).toMatchObject({ agent: { session: "ses_b" }, sent: { to: { session: "ses_b" } } });
    }
  });

  test("a failed give is over once the first agent writes under the session its conversation goes on under", () => {
    const w = givenOn();
    w.ends();
    w.heirs.ses_a2 = ["ses_a"];
    w.store.updateCard(w.id, { by: w.by("ses_c"), say: "Not mine" });
    expect(w.store.card(w.id)!.unsent).toBeTruthy();
    w.store.updateCard(w.id, { by: w.by("ses_a2"), say: "Tests next" });
    expect(w.store.card(w.id)!.unsent).toBeNull();
  });

  test("a card given before the Inbox kept whose word it was: a word it had still counts, a later one only from its agent", () => {
    for (const spoke of [true, false]) {
      const w = givenOn();
      const { spoken: _spoken, ...sent } = w.store.card(w.id)!.sent!;
      const raw = w.store as unknown as { cards: { set(id: string, card: InboxCard): void } };
      raw.cards.set(w.id, { ...w.store.card(w.id)!, sent, ...(spoke ? { said: "On it" } : {}) });
      w.store.updateCard(w.id, { by: AGENT, say: "Tests next" });
      expect(w.store.cardWire(w.store.card(w.id)!).picked_up).toBe(spoke);
    }
  });

  test("a window that still shows it as not picked up cannot give it to a second agent; one that saw it picked up can, and so can an older window", () => {
    const w = world();
    const card = made(w);
    const { at } = send(w, card.id, "ses_a", "k1").sent!;
    const route = (saw: { picked_up?: boolean }) => w.store.setCardRoute(card.id, { to: to("ses_b"), sent: at, ...saw }, PERSON);
    takes(w.store, "ses_a");
    expect(() => route({ picked_up: false })).toThrow(/already has/);
    expect(w.store.card(card.id)).toMatchObject({ route: null, sent: { at, to: { session: "ses_a" } } });
    const { key } = route({ picked_up: true }).route!;
    expect(route({}).route!.key).toBe(key);
  });

  test("a delivery recorded with no hold before it brings the card back too", () => {
    const w = cameBack("a later message");
    w.store.recordDelivery(w.first, { host: "claude-code", session: "ses_a" });
    expect(w.open().card(w.id)).toMatchObject({ column: "in_progress", sent: { to: { session: "ses_a" } } });
  });

  test("given by an older Inbox and sent on to another session: the card goes with it", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    asOlder(w.store, card.id);
    w.store.readdressMessage(sent.thread_id, { host: "codex", session: "ses_c" });
    expect(w.store.card(card.id)).toMatchObject({ column: "in_progress", agent: { session: "ses_c" }, sent: { message_id: sent.thread_id, to: { session: "ses_c" } } });
  });

  // Every two changes, in both orders, from each way a card can be given. What regresses: any new way for a message to
  // change hands that leaves the card with someone else, or two agents owed one card.
  type Walk = { store: InboxStore; id: string; project: string; live: Set<string>; n: number; first: string };
  const start = (w: Walk) => w.store.card(w.id)!.sent?.thread_id ?? w.first;
  const CHANGES: Record<string, (w: Walk) => void> = {
    "A holds it": (w) => void w.store.pendingReplies("ses_a").forEach((m) => w.store.handover.hand(m, "ses_a", "poll")),
    "A asks": (w) => w.store.handover.asked(w.store.pendingReplies("ses_a"), "ses_a"),
    "A takes it": (w) => takes(w.store, "ses_a"),
    "B takes it": (w) => takes(w.store, "ses_b"),
    "C takes it": (w) => takes(w.store, "ses_c"),
    "A goes": (w) => (w.live.delete("ses_a"), void w.store.returnUnsentCards(() => null)),
    "A is stopped": (w) => void w.store.returnUnsentCards(() => null, (session) => (session === "ses_a" ? Infinity : null)),
    "A comes back": (w) => (w.live.add("ses_a"), void w.store.returnUnsentCards(() => null)),
    "B goes": (w) => (w.live.delete("ses_b"), void w.store.returnUnsentCards(() => null)),
    "a later message": (w) => void later(w.store, start(w), "ses_a", `later-${(w.n += 1)}`),
    "the thread's Take back": (w) => void w.store.takeBack(start(w)),
    "the card's Take back": (w) => void w.store.unsendCard(w.id, w.store.card(w.id)!.sent?.at, PERSON),
    "sent on to C": (w) => void w.store.readdressMessage(start(w), { host: "codex", session: "ses_c" }),
    "the first sent on to C": (w) => void w.store.readdressMessage(w.first, { host: "codex", session: "ses_c" }),
    "given to A": (w) => give(w.store, w.id, "ses_a", w.project),
    "given to B": (w) => give(w.store, w.id, "ses_b", w.project),
    "moved to Todo": (w) => void w.store.updateCard(w.id, { by: PERSON, column: "todo" }),
    "moved to Backlog": (w) => void w.store.updateCard(w.id, { by: PERSON, column: "backlog" }),
    "done": (w) => void w.store.updateCard(w.id, { by: PERSON, column: "done" }),
  };
  const FROM: Record<string, (w: Walk) => void> = {
    given: () => {},
    "given, with a later message": (w) => CHANGES["a later message"]!(w),
    "given by an older Inbox": (w) => asOlder(w.store, w.id),
    "asked for": (w) => (CHANGES["a later message"]!(w), CHANGES["A asks"]!(w)),
    "picked up": (w) => CHANGES["A takes it"]!(w),
    "picked up, then given to B": (w) => (CHANGES["A takes it"]!(w), CHANGES["given to B"]!(w)),
    "sent on to C": (w) => (CHANGES["a later message"]!(w), CHANGES["the first sent on to C"]!(w)),
    "came back with its message kept": (w) => (CHANGES["a later message"]!(w), CHANGES["A goes"]!(w)),
    "came back from an older Inbox": (w) => (asOlder(w.store, w.id), CHANGES["A goes"]!(w)),
  };
  function wrong(w: Walk): string | null {
    const { store } = w;
    const card = store.card(w.id)!;
    const starts = store.listRows().flatMap((row) => store.threadMessages(row.thread_id)).filter((m) => m.body === START && !m.passed_on).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const has = (m: (typeof starts)[number]) => !!m.delivery || !!store.handover.holder(m);
    const owed = SESSIONS.filter((session) => owes(store, session) > 0);
    if (owed.length > 1) return `owed to ${owed.join(" and ")}`;
    const last = starts.at(-1);
    if (card.sent && last?.to?.session !== card.sent.to.session) return `the card is with ${card.sent.to.session}, its message with ${last?.to?.session}`;
    if (card.sent && card.agent?.session !== card.sent.to.session) return `it shows ${card.agent?.session}, and was given to ${card.sent.to.session}`;
    if (!card.sent && last && has(last) && card.column !== "done") return `${last.to!.session} has it, and the card has nobody`;
    return null;
  }

  test("after every two changes of its message the card shows the agent that has it, and one agent at most is owed it", () => {
    const bad: string[] = [];
    for (const [from, set] of Object.entries(FROM)) {
      for (const one of Object.keys(CHANGES)) {
        for (const two of Object.keys(CHANGES)) {
          const base = world();
          const card = made(base);
          const live = new Set(SESSIONS);
          base.store.setDeliveryPresence({ connection: () => null, askerLive: (session) => live.has(session) });
          const w: Walk = { store: base.store, id: card.id, project: base.project.id, live, n: 0, first: send(base, card.id, "ses_a", "k1").sent!.thread_id };
          set(w);
          for (const change of [one, two]) {
            try {
              CHANGES[change]!(w);
            } catch (cause) {
              if (!(cause instanceof InboxError)) throw cause;
            }
            const why = wrong(w);
            if (why) {
              bad.push(`${from} > ${one}${change === one && one !== two ? "" : ` > ${two}`}: ${why}`);
              break;
            }
          }
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  }, 120_000);
});
