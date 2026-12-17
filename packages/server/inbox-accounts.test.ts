/**
 * The Accounts read against real Inboxes, this computer's and a linked one's through its door, with a fake `claude`
 * (tests/helpers/fake-claude-usage.ts): each Inbox's whole PATH is the fake's folder, so no test here can reach the
 * real Claude Code or a login. The read itself is inbox-claude-usage.test.ts's; this file is who may read it, and
 * what crosses between machines. Every world has Main and two added accounts, "Work" and "Spare".
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InboxAccountsRead, InboxCodexAccountsRead, InboxMachineAccountsRead } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { accountsTestOptions, INBOX_ACCOUNTS_TIMEOUT_MS, INBOX_MACHINE_ACCOUNTS_MAX_BYTES, INBOX_MACHINE_ACCOUNTS_WAIT_MS } from "./inbox-accounts";
import { createClaudeUsage, readClaudeAccountFolders } from "./inbox-claude-usage";
import { parsePeerCodexAccounts } from "./inbox-codex-account";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { PEER_LINK_TIMINGS } from "./inbox-peer-link";
import { fakeClaudeCalls, fakeClaudeStdout, writeAccountFolders, writeFakeClaude, type FakeClaudeAnswer } from "../../tests/helpers/fake-claude-usage";
import { installFakeCodexAccounts } from "../../tests/helpers/fake-codex-accounts";
import { agyUsage, fakeAgyCalls, writeFakeAgy } from "../../tests/helpers/fake-agy-usage";
import { openCodeBudget, writeFakeOpenCode } from "../../tests/helpers/fake-opencode-usage";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { waitFor } from "../../tests/helpers/inbox-world";

const MAGIC = "macbook-pro.tail0000.ts.net";
const OWNER = "ramos@example.com";
const FAR = "ibx_01K00000000000000000000002";

const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const ADDED = [
  { id: "work", name: "Work" },
  { id: "spare", name: "Spare" },
];
const ANSWERS: Record<string, FakeClaudeAnswer> = {
  main: { signedIn: { fiveHour: { pct: 41, resetsAt: soon(2) }, sevenDay: { pct: 12, resetsAt: soon(60) } } },
  work: { signedIn: { plan: "pro", fiveHour: { pct: 92, resetsAt: soon(1) }, sevenDay: { pct: 70, resetsAt: soon(30) } } },
  spare: { apiKey: true },
};
/** One read runs Claude Code once per account. */
const RUNS = ADDED.length + 1;

const roots: string[] = [];
const servers: InboxServer[] = [];
const doors: ReturnType<typeof Bun.serve>[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
const savedSwitch = process.env.PLANNOTATOR_EXPERIMENTAL;

// Claude's usage is read only with the switch on: the tests of it off say so themselves.
beforeEach(() => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "accounts";
});

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const door of doors.splice(0)) door.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  if (savedSwitch === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = savedSwitch;
});

interface WorldOptions {
  /** Each account's answer (`main`, `work`, `spare`); null: no `claude` at all. */
  claude?: Record<string, FakeClaudeAnswer> | null;
  timeoutMs?: number;
  hardLimitMs?: number;
  /** 0 unless a test is about the kept answer: the others change the fake between reads. */
  cacheMs?: number;
  tailnet?: boolean;
  phones?: boolean;
  /** How long the link waits for any answer. */
  requestMs?: number;
  /** How long a read of a linked machine waits. */
  accountsMs?: number;
  /** A sign-in an earlier Inbox left (folder `left`), which a start clears by starting Claude Code. */
  leftover?: boolean;
  /** A stand-in for another Inbox's door, linked here. */
  linkedTo?: string;
  /** The folder of this machine's fake `codex` (tests/helpers/fake-codex-accounts.ts). Default: none. */
  codexBin?: string;
}

async function world({ claude = ANSWERS, timeoutMs, hardLimitMs, cacheMs = 0, tailnet, phones = false, requestMs, accountsMs, leftover, linkedTo, codexBin }: WorldOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-accounts-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(home);
  mkdirSync(bin);
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  if (claude) writeFakeClaude(bin, claude);
  writeAccountFolders(dataDir, ADDED);
  if (leftover) {
    mkdirSync(join(dataDir, "accounts", "claude", "left"));
    utimesSync(join(dataDir, "accounts", "claude", "left"), new Date(0), new Date(0));
  }
  if (linkedTo) {
    const link = { id: FAR, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: linkedTo }, device_id: null, linked_at: "2026-11-01T00:00:00Z" };
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01K00000000000000000000001" }, links: [link] }), { mode: 0o600 });
  }
  const serve = new Map<number, string>();
  const run: TailscaleRunner = (args) => {
    const done = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") return done(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42 }, User: { "42": { ID: 42, LoginName: OWNER } } }));
    if (args[1] === "status") {
      if (serve.size === 0) return done("{}");
      return done(JSON.stringify({ TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])), Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])) }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return done(`https://${MAGIC}:${httpsPort}/\n`);
  };
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones,
    version: "dev",
    // The fake's folder and nothing else.
    agentEnvironment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin } }),
    accounts: { timeoutMs, hardLimitMs, cacheMs, ...(codexBin ? { codexEnvironment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${codexBin}:/usr/bin:/bin` } }) } : {}) },
    machineLinkTimings: { ...(requestMs ? { requestMs } : {}), ...(accountsMs ? { accountsMs } : {}) },
    // Linked or not, nothing here may run the real `tailscale`.
    tailscale: run,
    ...(tailnet ? { publishTailnet: true } : {}),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const accounts = (init?: RequestInit) => fetch(`${base}/api/inbox/accounts`, init);
  const read = async (query = "") => {
    const answer = await fetch(`${base}/api/inbox/accounts${query}`);
    expect(answer.status).toBe(200);
    return (await answer.json()) as InboxAccountsRead;
  };
  const through = (login: string, path = "/api/inbox/accounts") =>
    fetch(`http://127.0.0.1:${server.tailscale.listenerPort()!}${path}`, {
      headers: { Host: `${MAGIC}:${server.port}`, "Tailscale-User-Login": login, Origin: `https://${MAGIC}:${server.port}` },
    });
  /** A linked machine's read, as the window asks for it. */
  const readOf = async (machine: string, query = "") => {
    const answer = await fetch(`${base}/api/inbox/accounts/${machine}${query}`);
    expect(answer.status).toBe(200);
    return (await answer.json()) as InboxMachineAccountsRead;
  };
  /** What `plannotator inbox coordinator usage` answers a coordinator here. */
  const coordinatorUsage = async () => {
    const folder = join(root, "ledger");
    mkdirSync(folder);
    const launch = { id: "lch_usage", agent: "claude-code" as const, session_ref: null, folder, scratch: false, started_at: new Date().toISOString() };
    const chat = server.store.startPersonThread({ project_id: server.store.ensureProject({ name: "ledger", root: folder }).id, body: "Keep it moving.", to: { host: "claude-code", session: "launch:lch_usage" }, idempotency_key: "accounts-usage-1", launch }).message;
    const post = (path: string, body: unknown) => fetch(`${base}/api/inbox/${path}`, { method: "POST", headers: { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("coordinators", { thread_id: chat.thread_id, serverSession: server.serverSession })).status).toBe(200);
    const asked = await post("coordinator", { verb: "usage", by: { host: "claude-code", session: server.store.threadOwner(chat.thread_id)!.session } });
    expect(asked.status).toBe(200);
    return ((await asked.json()) as { json: unknown }).json;
  };
  return { root, bin, dataDir, base, read, readOf, accounts, through, coordinatorUsage };
}

/** `from` links one way to `to` over its door, as `plannotator inbox link --one-way` does. Answers `to`'s id. */
async function link(from: { base: string }, to: { base: string }): Promise<string> {
  const offered = (await (await fetch(`${to.base}/api/inbox/machines/offer`, { method: "POST", body: "{}" })).json()) as { link: string; machine: { id: string } };
  const linked = await fetch(`${from.base}/api/inbox/machines/link`, { method: "POST", body: JSON.stringify({ link: offered.link, address: to.base, one_way: true }) });
  expect(linked.status).toBe(201);
  return offered.machine.id;
}

/** The token `from` holds for the machine it linked to. */
const machineToken = (from: { dataDir: string }) => (JSON.parse(readFileSync(join(from.dataDir, "inbox", "machines.json"), "utf8")) as { links: { token: string }[] }).links[0]!.token;

/** Another Inbox's door, played: `accounts` is the test's, and the line stays up. */
function standInDoor(accounts: (request: Request) => Response | Promise<Response>, machineLinks = 1, health: () => Response | null = () => null) {
  const door = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (route === "health") return health() ?? Response.json({ ok: true, inbox_id: FAR, machine_links: machineLinks, version: "0.28.40" });
      if (route === "events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
      if (route === "threads") return Response.json({ cursor: 0, sections: [], projects: [] });
      if (route === "accounts") return accounts(req);
      return Response.json({ code: "device_route_not_found" }, { status: 404 });
    },
  });
  doors.push(door);
  return `http://127.0.0.1:${door.port}`;
}

