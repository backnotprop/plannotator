/**
 * New message's sessions read (`composeBlock`) never waits on an agent's own check or on `ps`, on a real launch engine
 * over a temp data dir with the fake host. What each test guards: an agent that can't start is checked at most once
 * per `OFFER_RECHECK_MS` however many reads come (it used to be checked again, and waited on, by every read); reads
 * at the same time share one check; a hung check or `ps` holds no read past the first read's short wait; an agent
 * installed since shows a recheck later; a Send still checks the agent fresh; `ps` that failed is not run on every
 * read, and a hung `ps` is killed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch, LISTING_RETRY_MS, OFFER_RECHECK_MS } from "./inbox-launch";
import type { LaunchAvailability } from "./inbox-launch-host";
import { inboxProcessListing } from "./inbox-rex-resume";

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

const OK: LaunchAvailability = { ok: true, version: "1.0.0" };
const TOO_OLD: LaunchAvailability = { ok: false, missing: false, reason: "Fake Agent 0.1 is older than 1.0", code: "too_old" };

/** The engine with the fake host, whose check answers `answer.now` after `answer.gate` (when set) and counts itself. */
function setup(options: { adopts?: boolean; listing?: () => Promise<string | null> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-offer-read-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "project");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-12-08T15:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const fake = fakeLaunchHost(options.adopts ? { adopts: true } : {});
  const answer: { now: LaunchAvailability; gate: Promise<void> | null; checks: number } = { now: OK, gate: null, checks: 0 };
  fake.host.available = async () => {
    answer.checks++;
    await answer.gate;
    return answer.now;
  };
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: home, PATH: "" }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    now: () => clock.now,
    offerFirstWaitMs: 50,
    ...(options.listing ? { processListing: options.listing } : {}),
  });
  restore.push(() => launch.stop());
  const offered = async () => (await launch.composeBlock())!.agents.some((a) => a.agent === FAKE);
  const send = () => launch.prepare(launch.target({ launch: { agent: FAKE, project_id: project.id } })!, { name: "Tidy", body: "Tidy.", resolveProject: async () => project });
  return { clock, answer, fake, launch, offered, send };
}

/** A gate the test opens by hand. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((resolve) => (open = resolve));
  return { shut, open };
}

/** Let background work land (a check that answers at once). */
const settle = () => Bun.sleep(5);

describe("New message's read and an agent's own check", () => {
  test("an agent that can't start is checked once per recheck interval, not on every read", async () => {
    const t = setup();
    t.answer.now = TOO_OLD;
    expect(await t.offered()).toBe(false);
    expect(t.answer.checks).toBe(1);
    // A window polling (and the palette, the empty page, Settings): ten reads inside one interval, no new check.
    for (let i = 0; i < 10; i++) expect(await t.offered()).toBe(false);
    await settle();
    expect(t.answer.checks).toBe(1);
    // An interval later: one check, in the background.
    t.clock.now += OFFER_RECHECK_MS;
    for (let i = 0; i < 5; i++) await t.offered();
    await settle();
    expect(t.answer.checks).toBe(2);
  });

  test("reads at the same time share one check, and none waits on a check that hangs", async () => {
    const t = setup();
    t.answer.now = TOO_OLD;
    await t.offered();
    t.clock.now += OFFER_RECHECK_MS;
    const hung = gate();
    t.answer.gate = hung.shut;
    const started = performance.now();
    const blocks = await Promise.all(Array.from({ length: 8 }, () => t.launch.composeBlock()));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(t.answer.checks).toBe(2);
    // The last answer stands while the check runs.
    for (const block of blocks) expect(block!.not_ready).toContainEqual({ agent: FAKE, name: "Fake Agent", code: "too_old" });
    hung.open();
  });

  test("the first read waits a little for a first check that hangs, then leaves the agent out; later reads don't wait or ask again", async () => {
    const t = setup();
    const hung = gate();
    t.answer.gate = hung.shut;
    const started = performance.now();
    const first = await Promise.all([t.launch.composeBlock(), t.launch.composeBlock(), t.launch.composeBlock()]);
    for (const block of first) expect(block!.agents.map((a) => a.agent)).not.toContain(FAKE);
    expect(await t.offered()).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(t.answer.checks).toBe(1);
    // Its answer lands: the next read offers it.
    hung.open();
    await settle();
    expect(await t.offered()).toBe(true);
    expect(t.answer.checks).toBe(1);
  });

  test("an agent installed since shows within one recheck interval", async () => {
    const t = setup();
    t.answer.now = { ok: false, missing: true, reason: "not on the PATH", code: "missing" };
    expect(await t.offered()).toBe(false);
    t.answer.now = OK;
    t.clock.now += OFFER_RECHECK_MS;
    // The read that finds the answer due starts the check; the next one (New message reads every 5 s) offers it.
    await t.offered();
    await settle();
    expect(await t.offered()).toBe(true);
  });

  test("a Send checks the agent fresh: never a kept 'can't start', never a kept 'can'", async () => {
    const t = setup();
    t.answer.now = TOO_OLD;
    expect(await t.offered()).toBe(false);
    // Updated since, inside the interval: New message still says the last answer, a Send asks again and starts.
    t.answer.now = OK;
    expect((await t.send()).launch.agent).toBe(FAKE);
    expect(t.answer.checks).toBe(2);

    const u = setup();
    expect(await u.offered()).toBe(true);
    u.answer.now = TOO_OLD;
    await expect(u.send()).rejects.toMatchObject({ code: "agent_unavailable" });
  });
});

describe("New message's read and `ps`", () => {
  test("a hung `ps` holds no read and is not run again while it hangs", async () => {
    const calls = { n: 0 };
    const hung = gate();
    const t = setup({ adopts: true, listing: async () => (calls.n++, await hung.shut, "") });
    const started = performance.now();
    for (let i = 0; i < 5; i++) expect((await t.launch.composeBlock())!.agents.find((a) => a.agent === FAKE)?.adopts).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(calls.n).toBe(1);
    // It answers: Resume is offered from the next read on, and a list once read is kept.
    hung.open();
    await settle();
    t.clock.now += LISTING_RETRY_MS;
    expect((await t.launch.composeBlock())!.agents.find((a) => a.agent === FAKE)?.adopts).toBe(true);
    expect(calls.n).toBe(1);
  });

  test("a `ps` that failed is run again after the retry interval, not on every read", async () => {
    const calls = { n: 0 };
    const t = setup({ adopts: true, listing: async () => (calls.n++, null) });
    for (let i = 0; i < 5; i++) await t.launch.composeBlock();
    await settle();
    expect(calls.n).toBe(1);
    t.clock.now += LISTING_RETRY_MS;
    await t.launch.composeBlock();
    await settle();
    expect(calls.n).toBe(2);
  });

  test("a `ps` past its time is killed and reads as not run", async () => {
    const started = performance.now();
    expect(await inboxProcessListing(100, ["/bin/sleep", "5"])).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
