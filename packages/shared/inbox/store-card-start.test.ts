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