async function onlineMachine(w: { base: string }) {
  await waitFor("the line to the other machine", async () => {
    const { machines } = (await (await fetch(`${w.base}/api/inbox/machines`)).json()) as { machines: { self: boolean; state: string }[] };
    return machines.find((machine) => !machine.self)?.state === "online";
  });
}

function listed(read: InboxAccountsRead) {
  if (read.state !== "accounts") throw new Error(`expected accounts, got ${JSON.stringify(read)}`);
  return read.accounts;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test.skipIf(process.platform === "win32")("no claude on PATH reads as not installed, and runs nothing", async () => {
  const w = await world({ claude: null });
  expect(readdirSync(w.bin)).toEqual([]);
  expect(await w.read()).toEqual({ state: "not_installed", tool: "claude" });
});

test.skipIf(process.platform === "win32")("with the switch off nothing starts Claude: not the start, a window, Refresh, a coordinator's usage, or a linked machine asking; its own Add is gone too", async () => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,-accounts";
  const far = await world();
  const near = await world({ leftover: true });
  const left = join(near.dataDir, "accounts", "claude", "left");
  const machine = await link(near, far);
  await onlineMachine(near);
  for (const query of ["", "?fresh=1"]) {
    expect(await near.read(query)).toEqual({ state: "off" });
    expect(await near.readOf(machine, query)).toEqual({ state: "off" });
    const door = await fetch(`${far.base}/api/inbox/device/accounts${query}`, { headers: { Authorization: `Bearer ${machineToken(near)}` } });
    expect(await door.json()).toEqual({ state: "off" });
  }
  for (const target of ["claude", `${machine}/claude`]) {
    const add = await fetch(`${near.base}/api/inbox/accounts/${target}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Work" }) });
    expect(add.status).toBe(404);
  }
  expect(await near.coordinatorUsage()).toMatchObject({ accounts: expect.not.arrayContaining([expect.objectContaining({ agent: "claude-code" })]), not_read: expect.arrayContaining(["claude-code"]) });
  // A run would write its mark a moment after the answer.
  await Bun.sleep(500);
  expect([...fakeClaudeCalls(near.bin), ...fakeClaudeCalls(far.bin)]).toEqual([]);
  expect(existsSync(left)).toBe(true);

  // Off here and on there: that machine's own accounts still show here.
  const onThere = await world({ linkedTo: standInDoor(() => Response.json({ state: "accounts", accounts: [{ number: 1, alias: "Main", usageStatus: "ok", active: true }] })) });
  await onlineMachine(onThere);
  expect(listed((await onThere.readOf(FAR)) as InboxAccountsRead)).toHaveLength(1);
  expect(await onThere.read()).toEqual({ state: "off" });
  expect(fakeClaudeCalls(onThere.bin)).toEqual([]);
});

describe.skipIf(process.platform === "win32")("who may read", () => {
  test("the owner reads over the tailnet", async () => {
    const w = await world({ tailnet: true });
    const owner = await w.through(OWNER);
    expect(owner.status).toBe(200);
    expect(listed((await owner.json()) as InboxAccountsRead)).toHaveLength(3);
  });

  test("another site gets nothing and starts nothing", async () => {
    const w = await world();
    for (const headers of [{ Origin: "https://evil.example" }, { "Sec-Fetch-Site": "cross-site" }] as Record<string, string>[]) {
      const refused = await w.accounts({ headers });
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { code: string }).code).toBe("cross_origin");
    }
    expect(fakeClaudeCalls(w.bin)).toEqual([]);
  });

  test("only GET", async () => {
    const w = await world();
    expect((await w.accounts({ method: "POST", body: "{}" })).status).toBe(405);
    expect(fakeClaudeCalls(w.bin)).toEqual([]);
  });

  test("a phone's token doesn't reach it: on the door it is a machine's read alone (the relay's half: inbox-devices.test.ts)", async () => {
    const w = await world({ phones: true });
    const made = (await (await fetch(`${w.base}/api/inbox/pairing`, { method: "POST", body: "{}" })).json()) as { offer: { code: string } };
    const paired = await fetch(`${w.base}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) });
    const { token } = (await paired.json()) as { token: string };
    const refused = await fetch(`${w.base}/api/inbox/device/accounts`, { headers: { Authorization: `Bearer ${token}` } });
    expect(refused.status).toBe(404);
    expect(((await refused.json()) as { code: string }).code).toBe("device_route_not_found");
    expect(fakeClaudeCalls(w.bin)).toEqual([]);
  });

  test("the owner's phone browser reads what the desktop reads, this machine and a linked one", async () => {
    const far = await world();
    const near = await world({ tailnet: true });
    const machine = await link(near, far);
    await onlineMachine(near);
    for (const path of ["/api/inbox/accounts", `/api/inbox/accounts/${machine}`]) {
      const desktop = (await (await fetch(`${near.base}${path}`)).json()) as InboxAccountsRead;
      const phone = await near.through(OWNER, path);
      expect(phone.status).toBe(200);
      expect(listed(desktop)).toHaveLength(3);
      expect((await phone.json()) as InboxAccountsRead).toEqual(desktop);
    }
  });
});


