/**
 * Two real Inboxes linked both ways, and three windows on each, under long random runs of changes. A linked machine's
 * list comes as what changed since the last one (inbox-peer-link.ts), windows that ask at once share one build
 * (inbox-list-delta.ts `createInboxListBatch`), and each side keeps rows between changes (store.ts `rowsMemo`). After
 * every few changes:
 *  - what each side holds of the other is what a first, whole read there gives, with no refresh asked for: the change
 *    itself must bring it, the last of a burst of checklist steps too;
 *  - every window, reading all at once around a write, holds what a whole read gives.
 *
 * The line drops and comes back, one list answer is lost while the line stays up, a side restarts, the other side is an older version that sends no versions, no
 * `same` or `apart`, and the experimental switches flip. What regresses if this fails: a row that stays as it was,
 * which a person sees as a wrong list.
 *
 * Nothing is sent after a round's changes: a message that follows would bring what a change itself never told the
 * other side (a deleted thread), or what a lost answer left behind.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyInboxListDelta, type InboxListDelta } from "@plannotator/core/inbox-list-delta";
import { INBOX_AGENTS_LISTED_MAX } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { changeRunner, HOSTS, random, SESSIONS, storeChanges } from "../../tests/helpers/inbox-random-changes";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer, type InboxServerOptions } from "./inbox";
import { PeerLink, type PeerLinkOptions } from "./inbox-peer-link";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
/** Another checkout's Inbox for the second machine (a release, main): `LINKED_RANDOM_OTHER=/path/to/checkout`. */
const OTHER = process.env.LINKED_RANDOM_OTHER;
const SEEDS = Number(process.env.LINKED_RANDOM_SEEDS ?? 2);
const FROM = Number(process.env.LINKED_RANDOM_FROM ?? 1);
const LENGTH = Number(process.env.LINKED_RANDOM_STEPS ?? 60);

const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const KEYS = ["PLANNOTATOR_TEST_SANDBOX", "PLANNOTATOR_EXPERIMENTAL", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_RELAY_URL"] as const;
const was = KEYS.map((name) => [name, process.env[name]] as const);
const live = new Set<PeerLink>();
const { start, stop } = PeerLink.prototype;
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-list-random-linked-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  mkdirSync(process.env.PLANNOTATOR_DATA_DIR);
  // The links the Inboxes hold: what each has of the other is read off them.
  PeerLink.prototype.start = function (this: PeerLink) {
    live.add(this);
    return start.call(this);
  };
  PeerLink.prototype.stop = function (this: PeerLink) {
    live.delete(this);
    return stop.call(this);
  };
});
afterAll(() => {
  Object.assign(PeerLink.prototype, { start, stop });
  for (const [name, value] of was) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const own = (server: InboxServer) => ({ Origin: at(server), "Sec-Fetch-Site": "same-origin" });
const post = async (server: InboxServer, path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`${at(server)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (!res.ok) throw new TypeError(`${path}: ${await res.text()}`);
  return (await res.json()) as Json;
};

/** On a check's own whole read: never the one that is lost. */
const WHOLE = "x-whole-read";

/** The line to a machine: its address never changes, though the machine restarts on another port. */
function line() {
  const state = { target: "", down: false, older: false, lose: 0 };
  const out = new Set<AbortController>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      if (state.down) return new Response("down", { status: 502 });
      const url = new URL(req.url);
      // An older Plannotator never heard of these, and answers the whole list without a version.
      if (state.older) for (const name of ["since", "same", "apart"]) url.searchParams.delete(name);
      const list = url.pathname === "/api/inbox/device/threads" && !req.headers.has(WHOLE);
      const cut = new AbortController();
      out.add(cut);
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.set("accept-encoding", "identity");
      try {
        const res = await fetch(`${state.target}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body ? await req.arrayBuffer() : undefined, signal: cut.signal, redirect: "manual" });
        // This one answer is lost, after the machine gave it; the event stream stays up.
        if (list && state.lose > 0) {
          state.lose--;
          await res.body?.cancel();
          return new Response("lost", { status: 503 });
        }
        // Cut, it ends: the other side sees its stream close.
        const body = new ReadableStream<Uint8Array>({
          async start(to) {
            try {
              for await (const chunk of res.body ?? []) to.enqueue(chunk as Uint8Array);
            } catch {
              // The line dropped.
            }
            try {
              to.close();
            } catch {
              // Nobody reads it any more.
            }
          },
        });
        return new Response(body, { status: res.status, headers: res.headers });
      } catch {
        return new Response("down", { status: 502 });
      }
    },
  });
  return {
    state,
    url: `http://127.0.0.1:${server.port}`,
    cut: () => {
      for (const one of out) one.abort();
      out.clear();
    },
    stop: () => server.stop(true),
  };
}

