/**
 * Codex that a person has only inside the ChatGPT (or Codex) app, with no `codex` on PATH: setup connects it with the
 * app's own CLI, a Codex thread a reply reaches stays listed, and the Codex wake's first look waits until the Inbox has
 * its wake. Fake CLIs in a scratch home (tests/helpers/fake-agents.ts); the real Codex is never run.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { withCodexCli } from "@plannotator/shared/codex-cli";
import { connectInboxAgents, createAgentEnvironmentFor, readCodexEntry, type AgentEnvironment } from "./inbox-agents";
import { codexReachable } from "./inbox-codex-reachable";
import { createInboxCodexWake, type InboxCodexWake } from "./inbox-codex-wake";
import { createInboxLiveSessions, INBOX_WAKE_ONLY_LIVE_MS } from "./inbox-sessions";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const DAY = 24 * 60 * 60_000;

const SELF = ["/opt/plannotator/bin/plannotator"];
const THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const CHATGPT_CLI = ["Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"];

const fakes: FakeAgents[] = [];
const wakes: InboxCodexWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.stop();
  for (const fake of fakes.splice(0)) fake.remove();
});

/** A fake `codex` only inside the ChatGPT app in the scratch home; PATH holds no `codex`. */
function chatgptOnly() {
  const fake = createFakeAgents("plannotator-codex-app-");
  fakes.push(fake);
  fake.install("codex");
  const cli = join(fake.home, ...CHATGPT_CLI);
  mkdirSync(dirname(cli), { recursive: true });
  copyFileSync(join(fake.bin, "codex"), cli);
  chmodSync(cli, 0o755);
  const env = { ...fake.env, PATH: "/usr/bin:/bin" };
  return { fake, cli, environment: createAgentEnvironmentFor({ platform: "darwin", homeDir: fake.home, env }) };
}

test("Codex only in the ChatGPT app: setup finds it and connects it with the app's own `codex mcp add`", async () => {
  const { fake, cli, environment } = chatgptOnly();
  expect(environment.which("codex")).toBe(cli);
  const dataDir = join(fake.root, "data");
  const report = await connectInboxAgents({ dataDir, selfCommand: SELF, environment });
  expect(report.added).toContain("codex");
  expect(fake.calls().filter((call) => call.args[0] === "mcp")).toEqual([{ name: "codex", args: ["mcp", "add", "plannotator-inbox", "--", ...SELF, "inbox", "mcp"] }]);
  expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "ours", argv: [...SELF, "inbox", "mcp"] });
  // A `codex` on PATH is the one the person uses: it comes first.
  expect(createAgentEnvironmentFor({ platform: "darwin", homeDir: fake.home, env: fake.env }).which("codex")).toBe(join(fake.bin, "codex"));
});

test("the wake's first look waits until its caller has the wake: a reply left from before a start still goes in", async () => {
  const { fake, environment } = chatgptOnly();
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: THREAD, name: "Codex" };
  const asked = store.sendMessage({ project_id: project.id, author, body: "Ship it?", wakes: true }).message;
  store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" });
  const went: string[] = [];
  // As the Inbox's callbacks do (its live sessions ask the wake how a session stands): they name the wake itself.
  const wake: InboxCodexWake = createInboxCodexWake({
    store,
    environment,
    commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "" }),
    hold: (session) => wake.status(session) === "dead",
    deliver: async (_session, _text, item) => {
      went.push(store.message(item!)!.body);
      return "delivered";
    },
    launched: () => true,
    extraClis: [],
    log: () => {},
  });
  wakes.push(wake);
  for (const end = Date.now() + 5_000; went.length === 0 && Date.now() < end; ) await Bun.sleep(10);
  expect(went).toEqual(["Yes."]);
});

test("a Codex thread a reply reaches stays live past the hour and is listed at start, its threads archived too; with no CLI it is not", async () => {
  const { fake } = chatgptOnly();
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const root = join(fake.root, "ledger");
  const project = store.ensureProject({ name: "ledger", root });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: THREAD, name: "Codex" };
  const asked = store.sendMessage({ project_id: project.id, author, body: "Ship it?", wakes: true }).message;
  let cli: { path: string; version: string } | null = { path: "/x/codex", version: "0.160.0" };
  const reach = codexReachable(store, { knownCli: () => cli, status: (session) => (session === THREAD ? "alive" : null) });
  const clock = { t: Date.now() + 3 * INBOX_WAKE_ONLY_LIVE_MS };
  const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async (path) => path, now: () => clock.t, wakeOnlyHeld: (session) => reach.holds(session) });
  const listed = () => live.allLive().map((one) => one.session);

  // At start: listed from its open thread, last heard when it last wrote (hours ago), and live.
  for (const [session, said] of reach.sessions()) await live.seenWakeOnly(session, "codex", said.root, { at: said.at });
  expect(listed()).toEqual([THREAD]);
  expect(live.allLive()[0]!.lastSeen).toBe(Date.parse(asked.created_at));

  cli = null;
  expect(listed()).toEqual([]);
  cli = { path: "/x/codex", version: "0.160.0" };
  // Done (or Tidy) archives the thread, not the Codex thread: a reply still reaches it, so it stays listed, and an
  // Inbox started after that lists it too. It used to read as ended until it next wrote.
  store.resolveThread(asked.id, true, "person");
  expect(listed()).toEqual([THREAD]);
  const restarted = createInboxLiveSessions({ store, serverSession: "srv2", resolveRoot: async (path) => path, now: () => clock.t, wakeOnlyHeld: (session) => reach.holds(session) });
  for (const [session, said] of reach.sessions()) await restarted.seenWakeOnly(session, "codex", said.root, { at: said.at });
  expect(restarted.allLive().map((one) => one.session)).toEqual([THREAD]);
});