test("the fake claude's folder and the test cache are heard only in a sandbox, so no release can be pointed at another claude", () => {
  const knobs = { PLANNOTATOR_TEST_CLAUDE_DIR: "/tmp/fake-claude", PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS: "0" };
  expect(accountsTestOptions(knobs)).toEqual({});
  expect(accountsTestOptions({ ...knobs, PLANNOTATOR_TEST_SANDBOX: "" })).toEqual({});
  expect(accountsTestOptions({ ...knobs, PLANNOTATOR_TEST_SANDBOX: "/tmp/sandbox" })).toEqual({ claudeDir: "/tmp/fake-claude", cacheMs: 0 });
});

test.skipIf(process.platform === "win32")("a clock set back does not hold up a read: a kept answer from the future is no answer", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-accounts-")));
  roots.push(root);
  writeFakeClaude(root, { main: ANSWERS.main! });
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, PATH: root } });
  const usage = createClaudeUsage({ on: () => true, environment, dataDir: join(root, "data") });
  const realNow = Date.now;
  let hoursBack = 0;
  Date.now = () => realNow() - hoursBack * 3_600_000;
  try {
    await usage.read();
    expect(fakeClaudeCalls(root)).toHaveLength(1);
    hoursBack = 1;
    await usage.read({ fresh: true });
    expect(fakeClaudeCalls(root)).toHaveLength(2);
    hoursBack = 2;
    await usage.read();
    expect(fakeClaudeCalls(root)).toHaveLength(3);
    // The floor holds on the new time.
    await usage.read({ fresh: true });
    expect(fakeClaudeCalls(root)).toHaveLength(3);
  } finally {
    Date.now = realNow;
  }
});

