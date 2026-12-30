/**
 * The changes people and agents make in an Inbox, at random: what the kept-list tests
 * (packages/server/inbox-list-random.test.ts, inbox-list-random-linked.test.ts) run between two looks at the list.
 * Each is one real store call. A change the store refuses, or with nothing to act on yet, is skipped.
 */
import { join } from "node:path";
import { parseInboxThreadPullRef } from "../../packages/core/inbox-types";
import { InboxError } from "../../packages/shared/inbox/schema";
import type { InboxStore } from "../../packages/shared/inbox/store";

/** The same run for the same seed. */
export function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SESSIONS = ["ses_a", "ses_b", "ses_c", "ses_d", "ses_e"];
export const HOSTS: Record<string, string> = { ses_a: "claude-code", ses_b: "claude-code", ses_c: "codex", ses_d: "pi", ses_e: "opencode" };
const question = (n: number) => `Which one, ${n}?\n\n:::question\nPick for ${n}\n- [ ] Totals\n- [ ] Cards\n\nStopped: cannot go on\n:::`;
const action = (n: number) => `Please do this.\n\n:::action\nApprove deploy ${n}\n\nOnly you can.\n:::`;

/** How likely a change is beside the others, and the change. */
export type Changes = Record<string, [weight: number, change: () => unknown]>;

export interface ChangesContext {
  next: () => number;
  /** The store now: a restart opens another. */
  store: () => InboxStore;
  now: () => Date;
  /** A folder for the projects' folders. */
  dir: string;
  /** Tells this run's keys from another's. */
  seed: number | string;
}

