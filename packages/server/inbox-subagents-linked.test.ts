/**
 * A linked machine's subagents (mark `subagents`; docs/agent-guides/inbox-subagents.md), on two real Inboxes linked both
 * ways, every proof made both ways: the window of one shows the subagents of a Claude Code session on the other.
 *
 * What regresses:
 *  - a thread's subagents, the open one's every step and its own things not read on the machine its session runs on;
 *  - that machine's "they moved" not reaching the windows here, or reaching them without its machine;
 *  - the person's words to one, or their Stop, not reaching the session that runs it; an agent's bare call doing it;
 *  - a machine whose switch is off answering.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_SUBAGENTS_DO_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;

/** No real tailscale ever runs. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  folder: string;
  server: InboxServer;
  id: string;
  thread: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object, headers: Record<string, string> = {}) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
/** What `m`'s own Claude Code session says over its connection. */
const bridge = async (m: Machine, path: string, body: object) =>
  expect((await post(m, path, { session: `sess-${m.name}`, host: "claude-code", ...body }, { Authorization: `Bearer ${m.server.token}` })).status).toBe(200);

/** The `subagents` frames a window of `m` hears. */
function windowFrames(m: Machine) {
  const frames: Json[] = [];
  const stop = new AbortController();
  void (async () => {
    try {
      const response = await fetch(`${at(m)}/api/inbox/events?machines=1&window=win${m.name}0001`, { signal: stop.signal });
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const blocks = (buffer += decoder.decode(chunk, { stream: true })).split("\n\n");
        buffer = blocks.pop()!;
        for (const block of blocks) if (/^event: subagents$/m.test(block)) frames.push(JSON.parse(/^data: (.+)$/m.exec(block)![1]!) as Json);
      }
    } catch {
      // Stopped.
    }
  })();
  return { frames, stop: () => stop.abort() };
}

