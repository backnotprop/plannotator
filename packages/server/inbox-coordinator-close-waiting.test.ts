/**
 * A coordinator's `close` of a thread whose agent only waits on the person's answer, on a real Inbox with a stand-in
 * launch host (docs/agent-guides/inbox-coordinator.md). What regresses: an idle agent left running because its question
 * is open, or one closed that the person's answer would not start again.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

type Json = Record<string, any>;

test("a launched agent that only waits on the person's answer is closed by its Stop, and their answer starts the same session again", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-close-waiting-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [dataDir, folder] = [join(root, "data"), join(root, "ledger")];
  for (const dir of [dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  for (const [name, value] of [["PLANNOTATOR_DATA_DIR", dataDir], ["PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9"], ["PLANNOTATOR_TEST_SANDBOX", "1"]] as const) {
    const before = process.env[name];
    process.env[name] = value;
    cleanup.push(() => void (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  const fake = fakeLaunchHost({ reportsEnd: true });
  const ended: number[] = [];
  const server = await startInboxServer({
    dataDir, binaryPath: null, phones: false, coordinator: true, launchHosts: () => [fake.host], readProjectRepo: async () => null,
    agentClose: { listing: async () => "", endProcess: (pid) => (ended.push(pid), true), typedAt: async () => null },
  });
  cleanup.push(() => server.stop());
  const at = `http://127.0.0.1:${server.port}`;
  const local = { Origin: at, "Sec-Fetch-Site": "same-origin" };
  const post = async (path: string, body: Json, headers: Record<string, string> = local) => {
    const res = await fetch(`${at}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as Json };
  };
  const coordinator = "ses-coord";
  const poll = async (session: string) => {
    const bridge = { Authorization: `Bearer ${server.token}` };
    const { json } = await post(INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: folder, waitMs: 0, tags: true, busy: false }, bridge);
    for (const { id } of json.commands as { id: string }[]) await post(INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", type: "delivered", id }, bridge);
  };
  const command = (body: Json) => post("/api/inbox/coordinator", { by: { host: "claude-code", session: coordinator }, ...body });

  const { store } = server;
  const project = store.ensureProject({ name: "ledger", root: folder });
  await poll(coordinator);
  const chat = store.startPersonThread({ project_id: project.id, body: "Keep the release moving.", to: { host: "claude-code", session: coordinator }, idempotency_key: coordinator }).message;
  await poll(coordinator);
  expect((await post("/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: chat.id, name: "Release week" })).status).toBeLessThan(300);
  await poll(coordinator);

  const sent = await post("/api/inbox/messages", { serverSession: server.serverSession, to: { launch: { agent: FAKE, project_id: project.id } }, body: "Fix the rounding.", idempotency_key: "00000000-0000-4000-8000-000000000001" });
  const thread = sent.json.message.id as string;
  const session = await until("the launched session", () => store.message(thread)?.launch?.session);
  fake.poll(session, false, Date.now());
  store.recordDelivery(thread, { host: FAKE, session });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::", reply_to: thread, wakes: true });
  expect((await command({ verb: "adopt", thread })).status).toBe(200);

  const closed = await command({ verb: "close", thread });
  expect(closed.json.error).toBeUndefined();
  expect(closed.json.json).toMatchObject({ thread, closed: true });
  expect(fake.calls).toContain("stop f1");
  expect(ended).toEqual([]);

  // Their answer starts the same session again.
  expect((await post(`/api/inbox/messages/${thread}/reply`, { serverSession: server.serverSession, idempotency_key: "k1", words: "Half up." })).status).toBe(200);
  await until("the same session resumed", () => fake.calls.includes("resume f1"));
  expect(fake.calls.filter((call) => call.startsWith("start "))).toHaveLength(1);
}, 30_000);
