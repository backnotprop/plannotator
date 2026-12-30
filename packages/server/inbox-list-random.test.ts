/**
 * The list keeps its rows between changes (store.ts `rowsMemo`: a line, a look, a draft and a session's answer
 * each work out only the rows they reach) and the coordinators' owners (`coordinatorOwners`). What a kept answer forgets, the person
 * sees as a wrong list and cannot tell. So: long random runs of the changes people and agents make, and after every
 * one the kept answer must be, byte for byte, the one worked out from nothing.
 *
 * Reading between changes is random too, so one read often follows several changes, and half the runs read from
 * inside each write (a listener), where a message is down and its questions are not. Sessions come and go, and the
 * clock moves, in the middle of a read too: a row and the answer noted beside it must come from one look at a session.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_SENDING_FOR_MS, type InboxAgent, type InboxListRow } from "@plannotator/core/inbox-types";
import { workerOnly, workerSessions } from "@plannotator/shared/inbox/coordinator-agent-scope";
import { InboxStore, type InboxDeliveryPresence } from "@plannotator/shared/inbox/store";
import { changeRunner, HOSTS, random, SESSIONS, storeChanges, type Changes } from "../../tests/helpers/inbox-random-changes";
import { coordinatorOwners, coordinatorPanel, createInboxCoordinators } from "./inbox-coordinators";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** How often each change was taken (not refused) over all runs. */
const taken = new Map<string, number>();

