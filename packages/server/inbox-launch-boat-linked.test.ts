/**
 * The Inbox's one LaunchBoat on the linked account (inbox-launch-boat-linked.ts), through the real launch engine and
 * Codex wake, against the fake `codex` on the fake boat (tests/helpers). What regresses if this fails:
 *
 *  - a start boat holds back (429, its limits) reads "starting" past the usual minute to connect, never "failed", and
 *    the agent answers once boat lets it through;
 *  - with no account linked, a start on boat fails in plain words that say how to link it, never hangs;
 *  - a deleted agent's machine stays known while another account is linked, and goes with a new key of its own;
 *  - after the person links another key, a new start goes to the new account and a running one stays on its own.
 */
import { afterEach, expect, test, setDefaultTimeout, setSystemTime } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createInboxLaunch } from "./inbox-launch";
import { createBoatLanding, launchBoatWork } from "./inbox-launch-boat-work";
import { BOAT_KEY_REFUSED, BOAT_NO_CREDIT } from "./inbox-launch-boat";
import { CODEX_SIGNED_OUT_ON_BOAT } from "./inbox-launch-codex";
import { BOAT_NOT_LINKED_START, BOAT_OTHER_ACCOUNT, boatJournalFile, linkedLaunchBoat } from "./inbox-launch-boat-linked";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