describe.skipIf(process.platform === "win32")("a linked machine's accounts, through its door", () => {
  test("its read, its one run per account and its kept answer, whatever a far caller sends; what Claude Code adds never crosses", async () => {
    const far = await world({ cacheMs: 60_000, claude: { ...ANSWERS, main: { stdout: fakeClaudeStdout(ANSWERS.main as never).replace('"tokenSource":"claude.ai"', '"tokenSource":"claude.ai","email":"a@fake.test","accessToken":"sk-ant-oat01-never-shown-4f2a"') } } });
    const near = await world({ claude: null });
    const machine = await link(near, far);
    const read = await near.readOf(machine);
    expect(listed(read as InboxAccountsRead).map((account) => account.alias)).toEqual(["Main", "Work", "Spare"]);
    expect(JSON.stringify(read)).not.toContain("sk-ant");
    expect(JSON.stringify(read)).not.toContain("@fake.test");
    expect(fakeClaudeCalls(far.bin).sort()).toEqual(["main", "spare", "work"]);
    for (const query of ["", "?fresh=1", "?fresh=1", "?fresh=1&fresh=1"]) await near.readOf(machine, query);
    const headers = { Authorization: `Bearer ${machineToken(near)}` };
    expect((await fetch(`${far.base}/api/inbox/device/accounts?fresh=1`, { headers })).status).toBe(200);
    expect(fakeClaudeCalls(far.bin)).toHaveLength(RUNS);
  });

  test("a far run slower than the far limit comes back as its own timeout, past the link's usual limit; the next read gets its answer", async () => {
    // The limits below are this test's: these are the ones that ship.
    expect(INBOX_MACHINE_ACCOUNTS_WAIT_MS).toBeGreaterThan(INBOX_ACCOUNTS_TIMEOUT_MS);
    const far = await world({ claude: { main: { ...ANSWERS.main!, delay: 1.2 } as FakeClaudeAnswer }, timeoutMs: 600, cacheMs: 60_000 });
    const near = await world({ claude: null, requestMs: 300, accountsMs: 1_500 });
    const machine = await link(near, far);
    await onlineMachine(near);
    const late = listed((await near.readOf(machine)) as InboxAccountsRead);
    expect(late[0]).toMatchObject({ alias: "Main", usage: null, usageError: "timeout" });
    await Bun.sleep(1_000);
    const [main] = listed((await near.readOf(machine)) as InboxAccountsRead);
    expect(main!.usage!.fiveHour!.pct).toBe(41);
    expect(fakeClaudeCalls(far.bin).filter((call) => call === "main")).toHaveLength(1);
  });

  test("no reading reaches either machine's disk, and nothing is polled", async () => {
    const far = await world({ claude: { ...ANSWERS, main: { signedIn: { plan: "plan-4f2a", fiveHour: { pct: 41, resetsAt: soon(2) } } } } });
    const near = await world({ claude: null });
    const machine = await link(near, far);
    await onlineMachine(near);
    expect(fakeClaudeCalls(far.bin)).toEqual([]);
    expect(JSON.stringify(await near.readOf(machine))).toContain("plan-4f2a");
    for (const file of [...filesUnder(near.dataDir), ...filesUnder(far.dataDir)]) expect(readFileSync(file, "utf8")).not.toContain("plan-4f2a");
    await Bun.sleep(300);
    expect(fakeClaudeCalls(far.bin)).toHaveLength(RUNS);
  });

  test("a machine without Claude Code says so, as this one would", async () => {
    const far = await world({ claude: null });
    const near = await world();
    expect(await near.readOf(await link(near, far))).toEqual({ state: "not_installed", tool: "claude" });
  });

  test("an older machine, which still reads through claude-swap, needs an update when it has none or its read fails: not Claude Code", async () => {
    let sends: () => Response = () => Response.json({ state: "not_installed" });
    const near = await world({ linkedTo: standInDoor(() => sends()) });
    await onlineMachine(near);
    expect(await near.readOf(FAR)).toEqual({ state: "needs_update" });
    sends = () => Response.json({ state: "failed", reason: "timed_out" });
    expect(await near.readOf(FAR)).toEqual({ state: "needs_update" });
  });

  test("a machine that is gone is offline, at once, and this machine's read goes on", async () => {
    const far = await world();
    const near = await world();
    const machine = await link(near, far);
    await onlineMachine(near);
    servers.find((server) => server.port === Number(new URL(far.base).port))!.stop();
    await waitFor("the line to drop", async () => {
      const { machines } = (await (await fetch(`${near.base}/api/inbox/machines`)).json()) as { machines: { self: boolean; state: string }[] };
      return machines.find((m) => !m.self)?.state === "offline";
    });
    const started = Date.now();
    expect(await near.readOf(machine)).toEqual({ state: "offline" });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(listed(await near.read())).toHaveLength(3);
  });

  test("a hung door holds up only itself, whether it stalls before its answer or inside it, and is not asleep while its line stays up", async () => {
    // Past the line's own silence limit, so a machine truly asleep has lost its line by the end of the wait.
    expect(INBOX_MACHINE_ACCOUNTS_WAIT_MS).toBeGreaterThan(PEER_LINK_TIMINGS.silenceMs);
    const stalled = [
      () => new Promise<Response>(() => {}),
      () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"state":')) }), { headers: { "Content-Type": "application/json" } }),
    ];
    for (const answer of stalled) {
      const near = await world({ linkedTo: standInDoor(answer), accountsMs: 300 });
      await onlineMachine(near);
      const reading = near.readOf(FAR);
      expect(listed(await near.read())).toHaveLength(3);
      expect(await reading).toEqual({ state: "unreachable" });
    }
  });

  // A flood that outlived the cap would run to the wait, so the wait is short: this fails on the answer and the time, not on the machine's memory.
  // What the door writes is no measure of what this side read: loopback buffers take megabytes the reader never drains, more on a Linux
  // runner than on a Mac. How much the read itself draws is pinned exactly in inbox-peer-link.test.ts (readCapped).
  // The flood has a bound, 64 times the cap, and yields between chunks: on a Bun before 1.4 a cancel never reaches the door and a
  // synchronous pull buffers without limit, so an unbounded flood ate the machine there instead of failing by name. Where the cancel
  // reaches the door (CI's Bun), it must come before the bound: a read that went on to the end fails here.
  const FLOOD_MAX = 64 * INBOX_MACHINE_ACCOUNTS_MAX_BYTES;
  const cancelReachesDoor = Bun.semver.satisfies(Bun.version, ">=1.4.0");
  for (const status of [200, 401]) {
    test(`a far answer past the cap is a failed read, a ${status} too: read no further, so it ends at once and its door's stream stops`, async () => {
      let sent = 0;
      let stopped = false;
      let ended = false;
      const chunk = new Uint8Array(64 * 1024).fill(32);
      const flood = () =>
        new Response(
          new ReadableStream({
            async pull(controller) {
              await new Promise((done) => setTimeout(done, 0));
              // A pull already waiting when the read cancelled sends nothing more.
              if (stopped) return;
              if (sent >= FLOOD_MAX) {
                ended = true;
                controller.close();
                return;
              }
              sent += chunk.length;
              controller.enqueue(chunk);
            },
            cancel() {
              stopped = true;
            },
          }),
          { status },
        );
      const near = await world({ linkedTo: standInDoor(flood), accountsMs: 3_000 });
      await onlineMachine(near);
      const started = Date.now();
      expect(await near.readOf(FAR)).toEqual({ state: "failed", reason: "bad_output" });
      // Ended by the cap, not the clock: a read that went on would have run to the wait.
      expect(Date.now() - started).toBeLessThan(1_500);
      if (cancelReachesDoor) {
        await waitFor("the door's stream to stop", () => stopped);
        expect(ended).toBe(false);
      } else await waitFor("the door's stream to stop", () => stopped || ended, 20_000);
      const atStop = sent;
      await Bun.sleep(200);
      expect(sent).toBe(atStop);
    });
  }

  test("a far side that revokes this link is never asleep: it says so once, and then it is not linked", async () => {
    let revoked = false;
    const refused = () => Response.json({ code: "device_revoked" }, { status: 401 });
    const near = await world({ linkedTo: standInDoor(() => (revoked ? refused() : Response.json({ state: "not_installed" })), 1, () => (revoked ? refused() : null)) });
    await onlineMachine(near);
    revoked = true;
    expect(await near.readOf(FAR)).toEqual({ state: "unreachable" });
    await waitFor("the link to go", async () => (await fetch(`${near.base}/api/inbox/accounts/${FAR}`)).status === 404);
  });

  test("a real answer's size is well inside the cap, and a field no real answer has is dropped by name", async () => {
    const real = await world();
    expect(JSON.stringify(await real.read()).length * 50).toBeLessThan(INBOX_MACHINE_ACCOUNTS_MAX_BYTES);
    const near = await world({ linkedTo: standInDoor(() => Response.json({ state: "accounts", accounts: [{ number: 1, alias: "x".repeat(5_000), email: "a@fake.test", usageStatus: "ok", active: true }] })) });
    await onlineMachine(near);
    const [row] = listed((await near.readOf(FAR)) as InboxAccountsRead);
    expect(row!.alias).toBeNull();
    expect(row!.email).toBe("a@fake.test");
  });

  test("a far answer's rows stop at 200, far past any real list, so a hostile one can't slow this window", async () => {
    const accounts = Array.from({ length: 5_000 }, (_, i) => ({ number: i + 1, email: `a${i}@fake.test`, usageStatus: "ok" }));
    const near = await world({ linkedTo: standInDoor(() => Response.json({ state: "accounts", accounts })) });
    await onlineMachine(near);
    const rows = listed((await near.readOf(FAR)) as InboxAccountsRead);
    expect(rows).toHaveLength(200);
    expect(rows[0]!.email).toBe("a0@fake.test");
  });

  test("a far side that does not know the route, an older Plannotator, reads as needing an update, with its link still up; so does one too old to link", async () => {
    const older = await world({ linkedTo: standInDoor(() => Response.json({ error: "Not a phone route.", code: "device_route_not_found" }, { status: 404 })) });
    await onlineMachine(older);
    expect(await older.readOf(FAR)).toEqual({ state: "needs_update" });
    const { machines } = (await (await fetch(`${older.base}/api/inbox/machines`)).json()) as { machines: { self: boolean; state: string }[] };
    expect(machines.find((m) => !m.self)?.state).toBe("online");

    const tooOld = await world({ linkedTo: standInDoor(() => Response.json({ state: "not_installed" }), 0) });
    await waitFor("the line to read its version", async () => {
      const { machines } = (await (await fetch(`${tooOld.base}/api/inbox/machines`)).json()) as { machines: { self: boolean; state: string }[] };
      return machines.find((m) => !m.self)?.state === "needs_update";
    });
    expect(await tooOld.readOf(FAR)).toEqual({ state: "needs_update" });
  });

  test("whatever a far door sends: named fields only, a fixed failure; only silence is offline", async () => {
    let sends: () => Response = () => new Response();
    const near = await world({ linkedTo: standInDoor(() => sends()) });
    await onlineMachine(near);

    sends = () =>
      Response.json({
        state: "accounts",
        raw: "kept out",
        accounts: [{ number: 2, login: "0123456789abcdef", usageStatus: "ok" }, { number: 3, login: "a sentence, or an address", usageStatus: "ok" }, { number: 1, email: "a@fake.test", active: true, usageStatus: "ok", accessToken: "sk-ant-x", usage: { accessToken: "sk-ant-x", fiveHour: { pct: 92, accessToken: "sk-ant-x" } } }],
      });
    const read = await near.readOf(FAR);
    const rows = listed(read as InboxAccountsRead);
    expect(rows[2]!.usage!.fiveHour!.pct).toBe(92);
    expect(rows.map((row) => row.login)).toEqual(["0123456789abcdef", undefined, undefined]);
    expect(JSON.stringify(read)).not.toMatch(/sk-ant|kept out|sentence/);

    sends = () => Response.json({ state: "failed", reason: "a sentence from the other side" });
    expect(await near.readOf(FAR)).toEqual({ state: "needs_update" });

    // A machine that answers is awake. A shape this build can't read is a version apart, however the rows came.
    for (const answer of [() => Response.json({ state: "accounts", accounts: [{ number: 1 }, { number: "one" }] }), () => Response.json({ state: "a newer state" })]) {
      sends = answer;
      expect(await near.readOf(FAR)).toEqual({ state: "needs_update" });
    }
    // Anything else it says is no answer to this read.
    for (const status of [401, 403, 404, 500, 502]) {
      sends = () => Response.json({ error: "no" }, { status });
      expect(await near.readOf(FAR)).toEqual({ state: "unreachable" });
    }
    sends = () => new Response("<html>");
    expect(await near.readOf(FAR)).toEqual({ state: "unreachable" });
  });

  test("a machine that is not linked is 404", async () => {
    const w = await world();
    expect((await fetch(`${w.base}/api/inbox/accounts/${FAR}`)).status).toBe(404);
  });

  test("the forward is no way to a linked machine's accounts; the owner reads them from a phone's browser", async () => {
    const far = await world();
    const near = await world({ tailnet: true, claude: null });
    const machine = await link(near, far);
    await onlineMachine(near);
    // The forward passes whatever the far door allows: that way there is no route at all.
    for (const route of ["accounts", "accounts?fresh=1", "acc%6Funts", "%61ccounts"]) {
      const forwarded = await near.through(OWNER, `/api/inbox/m/${machine}/${route}`);
      expect(forwarded.status).toBe(404);
      expect(await forwarded.text()).not.toContain('"alias":"Work"');
    }
    expect(fakeClaudeCalls(far.bin)).toEqual([]);

    const owner = await near.through(OWNER, `/api/inbox/accounts/${machine}`);
    expect(owner.status).toBe(200);
    expect(listed((await owner.json()) as InboxAccountsRead)).toHaveLength(3);
  });

  test("another site gets nothing of a linked machine, and only GET", async () => {
    const far = await world();
    const near = await world({ claude: null });
    const machine = await link(near, far);
    await onlineMachine(near);
    const refused = await fetch(`${near.base}/api/inbox/accounts/${machine}`, { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(refused.status).toBe(403);
    expect((await fetch(`${near.base}/api/inbox/accounts/${machine}`, { method: "POST", body: "{}" })).status).toBe(405);
    expect(fakeClaudeCalls(far.bin)).toEqual([]);
  });

  test("a machine's token reads that machine's own accounts only, never a third's", async () => {
    const third = await world();
    const middle = await world();
    const near = await world({ claude: null });
    const thirdId = await link(middle, third);
    await link(near, middle);
    const headers = { Authorization: `Bearer ${machineToken(near)}` };
    const own = await fetch(`${middle.base}/api/inbox/device/accounts?machine=${thirdId}`, { headers });
    expect(own.status).toBe(200);
    expect(fakeClaudeCalls(middle.bin)).toHaveLength(RUNS);
    expect((await fetch(`${middle.base}/api/inbox/device/accounts/${thirdId}`, { headers })).status).toBe(404);
    expect((await fetch(`${middle.base}/api/inbox/device/m/${thirdId}/accounts`, { headers })).status).toBe(404);
    expect(fakeClaudeCalls(third.bin)).toEqual([]);
  });
});
test.skipIf(process.platform === "win32")("a field Claude Code adds never leaves it: not in the answer, the logs or the data dir", async () => {
  const TOKEN = "sk-ant-oat01-never-shown-4f2a";
  const stdout = fakeClaudeStdout(ANSWERS.main as never)
    .replace('"tokenSource":"claude.ai"', `"tokenSource":"claude.ai","accessToken":"${TOKEN}","organizationUuid":"org-4f2a","email":"a@fake.test"`)
    .replace('"subscription_type":"max"', `"subscription_type":"max","refreshToken":"${TOKEN}"`)
    .replace('"utilization":41', `"utilization":41,"accessToken":"${TOKEN}"`);

  const logged: string[] = [];
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  console.log = console.info = console.warn = console.error = console.debug = capture;
  const captureStream = (chunk: unknown) => {
    logged.push(String(chunk));
    return true;
  };
  process.stdout.write = captureStream as typeof process.stdout.write;
  process.stderr.write = captureStream as typeof process.stderr.write;
  try {
    const w = await world({ claude: { ...ANSWERS, main: { stdout } } });
    const text = await (await w.accounts()).text();
    expect(listed(JSON.parse(text) as InboxAccountsRead)).toHaveLength(3);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("accessToken");
    expect(text).not.toContain("organizationUuid");
    expect(text).not.toContain("@fake.test");
    const files = filesUnder(w.dataDir);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => readFileSync(file, "latin1").includes(TOKEN))).toEqual([]);
  } finally {
    Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
  }
  expect(logged.filter((line) => line.includes(TOKEN))).toEqual([]);
});

