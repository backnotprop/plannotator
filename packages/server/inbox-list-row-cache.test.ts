/**
 * The list keeps the finished row of a thread nothing special touches, and the delta stringifies and hashes only rows
 * that are new objects. Against a real Inbox in a temp data dir: a kept row never serves a stale answer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxListVersions } from "./inbox-list-delta";

type Row = { thread_id: string; pinned_at?: string; tags?: string[]; snoozed?: unknown; snooze_back?: string; last_at: string };
type Model = { sections: { threads: Row[] }[]; snoozed?: Row[]; list_version: string; delta?: { rows: Row[] } };

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-row-cache-")));
  roots.push(root);
  const projectRoot = join(root, "shop");
  mkdirSync(projectRoot, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false });
  servers.push(server);
  const project = server.store.ensureProject({ name: "shop", root: projectRoot });
  return { server, project };
}

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });
const LIST = "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1";
const read = async (server: InboxServer, query = LIST): Promise<Model> => (await fetch(`http://127.0.0.1:${server.port}${query}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json() as Promise<Model>;
const rowsOf = (model: Model) => model.sections.flatMap((section) => section.threads);

test("a kept row is exactly what a fresh build says: a message, a pin and a snooze show in the very next read", async () => {
  const { server, project } = await setup();
  const ids = ["a", "b", "c"].map((name) => server.store.sendMessage({ project_id: project.id, author: agent(`ses_${name}`), body: `Note ${name}` }).message.id);
  const first = await read(server);
  expect(await read(server)).toMatchObject({ sections: first.sections });

  server.store.setPinned(ids[0]!, true);
  expect(rowsOf(await read(server)).find((row) => row.thread_id === ids[0])?.pinned_at).toBeTruthy();

  server.store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "Newer words", reply_to: ids[1] });
  const after = rowsOf(await read(server)).find((row) => row.thread_id === ids[1])!;
  expect(after.last_at >= (rowsOf(first).find((row) => row.thread_id === ids[1])!.last_at)).toBe(true);
  expect(JSON.stringify(after)).toContain("Newer words");

  server.store.setSnooze(ids[2]!, new Date(Date.now() + 2 * 86_400_000).toISOString());
  const snoozed = await read(server);
  expect(snoozed.snoozed?.map((row) => row.thread_id)).toEqual([ids[2]!]);
  expect(rowsOf(snoozed).some((row) => row.thread_id === ids[2])).toBe(false);
});

test("a snooze that ends comes back in the next read: its time is never served stale", async () => {
  const { server, project } = await setup();
  const id = server.store.sendMessage({ project_id: project.id, author: agent("ses_s"), body: "Wake me" }).message.id;
  server.store.sendMessage({ project_id: project.id, author: agent("ses_q"), body: "Other" });
  server.store.setSnooze(id, new Date(Date.now() + 700).toISOString());
  expect((await read(server)).snoozed?.map((row) => row.thread_id)).toEqual([id]);
  await Bun.sleep(900);
  const back = await read(server);
  expect(back.snoozed ?? []).toEqual([]);
  expect(rowsOf(back).find((row) => row.thread_id === id)?.snooze_back).toBeTruthy();
});

test("a delta after one thread changes carries that row and no other", async () => {
  const { server, project } = await setup();
  for (let i = 0; i < 20; i += 1) server.store.sendMessage({ project_id: project.id, author: agent(`ses_${i}`), body: `Note ${i}` });
  const base = await read(server, `${LIST}&since=`);
  const same = await read(server, `${LIST}&since=${base.list_version}`);
  expect(same.delta?.rows).toEqual([]);
  const target = rowsOf(base)[3]!.thread_id;
  server.store.sendMessage({ project_id: project.id, author: agent("ses_new"), body: "A change", reply_to: target });
  const next = await read(server, `${LIST}&since=${same.list_version}`);
  expect(next.delta?.rows.map((row) => row.thread_id)).toEqual([target]);
});

test("the delta stringifies and hashes a row object once, however many reads see it", () => {
  let hashed = 0;
  const versions = createInboxListVersions({ hash: (text) => { hashed += 1; return Bun.hash(text); } });
  const rows = Array.from({ length: 50 }, (_, i) => ({ thread_id: `msg_${i}`, last_at: "2026-01-01T00:00:00Z" })) as never[];
  const model = { sections: [{ id: "new", label: "New", threads: rows }] };
  const first = versions.answer("k", model as never, null) as { list_version: string };
  const afterFirst = hashed;
  versions.answer("k", model as never, first.list_version);
  versions.answer("k", model as never, first.list_version);
  const rowHashes = hashed - afterFirst;
  // Only the model's other fields are hashed again, never the 50 rows.
  expect(rowHashes).toBeLessThan(10);
  const changed = [{ ...(rows[0] as object), last_at: "2026-02-02T00:00:00Z" }, ...rows.slice(1)] as never[];
  const answer = versions.answer("k", { sections: [{ id: "new", label: "New", threads: changed }] } as never, first.list_version) as unknown as Model;
  expect(answer.delta?.rows.map((row) => row.thread_id)).toEqual(["msg_0"]);
});
