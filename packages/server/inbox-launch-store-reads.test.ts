/**
 * The run line's reads of the store alone (inbox-launch.ts `readsNow`): a long launched thread is walked once while
 * the store holds the same, every second's signature after that reads what it found; any change reads it again.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";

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

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

test("a long launched thread is walked once while nothing changes, and a change is read at once", async () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-store-reads-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "project");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-11-20T15:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "project", root: folder });
  const fake = fakeLaunchHost();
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
  });
  restore.push(() => launch.stop());

  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Task", body: "Do it.", resolveProject: async () => project });
  const message = store.startPersonThread({ project_id: project.id, body: "Do it.", to: prepared.to, idempotency_key: "send", thread_name: "Task", launch: prepared.launch }).message;
  launch.begin(message);
  await until(() => !!store.message(message.id)!.launch!.session_ref);
  const session = store.message(message.id)!.to!.session;
  fake.poll(session, false, clock.now);
  store.recordDelivery(message.id, { host: FAKE, session });
  let last = message.id;
  for (let i = 0; i < 300; i++) last = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: `Step ${i}.`, reply_to: last, idempotency_key: `step-${i}` }).message.id;

  const walks = { n: 0 };
  const ids = store.threadMessageIds.bind(store);
  store.threadMessageIds = (threadId) => (threadId === message.thread_id && walks.n++, ids(threadId));
  restore.push(() => {
    store.threadMessageIds = ids;
  });
  const quiet = launch.signature();
  walks.n = 0;
  for (let i = 0; i < 20; i++) expect(launch.signature()).toBe(quiet);
  expect(walks.n).toBe(0);

  // The person writes to the agent and it takes the message: its line waits on the agent's turn at the very next read
  // (the thread's latest is the person's now), and the thread is read again.
  const reply = store.sendReply(last, { words: "One more thing.", idempotency_key: "reply" }).reply;
  store.recordDelivery(reply.id, { host: FAKE, session });
  expect(launch.signature()).not.toBe(quiet);
  expect(walks.n).toBeGreaterThan(0);
});
