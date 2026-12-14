/**
 * Side's Debug through the real Inbox (packages/inbox/ask/sideDebug.ts): the window's Send, built from New message's
 * launch block, goes to `POST /api/inbox/messages` with `to.launch` and starts ONE new session of the thread owner's
 * agent in the thread's folder, its first message the debug words; the same press again (its kept idempotency key)
 * answers the same thread and starts nothing more. An agent this Inbox can't start gets no Send at all. Starts an
 * Inbox: CI runs it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeLaunch, InboxLaunchAgent } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { sideDebugInput, sideDebugMessage, sideDebugStartOf, type SideDebugFacts } from "../inbox/ask/sideDebug";
import { startInboxServer } from "./inbox";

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

const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

test("Debug's Send starts one session of the owner's agent in the thread's folder with the debug words; a replay starts nothing more", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-side-debug-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  mkdirSync(dataDir);
  mkdirSync(folder);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
  setEnv("HOME", join(root, "home"));
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  // The fake stands in for Claude Code: the agent that owns the thread.
  const fake = fakeLaunchHost({ agent: "claude-code" as InboxLaunchAgent });
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, launchHosts: () => [fake.host] });
  restore.push(() => server.stop());
  const store = server.store;
  const project = store.ensureProject({ name: "harbor", root: folder });
  const owned = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-owner", name: "Claude Code" },
    body: "Secret plan details that must not travel.",
    subject: "Nightly runner",
    idempotency_key: "owned",
  }).message;
  const base = `http://127.0.0.1:${server.port}`;

  const block = ((await (await fetch(`${base}/api/inbox/sessions`)).json()) as { launch?: InboxComposeLaunch }).launch;
  expect(sideDebugStartOf(block, "codex", project)).toBeNull();
  const start = sideDebugStartOf(block, "claude-code", project)!;
  expect(start.to.launch).toMatchObject({ agent: "claude-code", project_id: project.id });

  const facts: SideDebugFacts = { threadId: owned.thread_id, subject: "Nightly runner", agentName: start.name, host: "claude-code", reason: "not_connected", words: "Claude isn't connected to this Inbox", version: "0.42.0" };
  const input = sideDebugInput(start, facts);
  const post = (body: object) =>
    fetch(`${base}/api/inbox/messages`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const send = () => post(input);

  const first = await send();
  expect(first.status).toBe(200);
  const made = (await first.json()) as { thread_id: string; launch?: { id: string } };
  expect(made.thread_id).not.toBe(owned.thread_id);
  const debugRoot = store.message(made.thread_id)!;
  expect(debugRoot.body).toBe(sideDebugMessage(facts));
  expect(debugRoot.body).not.toContain("Secret plan");
  expect(debugRoot.launch?.agent).toBe("claude-code");
  expect(realpathSync(debugRoot.launch!.folder)).toBe(folder);
  for (let i = 0; i < 400 && !store.message(made.thread_id)!.launch!.session_ref; i++) await Bun.sleep(5);
  expect(store.message(made.thread_id)!.launch!.session_ref).toBeTruthy();

  const again = await send();
  expect(again.status).toBe(200);
  expect((await again.json()) as { thread_id: string; replayed: boolean }).toMatchObject({ thread_id: made.thread_id, replayed: true });
  await Bun.sleep(30);
  expect(fake.calls.filter((call) => call.startsWith("start "))).toHaveLength(1);

  // A newer Inbox (other words), after a reload: the key still answers this thread's debug, named in the refusal.
  const later = await post(sideDebugInput(start, { ...facts, version: "0.43.0" }));
  expect(later.status).toBe(409);
  expect((await later.json()) as { code: string; thread_id: string }).toMatchObject({ code: "idempotency_key_reused", thread_id: made.thread_id });

  // Another thread with the same subject: the plain name is the first one's; its own name starts its own debug.
  const twin = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses-twin", name: "Claude Code" }, body: "Other work.", subject: "Nightly runner", idempotency_key: "twin" }).message;
  const twinFacts = { ...facts, threadId: twin.thread_id };
  expect((await post(sideDebugInput(start, twinFacts))).status).toBe(409);
  const own = await post(sideDebugInput(start, twinFacts, true));
  expect(own.status).toBe(200);
  expect(((await own.json()) as { thread_id: string }).thread_id).not.toBe(made.thread_id);
});