test.skipIf(process.platform === "win32")("Antigravity's and OpenCode's usage, here and on a linked machine, whatever the accounts switch says: one run there per ask, and no other way to it", async () => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "-accounts";
  const savedPath = process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "pn-agy-route-")));
  roots.push(bin);
  writeFakeAgy(bin, { stdout: agyUsage([{ name: "Gemini models", buckets: [{ window: "5h", remaining_fraction: 0.6 }] }]) });
  process.env.PLANNOTATOR_TEST_LAUNCH_PATH = `${bin}:/usr/bin:/bin`;
  try {
    const far = await world();
    const near = await world();
    const machine = await link(near, far);
    await onlineMachine(near);
    const expected = { usage: { state: "read", groups: [{ name: "Gemini models", limits: [{ window: "5h", name: null, used_percent: 40, left: null, resets_at: null }] }] } };
    const linked = `${near.base}/api/inbox/accounts/${machine}/antigravity`;
    expect(await (await fetch(linked)).json()).toEqual(expected);
    // Only the far one ran; asked again at once, it serves what it kept.
    expect(fakeAgyCalls(bin)).toEqual(["--version", "usage --json"]);
    expect(await (await fetch(linked)).json()).toEqual(expected);
    expect(await (await fetch(`${far.base}/api/inbox/accounts/antigravity`)).json()).toEqual(expected);
    expect(fakeAgyCalls(bin)).toHaveLength(2);

    writeFakeOpenCode(bin, { budgets: [openCodeBudget()] });
    const budgets = [{ shared: true, covers: null, per_model: false, limit: 50, spent: 32, resets_at: "2099-11-05T12:00:00.000Z" }];
    expect(await (await fetch(`${near.base}/api/inbox/accounts/${machine}/opencode`)).json()).toEqual({ usage: { state: "signed_in", go: false, limits: [], budgets, read_at: expect.any(String) } });

    for (const url of [linked, `${near.base}/api/inbox/accounts/antigravity`, `${near.base}/api/inbox/accounts/${machine}/opencode`]) {
      expect((await fetch(url, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
      expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(405);
    }
    for (const route of ["accounts-antigravity", "accounts-opencode"]) expect((await fetch(`${near.base}/api/inbox/m/${machine}/${route}`)).status).toBe(404);
    expect((await fetch(`${near.base}/api/inbox/accounts/ibx_01K00000000000000000000009/antigravity`)).status).toBe(404);
    const older = await world({ linkedTo: standInDoor(() => Response.json({})) });
    await onlineMachine(older);
    expect(await (await fetch(`${older.base}/api/inbox/accounts/${FAR}/antigravity`)).json()).toEqual({ usage: { state: "needs_update" } });
    expect(fakeAgyCalls(bin)).toHaveLength(2);
  } finally {
    if (savedPath === undefined) delete process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
    else process.env.PLANNOTATOR_TEST_LAUNCH_PATH = savedPath;
  }
});

test.skipIf(process.platform === "win32")("there is no switch route any more: not here, not through a phone's or a machine's door, not through the forward", async () => {
  const far = await world({ phones: true });
  const near = await world({ tailnet: true, claude: null });
  const machine = await link(near, far);
  await onlineMachine(near);
  const body = JSON.stringify({ number: 1, email: null, organizationName: null });
  for (const method of ["POST", "GET", "PUT"]) expect((await fetch(`${far.base}/api/inbox/accounts/switch`, { method, ...(method === "GET" ? {} : { body }) })).status).toBe(404);
  const door = await fetch(`${far.base}/api/inbox/device/accounts/switch`, { method: "POST", headers: { Authorization: `Bearer ${machineToken(near)}`, "Content-Type": "application/json" }, body });
  expect(door.status).toBe(404);
  for (const route of ["accounts/switch", "%61ccounts/switch"]) expect((await fetch(`${near.base}/api/inbox/m/${machine}/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body })).status).toBe(404);
  expect(fakeClaudeCalls(far.bin)).toEqual([]);
});

describe.skipIf(process.platform === "win32")("Add and Remove on a linked machine's row (experimental.accounts)", () => {
  const savedExperimental = process.env.PLANNOTATOR_EXPERIMENTAL;
  afterEach(() => {
    if (savedExperimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
    else process.env.PLANNOTATOR_EXPERIMENTAL = savedExperimental;
  });

  /** A fake `claude` in that machine's folder: its sign-in saves `uuid` at once, its sign-out logs and exits 0. */
  const fakeClaude = (bin: string, uuid: string) => {
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\nprintf "%s %s|%s\\n" "$1" "$2" "$CLAUDE_CONFIG_DIR" >> "${bin}/claude.log"\nif [ "$1 $2" = "auth login" ]; then echo "visit: https://claude.ai/oauth/authorize?stand-in"; printf '{"oauthAccount":{"accountUuid":"${uuid}"}}' > "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0; fi\nexit 0\n`,
      { mode: 0o755 },
    );
    return () => readFileSync(join(bin, "claude.log"), "utf8").trim().split("\n");
  };

  test("Add, its progress and Remove run on that machine, in its folder; this machine runs nothing", async () => {
    process.env.PLANNOTATOR_EXPERIMENTAL = "accounts";
    const far = await world({ claude: null });
    const near = await world({ claude: null });
    const farCalls = fakeClaude(far.bin, "far-account");
    const machine = await link(near, far);
    const base = `${near.base}/api/inbox/accounts/${machine}/claude`;
    const send = (path: string, method: string, body: unknown) => fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const added = (await (await send("", "POST", { name: "Mini work" })).json()) as { id: string; state: string; url: string };
    expect(added).toEqual({ id: expect.stringMatching(/^mini-work-[0-9a-f]{8}$/), state: "signing_in", url: "https://claude.ai/oauth/authorize?stand-in", code: true });
    await waitFor("the far sign-in to finish", async () => ((await (await fetch(`${base}/${added.id}`)).json()) as { state: string }).state === "done");
    expect(JSON.parse(readFileSync(join(far.dataDir, "inbox", "accounts.json"), "utf8")).claude.at(-1)).toEqual({ id: added.id, name: "Mini work", addedAt: expect.any(String) });
    // The far row, read from here, carries the id Remove takes.
    const row = listed((await near.readOf(machine, "?fresh=1")) as InboxAccountsRead).find((account) => account.alias === "Mini work");
    expect(row?.id).toBe(added.id);

    expect(await (await send(`/${added.id}`, "DELETE", {})).json()).toEqual({ state: "removed" });
    const farDir = join(far.dataDir, "accounts", "claude", added.id);
    expect(farCalls().filter((call) => call.startsWith("auth "))).toEqual([`auth login|${farDir}`, `auth logout|${farDir}`]);
    expect(readdirSync(join(far.dataDir, "accounts", "claude")).sort()).toEqual(["spare", "work"]);
    expect(readdirSync(join(near.dataDir, "accounts", "claude")).sort()).toEqual(["spare", "work"]);
    expect((await send("", "POST", { name: "" })).status).toBe(422);
    // Only through `accountStepOf`: the window's generic forward never reaches these door routes.
    expect((await fetch(`${near.base}/api/inbox/m/${machine}/accounts-claude-add`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Work" }) })).status).toBe(404);
    expect((await fetch(`${near.base}/api/inbox/m/${machine}/accounts-claude?id=${added.id}`)).status).toBe(404);
    expect(farCalls().filter((call) => call.startsWith("auth "))).toHaveLength(2);
  });

  test("Codex's the same way, with the code to type; off, its routes are not there; an answer this build can't read needs an update", async () => {
    process.env.PLANNOTATOR_EXPERIMENTAL = "accounts";
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-codex-")));
    roots.push(root);
    const codex = installFakeCodexAccounts(root);
    const far = await world({ claude: null, codexBin: codex.bin });
    const near = await world({ claude: null });
    const machine = await link(near, far);
    const base = `${near.base}/api/inbox/accounts/${machine}/codex`;
    const send = (path: string, method: string, body: unknown) => fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const read = async () => ((await (await fetch(base)).json()) as InboxCodexAccountsRead).accounts.map((row) => [row.number, row.name, row.id ?? null]);

    const added = (await (await send("", "POST", { name: "Mini work" })).json()) as { id: string };
    expect(added).toEqual({ id: expect.stringMatching(/^mini-work-[0-9a-f]{8}$/), state: "signing_in", url: "https://auth.openai.test/codex/device", code: false, userCode: "ABCD-12345" } as never);
    codex.approve({ email: "far@fake.test", userId: "user-far", used: [3, 4] });
    await waitFor("the far sign-in to finish", async () => ((await (await fetch(`${base}/${added.id}`)).json()) as { state: string }).state === "done");
    expect(await read()).toEqual([[1, "Main", null], [2, "Mini work", added.id]]);
    expect(await (await fetch(base)).text()).not.toContain("fake.test");
    process.env.PLANNOTATOR_EXPERIMENTAL = "-accounts";
    // Off on both: Main alone, as before there were several, and the added account's routes are not there.
    expect(await read()).toEqual([[1, "Main", null]]);
    expect((await fetch(`${far.base}/api/inbox/device/accounts-codex-sign-in?id=${added.id}`, { headers: { Authorization: `Bearer ${machineToken(near)}` } })).status).toBe(404);
    const before = codex.calls().length;
    expect((await send(`/${added.id}`, "DELETE", {})).status).toBe(404);
    expect(codex.calls()).toHaveLength(before);
    process.env.PLANNOTATOR_EXPERIMENTAL = "accounts";
    expect((await send("/x/code", "POST", { code: "x" })).status).toBe(404);
    expect(await (await send(`/${added.id}`, "DELETE", {})).json()).toEqual({ state: "removed" });
    expect(await read()).toEqual([[1, "Main", null]]);
    expect(existsSync(join(near.dataDir, "accounts", "codex"))).toBe(false);
    expect((await fetch(`${near.base}/api/inbox/m/${machine}/accounts-codex`)).status).toBe(404);
    expect((await fetch(base, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);

    expect(parsePeerCodexAccounts({ state: "accounts", accounts: [{ number: 1, name: "Main", token: "kept out", account: { state: "signed_in", kind: "chatgpt", plan: "ChatGPT Pro", email: "kept out", limits: [{ used_percent: 5, window_mins: 300, resets_at: null, x: "kept out" }] } }] })).toEqual({
      state: "accounts",
      accounts: [{ number: 1, name: "Main", account: { state: "signed_in", kind: "chatgpt", plan: "ChatGPT Pro", limits: [{ used_percent: 5, window_mins: 300, resets_at: null }] } }],
    });
    expect(parsePeerCodexAccounts({ state: "accounts", accounts: [{ number: 1, name: "Main", account: { state: "a newer state" } }] })).toEqual({ state: "needs_update" });
  });

  test("a far machine without the routes (older, or its switch off) needs an update; one not linked is 404", async () => {
    process.env.PLANNOTATOR_EXPERIMENTAL = "accounts";
    const older = await world({ claude: null, linkedTo: standInDoor(() => Response.json({ error: "Not a phone route.", code: "device_route_not_found" }, { status: 404 })) });
    await onlineMachine(older);
    const add = (machine: string) => fetch(`${older.base}/api/inbox/accounts/${machine}/claude`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Work" }) });
    expect(await (await add(FAR)).json()).toEqual({ state: "needs_update" });
    expect((await add("ibx_01K00000000000000000000009")).status).toBe(404);
  });
});

/** A fake `claude` alone on the PATH: `auth login` saves `work-account` in its folder; `auth logout` signs it out. Each run is logged. */
function addWorld() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-acct-routes-")));
  roots.push(root);
  const bin = join(root, "bin");
  const home = join(root, "home");
  const dataDir = join(root, "data");
  for (const dir of [bin, home, dataDir]) mkdirSync(dir);
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
printf "%s %s\\n" "$1" "$2" >> '${bin}/calls.log'
case "$1 $2" in
  "auth login") echo "https://claude.ai/oauth/authorize?stand-in"; printf '{"oauthAccount":{"accountUuid":"work-account"}}' > "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0 ;;
  "auth logout") /bin/rm -f "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0 ;;
esac
exit 2
`,
    { mode: 0o755 },
  );
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin } });
  const calls = () => (existsSync(join(bin, "calls.log")) ? readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n") : []);
  return { dataDir, environment, calls };
}

describe("Add and Remove's routes (experimental.accounts)", () => {
  const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  const savedExperimental = process.env.PLANNOTATOR_EXPERIMENTAL;
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
    if (savedExperimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
    else process.env.PLANNOTATOR_EXPERIMENTAL = savedExperimental;
  });

  test("absent while the switch is off; on, Add then Remove, and the read lists the account with its id in between", async () => {
    const t = addWorld();
    process.env.PLANNOTATOR_DATA_DIR = t.dataDir;
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    const server = await startInboxServer({ dataDir: t.dataDir, binaryPath: null, version: "dev", agentEnvironment: t.environment, accounts: { cacheMs: 0 } });
    stops.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}/api/inbox/accounts`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/claude", { name: "Work" })).status).toBe(404);
    expect(t.calls()).toEqual([]);
    writeFileSync(join(t.dataDir, "config.json"), JSON.stringify({ experimental: { accounts: true } }));
    expect((await post("/claude", { name: "" })).status).toBe(422);
    const crossSite = await fetch(base + "/claude", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://elsewhere.example" }, body: JSON.stringify({ name: "Work" }) });
    expect(crossSite.status).toBe(403);
    expect((await post("/claude", { name: "Work", serverSession: "an-earlier-inbox" })).status).toBe(409);
    expect(t.calls()).toEqual([]);
    const added = (await (await post("/claude", { name: "Work" })).json()) as { id: string };
    let state = "";
    for (let i = 0; i < 100 && state !== "done"; i++) {
      state = ((await (await fetch(`${base}/claude/${added.id}`)).json()) as { state: string }).state;
      if (state !== "done") await Bun.sleep(20);
    }
    expect(state).toBe("done");
    // The read has no usage answer from this fake; it only needs to list the row with its id.
    const read = (await (await fetch(`${base}?fresh=1`)).json()) as { accounts: { alias: string; id?: string }[] };
    expect(read.accounts.map((a) => [a.alias, a.id ?? null])).toEqual([
      ["Main", null],
      ["Work", added.id],
    ]);
    const removed = await fetch(`${base}/claude/${added.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(await removed.json()).toEqual({ state: "removed" });
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([]);
  });

  test("Settings → Experimental → Several accounts: the settings say it, and turning it on there opens Add and Remove", async () => {
    const t = addWorld();
    process.env.PLANNOTATOR_DATA_DIR = t.dataDir;
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    const server = await startInboxServer({ dataDir: t.dataDir, binaryPath: null, version: "dev", agentEnvironment: t.environment, accounts: { cacheMs: 0 } });
    stops.push(() => server.stop());
    const api = `http://127.0.0.1:${server.port}/api/inbox`;
    const post = (path: string, body: unknown) => fetch(api + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const switchOf = async () => ((await (await fetch(`${api}/settings`)).json()) as { experimental?: { accounts?: unknown } }).experimental?.accounts;
    expect(await switchOf()).toEqual({ on: false, env: null });
    expect((await post("/settings", { experimental: { accounts: true } })).status).toBe(200);
    expect(await switchOf()).toEqual({ on: true, env: null });
    expect((await post("/accounts/claude", { name: "" })).status).toBe(422);
  });
});

test.skipIf(process.platform === "win32")("a banked Codex reset, here and on a linked machine: used only by a press in a window, on the machine whose account it is", async () => {
  const savedPath = process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-codex-reset-route-")));
  roots.push(root);
  const fake = installFakeCodexLaunch(join(root, "codex"), { resets: [4_070_908_800, 4_070_908_800] });
  process.env.PLANNOTATOR_TEST_LAUNCH_PATH = `${fake.bin}:/usr/bin:/bin`;
  const consumed = () => fake.rpc("account/rateLimitResetCredit/consume").length;
  try {
    const far = await world();
    const near = await world();
    for (const { dataDir } of [far, near]) {
      mkdirSync(join(dataDir, "agents-home", ".codex"), { recursive: true });
      writeFileSync(join(dataDir, "agents-home", ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
    }
    const machine = await link(near, far);
    await onlineMachine(near);
    expect(await (await fetch(`${near.base}/api/inbox/accounts/${machine}/codex`)).json()).toMatchObject({ state: "accounts", accounts: [{ number: 1, name: "Main", account: { state: "signed_in", resets: { available: 2 } } }] });

    const { serverSession } = (await (await fetch(`${near.base}/api/inbox/health`)).json()) as { serverSession: string };
    const url = (on: string | null) => `${near.base}/api/inbox/accounts${on ? `/${on}` : ""}/codex-reset`;
    const post = (to: string, body: object, headers: Record<string, string> = {}) => fetch(to, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const inWindow = { Origin: near.base };
    // An agent's bare call, with the session read or not, another site, and the linked machine's door without a window's word.
    for (const on of [null, machine]) {
      expect((await post(url(on), { seen: 2 })).status).toBe(403);
      expect((await post(url(on), { seen: 2, serverSession })).status).toBe(403);
      expect((await post(url(on), { seen: 2, serverSession }, { Origin: "https://elsewhere.example" })).status).toBe(403);
    }
    const token = { Authorization: `Bearer ${machineToken(near)}` };
    expect((await post(`${far.base}/api/inbox/device/accounts-codex-reset`, { seen: 2 }, token)).status).toBe(403);
    expect((await post(`${near.base}/api/inbox/m/${machine}/accounts-codex-reset`, { seen: 2, serverSession }, inWindow)).status).toBe(404);
    expect(consumed()).toBe(0);

    const pressed = await post(url(machine), { seen: 2, serverSession }, inWindow);
    expect(await pressed.json()).toMatchObject({ outcome: "reset", account: { limits: [{ used_percent: 0 }, { used_percent: 0 }], resets: { available: 1 } } });
    // Asked by the far machine alone, and its press on the old count uses no second.
    expect(existsSync(join(far.dataDir, "inbox", "codex-resets"))).toBe(true);
    expect(existsSync(join(near.dataDir, "inbox", "codex-resets"))).toBe(false);
    expect(await (await post(url(machine), { seen: 2, serverSession }, inWindow)).json()).toMatchObject({ outcome: "changed" });
    expect(consumed()).toBe(1);

    const older = await world({ linkedTo: standInDoor(() => Response.json({})) });
    await onlineMachine(older);
    expect(await (await fetch(`${older.base}/api/inbox/accounts/${FAR}/codex`)).json()).toEqual({ state: "needs_update" });
  } finally {
    fake.endAll();
    if (savedPath === undefined) delete process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
    else process.env.PLANNOTATOR_TEST_LAUNCH_PATH = savedPath;
  }
}, 40_000);