/** A list with what differs from read to read left out. */
const settled = (model: Json) => {
  const { now: _now, cursor: _cursor, list_version: _version, order_at: _order, ...rest } = model;
  return JSON.parse(JSON.stringify(rest)) as Json;
};
const held = (peer: PeerLink) => {
  const { clock_ms: _clock, ...list } = peer.list ?? ({} as Json);
  return JSON.parse(JSON.stringify(list)) as Json;
};
/** The first thing two lists differ in, short enough to read. */
function difference(a: unknown, b: unknown, path = ""): string | null {
  if (Bun.deepEquals(a, b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference((a as Json)[key], (b as Json)[key], `${path}/${key}`);
      if (found) return found;
    }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 300)} is ${JSON.stringify(b)?.slice(0, 300)} in a whole read`;
}

const taken = new Map<string, number>();

async function machine(name: string, seed: number, next: () => number, options: InboxServerOptions, other = false) {
  const dataDir = join(root, `${seed}-${name}`);
  const open = (other && OTHER ? ((await import(join(OTHER, "packages/server/inbox.ts"))) as { startInboxServer: typeof startInboxServer }).startInboxServer : startInboxServer) as typeof startInboxServer;
  const clock = { ahead: 0 };
  const launch = () => open({ ...options, dataDir, storeNow: () => new Date(Date.now() + clock.ahead), sessionsNow: () => Date.now() + clock.ahead });
  let server = await launch();
  const door = line();
  door.state.target = at(server);
  const made = storeChanges({ next, store: () => server.store, now: () => new Date(Date.now() + clock.ahead), dir: join(root, `${seed}-${name}-work`), seed: `${seed}-${name}` });
  const { int, pick, thread, personal } = made;
  const poll = (session: string, waitMs = 0) =>
    post(server, INBOX_BRIDGE_POLL_PATH, { session, host: HOSTS[session] ?? "claude-code", project_path: pick(server.store.allProjects()).root, waitMs, tags: true }, { Authorization: `Bearer ${server.token}` });
  const coordinators = async () => ((await (await fetch(`${at(server)}/api/inbox/coordinators`, { headers: own(server) })).json()) as Json).coordinators as Json[];
  const asCoordinator = async (verb: string) => {
    const c = pick((await coordinators()).filter((one) => !one.ended_at));
    const owner = server.store.threadOwner(c!.thread_id)!;
    return post(server, "/api/inbox/coordinator", { by: owner, verb, thread: verb === "adopt" ? thread() : pick(c!.managed as Json[]).thread_id });
  };
  const heldNow = async () => new Set((await coordinators()).flatMap((c) => (c.ended_at ? [] : (c.managed as Json[]).filter((m) => !m.released_at).map((m) => m.thread_id as string))));
  const { "a PR on a thread": _pulls, ...changes } = made.changes;
  const run = changeRunner(
    {
      ...changes,
      // By the route a window saves with: it, not the store, tells the other side.
      "a reply draft": [4, () => {
        const id = thread();
        return post(server, `/api/inbox/threads/${id}/draft`, { serverSession: server.serverSession, body: `Draft ${int(1000)}`, base: server.store.replyDraft(id)?.updated_at ?? null }, own(server));
      }],
      "a draft dropped": [2, () => post(server, `/api/inbox/threads/${thread()}/draft/delete`, { serverSession: server.serverSession }, own(server))],
      "a session polls": [8, () => poll(pick(SESSIONS))],
      "time passes": [4, () => (clock.ahead += pick([20_000, 61_000, 400_000]))],
      "a chat becomes a coordinator's": [3, () => post(server, "/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: thread(), name: "Mo" }, own(server))],
      "a coordinator takes a thread": [5, () => asCoordinator("adopt")],
      "a coordinator lets a thread go": [2, () => asCoordinator("release")],
      // The sidebar's forty leave out an agent with none but held threads: the owner the server keeps stays the same.
      "a worker gets a thread of its own": [4, async () => personal.gains(await heldNow())],
      "a worker has no thread of its own any more": [4, async () => personal.loses(await heldNow())],
    },
    next,
    taken,
  );
  /** A project that is there, whatever the changes deleted. */
  const home = () => server.store.ensureProject({ name: "shop", root: join(root, `${seed}-${name}-work`, "shop") }).id;
  home();
  return {
    name,
    door,
    int,
    home,
    get server() {
      return server;
    },
    get id() {
      return inboxId(server);
    },
    change: async () => {
      made.counted();
      clock.ahead += 1 + int(50);
      return run();
    },
    crowd: async () => {
      home();
      for (const session of SESSIONS) await poll(session);
      for (let i = 0; i < INBOX_AGENTS_LISTED_MAX + 3; i++) {
        clock.ahead += 10;
        await poll(`ses_crowd_${i}`);
      }
    },
    restart: async () => {
      door.cut();
      server.stop();
      server = await launch();
      door.state.target = at(server);
    },
    stop: () => {
      server.stop();
      door.stop();
    },
  };
}
type Machine = Awaited<ReturnType<typeof machine>>;
const inboxId = async (server: InboxServer) => ((await (await fetch(`${at(server)}/api/inbox/health`)).json()) as Json).inbox_id as string;

let reads = 0;
/** A window: it names the list it holds and puts each change together with it, as listRead.ts does. */
function window(machine: Machine, query: string) {
  let model: Json | null = null;
  const ask = async (since: string, more = "") => (await (await fetch(`${at(machine.server)}/api/inbox/threads?${query}&same=1&apart=2&order=2&since=${encodeURIComponent(since)}${more}`, { headers: own(machine.server) })).json()) as Json;
  return {
    deltas: 0,
    async read() {
      const base = model;
      const answer = await ask(base?.list_version ?? "");
      if (answer.delta) {
        this.deltas++;
        const whole = applyInboxListDelta(base as never, answer as Json & { delta: InboxListDelta } as never) as Json | null;
        if (!whole) throw new Error("a change that does not fit the list it names");
        model = whole;
      } else model = answer;
      return model;
    },
    /** A whole read of its own (never one shared with a window's), by a server that forgot its kept rows. */
    whole: () => {
      Object.assign(machine.server.store, { rowsMemo: null });
      // Finished rows are kept by the row they were made from (inbox-kept-rows.ts): new ones, and nothing kept answers.
      for (const peer of live) if (peer.list) peer.list.rows = peer.list.rows.map((row) => ({ ...row }));
      return ask("", `&alone=${++reads}`);
    },
  };
}

/** A read asked for after a write holds it, whatever read was out when the write landed. */
async function checkRace(machine: Machine, [early, late]: ReturnType<typeof window>[], what: string) {
  const { store } = machine.server;
  // A thread of its own each time: one an earlier change snoozed is rightly not on a window's list.
  let first: string | null = null;
  for (let n = 0; n < 4; n++) {
    const out = early!.read();
    if (n) await Bun.sleep(n - 1);
    const { message } = store.sendMessage({ project_id: machine.home(), author: { kind: "agent", host: "codex", session: "ses_race", name: null }, body: `Race ${n}`, reply_to: first });
    first ??= message.id;
    const model = await late!.read();
    const row = (model!.sections as { threads: Json[] }[]).flatMap((section) => section.threads).find((one) => one.thread_id === message.thread_id);
    expect({ what, n, last: row?.last_at >= message.created_at }).toEqual({ what, n, last: true });
    await out;
  }
}

async function checkWindows(windows: ReturnType<typeof window>[], what: string) {
  const deadline = performance.now() + 8_000;
  for (;;) {
    const before = await windows[0]!.whole();
    const read = await Promise.all(windows.map((one) => one.read()));
    const after = await windows[0]!.whole();
    // Staggered session expiries can span many quick reads. Only compare a window between stable references.
    const reference = settled(after);
    const moved = difference(settled(before), reference);
    if (moved && performance.now() < deadline) continue;
    try {
      if (moved) throw new Error(`${what}: full reads did not stabilize within 8 seconds. Last difference: ${moved}`);
      for (const [i, model] of read.entries()) expect({ what, window: i, differs: difference(settled(model), reference) }).toEqual({ what, window: i, differs: null });
    } catch (error) {
      console.error(JSON.stringify({ what, before, after }));
      throw error;
    }
    return;
  }
}

/** A first read of a machine's whole list, as it was asked before lists came as changes: no version, every field, every agent in place. */
function firstRead(options: PeerLinkOptions) {
  const plain: PeerLinkOptions["transport"] = {
    ...options.transport,
    request: (route, search, init) => {
      const asked = new URLSearchParams(search);
      for (const name of ["since", "same", "apart"]) asked.delete(name);
      return options.transport.request(route, asked.size ? `?${asked}` : "", { ...init, headers: { ...(init.headers as Record<string, string>), [WHOLE]: "1" } });
    },
  };
  return new PeerLink({ ...options, transport: plain, onChange: () => {}, onRecord: () => {} });
}

/** What a machine tells the other of: not its shared rules and reactions, nor when an agent was last heard, which every poll moves (`agentsSignature`). */
function told(peer: PeerLink) {
  const { rules: _rules, reactions: _reactions, ...list } = held(peer);
  for (const agent of [...(list.agents?.agents ?? []), ...(list.agents?.past_cap ?? [])] as Json[]) delete agent.last_seen_at;
  return list;
}

/** What `here` holds of `there`, with no refresh asked for, against a first read of its whole list. */
async function checkPeer(here: Machine, thereId: string, what: string) {
  const peer = [...live].find((one) => one.id === thereId && (one as unknown as { options: PeerLinkOptions }).options.link.id === thereId);
  if (!peer) throw new Error(`no link from ${here.name}`);
  const options = (peer as unknown as { options: PeerLinkOptions }).options;
  let last: string | null = "never read";
  const until = Date.now() + 8_000;
  while (Date.now() < until) {
    const first = firstRead(options);
    if (await first.refreshList()) {
      last = difference(told(peer), told(first));
      if (last === null) {
        // The rest settles with no word to the other side, which reads it with its next list: so ask.
        await peer.refreshList();
        last = difference(held(peer), held(first));
        if (last === null) return;
      }
    }
    await Bun.sleep(20);
  }
  const heard = await peer.refreshList();
  const first = firstRead(options);
  await first.refreshList();
  expect({ what, from: here.name, differs: last, heard, afterAsking: difference(held(peer), held(first)) }).toEqual({ what, from: here.name, differs: null, heard: true, afterAsking: null });
}

const SWITCHES = ["coordinator", "coordinator,grid", "", "grid", "coordinator,grid,swarm"];

for (let seed = FROM; seed < FROM + SEEDS; seed++) {
  test(`linked lists and windows are what a whole read gives (seed ${seed})`, async () => {
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,grid";
    writeFileSync(join(process.env.PLANNOTATOR_DATA_DIR!, "config.json"), JSON.stringify({ inboxSteps: true }));
    const next = random(seed);
    const options: InboxServerOptions = { binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, launchHosts: () => [], machineLinkTimings: { backoffMinMs: 20, backoffMaxMs: 60 } as never };
    const studio = await machine("studio", seed, next, options, true);
    const laptop = await machine("laptop", seed, next, options);
    try {
      for (const one of [studio, laptop]) for (let i = 0; i < 15; i++) await one.change();
      // More agents than a list shows (INBOX_AGENTS_LISTED_MAX): those a coordinator holds past them go apart.
      for (const one of [studio, laptop]) await one.crowd();
      const offered = await post(laptop.server, "/api/inbox/machines/offer", {});
      await post(studio.server, "/api/inbox/machines/link", { link: offered.link, address: laptop.door.url, back: studio.door.url });
      const ids = { studio: await studio.id, laptop: await laptop.id };
      const sides = [{ here: studio, there: laptop, thereId: ids.laptop }, { here: laptop, there: studio, thereId: ids.studio }];
      await waitFor("both links", () => live.size === (OTHER ? 1 : 2) && [...live].every((peer) => peer.state === "online"), 15_000);
      const open = (one: Machine) => ["archived=exclude&snoozed=exclude&machines=1&grid=1", "archived=exclude&snoozed=exclude&machines=1&grid=1", "archived=exclude&snoozed=exclude&machines=1"].map((query) => window(one, query));
      const windows = [open(studio), open(laptop)];
      const settle = async (what: string) => {
        for (const { here, thereId } of sides) if (!(OTHER && here === studio)) await checkPeer(here, thereId, what);
        for (const [i, one] of [studio, laptop].entries()) if (!(OTHER && one === studio)) await checkWindows(windows[i]!.slice(0, 2), `${what}, ${one.name}'s windows`);
        for (const [i, one] of [studio, laptop].entries()) if (!(OTHER && one === studio)) await checkWindows(windows[i]!.slice(2), `${what}, ${one.name}'s window without Grid`);
      };
      await settle(`seed ${seed}, linked`);
      for (let i = 1; i <= LENGTH; i++) {
        const did: string[] = [];
        const on = studio.int(2) ? studio : laptop;
        const say = (text: string) => did.push(`${on.name}: ${text}`);
        const roll = studio.int(100);
        if (roll < 5) {
          say("the line drops");
          on.door.state.down = true;
          on.door.cut();
          for (let n = studio.int(6); n >= 0; n--) say(await on.change());
          on.door.state.down = false;
        } else if (roll < 8) {
          say("restarts");
          await on.restart();
        } else if (roll < 12) {
          on.door.state.older = !on.door.state.older;
          say(`is ${on.door.state.older ? "an older" : "this"} version`);
        } else if (roll < 17) {
          process.env.PLANNOTATOR_EXPERIMENTAL = SWITCHES[studio.int(SWITCHES.length)]!;
          writeFileSync(join(process.env.PLANNOTATOR_DATA_DIR!, "config.json"), JSON.stringify({ inboxSteps: studio.int(4) > 0 }));
          say(`switches: ${process.env.PLANNOTATOR_EXPERIMENTAL || "none"}`);
          // Settings asks the other side again when it flips one; here the environment flipped under both.
          await Promise.all([...live].map((peer) => peer.refreshList()));
        }
        if (studio.int(4) === 0) {
          on.door.state.lose = 1 + studio.int(3);
          say(`loses ${on.door.state.lose} list answers`);
        }
        // First: its messages would bring whatever a change after it never told.
        if (!(OTHER && on === studio)) await checkRace(on, windows[on === studio ? 0 : 1]!, `seed ${seed}, round ${i}`);
        // The windows read all at once, again and again, while the changes land.
        let writing = true;
        const reading = windows[on === studio ? 0 : 1]!.slice(0, 2).map(async (one) => {
          while (writing && !(OTHER && on === studio)) await one.read();
        });
        for (let n = studio.int(5); n >= 0; n--) {
          say(await on.change());
          if (studio.int(2)) await Bun.sleep(studio.int(3));
        }
        writing = false;
        await Promise.all(reading);
        // The last word is often the last of a burst of steps, or a message right behind one whose own answer is lost.
        const store = on.server.store;
        const id = store.threadIds()[0];
        const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };
        if (id && studio.int(2)) {
          const mine = { ...agent, session: store.threadOwner(id)?.session ?? "ses_a" };
          try {
            for (let n = 0; n < 4; n++) store.setThreadSteps({ thread_id: id, agent: mine, steps: [{ step: `Burst ${i}.${n}`, status: n % 2 ? "done" : "waiting" }] });
            say("a burst of steps");
          } catch {
            // That thread takes no steps from it.
          }
        }
        // An older Inbox never tells of a deletion: its ghost row goes with its next event.
        const quiet = OTHER && on === studio;
        const last = quiet ? 1 : studio.int(6);
        if (last === 0 && store.threadIds().length > 3) {
          // Nothing is out on the line, so nothing else brings it.
          await settle(`seed ${seed}, round ${i}: ${did.join(", ")}`);
          store.deleteThread(store.threadIds()[studio.int(store.threadIds().length)]!);
          say("a thread deleted, and nothing after it");
        } else if (last < 3) {
          await Bun.sleep(studio.int(60));
          if (studio.int(2)) {
            on.door.state.lose = 1;
            say("loses the answer to");
          }
          store.sendMessage({ project_id: on.home(), author: agent, body: `Last ${i}`, thread: "last" });
          say("a message");
        }
        await settle(`seed ${seed}, round ${i}: ${did.join(", ")}`);
      }
      // The runs read changes, not whole lists: else they prove nothing about them.
      if (!OTHER) expect(Math.min(...windows.flat().map((one) => one.deltas))).toBeGreaterThan(LENGTH / 4);
    } finally {
      studio.stop();
      laptop.stop();
    }
  }, 600_000);
}

