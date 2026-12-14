/**
 * The rolling lines of a Claude Code session the Inbox started, through a real Inbox (temp data dir, the fake launch
 * host standing in for Claude Code): its connection's poll is answered `steps_wanted`, held or not, and its `steps`
 * events reach its launch's lines. Any other session is never asked, and its `steps` events are dropped, as is one
 * from the launched session's id under another host's name.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_STEPS_EVENT, INBOX_STEPS_WANTED_FIELD } from "@plannotator/shared/inbox/connection";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer } from "./inbox";

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string | undefined) {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400 && !(await check()); i++) await Bun.sleep(5);
  expect(await check()).toBe(true);
}

test("a launched Claude Code session is asked for its steps and they reach its lines; no other session is asked or heard", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-run-steps-bridge-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "ledger");
  mkdirSync(dataDir);
  mkdirSync(folder);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
  setEnv("HOME", join(root, "home"));
  setEnv("PLANNOTATOR_INBOX_TAILSCALE", undefined);
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  const fake = fakeLaunchHost({ agent: "claude-code" });
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, launchHosts: () => [fake.host] });
  restore.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const { token } = JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as { token: string };
  const bridge = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const poll = async (session: string, host: string, waitMs: number) => (await (await bridge(INBOX_BRIDGE_POLL_PATH, { session, host, project_path: folder, waitMs })).json()) as Record<string, unknown>;
  const steps = async (launchId: string) => ((await (await fetch(`${base}/api/inbox/launch/${launchId}/steps`)).json()) as { steps: InboxRunSteps | null }).steps;

  const sent = await fetch(`${base}/api/inbox/messages`, {
    method: "POST",
    headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ to: { launch: { agent: "claude-code", project_id: project.id } }, body: "Retry the nightly sync.", idempotency_key: "00000000-0000-4000-8000-000000000001", serverSession: server.serverSession }),
  });
  expect(sent.status).toBe(200);
  const { message } = (await sent.json()) as { message: { id: string } };
  await until(() => !!server.store.message(message.id)?.launch?.session);
  const launched = server.store.message(message.id)!;
  const session = launched.launch!.session!;
  const launchId = launched.launch!.id;

  // Asked on an answer at once, and on a held poll's answer.
  expect((await poll(session, "claude-code", 0))[INBOX_STEPS_WANTED_FIELD]).toBe(true);
  expect((await poll(session, "claude-code", 50))[INBOX_STEPS_WANTED_FIELD]).toBe(true);
  // Never another session, nor this one's id under another host's name.
  expect((await poll("ses-person", "claude-code", 0))[INBOX_STEPS_WANTED_FIELD]).toBeUndefined();
  expect((await poll(session, "codex", 0))[INBOX_STEPS_WANTED_FIELD]).toBeUndefined();

  const event = (from: string, host: string, events: unknown[]) => bridge(INBOX_BRIDGE_EVENT_PATH, { session: from, host, type: INBOX_BRIDGE_STEPS_EVENT, events });
  expect((await event("ses-person", "claude-code", [{ kind: "turn_start" }, { kind: "tool", id: "toolu_x", name: "Read" }])).status).toBe(200);
  expect((await event(session, "codex", [{ kind: "turn_start" }, { kind: "tool", id: "toolu_y", name: "Read" }])).status).toBe(200);
  await Bun.sleep(300);
  expect(await steps(launchId)).toBeNull();

  expect((await event(session, "claude-code", [{ kind: "turn_start" }, { kind: "tool", id: "toolu_1", name: "Read", input: { file_path: "/w/sync.ts" } }])).status).toBe(200);
  await until(async () => (await steps(launchId))?.steps.map((step) => step.label).join() === "Read sync.ts");
});