test("a linked computer's Codex that wrote in a thread here is not listed at start as this computer's own", async () => {
  const { fake } = chatgptOnly();
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const project = store.ensureProject({ name: "ledger", root: join(fake.root, "ledger") });
  const there = "019a7c00-0000-7000-8000-0000000000b1";
  const said = (session: string, machine?: string) =>
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session, name: "Codex", ...(machine ? { machine } : {}) }, body: "Ship it?", wakes: true });
  said(THREAD);
  said(there, "mach_laptop");
  const reach = codexReachable(store, { knownCli: () => ({ path: "/x/codex", version: "0.160.0" }), status: () => "alive" });
  expect([...reach.sessions().keys()]).toEqual([THREAD]);
  expect([reach.holds(THREAD), reach.holds(there)]).toEqual([true, false]);
});

test("a Codex thread quiet for over a week is not listed, still takes replies, and a word there lists it again", async () => {
  const { fake } = chatgptOnly();
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const root = join(fake.root, "ledger");
  const project = store.ensureProject({ name: "ledger", root });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: THREAD, name: "Codex" };
  const asked = store.sendMessage({ project_id: project.id, author, body: "Ship it?", wakes: true }).message;
  const clock = { t: Date.parse(asked.created_at) + 9 * DAY };
  const reach = codexReachable(store, { knownCli: () => ({ path: "/x/codex", version: "0.160.0" }), status: (session) => (session === THREAD ? "alive" : null) }, () => clock.t);
  const live = createInboxLiveSessions({
    store,
    serverSession: "srv",
    resolveRoot: async (path) => path,
    now: () => clock.t,
    wakeOnlyHeld: (session) => reach.holds(session),
    wakeOnlyStatus: (session) => (session === THREAD ? "alive" : null),
  });
  const listed = () => live.allLive().map((one) => one.session);
  // At start it is known (so a later word lists it) but not listed, and not in the Agents section as ended.
  for (const [session, said] of reach.sessions()) await live.seenWakeOnly(session, "codex", said.root, { at: said.at });
  expect(listed()).toEqual([]);
  expect(live.agentSessions(clock.t - 7 * DAY).map((one) => one.session)).toEqual([]);
  // Its thread still says a reply reaches it: connected, not ended.
  expect(live.connectionOf(THREAD)).not.toBeNull();
  // The person writes there: listed again.
  store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" });
  clock.t = Date.now() + 60_000;
  expect(listed()).toEqual([THREAD]);
});

test("a removed Codex CLI stops listing its threads: a stale answer is looked at again in the background, once for all", async () => {
  const { cli, environment } = chatgptOnly();
  const store = InboxStore.open(join(dirname(dirname(cli)), "inbox-data"));
  const probes: string[][] = [];
  const counted: AgentEnvironment = { ...environment, run: (argv, options) => (probes.push(argv), environment.run(argv, options)) };
  const clock = { t: Date.now() };
  const wake = createInboxCodexWake({
    store,
    environment: counted,
    commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "" }),
    hold: () => false,
    deliver: async () => "delivered",
    launched: () => true,
    now: () => clock.t,
    log: () => {},
  });
  wakes.push(wake);
  expect((await wake.cli())?.path).toBe(cli);
  const before = probes.length;
  renameSync(cli, `${cli}-gone`);
  clock.t += 5 * 60_000 + 1;
  // Many sessions read it at once: the old answer now, one probe behind it.
  for (let i = 0; i < 20; i += 1) expect(wake.knownCli()?.path).toBe(cli);
  for (const end = Date.now() + 5_000; wake.knownCli() !== null && Date.now() < end; ) await Bun.sleep(10);
  expect(wake.knownCli()).toBeNull();
  expect(probes.length - before).toBeLessThanOrEqual(1);
});

test("a review's Codex job runs the ChatGPT app's own CLI when no `codex` is on PATH", () => {
  const { fake, cli } = chatgptOnly();
  expect(withCodexCli(["codex", "exec", "-"], () => null, "darwin", fake.home)).toEqual([cli, "exec", "-"]);
  expect(withCodexCli(["codex", "exec"], () => "/usr/local/bin/codex", "darwin", fake.home)).toEqual(["codex", "exec"]);
});