/** Two linked Inboxes, both online. */
async function linkedPair(name: string) {
  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,grid";
  const next = random(1);
  const options: InboxServerOptions = { binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, launchHosts: () => [], machineLinkTimings: { backoffMinMs: 20, backoffMaxMs: 60 } as never };
  const here = await machine(`${name}-here`, 1, next, options);
  const there = await machine(`${name}-there`, 1, next, options);
  const offered = await post(there.server, "/api/inbox/machines/offer", {});
  await post(here.server, "/api/inbox/machines/link", { link: offered.link, address: there.door.url, back: here.door.url });
  await waitFor("both links", () => live.size === 2 && [...live].every((peer) => peer.state === "online"), 15_000);
  const id = await there.id;
  const peer = [...live].find((one) => one.id === id)!;
  const send = (body: string, on = there) => on.server.store.sendMessage({ project_id: on.home(), author: { kind: "agent", host: "codex", session: `ses_${crypto.randomUUID()}`, name: null }, body }).message.id;
  const stop = () => {
    here.stop();
    there.stop();
  };
  return { here, there, peer, send, stop };
}

// Seed 530, round 40: a reply draft moves a quiet thread to New, and no list read follows.
test("a reply draft that moves a linked row leaves the list in order", async () => {
  const { there, peer, send, stop } = await linkedPair("draft");
  try {
    const fresh = send("New");
    // Newer: in New it goes above the other.
    const quiet = send("Read already");
    there.server.store.markRead(quiet, true);
    await waitFor("both rows", () => peer.row(quiet)?.section === "quiet" && peer.row(fresh)?.section === "new", 10_000);
    // Every list answer is lost from here: only the draft's own event can bring it.
    there.door.state.lose = Number.POSITIVE_INFINITY;
    await post(there.server, `/api/inbox/threads/${quiet}/draft`, { serverSession: there.server.serverSession, body: "Later", base: null }, own(there.server));
    await waitFor("the draft", () => !!peer.row(quiet)?.unsent, 10_000);
    const first = firstRead((peer as unknown as { options: PeerLinkOptions }).options);
    expect(await first.refreshList()).toBe(true);
    expect(peer.list!.rows.map((row) => [row.thread_id, row.section])).toEqual(first.list!.rows.map((row) => [row.thread_id, row.section]));
    expect(peer.row(fresh)?.thread_id).toBe(fresh);
  } finally {
    stop();
  }
}, 60_000);

