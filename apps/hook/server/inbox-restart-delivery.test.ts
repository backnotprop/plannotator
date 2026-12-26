/**
 * The Inbox restarts while a reply is on its way to an agent it started: two real processes of the CLI, one after the
 * other on one store, against the fake `codex` (tests/helpers/fake-codex-launch.ts). The old process writes down what
 * became of the delivery before it ends (`inbox restart`) or starts the next one (the window's Restart, an update). One
 * that is killed cannot: the next Inbox looks for the reply in the thread, and sends it when it is not there. Either way
 * each reply arrives once, in order.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPidAlive } from "@plannotator/shared/inbox/registry";
import { installFakeCodexLaunch, type FakeCodexLaunch } from "../../../tests/helpers/fake-codex-launch";
import { createInboxWorld, destroyInboxWorld, registry, removeStubbedHtml, signalInbox, stubBuiltHtml, waitFor, worldEnv, type InboxWorld } from "../../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

let stubs: string[] = [];
const worlds: { w: InboxWorld; codex: FakeCodexLaunch }[] = [];

beforeAll(() => {
  stubs = stubBuiltHtml();
});
afterAll(async () => {
  for (const { w, codex } of worlds) {
    codex.endAll();
    await destroyInboxWorld(w);
  }
  removeStubbedHtml(stubs);
});

function world(name: string) {
  const w = createInboxWorld("plannotator-restart-delivery-", name, "restart-delivery");
  const codex = installFakeCodexLaunch(join(w.root, "codex"), { turnMs: 50 });
  worlds.push({ w, codex });
  const home = join(w.dataDir, "agents-home", ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const env = {
    ...(process.env as Record<string, string>),
    ...worldEnv(w),
    PATH: `${codex.bin}:${w.path}`,
    PLANNOTATOR_TEST_SANDBOX: w.root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${codex.bin}:/usr/bin:/bin`,
    PLANNOTATOR_UPDATE_CHECK: "0",
    PLANNOTATOR_INBOX_NOTES: "0",
    NO_ANON_PING: "1",
  };
  const cli = async (...args: string[]) => {
    const run = Bun.spawn([join(w.bin, "plannotator"), "inbox", ...args], { env, cwd: w.root, stdout: "ignore", stderr: "pipe" });
    const said = await new Response(run.stderr).text();
    if ((await run.exited) !== 0) throw new Error(`inbox ${args.join(" ")}: ${said}`);
  };
  const base = () => `http://127.0.0.1:${registry(w).port}`;
  const post = async (path: string, body: Json): Promise<Json> => {
    const { serverSession } = (await (await fetch(`${base()}/api/inbox/health`)).json()) as Json;
    const response = await fetch(`${base()}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base() }, body: JSON.stringify({ serverSession, ...body }) });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as Json;
  };
  return { w, codex, cli, post };
}

type World = ReturnType<typeof world>;
const killed = async (t: World) => {
  const { pid } = registry(t.w);
  await signalInbox(t.w, "SIGKILL");
  await waitFor("it died", () => !isPidAlive(pid));
  await t.cli("--background");
};
const cases: { name: string; restart: (t: World) => Promise<unknown>; reached?: true }[] = [
  { name: "the window's Restart", restart: (t) => t.post("/api/inbox/restart", {}) },
  { name: "plannotator inbox restart", restart: (t) => t.cli("restart") },
  { name: "killed (kill -9)", restart: killed },
  { name: "killed once Codex had the reply and before it answered", restart: killed, reached: true },
];

for (const { name, restart, reached } of cases) {
  test(`${name}, a reply on its way: it and the one after it arrive once, in order`, async () => {
    const t = world(name.replace(/\W+/g, "-"));
    const claims = join(t.w.dataDir, "inbox", "codex-queue");
    const arrived = () => t.codex.turnTexts().flatMap((text) => ["First reply.", "Second reply."].filter((words) => text.includes(words)));
    await t.cli("--background");
    const { message } = await t.post("/api/inbox/messages", { to: { launch: { agent: "codex", scratch: true } }, body: "Start here.", thread_name: "Ledger", idempotency_key: "start" });
    await waitFor("the agent's first turn", () => t.codex.turnTexts().length === 1);
    // After this one its agent runs no more: a reply starts it again.
    await t.cli("restart");

    t.codex.set({ turnMs: 50, ...(reached ? { hangTurn: true } : { hangResume: true }) });
    await t.post(`/api/inbox/messages/${message.id}/reply`, { words: "First reply.", idempotency_key: "first" });
    await waitFor("the first reply on its way", () => (reached ? arrived().length > 0 : t.codex.rpc("thread/resume").length > 0) && existsSync(claims) && readdirSync(claims).length > 0);
    await t.post(`/api/inbox/messages/${message.id}/reply`, { words: "Second reply.", idempotency_key: "second" });
    // Its Codex takes a moment to end, longer than the next Inbox takes to start.
    t.codex.set({ turnMs: 50, exitMs: 1_800 });
    const old = registry(t.w).pid;
    await restart(t);
    await waitFor("the next Inbox", () => registry(t.w).pid !== old && !isPidAlive(old));

    await waitFor("both replies", () => arrived().length >= 2, 30_000);
    await Bun.sleep(1_000);
    expect(arrived()).toEqual(["First reply.", "Second reply."]);
  }, 90_000);
}
