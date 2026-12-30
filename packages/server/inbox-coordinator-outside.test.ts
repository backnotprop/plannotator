/**
 * What an agent writes to its coordinator outside its thread (inbox-coordinator-outside.ts), on a running Inbox: words
 * in a ghost thread and a Claude Code session's own message go to the coordinator's inbox and wake it once, with the
 * batch. What regresses: another session's message held back or lost, one held back that was not stored, or a turn for
 * each word an agent writes.
 *
 * Starts an Inbox: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_MESSAGE_EVENT, INBOX_BRIDGE_POLL_PATH, INBOX_MESSAGES_WANTED_FIELD } from "@plannotator/shared/inbox/connection";
import { joinSwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;
const COORD = "ses-coord";
const WORKER = "ses-worker";
const STRANGER = "ses-stranger";
const socketOf = (pid: number) => `/tmp/cc-socks/${pid}.sock`;
const PIDS: Record<string, number> = { [WORKER]: 4101, [STRANGER]: 4102 };
/** As Claude Code 2.1.347 hands another session's message to a hook. */
const framed = (from: string, words: string) => `<cross-session-message from="uds:${socketOf(PIDS[from]!)}" from-name="room-61" from-mode="prompting">\n${words}\n</cross-session-message>`;

const saved = process.env.PLANNOTATOR_TEST_SANDBOX;
const savedExperimental = process.env.PLANNOTATOR_EXPERIMENTAL;
let root: string;
let folder: string;
let server: InboxServer;
let coordinator: string;
let thread: string;

const post = async (path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};
const bridge = async (path: string, session: string, body: Json) => (await post(path, { session, host: "claude-code", ...body }, { Authorization: `Bearer ${server.token}` })).json;
const poll = async (session: string) => {
  const answer = await bridge(INBOX_BRIDGE_POLL_PATH, session, { project_path: folder, waitMs: 0, tags: true, busy: false });
  for (const { id } of answer.commands as { id: string }[]) await bridge(INBOX_BRIDGE_EVENT_PATH, session, { type: "delivered", id });
  return answer;
};
const arrives = async (text: string, session = COORD) => (await bridge(INBOX_BRIDGE_EVENT_PATH, session, { type: INBOX_BRIDGE_MESSAGE_EVENT, text })).kept;
const command = (body: Json) => post("/api/inbox/coordinator", { by: { host: "claude-code", session: COORD }, ...body });
const messages = async () => (await command({ verb: "inbox", thread, kind: "message" })).json;
const ghost = (from: string, text: string, to: string) => post("/api/inbox/swarm", { action: "say", thread, text, to, by: { host: "claude-code", session: from } });

beforeAll(async () => {
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_EXPERIMENTAL = "swarm";
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-outside-")));
  folder = join(root, "ledger");
  mkdirSync(folder);
  mkdirSync(join(root, "claude", "sessions"), { recursive: true });
  for (const [session, pid] of Object.entries(PIDS)) writeFileSync(join(root, "claude", "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: session, messagingSocketPath: socketOf(pid) }));
  server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, readProjectRepo: async () => null, launchHosts: () => [], agentClose: { claudeDirs: () => [join(root, "claude")] } });
  for (const session of [COORD, WORKER, STRANGER]) await poll(session);
  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const chat = server.store.startPersonThread({ project_id: project.id, body: "Keep the release moving.", to: { host: "claude-code", session: COORD }, idempotency_key: "chat" }).message;
  await poll(COORD);
  const origin = { Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin" };
  coordinator = (await post("/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: chat.id, name: "Release week" }, origin)).json.coordinator.id;
  await poll(COORD);
  const says = (session: string, name: string, reply_to?: string) => server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name }, body: "The PR is up.", ...(reply_to ? { reply_to } : {}) }).message.id;
  thread = says(WORKER, "Worker");
  expect((await command({ verb: "adopt", thread })).status).toBe(200);
  says(COORD, "Desk", thread);
  startSwarm(server.store, thread);
  joinSwarm(server.store, thread, { session: WORKER, host: "claude-code", name: "Worker" });
  joinSwarm(server.store, thread, { session: COORD, host: "claude-code", name: "Desk" });
}, 60_000);

afterAll(() => {
  server?.stop();
  if (saved === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = saved;
  if (savedExperimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = savedExperimental;
  rmSync(root, { recursive: true, force: true });
});

test("only a coordinator's own session is asked to show what other sessions send it", async () => {
  expect([(await poll(COORD))[INBOX_MESSAGES_WANTED_FIELD], (await poll(WORKER))[INBOX_MESSAGES_WANTED_FIELD]]).toEqual([true, undefined]);
  expect(await arrives(framed(STRANGER, "Hello."), WORKER)).toBe(false);
});

test("its agent's message is kept, whole and under the agent's thread; a session it does not coordinate reaches it at once", async () => {
  const long = `The key is in the public repo.\n\n${"Line by line. ".repeat(200)}\nEnd of it.`;
  expect(await arrives(framed(WORKER, long))).toBe(true);
  const { text, json } = await messages();
  expect(json.events ?? json.json.events).toMatchObject([{ kind: "message", thread }]);
  expect(text).toContain('wrote to you: "The key is in the public repo.');
  expect(text).not.toContain("End of it.");
  const id = /^(i\d+) message/m.exec(text)![1]!;
  expect((await command({ verb: "inbox", thread: id })).json.text).toContain("  > End of it.");

  expect(await arrives(framed(STRANGER, "Not one of yours."))).toBe(false);
  for (const odd of ["plain words", framed(WORKER, " "), framed(WORKER, "x".repeat(20_001)), framed(WORKER, "a").replace("uds:", "bridge:"), framed(WORKER, "a").replace("4101", "9999")]) expect(await arrives(odd)).toBe(false);
  expect(JSON.stringify(await messages())).not.toContain("Not one of yours.");
});

test("an agent's ghost words to it wake it with no turn of their own, and are not handed out later; its words to the agent still go at once", async () => {
  expect((await ghost(WORKER, "Which date format?", "Desk")).status).toBe(200);
  expect((await poll(COORD)).commands).toEqual([]);
  expect((await messages()).text).toContain('wrote to you: "Which date format?"');
  expect(server.store.pendingReplies(COORD)).toEqual([]);
  await ghost(COORD, "ISO 8601.", "Worker");
  expect(JSON.stringify((await poll(WORKER)).commands)).toContain("ISO 8601.");
});

test("what cannot be written down is not held back", async () => {
  const file = join(root, "data", "inbox", "coordinator-items", `${coordinator}.jsonl`);
  chmodSync(file, 0o400);
  try {
    expect(await arrives(framed(WORKER, "The disk is full."))).toBe(false);
    await ghost(WORKER, "Full here too.", "Desk");
    expect(JSON.stringify((await poll(COORD)).commands)).toContain("Full here too.");
  } finally {
    chmodSync(file, 0o600);
  }
});

test("a thread it let go of is no longer its own: its agent reaches it at once", async () => {
  expect((await command({ verb: "release", thread })).status).toBe(200);
  expect(await arrives(framed(WORKER, "One more thing."))).toBe(false);
});
