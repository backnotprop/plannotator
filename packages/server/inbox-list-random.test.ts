/**
 * The list keeps its rows between changes (store.ts `rowsMemo`: a checklist leaves them, a new agent message works out
 * only its own thread again) and the coordinators' owners (`coordinatorOwners`). What a kept answer forgets, the person
 * sees as a wrong list and cannot tell. So: long random runs of the changes people and agents make, and after every
 * one the kept answer must be, byte for byte, the one worked out from nothing.
 *
 * Reading between changes is random too, so one read often follows several changes, and half the runs read from
 * inside each write (a listener), where a message is down and its questions are not.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRef } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore, type InboxDeliveryPresence } from "@plannotator/shared/inbox/store";
import { coordinatorOwners, createInboxCoordinators } from "./inbox-coordinators";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The same run for the same seed. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SESSIONS = ["ses_a", "ses_b", "ses_c", "ses_d", "ses_e"];
const HOSTS: Record<string, string> = { ses_a: "claude-code", ses_b: "claude-code", ses_c: "codex", ses_d: "pi", ses_e: "opencode" };
const question = (n: number) => `Which one, ${n}?\n\n:::question\nPick for ${n}\n- [ ] Totals\n- [ ] Cards\n\nStopped: cannot go on\n:::`;
const action = (n: number) => `Please do this.\n\n:::action\nApprove deploy ${n}\n\nOnly you can.\n:::`;

/** How often each change was taken (not refused) over all runs. */
const taken = new Map<string, number>();

