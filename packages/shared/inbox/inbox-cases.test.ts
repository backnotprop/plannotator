/**
 * inbox-cases.json over the real store: moves between Inboxes, what goes along, Undo, the agents, and where a new thread
 * starts. The file says what must hold for any implementation; this only makes its states and does its steps here. The
 * whole state is looked at after each step, and again after the Inbox is opened anew.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import file from "./inbox-cases.json";
import { INBOX_FIRST_ID, type InboxBoxId } from "./inbox-set";
import { InboxPlaces } from "./inboxes";
import type { InboxMoveAnswer, PlacementLinks } from "./placement";
import type { InboxError } from "./schema";
import { InboxStore } from "./store";

interface State {
  inboxes: string[];
  where: Record<string, string | null>;
  agents: Record<string, string[]>;
}
interface Given {
  inboxes?: string[];
  threads?: Record<string, { by: string; in: string; swarm?: string[] }>;
  cards?: Record<string, { in: string; threads: string[] }>;
  routines?: Record<string, { in: string; thread?: string }>;
  supers?: Record<string, { in: string; opened: string[] }>;
  coordinators?: Record<string, { chat: string; runs: string[] }>;
  agents?: Record<string, string[]>;
}
type Do = Record<string, any>;
interface Case {
  name: string;
  given: Given;
  steps: { do: Do; answer?: unknown; refused?: string; then: Partial<State> }[];
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const box = (n: number): InboxBoxId => `box_${String(n).padStart(26, "0")}`;
const AT = "2026-01-01T00:00:00.000Z";
const PERSON = { kind: "person" as const };
const session = (agent: string) => `ses_${agent}`;
const author = (agent: string) => ({ kind: "agent" as const, host: "claude-code", session: session(agent), name: agent });

/** `theirs`: the id of the first Inbox a linked computer brings, under or over ours: either can be the one that stays. */
async function run({ given, steps }: Case, theirs: number) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-inbox-cases-"));
  roots.push(root);
  const store = InboxStore.open(root);
  const { inboxes } = store;
  const project_id = store.ensureProject({ name: "repo", root: "/work/repo" }).id;
  const [boxes, items, moves] = [new Map<string, InboxBoxId>([["Inbox", INBOX_FIRST_ID]]), new Map<string, string>(), new Map<string, () => InboxMoveAnswer>()];
  const known = new Set<string>();
  const combining = new Map<string, string[]>();
  const id = (name: string) => items.get(name) ?? `msg_${name}`;
  const nameOf = (one: string) => [...items].find(([, kept]) => kept === one)![0];
  const inbox = (name: string) => boxes.get(name) ?? box(99);
  const shown = (one: InboxBoxId, places = inboxes.places) => places.list().find((def) => def.id === (places.stands(one) ?? INBOX_FIRST_ID))!.name;
  const later = () => Bun.sleep(2);
  let n = 0;
  const key = () => `key-${++n}`;
  const keep = (name: string, made: string) => void items.set(name, made);

  const make = (name: string) => {
    boxes.set(name, box(10 + boxes.size));
    inboxes.places.create({ id: inbox(name), name, colour: "blue", created_at: AT }, () => store.threadIds("all"));
  };
  const start = (name: string, by: string, to?: string) => {
    known.add(by);
    keep(name, store.sendMessage({ project_id, author: author(by), body: `Thread ${name}`, ...(to ? { inbox: inbox(to) } : {}) }).message.id);
  };
  const swarm = (thread: string, members: string[]) => {
    for (const one of members) known.add(one);
    const now = store.swarmOf(id(thread))?.members ?? [];
    store.writeSwarm({ id: id(thread), thread_id: id(thread), project_id, on: true, ghost_id: null, members: [...now, ...members.map((one) => ({ session: session(one), host: "claude-code", name: one, joined_at: AT }))], started_at: AT, updated_at: AT } as never);
  };
  const scheduled = (name: string, to: string, more: object) =>
    keep(name, store.putScheduledThread({ id: `sch_${String(++n).padStart(26, "0")}`, name, enabled: true, approved_at: AT, prompt: "Check.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: AT, updated_at: AT, ...more } as never, inbox(to)).id);
  const event = (name: string, of: string) => keep(name, store.writeSuperLine({ project_id, thread_id: null, name: of, subject: name, body: name, key: key(), super_event: { super_id: id(of), source: "github", key: name, count: 1 } as never }).message.id);
  const coordinators = given.coordinators ?? {};
  const led = (thread: string) => Object.values(coordinators).find((one) => id(one.chat) === thread);
  const links: PlacementLinks = {
    chatOf: (one) => (coordinators[one] ? id(coordinators[one].chat) : null),
    heldBy: (chat) => led(chat)?.runs.map(id) ?? null,
    heldFar: () => [],
    inboxesOf: () => null,
    follow: () => {},
    followAll: () => {},
    ownerOf: (thread) => store.threadOwner(thread)?.session ?? null,
    combined: (one) => combining.get(one) ?? [],
  };
  inboxes.links = links;

  const threads = Object.entries(given.threads ?? {});
  // Those of the first Inbox while it is the only one, as they were for someone who then makes a second.
  for (const [name, one] of threads) if (one.in === "Inbox") start(name, one.by);
  for (const name of (given.inboxes ?? ["Inbox", "Work", "Home"]).slice(1)) make(name);
  for (const [name, one] of threads) if (one.in !== "Inbox") start(name, one.by, one.in);
  for (const [name, one] of threads) if (one.swarm) swarm(name, one.swarm);
  for (const [name, one] of Object.entries(given.cards ?? {})) keep(name, store.createCard({ project_id, by: PERSON, title: name, threads: one.threads.map(id), inbox: inbox(one.in) }).card.id);
  for (const [name, one] of Object.entries(given.routines ?? {})) scheduled(name, one.in, { thread_id: one.thread ? id(one.thread) : null });
  for (const [name, one] of Object.entries(given.supers ?? {})) {
    scheduled(name, one.in, { triggers: [{ kind: "github" }] });
    for (const opened of one.opened) event(opened, name);
  }
  for (const [agent, all] of Object.entries(given.agents ?? {})) {
    // One that is there already keeps having no entry of its own, as an agent from before the second Inbox.
    if (JSON.stringify(inboxes.agents.of(session(agent)).map((one) => shown(one))) === JSON.stringify(all)) continue;
    for (const one of all) inboxes.agents.join(session(agent), inbox(one));
    for (const one of inboxes.agents.of(session(agent))) if (!all.includes(shown(one))) inboxes.agents.leave(session(agent), one);
  }

  const answered = ({ moved, skipped }: InboxMoveAnswer) => ({ moved: Object.fromEntries(moved.map((one) => [nameOf(one.id), shown(one.from)])), skipped: Object.fromEntries(skipped.map((one) => [items.has(one.id) ? one.id : ([...items].find(([, kept]) => kept === one.id)?.[0] ?? one.id.replace("msg_", "")), one.why])) });
  const send = (move: string, ask: () => InboxMoveAnswer) => {
    moves.set(move, ask);
    return answered(ask());
  };
  const does: Record<string, (step: Do) => unknown> = {
    move: ({ move, items: asked, to }) => {
      const seen = (asked as (string | { id: string; seen: string | null })[]).map((one) => (typeof one === "string" ? { id: id(one), after: inboxes.places.lastMove(id(one)) } : { id: id(one.id), after: one.seen }));
      return send(move, () => inboxes.move(seen, inboxes.asked(inbox(to))!, move));
    },
    undo: ({ undo, move }) => send(move, () => inboxes.undoMove(undo, move)),
    again: ({ again }) => answered(moves.get(again)!()),
    start: ({ start: name, by, for: starter, coordinator, with: agent, in: to }) => {
      if (by) return start(name, by, to);
      if (agent) known.add(agent);
      const note = coordinator ? { coordinator, name: coordinator, host: null, kind: "start" } : { coordinator: session(starter), name: starter, host: "claude-code", kind: "start", agent: true };
      keep(name, store.startPersonThread({ project_id, body: "Go.", to: { host: "claude-code", session: agent ? session(agent) : "launch:lch_1" }, idempotency_key: key(), coordinator_note: note } as never).message.id);
    },
    combine: ({ combine, of, by }) => {
      const idempotency_key = key();
      combining.set(idempotency_key, (of as string[]).map(id));
      keep(combine, store.sendMessage({ project_id, author: author(by), body: "All of it.", idempotency_key }).message.id);
    },
    run: ({ run: name, routine }) => keep(name, store.writeScheduledLine({ project_id, thread_id: null, name: routine, body: "Check.", key: key(), scheduled_run: { scheduled_id: id(routine), name: routine, run: 1, due_at: AT, by: "schedule" } }).message.id),
    event: ({ event: name, super: of }) => event(name, of),
    write: ({ write: name, to, in: where }) => {
      known.add(to);
      if (items.has(name)) store.sendReply(id(name), { words: "Go on.", questions: [], idempotency_key: key(), ...(store.threadOwner(id(name))?.session === session(to) ? {} : { tags: [{ host: "claude-code", session: session(to), wakes: true }] }) });
      else keep(name, store.startPersonThread({ project_id, body: "Go.", to: { host: "claude-code", session: session(to) }, idempotency_key: key(), ...(where ? { inbox: inbox(where) } : {}) }).message.id);
    },
    post: ({ post, by }) => void store.sendMessage({ project_id, author: author(by), body: "More.", reply_to: id(post) }),
    done: ({ done }) => void store.resolveThread(id(done), true, "person"),
    delete: ({ delete: name }) => store.deleteThread(id(name)),
    swarm: ({ swarm: name, adds }) => swarm(name, [adds]),
    join: ({ join: to, agent }) => inboxes.put(session(agent), inbox(to), true, []),
    leave: ({ leave: from, agent }) => inboxes.agents.leave(session(agent), inbox(from)),
    told: ({ told, agent }) => inboxes.movedTo(id(told), session(agent)),
    make: ({ make: name }) => make(name),
    remove: ({ remove }) => inboxes.places.change(inboxes.places.named(remove)!.id, { deleted: true }),
    restore: ({ restore }) => inboxes.places.change(inboxes.means(inbox(restore)) === INBOX_FIRST_ID ? standing(restore) : inbox(restore), { deleted: false }),
    linked: ({ linked }) => {
      const far = new InboxPlaces(mkdtempSync(join(root, "linked-")), () => "ibx_far");
      Object.entries(linked as Record<string, string>).forEach(([ref, name], at) => {
        boxes.set(ref, box(theirs + at));
        far.create({ id: inbox(ref), name, colour: "blue", created_at: AT }, () => []);
      });
      inboxes.places.take(far.shared(), () => store.threadIds("all"));
    },
  };
  /** The Inbox a joined one was joined to. */
  const standing = (name: string) => inboxes.places.shared().inboxes[inbox(name)]?.joined ?? inbox(name);

  const there = (one: InboxStore, kept: string) => one.scheduledThread(kept) !== null || one.threadIds("all").includes(kept) || one.card(kept) !== null;
  const stateOf = (one: InboxStore): State => ({
    inboxes: one.inboxes.places.list().map((def) => def.name),
    where: Object.fromEntries([...items].flatMap(([name, kept]) => (there(one, kept) ? [[name, shown(one.inboxes.inboxOf(kept), one.inboxes.places)]] : []))),
    agents: Object.fromEntries([...known].map((agent) => [agent, one.inboxes.agents.of(session(agent)).map((at) => shown(at, one.inboxes.places))])),
  });
  const placed = (all: Record<string, { in: string }> | undefined) => Object.entries(all ?? {}).map(([name, one]) => [name, one.in] as const);
  let state: State = {
    inboxes: given.inboxes ?? ["Inbox", "Work", "Home"],
    where: Object.fromEntries([...placed(given.threads), ...placed(given.cards), ...placed(given.routines), ...placed(given.supers), ...Object.values(given.supers ?? {}).flatMap((one) => one.opened.map((opened) => [opened, one.in] as const))]),
    agents: given.agents ?? {},
  };
  expect({ given: stateOf(store) }).toEqual({ given: state });
  for (const step of steps) {
    await later();
    const [what] = Object.keys(step.do);
    let refused: string | undefined;
    let answer: unknown;
    try {
      answer = does[what!]!(step.do);
    } catch (e) {
      refused = (e as InboxError).code ?? String(e);
    }
    const where = { ...state.where, ...step.then.where };
    state = { inboxes: step.then.inboxes ?? state.inboxes, where: Object.fromEntries(Object.entries(where).filter(([, at]) => at !== null)), agents: { ...state.agents, ...step.then.agents } };
    expect({ do: step.do, refused, ...("answer" in step ? { answer } : {}), state: stateOf(store) }).toEqual({ do: step.do, refused: step.refused, ...("answer" in step ? { answer: step.answer } : {}), state });
  }
  expect(stateOf(InboxStore.open(root))).toEqual(state);
}

for (const one of file.cases as Case[]) {
  const linked = one.steps.some((step) => "linked" in step.do);
  test(one.name, async () => {
    for (const theirs of linked ? [1, 50] : [1]) await run(one, theirs);
  });
}