export function storeChanges({ next, store: current, now, dir, seed }: ChangesContext) {
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  let n = 0;
  const key = () => `key-${seed}-${n}`;
  const author = (session = pick(SESSIONS)) => ({ kind: "agent" as const, host: HOSTS[session]!, session, name: int(4) ? null : "Robin" });
  const to = (session = pick(SESSIONS)) => ({ host: HOSTS[session]!, session });
  const projects = () => current().allProjects();
  const threads = () => current().threadIds();
  const thread = () => pick(threads());
  const messages = () => current().threadMessageIds(thread()).map((id) => current().message(id)!);
  const messageBy = (kind: "agent" | "person") => pick(messages().filter((m) => m.author.kind === kind));
  const project = (): string => pick(projects()).id;
  const body = () => pick([`Update ${n}.`, question(n), action(n), `${question(n)}\n\n${action(n)}`, "Short."]);
  const asked = () => threads().flatMap((id) => current().threadMessageIds(id)).flatMap((id) => current().questionsOf(id)).filter((q) => q.state === "open" || q.state === "picked");
  const openQuestion = () => pick(asked());
  /** A message of the person's no agent has taken. */
  const unsettled = () => pick(threads().flatMap((id) => current().threadMessageIds(id)).map((id) => current().message(id)!).filter((m) => m.author.kind === "person" && m.reply_to && !m.delivery && current().takeBackable(m.id)));
  const picked = (q: NonNullable<ReturnType<typeof openQuestion>>) => ({ key: q.key, revision: q.revision, answer: { v: 1 as const, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Totals"] } });

  const changes: Changes = {
    "a new project": [1, () => current().ensureProject({ name: pick(["shop", "bank", "docs"]), root: join(dir, `p${int(6)}`, pick(["shop", "bank"])) })],
    "an agent's message in a named thread": [14, () => current().sendMessage({ project_id: project(), author: author(), body: body(), thread: `t${int(14)}`, wakes: int(2) === 1 })],
    "an agent's message in a thread": [14, () => current().sendMessage({ project_id: project(), author: author(), body: body(), reply_to: thread(), wakes: int(2) === 1 })],
    "a message that replaces a question": [4, () => {
      const q = openQuestion();
      return current().sendMessage({ project_id: current().message(q.message_id)!.project_id, author: author(), body: question(n), reply_to: q.message_id, supersedes: [`${q.message_id}/${q.key}`] });
    }],
    "a message that saw an action done": [3, () => {
      const q = pick(asked().filter((one) => one.kind === "action" && one.state === "open"));
      const { project_id, author: by } = current().message(q.message_id)!;
      return current().sendMessage({ project_id, author: author((by as { session: string }).session), body: "Seen.", reply_to: q.message_id, done: [`${q.message_id}/${q.key}`] });
    }],
    "the same message sent again": [1, () => {
      const input = { project_id: project(), author: author("ses_a"), body: "Twice.", idempotency_key: key(), thread: `t${int(14)}` };
      current().sendMessage(input);
      return current().sendMessage(input);
    }],
    "a pick": [6, () => {
      const q = openQuestion();
      return current().savePicks(q.message_id, [picked(q)]);
    }],
    "a pick taken back": [2, () => {
      const q = openQuestion();
      return current().savePicks(q.message_id, [{ ...picked(q), answer: null }]);
    }],
    "an action marked": [3, () => {
      const q = openQuestion();
      return current().markAction(q.message_id, q.key, { outcome: pick(["done", "cant", "skip"]), staged: int(2) === 1 });
    }],
    "a reply": [7, () => current().sendReply(messageBy("agent").id, { words: `Go ahead ${n}`, idempotency_key: key(), ...(int(3) ? {} : { to: to() }) })],
    "a reply with an answer": [5, () => {
      const q = openQuestion();
      return current().sendReply(q.message_id, { questions: [picked(q)], idempotency_key: key() });
    }],
    "a reply that tags an agent": [3, () => current().sendReply(messageBy("agent").id, { words: "Both of you.", idempotency_key: key(), tags: [{ ...to(), name: null, wakes: int(2) === 1 }] } as never)],
    "a reply taken back": [3, () => current().takeBack(unsettled().id)],
    "a reply moved to another agent": [3, () => current().readdressMessage(unsettled().id, to(), { askerEnded: true, tookOver: int(2) === 1 })],
    "a reply sent again": [4, () => {
      const reply = messageBy("person");
      return current().sendAgain(reply.id, reply.delivery?.session ?? pick(SESSIONS));
    }],
    "a re-ask": [4, () => current().sendReask(messageBy("agent").id, { idempotency_key: key() })],
    "a delivery": [8, () => {
      const session = pick(SESSIONS);
      return current().recordDelivery(current().pendingReplies(session)[0]!.id, { host: HOSTS[session]!, session, intoTurn: int(2) === 1 });
    }],
    "deliver now": [2, () => current().requestDeliverNow(messageBy("person").id)],
    "an agent reads its thread": [4, () => current().markAgentChecked(thread(), undefined, undefined, pick(SESSIONS))],
    "the person's new thread": [4, () => current().startPersonThread({ project_id: project(), body: `Please look at ${n}`, to: to(), idempotency_key: key(), ...(int(2) ? { thread_name: `Mine ${n}` } : {}) })],
    "the person's message": [4, () => current().sendNewMessage(thread(), { body: `One more ${n}`, to: to(), idempotency_key: key() })],
    "mark read": [5, () => current().markRead(thread(), int(4) > 0)],
    "mark unread": [2, () => current().markUnread(thread())],
    "undo mark unread": [1, () => current().undoMarkUnread(thread())],
    "seen": [5, () => current().markSeen(thread())],
    "seen up to a message": [3, () => {
      const id = thread();
      return current().markSeen(id, current().messageCursor(pick(current().threadMessageIds(id)))!);
    }],
    "a thumbs up": [3, () => current().ackMessage(messageBy("agent").id, int(4) > 0)],
    "thumbs up settle": [2, () => current().settleAcks(0)],
    "actions settle": [2, () => current().settleActions(0)],
    "hand-offs settle": [2, () => current().settleHandoffs(0)],
    "archive": [5, () => current().resolveThread(thread(), true, pick(["person", "agent"]))],
    "back from the archive": [4, () => current().resolveThread(pick(threads().filter((id) => current().message(id)!.resolved_at)), false, "person")],
    "a thread renamed": [2, () => current().renameThread(thread(), `Named ${int(8)}`)],
    "a thread renamed by its agent": [2, () => {
      const id = thread();
      return current().renameThreadByAgent(id, { name: `Agent's ${int(8)}`, subject: `About ${n}`, actor: to(current().threadOwner(id)!.session) });
    }],
    "a project renamed": [2, () => current().renameProject(project(), int(4) ? `Project ${int(4)}` : null)],
    "a project combined": [1, () => current().combineProject(project(), project())],
    "a project taken apart": [1, () => current().combineProject(project(), null)],
    "a reply draft": [4, () => {
      const id = thread();
      return current().saveReplyDraft(id, { body: `Draft ${n}`, base: current().replyDraft(id)?.updated_at ?? null });
    }],
    "a draft dropped": [2, () => current().deleteReplyDraft(thread())],
    "a comment on a message": [3, () => current().saveMessageAnnotation(messageBy("agent").id, { id: `ann-${n}`, type: "COMMENT", startOffset: 0, endOffset: 3, blockId: "b1", originalText: "Upd", text: `Why ${n}?`, createdA: 1 })],
    "a pin": [2, () => current().setPinned(thread(), int(3) > 0)],
    "a snooze": [2, () => current().setSnooze(thread(), new Date(now().getTime() + 60_000 * (1 + int(600))).toISOString())],
    "a snooze ends": [2, () => current().clearSnooze(thread())],
    "priority": [2, () => current().setPriority(thread(), int(3) > 0)],
    "a label": [2, () => current().setThreadTagNamed(thread(), `label${int(4)}`, int(3) > 0)],
    "a label renamed": [1, () => current().renameInitiative(pick(current().initiatives()).id, `Label ${n}`)],
    "steps": [10, () => {
      const id = thread();
      const owner = current().threadOwner(id)!;
      return current().setThreadSteps({ thread_id: id, agent: author(owner.session), steps: int(6) ? [{ step: `Step ${n}`, status: pick(["todo", "doing", "done", "waiting"]) }, { step: "Last", status: "todo" }] : [] });
    }],
    "an agent removed": [4, () => {
      const id = thread();
      return current().removeFromThread(id, pick(current().threadMessageIds(id).flatMap((m) => { const by = current().message(m)!.author; return by.kind === "agent" && by.session ? [by.session] : []; })));
    }],
    "an agent back": [1, () => current().undoRemoveFromThread(thread(), pick(SESSIONS))],
    "agents talk beside a thread": [3, () => {
      const id = thread();
      const ghost = current().ghostThreadFor(id).id;
      return current().writeGhostMessage(ghost, { kind: "person" }, `Between you ${n}`, [{ ...to(current().threadOwner(id)!.session), name: null, wakes: true } as never]);
    }],
    "a Tidy": [2, () => current().sendTidy({ run: `run-${n}`, to: to(), threadIds: [thread(), thread()], body: "Tidy up", idempotency_key: key() })],
    "a thread deleted": [2, () => current().deleteThread(thread())],
    "threads deleted": [1, () => current().deleteThreads([thread(), thread()])],
    "a project deleted": [0.2, () => current().deleteProject(project())],
    "an item is handed to its session": [3, () => {
      const session = pick(SESSIONS);
      if (!current().handover.hand(pick(current().pendingReplies(session)), session, "poll")) throw new TypeError("refused");
    }],
    "an item is given back": [2, () => {
      const session = pick(SESSIONS.filter((one) => current().handover.handedTo(one).length > 0));
      return current().handover.giveBack(current().handover.handedTo(session)[0]!, session);
    }],
    "a PR on a thread": [2, () => {
      const ref = parseInboxThreadPullRef(`acme/shop#${1 + int(9)}`);
      if ("error" in ref) throw new Error(ref.error);
      return current().changeThreadPulls({ thread_id: thread(), [int(3) ? "add" : "remove"]: [ref], by: { kind: "person" } });
    }],
    "a routine posts": [3, () => current().writeSuperLine({ project_id: project(), thread_id: int(2) ? thread() : null, name: "Morning", subject: `Run ${n}`, body: `Found ${n}.`, key: key(), super_event: { super_id: `sch_${int(3)}`, source: "github", key: key() } as never })],
    "a routine renamed": [1, () => current().putScheduledThread({ id: `sch_${int(3)}`, name: `Routine ${n}`, enabled: true, approved_at: null, prompt: "Look", schedule: { cron: "0 9 * * 1-5", tz: "UTC" }, if_missed: "skip", runs_on: "this_computer", folder: { kind: "project", project_id: project() }, agent: "codex", attachments: [], thread_id: null, created_at: now().toISOString(), updated_at: now().toISOString() } as never)],
  };
  /** A worker's own threads beside the one a coordinator holds: with one, the sidebar lists it; without, only the panel. */
  const ownThreads = (held: ReadonlySet<string>, worker: string) => threads().filter((id) => !held.has(id) && current().threadOwner(id)?.session === worker);
  const workerOf = (held: ReadonlySet<string>) => pick([...held].flatMap((id) => current().threadOwner(id)?.session ?? []));
  const personal = {
    gains: (held: ReadonlySet<string>) => {
      const session = workerOf(held);
      return current().sendMessage({ project_id: project(), author: { kind: "agent", host: HOSTS[session] ?? "claude-code", session, name: null }, body: `Mine ${n}`, thread: `own-${n}` });
    },
    loses: (held: ReadonlySet<string>) => {
      const session = workerOf(held);
      const own = ownThreads(held, session);
      if (!own.length) throw new TypeError("none");
      if (int(2)) return current().deleteThreads(own);
      for (const id of own) current().removeFromThread(id, session);
    },
  };
  return { int, pick, to, thread, messageBy, changes, personal, counted: () => n++ };
}

/** Runs one of `changes`, picked by weight; `taken` counts those not refused. */
export function changeRunner(changes: Changes, next: () => number, taken: Map<string, number>) {
  const names = Object.keys(changes);
  for (const name of names) if (!taken.has(name)) taken.set(name, 0);
  const total = names.reduce((sum, name) => sum + changes[name]![0], 0);
  return async (): Promise<string> => {
    let at = next() * total;
    const name = names.find((one) => (at -= changes[one]![0]) < 0) ?? names[0]!;
    try {
      await changes[name]![1]();
      taken.set(name, taken.get(name)! + 1);
    } catch (error) {
      // Refused by the store's own rules (another checkout's store has its own InboxError), or nothing to do it to yet.
      if ((error as Error)?.constructor?.name !== InboxError.name && !(error instanceof TypeError)) throw error;
    }
    return name;
  };
}