async function setup(options: { key?: () => string | null; full?: () => boolean; other?: string; isLinked?: () => boolean; refuses?: () => { status: number; code: string } | null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-boat-linked-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".codex"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const fake = installFakeCodexLaunch(join(root, "fake"));
  cleanup.push(() => {
    fake.endAll();
  });
  // Nothing of Codex on this computer: only on the machines.
  const empty = join(root, "empty");
  mkdirSync(empty);
  const boat = await fakeBoat({ path: `${fake.bin}:/usr/bin:/bin` });
  cleanup.push(boat.stop);
  const creates: string[] = [];
  const auths: string[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).Authorization ?? "";
    auths.push(auth);
    const no = options.refuses?.();
    if (no) return Response.json({ ok: false, code: no.code, message: `refused ${no.status}` }, { status: no.status });
    if (init.method === "POST" && url.endsWith("/sandboxes")) {
      creates.push(auth);
      // boat's limits: no starts now, ask again in a second.
      if (options.full?.()) return Response.json({ ok: false, code: "rate_limited", message: "rate_limited" }, { status: 429, headers: { "Retry-After": "1" } });
    }
    // A key of another account: none of these machines is on it.
    if (options.other && auth.endsWith(options.other)) return Response.json({ ok: false, code: "not_found", message: "not_found" }, { status: 404 });
    // Any other key the person linked is the fake's own account.
    return boat.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${FAKE_BOAT_KEY}` } });
  };
  const linked = linkedLaunchBoat({ dataDir, keyOf: async () => (options.key ? options.key() : FAKE_BOAT_KEY), fetch, origin: boat.origin, wait: (ms) => Bun.sleep(Math.min(ms, 50)), home: (id) => boat.machines.get(id)!.home });
  cleanup.push(() => linked.close());
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const clock = { ahead: 0 };
  const path = `${empty}:/usr/bin:/bin`;
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["plannotator"],
    now: () => Date.now() + clock.ahead,
    boat: linked.boat,
    boatLinked: options.isLinked ?? (() => true),
    boatSeating: linked.seating,
    lookAgain: (started) => {
      if (started) wake.startedAgain(started);
      void wake.sweep();
    },
  });
  cleanup.push(() => launch.stop());
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: "" }),
    deliver: (session, text, item) => launch.deliver("codex", session, text, item),
    launched: (session) => launch.launched("codex", session),
    extraClis: [],
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const look = () => (launch.sweep(true), void wake.sweep());
  let n = 0;
  const start = async (words: string) => {
    const target = launch.target({ launch: { agent: "codex", project_id: project.id, start_in: "boat" } })!;
    const prepared = await launch.prepare(target, { name: words, body: words, resolveProject: async () => project });
    const first = store.startPersonThread({ project_id: project.id, body: words, to: prepared.to, idempotency_key: `k${++n}`, thread_name: words, launch: prepared.launch }).message;
    launch.begin(first);
    return first;
  };
  const said = (words: string) => until(`the turn "${words}"`, () => (look(), fake.turnTexts().some((t) => t.includes(words))), 15_000);
  /** Its machine fell asleep and the agent with it; then the person writes `words`, and the start for them fails. */
  const failsFor = async (first: { id: string }, words: string) => {
    t.boat.sleepLost([...boat.machines.keys()][0]!);
    await Bun.sleep(300);
    clock.ahead += 5 * 60_000;
    store.sendReply(first.id, { words, idempotency_key: `k${++n}` });
    return until("the failed start", async () => {
      look();
      const line = await launch.runOf(first.id);
      return line?.state === "failed" ? line : null;
    });
  };
  const t = { boat, fake, launch, linked, fetch, dataDir, clock, creates, auths, start, said, look, store, failsFor };
  return t;
}

// Each try woke a paid machine about once an hour, for as long as the message waited.
test("Codex is signed out there: the message is not tried by the clock again, also after a boat start's longest pause; the next message starts it", async () => {
  const t = await setup();
  const first = await t.start("First FIRST2");
  await t.said(first.body);
  t.fake.set({ login: "none" });
  const line = await t.failsFor(first, "Still there WAITS1");
  expect(line.cause).toBe(CODEX_SIGNED_OUT_ON_BOAT);
  await Bun.sleep(500);
  const before = t.auths.length;
  for (let i = 0; i < 4; i++) {
    t.clock.ahead += 2 * 60 * 60_000;
    for (let j = 0; j < 10; j++) t.look(), await Bun.sleep(30);
  }
  expect(t.auths.length).toBe(before);
  t.fake.set({});
  t.store.sendReply(first.id, { words: "Again AGAIN1", idempotency_key: "again" });
  await t.said("AGAIN1");
  expect(t.fake.turnTexts().filter((text) => text.includes("WAITS1"))).toHaveLength(1);
}, 60_000);

test("boat unlinked: nothing uses the old key, no clock tries it, and linked again what waits goes in at once", async () => {
  let key: string | null = "boat_first_key";
  const t = await setup({ key: () => key, isLinked: () => key !== null });
  const first = await t.start("First FIRST3");
  await t.said(first.body);
  key = null;
  t.linked.unlinked();
  const used = t.auths.length;
  expect((await t.failsFor(first, "Still there WAITS2")).cause).toContain(BOAT_NOT_LINKED_START);
  t.clock.ahead += 3 * 60 * 60_000;
  for (let j = 0; j < 20; j++) t.look(), await Bun.sleep(30);
  expect(t.auths.length).toBe(used);
  key = "boat_renewed_key";
  t.launch.boatLinkedNow();
  await t.said("WAITS2");
  expect(t.auths.slice(used).filter((auth) => auth.endsWith("boat_first_key"))).toEqual([]);
}, 60_000);

// One failed read of the key counted as an unlink: every agent on boat was cut, and none started again by itself.
test("the key can't be read while an agent works: that agent goes on, one that has its key starts again, and a new one works once it can be", async () => {
  let locked = false;
  const t = await setup({
    key: () => {
      if (locked) throw new Error("The Keychain is locked.");
      return "boat_first_key";
    },
  });
  const first = await t.start("First LOCK1");
  await t.said(first.body);
  const other = await t.start("Other LOCK2");
  await t.said(other.body);
  locked = true;
  const third = await t.start("Third LOCK3");
  const line = await until("the failed line", async () => t.launch.runOf(third.id).then((run) => (run?.state === "failed" ? run : null)));
  expect(line.cause).toContain("The Keychain is locked");
  t.store.sendReply(other.id, { words: "Go on LOCK4", idempotency_key: "lock-4" });
  await t.said("LOCK4");
  t.boat.sleepLost([...t.boat.machines.keys()][0]!);
  await Bun.sleep(300);
  t.clock.ahead += 5 * 60_000;
  t.store.sendReply(first.id, { words: "And you LOCK5", idempotency_key: "lock-5" });
  await t.said("LOCK5");
}, 60_000);

test("boat refuses the key or the credit: the message that waits goes in by itself once boat takes them again", async () => {
  for (const { status, code, words } of [
    { status: 401, code: "unauthorized", words: BOAT_KEY_REFUSED },
    { status: 402, code: "billing_required", words: BOAT_NO_CREDIT },
    // A member's cap in an organization: not known to be the credit, so boat's own words.
    { status: 402, code: "team_member_cap_reached", words: "boat: refused 402." },
  ]) {
    let no: { status: number; code: string } | null = null;
    const t = await setup({ refuses: () => no });
    const first = await t.start(`First REFUSED-${code}`);
    await t.said(first.body);
    no = { status, code };
    expect((await t.failsFor(first, `Waits PAID-${code}`)).cause).toBe(words);
    // boat's own words stay in the start log.
    expect(readFileSync(join(t.dataDir, "inbox", "launch", first.launch!.id, "start.log"), "utf8")).toContain(`refused ${status}`);
    await Bun.sleep(500);
    no = null;
    t.clock.ahead += 5 * 60_000;
    await t.said(`PAID-${code}`);
  }
}, 60_000);

test("a start boat holds back reads as starting past the minute to connect, and answers once boat lets it through", async () => {
  let full = true;
  const t = await setup({ full: () => full });
  const first = await t.start("Held back HELD1");
  expect(first.launch!.boat).toBe(true);
  await until("boat said wait", () => t.creates.length >= 2);
  // Well past the minute a start has to connect, while boat still holds it.
  t.clock.ahead = INBOX_RUN_START_GRACE_MS * 3;
  for (let i = 0; i < 5; i++) {
    expect((await t.launch.runOf(first.id))?.state).toBe("starting");
    await Bun.sleep(30);
  }
  expect(t.linked.seating(first.launch!.id)).toBe("seating");
  full = false;
  await t.said("Held back HELD1");
  expect(t.boat.machines.size).toBe(1);
  expect(typeof t.linked.seating(first.launch!.id)).toBe("number");
}, 30_000);

test("boat never answers a look: that look ends by itself, and the next one asks again", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boat-look-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  let [asked, silent] = [0, true];
  const fetch = (_: string, init: RequestInit) => {
    asked++;
    if (!silent) return Promise.resolve(Response.json({ sandboxes: [] }));
    return new Promise<Response>((_yes, no) => init.signal?.addEventListener("abort", () => no(init.signal!.reason)));
  };
  const linked = linkedLaunchBoat({ dataDir: root, keyOf: async () => FAKE_BOAT_KEY, fetch, lookWaitMs: 50 });
  cleanup.push(() => linked.close(), () => void setSystemTime());
  await linked.look();
  await linked.look();
  expect(asked).toBe(1);
  silent = false;
  setSystemTime(new Date(Date.now() + 31_000));
  await linked.look();
  expect(asked).toBe(2);
}, 5_000);

test("how busy a machine is, is asked only of one known to be awake, and once for all who ask at a time", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boat-load-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const asked: string[] = [];
  const state: { now: "awake" | "asleep" | null } = { now: null };
  const linked = linkedLaunchBoat({
    dataDir: root,
    keyOf: async () => FAKE_BOAT_KEY,
    fetch: async (url) => (asked.push(new URL(url).pathname), Response.json({ ok: true })),
    facts: { heard: (fetch) => fetch, placed: () => {}, of: () => state.now && { machine: { state: state.now, since: new Date().toISOString() } } },
  });
  cleanup.push(() => linked.close());
  mkdirSync(join(root, "lch_a"));
  writeFileSync(join(root, "lch_a", "boat.json"), JSON.stringify({ launchId: "lch_a", machine: "bx_a" }));
  linked.boat((id) => join(root, id));
  await linked.load("lch_a");
  state.now = "asleep";
  await linked.load("lch_a");
  await linked.load("lch_none");
  expect(asked).toEqual([]);
  state.now = "awake";
  await Promise.all([linked.load("lch_a"), linked.load("lch_a")]);
  await linked.load("lch_a");
  expect(asked).toEqual(["/api/v1/sandboxes/bx_a/metrics"]);
}, 5_000);

test("no boat account linked: the start fails in words that say how to link it", async () => {
  const t = await setup({ key: () => null });
  const first = await t.start("Nowhere NOWHERE1");
  const run = await until("the failed line", async () => {
    const line = await t.launch.runOf(first.id);
    return line?.state === "failed" ? line : null;
  });
  expect(run.cause).toContain(BOAT_NOT_LINKED_START);
  expect(t.boat.machines.size).toBe(0);
  expect(t.linked.seating(first.launch!.id)).toBeNull();
}, 20_000);

test("a new key: new starts go to it, with a journal of their own; the running agent stays on the one that opened it", async () => {
  let key = "boat_first_key";
  const t = await setup({ key: () => key });
  await t.said((await t.start("First FIRST1")).body);
  key = "boat_second_key";
  await t.said((await t.start("Second SECOND1")).body);
  expect(t.boat.machines.size).toBe(2);
  // Each key's own journal file in the data folder; neither holds the key itself.
  const one = boatJournalFile(t.dataDir, "boat_first_key");
  const two = boatJournalFile(t.dataDir, "boat_second_key");
  expect(one).not.toBe(two);
  expect(one).not.toContain("boat_first_key");
}, 30_000);

test("deleted while another account is linked: its machine stays known, and a new key of its own account deletes it", async () => {
  let key = "boat_first_key";
  const t = await setup({ key: () => key, other: "boat_other_account" });
  const first = await t.start("Elsewhere ELSE1");
  await t.said(first.body);
  const id = first.launch!.id;
  // The Inbox after a restart: nothing made yet, only what the launch's folder says.
  const next = linkedLaunchBoat({ dataDir: t.dataDir, keyOf: async () => key, fetch: t.fetch, origin: t.boat.origin, wait: () => Bun.sleep(5), home: (m) => t.boat.machines.get(m)!.home });
  cleanup.push(() => next.close());
  const boat = next.boat((launch) => join(t.dataDir, "inbox", "launch", launch));
  key = "boat_other_account";
  await expect(boat.remove(id)).rejects.toThrow(BOAT_OTHER_ACCOUNT);
  await expect(boat.open(first.launch!)).rejects.toThrow(BOAT_OTHER_ACCOUNT);
  expect(t.boat.machines.size).toBe(1);
  key = "boat_first_key_renewed";
  await boat.remove(id);
  await until("its machine is gone", () => t.boat.machines.size === 0);
}, 30_000);

test("its machine is gone and its work waits here: it goes in with a new key, and with boat unlinked", async () => {
  for (const next of ["boat_another_key", null]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-boat-waits-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const boat = await fakeBoat({ path: "/usr/bin:/bin" });
    cleanup.push(boat.stop);
    const here = join(root, "app");
    mkdirSync(here);
    writeFileSync(join(here, "a.txt"), "a\n");
    let key: string | null = "boat_first_key";
    const fetch = async (url: string, init: RequestInit) =>
      boat.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...((init.headers as Record<string, string> | undefined)?.Authorization ? { Authorization: `Bearer ${FAKE_BOAT_KEY}` } : {}) } });
    const wait = () => Bun.sleep(5);
    const inbox = () => {
      const landing = createBoatLanding({ folders: join(root, "folders"), wait });
      const linked = linkedLaunchBoat({ dataDir: join(root, "data"), keyOf: async () => key, fetch, origin: boat.origin, wait, home: (m) => boat.machines.get(m)!.home, work: (calls) => launchBoatWork(calls, { landing }), landing });
      cleanup.push(() => linked.close());
      return linked.boat((launch) => join(root, "launch", launch));
    };
    const first = inbox();
    await first.open({ id: "lnc_w", agent: "codex", folder: here });
    first.turn("lnc_w", true);
    writeFileSync(join(boat.machines.get(first.machineOf("lnc_w")!)!.home, "app", "work.txt"), "work\n");
    renameSync(here, `${here}-away`);
    await expect(first.remove("lnc_w")).rejects.toThrow("isn't there now");
    expect(boat.machines.size).toBe(0);
    renameSync(`${here}-away`, here);
    key = next;
    await inbox().remove("lnc_w");
    expect(readFileSync(join(here, "work.txt"), "utf8")).toBe("work\n");
  }
}, 60_000);

test("boat is unlinked while a turn runs, and the Inbox restarts: linked again, the turn's work comes by itself; what is here already goes in unlinked", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-boat-unlinked-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const boat = await fakeBoat({ path: "/usr/bin:/bin" });
  cleanup.push(boat.stop);
  const here = join(root, "app");
  mkdirSync(here);
  writeFileSync(join(here, "a.txt"), "a\n");
  let key: string | null = FAKE_BOAT_KEY;
  const wait = () => Bun.sleep(5);
  const dirOf = (launch: string) => join(root, "launch", launch);
  const inbox = () => {
    const landing = createBoatLanding({ folders: join(root, "folders"), wait });
    const linked = linkedLaunchBoat({ dataDir: join(root, "data"), keyOf: async () => key, fetch: boat.fetch, origin: boat.origin, wait, home: (m) => boat.machines.get(m)!.home, work: (calls) => launchBoatWork(calls, { landing }), landing });
    cleanup.push(() => linked.close());
    return linked.boat(dirOf);
  };
  const launch = { id: "lnc_u", agent: "codex" as const, folder: here };
  const there = (b: ReturnType<typeof inbox>) => join(boat.machines.get(b.machineOf("lnc_u")!)!.home, "app");
  const first = inbox();
  const child = await (await first.open(launch)).spawn(["sleep", "30"]);
  first.turn("lnc_u", true);
  child.keep!(0, { turn: 1 });
  writeFileSync(join(there(first), "work.txt"), "work\n");
  child.detach!();
  key = null;
  const second = inbox();
  await second.left(launch)!.child.exited;
  second.catchUp("lnc_u");
  await Bun.sleep(200);
  expect(existsSync(join(here, "work.txt"))).toBe(false);
  key = FAKE_BOAT_KEY;
  second.catchUp("lnc_u");
  await until("the turn's work", () => existsSync(join(here, "work.txt")));
  // Work that waits here, boat unlinked, the agent deleted: in it goes; only its machine waits for the account.
  second.turn("lnc_u", true);
  writeFileSync(join(there(second), "more.txt"), "more\n");
  renameSync(here, `${here}-away`);
  second.turn("lnc_u", false);
  await until("it is here", () => existsSync(join(dirOf("lnc_u"), "came", "000001.json")));
  renameSync(`${here}-away`, here);
  key = null;
  await expect(inbox().remove("lnc_u")).rejects.toThrow("no boat account is linked");
  expect(readFileSync(join(here, "more.txt"), "utf8")).toBe("more\n");
}, 60_000);
