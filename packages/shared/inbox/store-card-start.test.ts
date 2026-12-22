/**
 * A Board card sent to the agent the person chose. What regresses: a choice that sends twice or is lost at a restart, a
 * card on two computers or on none after it moved, an edit lost on the way, and two agents doing one card because the
 * first one's message was still waiting for it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxCardCarried, inboxCardOldIds, inboxId, type InboxAuthor, type InboxCard } from "@plannotator/core/inbox-types";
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

const made = (w: World, title = "Cap the retries") => w.store.createCard({ project_id: w.project.id, by: AGENT, title, column: "todo", notes: "Three at most.", refs: ["https://github.com/acme/ledger/pull/7"] }).card;
const to = (session: string) => ({ session, host: "claude-code", name: "Retry queue" });
const send = (w: World, id: string, session: string, key: string) => w.store.sendCard(id, { thread_id: w.store.startPersonThread({ project_id: w.project.id, body: "Do it.", to: { host: "claude-code", session }, idempotency_key: key }).message.id });
const shown = (store: InboxStore) => store.listCards().map((c) => c.id);

/** The card on `from` goes to `there`, as the window does it, up to the last step. */
function take(from: World, there: World, card: InboxCard, machines = { from: A, to: B }) {
  const routed = from.store.setCardRoute(card.id, { to: to("ses_far"), machine: machines.to, machine_name: "Laptop" }, PERSON);
  const now = from.store.cardWire(from.store.card(card.id)!);
  const taken = there.store.takeCard({
    project_id: there.project.id, id: routed.route!.card, title: now.title, notes: now.notes, refs: now.refs, column: now.column,
    created_at: now.created_at, created_by: now.created_by, route: { key: routed.route!.key, to: routed.route!.to },
    moved_from: { machine: machines.from, machine_name: "Studio", card: card.id, before: inboxCardOldIds(now), threads: [], history: from.store.cardHistory(card.id) },
  }).card;
  const retire = () => from.store.retireCard(card.id, { machine: machines.to, machine_name: "Laptop", card: taken.id, was: inboxCardCarried(now) }, PERSON);
  return { taken, retire };
}

describe("the choice", () => {
  test("stays over a restart, keeps its key when the same agent is picked again, and is only the person's", () => {
    const w = world();
    const card = made(w);
    const first = w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON).route!;
    expect(w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON).route!.key).toBe(first.key);
    expect(w.open().card(card.id)!.route).toEqual(first);
    expect(w.store.setCardRoute(card.id, { to: to("ses_c") }, PERSON).route!.key).not.toBe(first.key);
    expect(() => w.store.setCardRoute(card.id, { to: to("ses_a") }, AGENT)).toThrow(/Only the person/);
    // Sent: the choice is used, and another window's late pick does not send it again.
    expect(send(w, card.id, "ses_c", "k1").route).toBeNull();
    expect(() => w.store.setCardRoute(card.id, { to: to("ses_b") }, PERSON)).toThrow(/sent already/);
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

describe("a card whose agent went before it took it", () => {
  test("is taken back before it goes to another: the first agent gets nothing when it is back", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const free = w.store.unsendCard(card.id, sent.at, PERSON);
    expect(free).toMatchObject({ sent: null, threads: [] });
    expect(w.store.pendingReplies("ses_a")).toEqual([]);
    expect(() => w.store.unsendCard(card.id, sent.at, PERSON)).toThrow(/sent already/);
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
    expect(w.store.card(card.id)!.sent).toEqual(sent);
  });

  test("stays with a Codex that has it in its queue or may have it, also after a restart, and the Board is told", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    const free = made(w, "Name the slow endpoint");
    const other = send(w, free.id, "ses_a", "k2").sent!;
    const queue = join(w.store.dir, "codex-queue");
    mkdirSync(queue, { recursive: true });
    writeFileSync(join(queue, `${sent.thread_id}.ses_a`), "{}");
    for (const store of [w.store, w.open()]) {
      store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
      const told = (thread: string) => store.listRows().find((row) => row.thread_id === thread)!.delivery;
      expect(told(sent.thread_id)).toMatchObject({ reason: "undelivered", may_have_gone: true });
      expect(told(other.thread_id)!.may_have_gone).toBeUndefined();
      expect(() => store.unsendCard(card.id, sent.at, PERSON)).toThrow(/already has/);
      expect(store.card(card.id)!.sent).toEqual(sent);
    }
    expect(w.open().unsendCard(free.id, other.at, PERSON).sent).toBeNull();
  });

  test("goes with its message when the thread sends that to another session", () => {
    const w = world();
    const card = made(w);
    const sent = send(w, card.id, "ses_a", "k1").sent!;
    w.store.readdressMessage(sent.thread_id, { host: "codex", session: "ses_c" }, { sessionName: "Statement totals" });
    expect(w.store.card(card.id)).toMatchObject({ agent: { host: "codex", session: "ses_c", name: "Codex" }, sent: { to: { session: "ses_c" }, session_name: "Statement totals" } });
  });
});
