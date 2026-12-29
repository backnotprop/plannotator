/**
 * New agents a reply starts beside the thread's own (inbox-reply-starts.ts), on a real launch engine and store with the
 * engine's fake host. What each test guards: each start is one message and one agent, a repeated Send starts none again,
 * one that can't start leaves nothing written and nothing started, and the thread stays the asking agent's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxReplyStarts } from "./inbox-reply-starts";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

function setup(options: { opens?: string[]; adopts?: boolean; listing?: () => Promise<string | null> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-reply-starts-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  const config = (enabled: boolean) => writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled } }));
  config(true);
  const clock = { now: Date.parse("2026-11-15T18:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "ledger", root: folder });
  const fake = fakeLaunchHost({ adopts: options.adopts });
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
      processListing: options.listing ?? (async () => ""),
  });
  restore.push(() => launch.stop());
  const starts = createInboxReplyStarts({ store, launch, resolveProject: async () => project });
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-asker", name: "Claude Code" },
    body: "Ship it?",
    subject: "Ship the ledger",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  const one = (label: string, project_id = project.id) => ({ label, launch: { agent: FAKE, project_id } });
  /** The reply route's steps, as inbox.ts runs them. */
  const send = async (key: string, list: unknown[], handoff?: Parameters<typeof store.sendReply>[1]["handoff"]) => {
    const words = "Yes. @New Fake Agent write the notes.";
    const prepared = await starts.prepare(asked.id, { idempotency_key: key, words, starts: list }, null);
    const { reply } = store.sendReply(asked.id, { words, idempotency_key: key, ...(handoff ? { handoff } : {}) });
    starts.begin(prepared, asked.id, reply, { words, idempotency_key: key });
    return reply;
  };
  return { store, launch, fake, asked, send, one };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}
const started = (calls: string[]) => calls.filter((call) => call.startsWith("start "));

describe("new agents a reply starts", () => {
  test("two start once each beside the thread's agent, and the same Send again starts none", async () => {
    const { store, launch, fake, asked, send, one } = setup();
    const reply = await send("k1", [one("New Fake Agent"), one("New Fake Agent 2")]);
    await until(() => started(fake.calls).length === 2);
    const own = store.threadMessageIds(asked.thread_id).map((id) => store.message(id)!).filter((m) => m.started_with);
    expect(own.map((m) => m.started_with)).toEqual([{ reply: reply.id, label: "New Fake Agent" }, { reply: reply.id, label: "New Fake Agent 2" }]);
    expect(store.message(reply.id)!.launch).toBeUndefined();
    expect(store.threadOwner(asked.thread_id)?.session).toBe("ses-asker");
    expect(await launch.runOf(asked.thread_id)).toBeUndefined();
    await send("k1", [one("New Fake Agent"), one("New Fake Agent 2")]);
    await Bun.sleep(30);
    expect(started(fake.calls)).toHaveLength(2);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(4);
  });

  test("one that can't start refuses the Send: nothing is written and none starts", async () => {
    const { store, fake, asked, send, one } = setup();
    await expect(send("k1", [one("New Fake Agent"), one("New Fake Agent (gone)", "prj_gone")])).rejects.toThrow();
    await Bun.sleep(30);
    expect(started(fake.calls)).toHaveLength(0);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
  });

  test("beside a hand-off, its Undo still holds: the thread goes back, the words ask the other agent, and the new one works on", async () => {
    const { store, fake, asked, send, one } = setup();
    const other = { host: "claude-code", session: "ses-other" };
    const reply = await send("k1", [one("New Fake Agent")], { to: other, label: "Other", from: { host: "claude-code", session: "ses-asker", wakes: true, label: "Asker" } });
    expect(store.message(reply.id)!.handoff?.settled_at).toBeUndefined();
    expect(store.pendingReplies(other.session, { tags: true })).toEqual([]);
    store.undoHandoff(reply.id);
    expect(store.threadOwner(asked.thread_id)?.session).toBe("ses-asker");
    expect(store.pendingReplies("ses-asker", { tags: true }).map((m) => m.id)).toEqual([reply.id]);
    expect(store.pendingReplies(other.session, { tags: true }).map((m) => m.id)).toEqual([reply.id]);
    await until(() => started(fake.calls).length === 1);
    const child = store.threadMessageIds(asked.thread_id).map((id) => store.message(id)!).find((m) => m.started_with)!;
    await until(() => !!store.message(child.id)!.launch!.session);
    expect(store.pendingReplies(store.message(child.id)!.to!.session).map((m) => m.id)).toEqual([child.id]);
    expect(fake.calls.filter((call) => call.startsWith("stop "))).toEqual([]);
  });
});