function world(seed: number) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-list-random-"));
  roots.push(dir);
  const next = random(seed);
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  const clock = { now: Date.parse("2026-12-01T09:00:00Z") };
  const now = () => new Date(clock.now);
  let store = InboxStore.open(dir, { now });
  let coordinators = createInboxCoordinators(dir);

  // The live sessions as the server would tell the store of them: they come, go, work and take what waits.
  const live = new Map<string, { busy: boolean; send_now: boolean }>();
  const clocks = new Map<string, { since: string; autoSince: string | null; sendingSince: string | null }>();
  const oddItems = { uncertain: new Set<string>(), stuck: new Set<string>() };
  const resumes = new Set<string>();
  const presence: InboxDeliveryPresence = {
    connection: (session) => live.get(session) ?? null,
    askerLive: (session) => live.has(session),
    hostOf: (session) => (live.has(session) ? HOSTS[session]! : null),
    launchResumes: (_thread, session) => resumes.has(session),
    uncertain: (_session, item) => oddItems.uncertain.has(item),
    stuck: (_session, item) => oddItems.stuck.has(item),
    autoSendAfterMs: 300_000,
    waitOf: (_session, item) => clocks.get(item) ?? null,
  };
  const ready = () => {
    store.setDeliveryPresence(presence);
    store.setSwarmSwitch(() => swarm.on);
  };
  const swarm = { on: true };
  ready();
  let owners = coordinatorOwners(coordinators, store);

  let n = 0;
  const key = () => `key-${seed}-${n}`;
  const author = (session = pick(SESSIONS)) => ({ kind: "agent" as const, host: HOSTS[session]!, session, name: int(4) ? null : "Robin" });
  const to = (session = pick(SESSIONS)) => ({ host: HOSTS[session]!, session });
  const projects = () => store.allProjects();
  const threads = () => store.threadIds();
  const thread = () => pick(threads());
  const messages = () => store.threadMessageIds(thread()).map((id) => store.message(id)!);
  const messageBy = (kind: "agent" | "person") => pick(messages().filter((m) => m.author.kind === kind));
  const project = (): string => pick(projects()).id;
  const body = () => pick([`Update ${n}.`, question(n), action(n), `${question(n)}\n\n${action(n)}`, "Short."]);
  const asked = () => threads().flatMap((id) => store.threadMessageIds(id)).flatMap((id) => store.questionsOf(id)).filter((q) => q.state === "open" || q.state === "picked");
  const openQuestion = () => pick(asked());
  /** A message of the person's no agent has taken. */
  const unsettled = () => pick(threads().flatMap((id) => store.threadMessageIds(id)).map((id) => store.message(id)!).filter((m) => m.author.kind === "person" && m.reply_to && !m.delivery && store.takeBackable(m.id)));
  const picked = (q: NonNullable<ReturnType<typeof openQuestion>>) => ({ key: q.key, revision: q.revision, answer: { v: 1 as const, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Totals"] } });

  const changes: Record<string, [weight: number, change: () => unknown]> = {
    "a new project": [1, () => store.ensureProject({ name: pick(["shop", "bank", "docs"]), root: join(dir, `p${int(6)}`, pick(["shop", "bank"])) })],
    "an agent's message in a named thread": [14, () => store.sendMessage({ project_id: project(), author: author(), body: body(), thread: `t${int(14)}`, wakes: int(2) === 1 })],
    "an agent's message in a thread": [14, () => store.sendMessage({ project_id: project(), author: author(), body: body(), reply_to: thread(), wakes: int(2) === 1 })],
    "a message that replaces a question": [4, () => {
      const q = openQuestion();
      return store.sendMessage({ project_id: store.message(q.message_id)!.project_id, author: author(), body: question(n), reply_to: q.message_id, supersedes: [`${q.message_id}/${q.key}`] });
    }],
    "a message that saw an action done": [3, () => {
      const q = pick(asked().filter((one) => one.kind === "action" && one.state === "open"));
      const { project_id, author: by } = store.message(q.message_id)!;
      return store.sendMessage({ project_id, author: author((by as { session: string }).session), body: "Seen.", reply_to: q.message_id, done: [`${q.message_id}/${q.key}`] });
    }],
    "the same message sent again": [1, () => {
      const input = { project_id: project(), author: author("ses_a"), body: "Twice.", idempotency_key: key(), thread: `t${int(14)}` };
      store.sendMessage(input);
      return store.sendMessage(input);
    }],
    "a pick": [6, () => {
      const q = openQuestion();
      return store.savePicks(q.message_id, [picked(q)]);
    }],
    "a pick taken back": [2, () => {
      const q = openQuestion();
      return store.savePicks(q.message_id, [{ ...picked(q), answer: null }]);
    }],
    "an action marked": [3, () => {
      const q = openQuestion();
      return store.markAction(q.message_id, q.key, { outcome: pick(["done", "cant", "skip"]), staged: int(2) === 1 });
    }],
    "a reply": [7, () => store.sendReply(messageBy("agent").id, { words: `Go ahead ${n}`, idempotency_key: key(), ...(int(3) ? {} : { to: to() }) })],
    "a reply with an answer": [5, () => {
      const q = openQuestion();
      return store.sendReply(q.message_id, { questions: [picked(q)], idempotency_key: key() });
    }],
    "a reply that tags an agent": [3, () => store.sendReply(messageBy("agent").id, { words: "Both of you.", idempotency_key: key(), tags: [{ ...to(), name: null, wakes: int(2) === 1 }] } as never)],
    "a reply taken back": [3, () => store.takeBack(unsettled().id)],
    "a reply moved to another agent": [3, () => store.readdressMessage(unsettled().id, to(), { askerEnded: true, tookOver: int(2) === 1 })],
    "a reply sent again": [1, () => {
      const reply = messageBy("person");
      return store.sendAgain(reply.id, reply.delivery?.session ?? pick(SESSIONS));
    }],
    "a re-ask": [2, () => store.sendReask(messageBy("agent").id, { idempotency_key: key() })],
    "a delivery": [8, () => {
      const session = pick(SESSIONS);
      return store.recordDelivery(store.pendingReplies(session)[0]!.id, { host: HOSTS[session]!, session, intoTurn: int(2) === 1 });
    }],
    "deliver now": [2, () => store.requestDeliverNow(messageBy("person").id)],
    "an agent reads its thread": [4, () => store.markAgentChecked(thread(), undefined, undefined, pick(SESSIONS))],
    "the person's new thread": [4, () => store.startPersonThread({ project_id: project(), body: `Please look at ${n}`, to: to(), idempotency_key: key(), ...(int(2) ? { thread_name: `Mine ${n}` } : {}) })],
    "the person's message": [4, () => store.sendNewMessage(thread(), { body: `One more ${n}`, to: to(), idempotency_key: key() })],
    "mark read": [5, () => store.markRead(thread(), int(4) > 0)],
    "mark unread": [2, () => store.markUnread(thread())],
    "undo mark unread": [1, () => store.undoMarkUnread(thread())],
    "seen": [5, () => store.markSeen(thread())],
    "a thumbs up": [3, () => store.ackMessage(messageBy("agent").id, int(4) > 0)],
    "thumbs up settle": [2, () => store.settleAcks(0)],
    "actions settle": [2, () => store.settleActions(0)],
    "hand-offs settle": [2, () => store.settleHandoffs(0)],
    "archive": [5, () => store.resolveThread(thread(), true, pick(["person", "agent"]))],
    "back from the archive": [4, () => store.resolveThread(pick(threads().filter((id) => store.message(id)!.resolved_at)), false, "person")],
    "a thread renamed": [2, () => store.renameThread(thread(), `Named ${int(8)}`)],
    "a thread renamed by its agent": [2, () => {
      const id = thread();
      return store.renameThreadByAgent(id, { name: `Agent's ${int(8)}`, subject: `About ${n}`, actor: to(store.threadOwner(id)!.session) });
    }],
    "a project renamed": [2, () => store.renameProject(project(), int(4) ? `Project ${int(4)}` : null)],
    "a project combined": [1, () => store.combineProject(project(), project())],
    "a project taken apart": [1, () => store.combineProject(project(), null)],
    "a reply draft": [4, () => {
      const id = thread();
      return store.saveReplyDraft(id, { body: `Draft ${n}`, base: store.replyDraft(id)?.updated_at ?? null });
    }],
    "a draft dropped": [2, () => store.deleteReplyDraft(thread())],
    "a comment on a message": [3, () => store.saveMessageAnnotation(messageBy("agent").id, { id: `ann-${n}`, type: "COMMENT", startOffset: 0, endOffset: 3, blockId: "b1", originalText: "Upd", text: `Why ${n}?`, createdA: 1 })],
    "a pin": [2, () => store.setPinned(thread(), int(3) > 0)],
    "a snooze": [2, () => store.setSnooze(thread(), new Date(clock.now + 60_000 * (1 + int(600))).toISOString())],
    "a snooze ends": [2, () => store.clearSnooze(thread())],
    "priority": [2, () => store.setPriority(thread(), int(3) > 0)],
    "a label": [2, () => store.setThreadTagNamed(thread(), `label${int(4)}`, int(3) > 0)],
    "a label renamed": [1, () => store.renameInitiative(pick(store.initiatives()).id, `Label ${n}`)],
    "steps": [10, () => {
      const id = thread();
      const owner = store.threadOwner(id)!;
      return store.setThreadSteps({ thread_id: id, agent: author(owner.session), steps: int(6) ? [{ step: `Step ${n}`, status: pick(["todo", "doing", "done", "waiting"]) }, { step: "Last", status: "todo" }] : [] });
    }],
    "an agent removed": [4, () => {
      const id = thread();
      return store.removeFromThread(id, pick(store.threadMessageIds(id).flatMap((m) => { const by = store.message(m)!.author; return by.kind === "agent" && by.session ? [by.session] : []; })));
    }],
    "an agent back": [1, () => store.undoRemoveFromThread(thread(), pick(SESSIONS))],
    "agents talk beside a thread": [3, () => {
      const id = thread();
      const ghost = store.ghostThreadFor(id).id;
      return store.writeGhostMessage(ghost, { kind: "person" }, `Between you ${n}`, [{ ...to(store.threadOwner(id)!.session), name: null, wakes: true } as never]);
    }],
    "a Tidy": [2, () => store.sendTidy({ run: `run-${n}`, to: to(), threadIds: [thread(), thread()], body: "Tidy up", idempotency_key: key() })],
    "a thread deleted": [2, () => store.deleteThread(thread())],
    "threads deleted": [1, () => store.deleteThreads([thread(), thread()])],
    "a project deleted": [0.2, () => store.deleteProject(project())],
    "a session comes": [5, () => live.set(pick(SESSIONS), { busy: int(2) === 1, send_now: int(2) === 1 })],
    "a session goes": [4, () => {
      const session = pick([...live.keys()]);
      if (!session) throw new TypeError("none");
      live.delete(session);
    }],
    "a session can be started again": [1, () => resumes.add(pick(SESSIONS))],
    "a wait starts": [4, () => {
      const at = now().toISOString();
      clocks.set(messageBy("person").id, { since: at, autoSince: int(2) ? at : null, sendingSince: int(2) ? at : null });
    }],
    "an item's delivery turns odd": [2, () => pick([oddItems.uncertain, oddItems.stuck]).add(messageBy("person").id)],
    "an item is handed to its session": [3, () => {
      const session = pick(SESSIONS);
      if (!store.handover.hand(pick(store.pendingReplies(session)), session, "poll")) throw new TypeError("refused");
    }],
    "an item is given back": [2, () => {
      const session = pick(SESSIONS.filter((one) => store.handover.handedTo(one).length > 0));
      return store.handover.giveBack(store.handover.handedTo(session)[0]!, session);
    }],
    "a PR on a thread": [2, () => {
      const ref = parseInboxThreadPullRef(`acme/shop#${1 + int(9)}`);
      if ("error" in ref) throw new Error(ref.error);
      return store.changeThreadPulls({ thread_id: thread(), [int(3) ? "add" : "remove"]: [ref], by: { kind: "person" } });
    }],
    "a routine posts": [3, () => store.writeSuperLine({ project_id: project(), thread_id: int(2) ? thread() : null, name: "Morning", subject: `Run ${n}`, body: `Found ${n}.`, key: key(), super_event: { super_id: `sch_${int(3)}`, source: "github", key: key() } as never })],
    "a routine renamed": [1, () => store.putScheduledThread({ id: `sch_${int(3)}`, name: `Routine ${n}`, enabled: true, approved_at: null, prompt: "Look", schedule: { cron: "0 9 * * 1-5", tz: "UTC" }, if_missed: "skip", runs_on: "this_computer", folder: { kind: "project", project_id: project() }, agent: "codex", attachments: [], thread_id: null, created_at: now().toISOString(), updated_at: now().toISOString() } as never)],
    "time passes": [8, () => (clock.now += pick([20_000, 61_000, 400_000, 4_000_000]))],
    "a chat becomes a coordinator's": [2, () => coordinators.make({ thread_id: thread(), name: null })],
    "a coordinator takes a thread": [5, () => coordinators.add(pick(coordinators.list()).id, { thread_id: thread(), how: "adopted", from_message_id: null })],
    "a coordinator lets a thread go": [2, () => {
      const c = pick(coordinators.list());
      if (!coordinators.release(c.id, pick(c.managed).thread_id, now())) throw new TypeError("none");
    }],
    "a coordinator's thread is done": [2, () => {
      const c = pick(coordinators.list());
      if (!coordinators.done(c.id, pick(c.managed).thread_id, now())) throw new TypeError("none");
    }],
    "a coordinator ends": [0.5, () => coordinators.end(pick(coordinators.list()).id, now())],
    "a coordinator's note": [2, () => {
      const c = pick(coordinators.list());
      return store.tellAsCoordinator(c.thread_id, { body: "News", to: to(), coordinator_note: { coordinator: c.id, name: "Mo", host: null, kind: "watch" } });
    }],
    "a coordinator's agent switched": [2, () => {
      const c = pick(coordinators.list());
      return store.switchCoordinatorAgent(c.thread_id, { body: "Take over", to: to(), coordinator_note: { coordinator: c.id, name: "Mo", host: null, kind: "switch" } });
    }],
    "the swarm switch": [1, () => (swarm.on = !swarm.on)],
    "a restart": [1, () => {
      store = InboxStore.open(dir, { now });
      coordinators = createInboxCoordinators(dir);
      ready();
      listen();
      owners = coordinatorOwners(coordinators, store);
    }],
  };

  const names = Object.keys(changes);
  for (const name of names) if (!taken.has(name)) taken.set(name, 0);
  const total = names.reduce((sum, name) => sum + changes[name]![0], 0);
  const step = (): string => {
    n++;
    clock.now += 1 + int(50);
    let at = next() * total;
    const name = names.find((one) => (at -= changes[one]![0]) < 0) ?? names[0]!;
    try {
      changes[name]![1]();
      taken.set(name, (taken.get(name) ?? 0) + 1);
    } catch (error) {
      // Refused by the store's own rules, or nothing to do it to yet.
      if (!(error instanceof InboxError) && !(error instanceof TypeError)) throw error;
    }
    return name;
  };

  /** The list worked out from nothing by this store: every row built again. */
  const scratch = () => JSON.stringify((store as unknown as { buildRows(filter: object): unknown }).buildRows({}));
  const kept = () => JSON.stringify(store.listRows());
  const inside: string[] = [];
  const listen = () => {
    if (seed % 2) return;
    store.subscribe(() => {
      if (kept() !== scratch()) inside.push(`change ${n}`);
    });
  };
  listen();

  const check = (what: string) => {
    expect({ what, rows: kept() }).toEqual({ what, rows: scratch() });
    expect({ what, inside }).toEqual({ what, inside: [] });
    const ids = new Set(coordinators.list().flatMap((c) => (c.ended_at ? [] : [c.thread_id, ...c.managed.filter((m) => !m.released_at).map((m) => m.thread_id)])));
    const held = owners();
    expect({ what, threads: [...held.threads] }).toEqual({ what, threads: [...ids] });
    expect({ what, sessions: [...held.sessions].sort() }).toEqual({ what, sessions: [...new Set([...ids].flatMap((id) => store.threadOwner(id)?.session ?? []))].sort() });
  };
  /** And by a store that only has the files. */
  const checkDisk = (what: string) => {
    const other = InboxStore.open(dir, { now });
    other.setDeliveryPresence(presence);
    // What was handed to whom is the running Inbox's alone, never on disk.
    Object.assign(other, { handover: store.handover });
    expect({ what, rows: kept() }).toEqual({ what, rows: JSON.stringify(other.listRows()) });
  };

  for (let i = 0; i < 3; i++) store.ensureProject({ name: "shop", root: join(dir, `p${i}`, "shop") });
  for (const session of SESSIONS) live.set(session, { busy: false, send_now: true });
  return { step, check, checkDisk, int, rows: () => store.listRows().length };
}

const SEEDS = Number(process.env.LIST_RANDOM_SEEDS ?? 8);
const FROM = Number(process.env.LIST_RANDOM_FROM ?? 1);
const LENGTH = Number(process.env.LIST_RANDOM_STEPS ?? 500);

for (let seed = FROM; seed < FROM + SEEDS; seed++) {
  test(`the kept list is the list worked out from nothing (seed ${seed})`, () => {
    const w = world(seed);
    let since: string[] = [];
    for (let i = 1; i <= LENGTH; i++) {
      since.push(w.step());
      // Often several changes before one read.
      if (w.int(3) === 0) continue;
      w.check(`seed ${seed}, change ${i}: ${since.join(", ")}`);
      since = [];
      if (i % 50 === 0) w.checkDisk(`seed ${seed}, change ${i}, from the files`);
    }
    w.check(`seed ${seed}, the end`);
    expect(w.rows()).toBeGreaterThan(0);
  }, 60_000);
}

test("the runs made every kind of change", () => {
  if (process.env.LIST_RANDOM_PRINT) console.log(Object.fromEntries([...taken].sort((a, b) => a[1] - b[1])));
  expect([...taken].filter(([, times]) => times === 0).map(([name]) => name)).toEqual([]);
});