// inbox.ts `linkedRow` keeps a finished row by what it was made from: each case changes one of those alone.
test("a kept linked row is made again when anything it was made from changes", async () => {
  const { here, there, peer, send, stop } = await linkedPair("kept");
  const far = there.server.store;
  const mine = here.server.store;
  const list = window(here, "machines=1&grid=1");
  const row = async (id: string) => ((await list.read())!.sections as { threads: Json[] }[]).flatMap((section) => section.threads).find((one) => one.thread_id === id);
  const changes = async (id: string, field: (row: Json) => unknown, change: () => unknown) => {
    await waitFor("the row", () => !!peer.row(id), 10_000);
    const before = field((await row(id))!);
    await change();
    await waitFor("the change", async () => !Bun.deepEquals(field((await row(id))!), before), 10_000);
  };
  /** With every list answer lost: a row sent again would hide the miss. */
  const alone = async (id: string, field: (row: Json) => unknown, change: () => unknown) => {
    await changes(id, field, () => {
      there.door.state.lose = Number.POSITIVE_INFINITY;
      return change();
    });
    there.door.state.lose = 0;
  };
  try {
    const renamed = send("What that computer sent");
    await changes(renamed, (one) => one.thread_name, () => far.renameThread(renamed, "New name"));

    const tagged = send("The tag's id on this computer");
    far.setThreadTagNamed(tagged, "shared", true);
    await waitFor("its tag", () => !!peer.row(tagged)?.tags?.length, 10_000);
    await alone(tagged, (one) => one.tags, () => mine.setThreadTagNamed(send("Mine", here), "shared", true));

    const acted = send("Acted on from this computer");
    await alone(acted, (one) => one.acted_at, () => post(here.server, `/api/inbox/threads/${acted}/acted`, { serverSession: here.server.serverSession }, own(here.server)));

    const snoozed = send("A snooze that ends while its computer is away");
    far.setSnooze(snoozed, new Date(Date.now() + 3_000).toISOString());
    await waitFor("its snooze", () => !!peer.row(snoozed)?.snoozed, 10_000);
    await changes(snoozed, (one) => one.snooze_back, () => {
      there.door.state.down = true;
      there.door.cut();
    });
  } finally {
    stop();
  }
}, 60_000);

test("the runs made the changes", () => {
  if (process.env.LIST_RANDOM_PRINT) console.log(Object.fromEntries([...taken].sort((a, b) => a[1] - b[1])));
  expect([...taken.values()].filter((times) => times > 0).length).toBeGreaterThan(40);
});
