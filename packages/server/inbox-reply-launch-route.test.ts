/**
 * A reply sent to a new session in place of the one that ended, through the real reply route
 * (`POST /api/inbox/messages/:id/reply` with `to.launch`), with the launch engine's fake host. Starts Inboxes: CI
 * runs it. What each test guards: the route writes the reply on the launch's placeholder, takes the thread over and
 * starts the agent once, a replayed key starts nothing more, the thread's run line follows that launch; with starting
 * agents off the route refuses in the switch's words and writes nothing; a linked machine's call without the mark of
 * a press in its window is refused at this machine's door, as New message's launch is.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeLaunch, InboxLaunchAgent, InboxMessageWire, InboxRun } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { sideDebugInput, sideDebugMessage, sideDebugStartOf, type SideDebugFacts } from "../inbox/ask/sideDebug";
import { startInboxServer, type InboxServer } from "./inbox";
import { MACHINE_WINDOW_HEADER } from "./inbox-outbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

/** No real tailscale ever runs: the loopback transport is the test sandbox's, and serve holds nothing. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
/**
 * The Inbox's sessions clock. A fresh Inbox counts every session as there for its first minute, so the test moves it on
 * ten minutes after the start: the asker, never heard from, has ended as a real one does.
 */
const clock = { ahead: 0 };
const sessionsNow = () => Date.now() + clock.ahead;

async function setup(enabled = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-reply-launch-route-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "ledger");
  mkdirSync(dataDir);
  mkdirSync(folder);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
  setEnv("HOME", join(root, "home"));
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  const fake = fakeLaunchHost();
  clock.ahead = 0;
  const server: InboxServer = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, sessionsNow, launchHosts: () => [fake.host] });
  restore.push(() => server.stop());
  clock.ahead = 10 * 60_000;
  const store = server.store;
  const project = store.ensureProject({ name: "ledger", root: folder });
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-asker", name: "Claude Code" },
    body: "How should the nightly sync retry?",
    subject: "Retry policy for the nightly ledger sync",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  const base = `http://127.0.0.1:${server.port}`;
  const replyBody = (key: string) => ({ idempotency_key: key, words: "Retry 3 times with backoff.", questions: [], to: { launch: { agent: FAKE, project_id: project.id } } });
  const reply = (key: string) =>
    fetch(`${base}/api/inbox/messages/${asked.id}/reply`, {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, ...replyBody(key) }),
    });
  const run = async () => ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}`)).json()) as { run?: InboxRun | null }).run;
  return { root, server, store, fake, asked, base, reply, replyBody, run };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

const starts = (calls: string[]) => calls.filter((call) => call.startsWith("start "));

describe("the reply route's `to.launch`", () => {
  test("writes the reply on the launch's placeholder, takes the thread over, starts the agent once; a replay starts nothing more", async () => {
    const { store, fake, asked, reply, run } = await setup();
    const first = await reply("k1");
    expect(first.status).toBe(200);
    const sent = ((await first.json()) as { reply: InboxMessageWire }).reply;
    expect(sent.reply_to).toBe(asked.id);
    expect(sent.to!.session.startsWith("launch:")).toBe(true);
    expect(sent.took_over).toBe(true);
    expect(sent.launch?.agent).toBe(FAKE);
    await until(() => store.message(sent.id)!.launch!.session_ref === "f1");
    expect((await run())?.state).toBe("starting");

    const again = await reply("k1");
    expect(again.status).toBe(200);
    expect((await again.json()) as { reply: InboxMessageWire; replayed: boolean }).toMatchObject({ replayed: true, reply: { id: sent.id } });
    await Bun.sleep(30);
    expect(starts(fake.calls)).toHaveLength(1);
  });

  test("starting agents off: refused in the switch's words, and nothing is written", async () => {
    const { store, fake, asked, reply } = await setup(false);
    const refused = await reply("k1");
    expect(((await refused.json()) as { code: string }).code).toBe("launch_off");
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    expect(fake.calls).toEqual([]);
  });

  test("a linked machine's call without the mark of a press in its window is refused at the door; with it, the agent starts", async () => {
    const { root, store, fake, asked, base, replyBody } = await setup();
    // The other machine: a second Inbox, linked to this one as the person links them.
    const otherData = join(root, "other");
    mkdirSync(otherData);
    const other = await startInboxServer({ dataDir: otherData, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null });
    restore.push(() => other.stop());
    const offered = (await (await fetch(`${base}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as { link: string };
    const otherBase = `http://127.0.0.1:${other.port}`;
    const linked = await fetch(`${otherBase}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: base, back: otherBase }) });
    expect(linked.status).toBe(201);
    const token = (JSON.parse(readFileSync(join(otherData, "inbox", "machines.json"), "utf8")) as { links: { token: string }[] }).links[0]!.token;
    const door = (key: string, window: boolean) =>
      fetch(`${base}/api/inbox/device/messages/${asked.id}/reply`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(window ? { [MACHINE_WINDOW_HEADER]: "1" } : {}) },
        body: JSON.stringify(replyBody(key)),
      });

    const bare = await door("door-1", false);
    expect([bare.status, ((await bare.json()) as { code?: string }).code]).toEqual([403, "window_only"]);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(30);
    expect(fake.calls).toEqual([]);

    const pressed = await door("door-2", true);
    expect(pressed.status).toBe(200);
    await until(() => starts(fake.calls).length === 1);

    // A super thread's event of this machine, answered in the other's window: the forwarded launch block says which
    // project holds which repository, and the forwarded reply starts the agent here, in a scratch folder.
    const event = store.writeSuperLine({ project_id: asked.project_id, thread_id: null, name: "GitHub", subject: "Retry uploads", body: "Review requested.", key: "sup:1", thread_name: null, super_event: { super_id: "sch_1", source: "github", key: "gh:acme/widgets#42", grouping: "per_item" } }).message;
    const far = `${otherBase}/api/inbox/m/${((await linked.json()) as { machine: { id: string } }).machine.id}`;
    expect(((await (await fetch(`${far}/sessions`, { headers: { Origin: otherBase } })).json()) as { launch: InboxComposeLaunch }).launch.repos).toEqual({});
    const sent = await fetch(`${far}/messages/${event.id}/reply`, {
      method: "POST",
      headers: { Origin: otherBase, "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: other.serverSession, idempotency_key: "far-1", seen_through_seq: store.windowThread(event.thread_id)!.messages.at(-1)!.seq, words: "Please review it.", to: { launch: { agent: FAKE, scratch: true } } }),
    });
    expect(sent.status).toBe(200);
    await until(() => starts(fake.calls).length === 2);
    expect(store.message(store.threadMessageIds(event.thread_id).at(-1)!)!.launch!.scratch).toBe(true);
  }, 60_000);
});

// Side's Debug (packages/inbox/ask/sideDebug.ts): the window's Send, built from New message's launch block, starts ONE
// new session of the thread owner's agent in the thread's folder with the debug words; its key is the thread's, so a
// replay answers that thread, and a same-subject thread gets a debug of its own.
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