function world(seed: number) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-list-random-"));
  roots.push(dir);
  const next = random(seed);
  const clock = { now: Date.parse("2026-12-01T09:00:00Z") };
  /** What happens in the middle of the next read: at its nth look at a session or the clock. */
  let midway: { looks: number; then: () => void } | null = null;
  let looks = 0;
  const look = () => {
    looks++;
    if (midway && midway.looks-- === 0) {
      const { then } = midway;
      midway = null;
      then();
    }
  };
  const now = () => {
    look();
    return new Date(clock.now);
  };
  let store = InboxStore.open(dir, { now });
  let coordinators = createInboxCoordinators(dir);

  // The live sessions as the server would tell the store of them: they come, go, work and take what waits.
  const live = new Map<string, { busy: boolean; send_now: boolean }>();
  const clocks = new Map<string, { since: string; autoSince: string | null; sendingSince: string | null }>();
  const oddItems = { uncertain: new Set<string>(), stuck: new Set<string>() };
  const resumes = new Set<string>();
  const presence: InboxDeliveryPresence = {
    connection: (session) => {
      look();
      return live.get(session) ?? null;
    },
    askerLive: (session) => {
      look();
      return live.has(session);
    },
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
  let panel = coordinatorPanel(coordinators, store);
  const heldNow = () => new Set(coordinators.list().flatMap((c) => (c.ended_at ? [] : c.managed.filter((m) => !m.released_at).map((m) => m.thread_id))));

  const { int, pick, to, thread, messageBy, changes: made, personal, counted } = storeChanges({ next, store: () => store, now, dir, seed });
  const changes: Changes = {
    ...made,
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
    "a session goes or comes while the list is read": [30, () => {
      // Its thread has a new message, so the read first asks again what the kept rows stand on, then works that one out.
      const id = thread();
      const session = store.threadOwner(id)!.session;
      const had = live.get(session);
      store.listRows();
      looks = 0;
      store.listRows();
      const asked = looks;
      store.sendMessage({ project_id: store.message(id)!.project_id, author: { kind: "agent", host: null, session: null, name: null }, body: "A script's line", reply_to: id });
      midway = { looks: int(4) ? asked + int(5) : int(asked + 8), then: () => void (had ? live.delete(session) : live.set(session, { busy: false, send_now: true })) };
      store.listRows();
      const flipped = midway === null;
      midway = null;
      // Back as it was by the next read: the answer noted before holds again, a row worked out in between does not.
      if (flipped && int(4)) void (had ? live.set(session, had) : live.delete(session));
    }],
    "time passes while the list is read": [3, () => {
      midway = { looks: int(40), then: () => (clock.now += 61_000) };
      store.listRows();
      midway = null;
    }],
    "the clock is set back": [10, () => {
      // Where it can show: past the end of a sending minute, read, then before that end again.
      const ends = Math.min(...store.listRows().flatMap((row) => (row.delivery?.state === "sending" && row.delivery.sending_since ? [Date.parse(row.delivery.sending_since) + INBOX_SENDING_FOR_MS] : [])));
      if (!Number.isFinite(ends)) return (clock.now -= pick([5_000, 30_000, 90_000]));
      clock.now = ends + 1_000;
      store.listRows();
      return (clock.now = ends - 1 - int(20_000));
    }],
    "time passes": [8, () => (clock.now += pick([20_000, 61_000, 400_000, 4_000_000]))],
    "a chat becomes a coordinator's": [2, () => coordinators.make({ thread_id: thread(), name: null })],
    "a coordinator takes a thread": [5, () => coordinators.add(pick(coordinators.list()).id, { thread_id: thread(), how: "adopted", from_message_id: null })],
    "a coordinator lets a thread go": [4, () => {
      const c = pick(coordinators.list());
      if (!coordinators.release(c.id, pick(c.managed).thread_id, now())) throw new TypeError("none");
    }],
    "a coordinator's thread is done": [2, () => {
      const c = pick(coordinators.list());
      if (!coordinators.done(c.id, pick(c.managed).thread_id, now())) throw new TypeError("none");
    }],
    "a worker gets a thread of its own": [5, () => personal.gains(heldNow())],
    "a worker has no thread of its own any more": [5, () => personal.loses(heldNow())],
    "a chat's agent is switched": [1, () => coordinators.setSwitched(pick(coordinators.list()).id, { message_id: messageBy("person").id, text: "Switched" }, now())],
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
      panel = coordinatorPanel(coordinators, store);
    }],
  };

  const run = changeRunner(changes, next, taken);
  let n = 0;
  const step = async (): Promise<string> => {
    n++;
    counted();
    clock.now += 1 + int(50);
    return run();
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
    expect({ what, panel: drawn(panel(store.listRows(), null)) }).toEqual({ what, panel: drawn(panelFromNothing()) });
  };
  /** Who the panel draws and who takes no sidebar slot, worked out with nothing kept. */
  const panelFromNothing = () => {
    const all = coordinators.list().filter((c) => !c.ended_at);
    if (!all.length) return;
    const held = heldNow();
    const sessionsOf = (ids: Iterable<string>) => new Set([...ids].flatMap((id) => store.threadOwner(id)?.session ?? []));
    const chats = new Set(all.map((c) => c.thread_id));
    const launches = new Set(all.filter((c) => {
      const pending = store.coordinatorSwitchWaiting(c.thread_id)?.launch;
      return !c.switched && (!pending || pending.deleted_at);
    }).map((c) => c.thread_id));
    const [owners, workers] = [sessionsOf(chats), sessionsOf(held)];
    const index = workerSessions((store as unknown as { buildRows(filter: object): InboxListRow[] }).buildRows({}), held, null);
    const has = (set: Set<string>, agent: InboxAgent) => [agent.session, ...(agent.continues ?? [])].some((s) => set.has(s));
    const chat = (agent: InboxAgent) => has(owners, agent) || (!!agent.launch && launches.has(agent.launch.thread_id));
    return {
      keep: (agent: InboxAgent) => chat(agent) || has(workers, agent) || (!!agent.launch && (held.has(agent.launch.thread_id) || chats.has(agent.launch.thread_id))),
      apart: (agent: InboxAgent, listed: ReadonlySet<string>) => chat(agent) || workerOnly(agent, null, index, listed),
    };
  };
  /** What it says of each session, alone, going on from another, and launched in each thread. */
  const drawn = (says: ReturnType<typeof panel>) => {
    if (!says) return null;
    const listed = new Set(live.keys());
    const agents = SESSIONS.flatMap((session, i) => [{ session }, { session, continues: [SESSIONS[(i + 1) % SESSIONS.length]!] }]).concat(store.threadIds().map((thread_id) => ({ session: "ses_new", launch: { id: "launch", thread_id } })) as never);
    return (agents as InboxAgent[]).map((agent) => `${agent.session} ${agent.continues ?? agent.launch?.thread_id ?? ""}: ${says.keep(agent)} ${says.apart(agent, listed)}`);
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
  test(`the kept list is the list worked out from nothing (seed ${seed})`, async () => {
    const w = world(seed);
    let since: string[] = [];
    let most = 0;
    for (let i = 1; i <= LENGTH; i++) {
      since.push(await w.step());
      // Often several changes before one read.
      if (w.int(3) === 0) continue;
      w.check(`seed ${seed}, change ${i}: ${since.join(", ")}`);
      since = [];
      most = Math.max(most, w.rows());
      if (i % 50 === 0) w.checkDisk(`seed ${seed}, change ${i}, from the files`);
    }
    w.check(`seed ${seed}, the end`);
    // A run that kept no threads would compare nothing.
    expect(most).toBeGreaterThan(5);
  }, 60_000);
}

test("the runs made every kind of change", () => {
  if (process.env.LIST_RANDOM_PRINT) console.log(Object.fromEntries([...taken].sort((a, b) => a[1] - b[1])));
  expect([...taken].filter(([, times]) => times === 0).map(([name]) => name)).toEqual([]);
});
