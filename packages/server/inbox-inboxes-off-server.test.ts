/**
 * Multiple Inboxes on a running Inbox: off unless config.json `inboxMultipleInboxes` is true (config only: no Settings
 * row, no env var, no agent text). Off, the server answers as it did before the feature:
 *  - its routes (`/api/inbox/inboxes`, `/api/inbox/inboxes/:id`, `/api/inbox/threads/:id/inbox`) answer as any
 *    unknown route does;
 *  - the settings answer has no `inboxes` and its `reveal` no `inboxes_tip`; the New Inbox tip is an unknown claim id;
 *  - a list read naming an Inbox (`?inbox=`) is the whole list, with no `inboxes`;
 *  - the window's event stream carries each line as the phone's does (no `inbox`, `thread_subject`, `thread_project`);
 *  - nothing of the feature is written to the data folder.
 * On (the option, as config.json would), the first slice answers.
 * The store-level half (the same files and fields as before the feature) is inbox-inboxes-off.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";
const FEATURE_FILES = ["inboxes.json", "thread-inboxes.json", "session-inboxes.json", "inboxes"];

async function world(options: { config?: Record<string, unknown>; multipleInboxes?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-inboxes-off-server-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  if (options.config) writeFileSync(join(dataDir, "config.json"), JSON.stringify(options.config));
  // The Inbox reads config.json through the env: this test's own, so the switch is the file's.
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false, ...(options.multipleInboxes === undefined ? {} : { multipleInboxes: options.multipleInboxes }) });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const project = server.store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_charlie", name: null }, body: "Charlie Dunn: the TLS renewal is due.", thread: "Harbor TLS renewal" }).message;
  const answer = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: res.status, body: parsed as Record<string, any> };
  };
  return { dataDir, base, server, thread, answer };
}

/** The stream's record frames from the start (`once=1`), parsed. */
async function records(base: string): Promise<Record<string, unknown>[]> {
  const text = await (await fetch(`${base}/api/inbox/events?cursor=0&once=1`, { headers: { Accept: "text/event-stream" } })).text();
  return text
    .split("\n\n")
    .filter((block) => block.includes("event: record"))
    .map((block) => JSON.parse(block.split("\n").find((line) => line.startsWith("data: "))!.slice(6)) as Record<string, unknown>);
}

describe("Multiple Inboxes on a running Inbox", () => {
  test("off by default: the routes answer as unknown ones, and nothing of the feature is in an answer, the stream or the data folder", async () => {
    const w = await world();
    const id = w.thread.thread_id;
    for (const [method, path, body] of [
      ["GET", "/api/inbox/inboxes", undefined],
      ["GET", `/api/inbox/inboxes?thread=${id}`, undefined],
      ["POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" }],
      ["POST", `/api/inbox/inboxes/${BOX}`, { name: "Quill docs" }],
    ] as const) {
      expect([path, await w.answer(method, path, body)]).toEqual([path, await w.answer(method, "/api/inbox/zz-unknown", body)]);
    }
    expect(await w.answer("POST", `/api/inbox/threads/${id}/inbox`, { inbox: BOX })).toEqual(await w.answer("POST", `/api/inbox/threads/${id}/zz-unknown`, { inbox: BOX }));

    const settings = (await w.answer("GET", "/api/inbox/settings")).body;
    expect(Object.keys(settings)).not.toContain("inboxes");
    expect(Object.keys(settings.reveal ?? {})).not.toContain("inboxes_tip");
    const claim = await w.answer("POST", "/api/inbox/reveal", { id: "inboxes_tip" });
    expect(claim.body.code).toBe("validation_error");
    expect(JSON.stringify(claim.body)).not.toContain("inboxes_tip");

    const asked = (await w.answer("GET", `/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&inbox=${BOX}`)).body;
    const plain = (await w.answer("GET", "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1")).body;
    expect(Object.keys(asked)).not.toContain("inboxes");
    expect(asked.sections).toEqual(plain.sections);
    expect(asked.projects).toEqual(plain.projects);

    const lines = await records(w.base);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) for (const key of ["inbox", "thread_subject", "thread_project"]) expect(Object.keys(line)).not.toContain(key);

    const written = readdirSync(w.dataDir, { recursive: true }) as string[];
    for (const entry of written) expect(FEATURE_FILES).not.toContain(entry.split(/[\\/]/).at(-1)!);
  });

  test("config.json `inboxMultipleInboxes: false` is off; `true` turns the first slice on, read on every request", async () => {
    const w = await world({ config: { inboxMultipleInboxes: false } });
    expect((await w.answer("GET", "/api/inbox/inboxes")).status).toBe(404);
    // A new size and a fresh file, so the config read cache reads it again at once.
    writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxMultipleInboxes: true }));
    const listed = await w.answer("GET", "/api/inbox/inboxes");
    expect(listed.status).toBe(200);
    expect(listed.body.inboxes.map((inbox: { id: string }) => inbox.id)).toEqual([INBOX_FIRST_ID]);
    expect((await w.answer("GET", "/api/inbox/settings")).body.inboxes).toEqual({ on: true });
  });

  test("on: New Inbox, a list read names its Inbox and lists every Inbox, and the window's stream says each thread's Inbox", async () => {
    const w = await world({ multipleInboxes: true });
    const made = await w.answer("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" });
    expect(made.status).toBe(201);
    const list = (await w.answer("GET", `/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&inbox=${made.body.inbox.id}`)).body;
    expect(list.inboxes.current).toBe(made.body.inbox.id);
    expect(list.inboxes.list.map((inbox: { name: string }) => inbox.name)).toEqual(["Inbox", "Home lab"]);
    expect((await records(w.base)).some((line) => line.inbox === INBOX_FIRST_ID)).toBe(true);
  });
});