const undo: (() => unknown)[] = [];
let config = "";
let studio: Machine;
let laptop: Machine;
const both = () => [[studio, laptop], [laptop, studio]] as const;
const switched = (on: boolean) => writeFileSync(config, JSON.stringify({ experimental: { subagents: on } }));

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-subagents-linked-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  config = join(root, "config.json");
  switched(true);
  const machines: Machine[] = [];
  for (const name of ["Studio", "Laptop"]) {
    const folder = join(root, name, "ledger");
    mkdirSync(folder, { recursive: true });
    const server = await startInboxServer({ dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
    undo.push(() => server.stop());
    const m: Machine = { name, folder, server, id: "", thread: "" };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    await bridge(m, INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: folder, started_at: Date.now(), busy: true });
    const client = new Client({ name: "subagents-linked-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
    const sent = (await client.callTool({ name: "send_message", arguments: { project_path: folder, body: "Starting.", agent_session: `sess-${name}`, agent_host: "claude-code" } })) as { structuredContent: Json };
    await client.close();
    m.thread = sent.structuredContent.thread_id as string;
    machines.push(m);
  }
  [studio, laptop] = machines as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of both()) {
    await waitFor(`${here.name} has read ${there.name}'s list with the mark`, async () => {
      const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
      return view?.state === "online" && (view.marks as string[]).includes("subagents");
    });
  }
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

test("a window reads the other computer's subagents, and hears at once when they move", async () => {
  for (const [here, there] of both()) {
    const path = `/api/inbox/m/${there.id}/threads/${there.thread}/subagents`;
    const seen = windowFrames(here);
    try {
      const tool = (n: number, file: string) => ({ type: "subagents", agents: [{ id: "a1", name: "Find the lock", state: "working" }], steps: [{ id: "a1", events: [{ kind: "tool", id: `t${n}`, name: "Read", input: { file_path: file } }] }] });
      let n = 0;
      await waitFor(`${there.name}'s subagents moving in ${here.name}'s window`, async () => {
        await bridge(there, INBOX_BRIDGE_EVENT_PATH, tool(++n, "/w/sync.ts"));
        await Bun.sleep(300);
        return seen.frames.length > 0;
      });
      expect(seen.frames.every((frame) => frame.machine === there.id && frame.thread_id === there.thread)).toBe(true);
      const read = await getJson(here, `${path}?open=sess-${there.name}.a1`);
      expect(read.subagents).toMatchObject([{ key: `sess-${there.name}.a1`, name: "Find the lock", state: "working", doing: { label: "Read sync.ts" } }]);
      expect(read.open.steps.length).toBe(n);
    } finally {
      seen.stop();
    }
  }
}, 60_000);

test("the person writes to one on the other computer, and stops it, from a window here; a bare call cannot", async () => {
  for (const [here, there] of both()) {
    const key = `sess-${there.name}.a1`;
    const poll = async () =>
      (await (await post(there, INBOX_BRIDGE_POLL_PATH, { session: `sess-${there.name}`, host: "claude-code", waitMs: 0, project_path: there.folder, started_at: 1, busy: true, [INBOX_SUBAGENTS_DO_FIELD]: true }, { Authorization: `Bearer ${there.server.token}` })).json()) as Json;
    await poll();
    await bridge(there, INBOX_BRIDGE_EVENT_PATH, { type: "subagents", agents: [{ id: "a1", name: "Find the lock", state: "working" }] });
    const path = `/api/inbox/m/${there.id}/threads/${there.thread}/subagents`;
    expect((await getJson(here, path)).subagents[0].can).toEqual(["tell", "stop"]);

    const window = { Origin: at(here), "Sec-Fetch-Site": "same-origin" };
    const worker = (await getJson(here, path)).subagents[0].draft_id;
    expect(worker).toBeTruthy();
    const draft = (id: string) => `/api/inbox/threads/${id}/draft`;
    const linked = (id: string) => `/api/inbox/m/${there.id}/threads/${id}/draft`;
    const save = (id: string, body: string) => post(here, linked(id), { base: null, body, serverSession: here.server.serverSession }, window);
    expect((await save(there.thread, "Parent only")).status).toBe(200);
    expect((await save(worker, "Release it.")).status).toBe(200);
    const saved = (await getJson(there, draft(worker))).draft;
    expect(saved.body).toBe("Release it.");
    expect((await getJson(here, linked(worker))).draft).toEqual(saved);
    expect((await save(worker, "Old tab")).status).toBe(409);
    const sent = await post(here, `/api/inbox/m/${there.id}/messages/${there.thread}/reply`, { words: "Release it.", subagent: key, clear_draft: saved.updated_at, seen_through_seq: 1_000_000, idempotency_key: `tell-${here.name}` }, window);
    expect(sent.status).toBeLessThan(300);
    let command: Json | undefined;
    await waitFor("the words on the session's poll", async () => !!(command = ((await poll()).commands as Json[])[0]));
    expect(command).toMatchObject({ body: expect.stringContaining("Release it."), subagent: { id: "a1" } });

    expect((await getJson(there, draft(worker))).draft).toBeNull();
    expect((await getJson(here, linked(there.thread))).draft.body).toBe("Parent only");
    expect((await post(here, `${path}/stop`, { key })).status).toBe(403);
    expect((await poll())[INBOX_SUBAGENTS_DO_FIELD] ?? []).toEqual([]);
    expect((await post(here, `${path}/stop`, { key, serverSession: here.server.serverSession, idempotency_key: `stop-${here.name}` }, window)).status).toBe(200);
    expect((await poll())[INBOX_SUBAGENTS_DO_FIELD]).toMatchObject([{ id: "a1", op: "stop" }]);
  }
}, 60_000);

test("a computer with the switch off answers nothing", async () => {
  switched(false);
  try {
    expect((await fetch(`${at(studio)}/api/inbox/m/${laptop.id}/threads/${laptop.thread}/subagents`)).status).toBe(404);
  } finally {
    switched(true);
  }
});
