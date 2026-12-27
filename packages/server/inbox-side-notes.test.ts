/**
 * Claude Code's "You should know" notes on two real Inboxes linked both ways (issue #6574): a session's connection
 * tells a note, and the windows of both computers have it in the right thread, new, with a reply that quotes it.
 *
 * What regresses:
 *  - a note in another thread than the one the session worked for, or in an archived one;
 *  - a note told twice (a lost answer, a reloaded plugin) shown twice;
 *  - an agent reading a note through read_thread;
 *  - any of it working on this computer's threads only.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_SIDE_NOTE_EVENT, parseInboxSideNotesWanted } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { sideNoteThread } from "./inbox-side-notes";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const NOTE = { label: "Heads up", line: "The import now skips rows without a date.", explanation: "* Nothing in the summary says how many were skipped." };

describe("which thread a note goes to", () => {
  const T0 = Date.parse("2026-12-27T15:00:00.000Z");
  const threads: Record<string, { thread_id: string; resolved_at: string | null }> = {
    a: { thread_id: "a", resolved_at: null }, b: { thread_id: "b", resolved_at: null }, old: { thread_id: "old", resolved_at: "2026-12-27T14:00:00.000Z" }, "reply-in-a": { thread_id: "a", resolved_at: null },
  };
  const cases: [string, { item?: string | null; idle?: true; wrote?: [string, number]; open?: string[] }, string | null][] = [
    ["the turn's own writing beats the message that began it", { item: "reply-in-a", wrote: ["b", 5], open: ["a", "b"] }, "b"],
    ["an earlier turn's writing does not", { item: "reply-in-a", wrote: ["b", -5], open: ["a", "b"] }, "a"],
    ["a turn begun in the terminal that wrote nothing, with two open threads: nowhere", { item: null, wrote: ["b", -5], open: ["a", "b"] }, null],
    ["the only open thread", { item: null, wrote: ["a", -5], open: ["a"] }, "a"],
    ["an archived thread: nowhere", { item: null, wrote: ["old", 5], open: ["a"] }, null],
    ["no thread at all", { item: null, open: [] }, null],
    ["nothing known of its turn, one open thread", { idle: true, wrote: ["b", 5], open: ["a"] }, "a"],
  ];
  for (const [name, c, expected] of cases) {
    test(name, () => {
      expect(
        sideNoteThread({
          turn: () => (c.idle ? null : { since: T0, item: c.item ?? null }),
          lastWrote: () => (c.wrote ? { thread_id: c.wrote[0], created_at: new Date(T0 + c.wrote[1] * 1000).toISOString() } : null),
          open: () => c.open ?? [],
          message: (id) => threads[id],
        }, "ses"),
      ).toBe(expected);
    });
  }
});

describe("on two linked computers", () => {
  /** No real tailscale ever runs. */
  const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
  interface Machine { name: string; folder: string; server: InboxServer; client: Client; id: string; thread: string }
  const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
  const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
  const post = (m: Machine, path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  /** What `m`'s own Claude Code session says over its connection. */
  const bridge = async (m: Machine, path: string, body: object) => {
    const answer = await post(m, path, { session: `sess-${m.name}`, host: "claude-code", ...body }, { Authorization: `Bearer ${m.server.token}` });
    expect(answer.status).toBe(200);
    return answer.text();
  };
  const poll = (m: Machine) => bridge(m, INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: m.folder, started_at: 1, busy: true });
  const say = async (m: Machine, body: string): Promise<string> => {
    const sent = (await m.client.callTool({ name: "send_message", arguments: { project_path: m.folder, body, agent_session: `sess-${m.name}`, agent_host: "claude-code" } })) as { structuredContent: Json };
    return sent.structuredContent.thread_id as string;
  };
  const tell = (m: Machine, id: string) => bridge(m, INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_SIDE_NOTE_EVENT, note: { id, ...NOTE } });
  const rootOf = async (from: Machine, on: Machine, thread: string): Promise<Json> => (await getJson(from, `/api/inbox/${from === on ? "" : `m/${on.id}/`}threads/${thread}`)).thread.messages[0];
  const rowOf = async (from: Machine, on: Machine, thread: string): Promise<Json | undefined> =>
    ((await getJson(from, from === on ? "/api/inbox/threads" : `/api/inbox/m/${on.id}/threads`)).sections as Json[]).flatMap((s) => s.threads ?? s.rows).find((r) => r.thread_id === thread);

  const undo: (() => unknown)[] = [];
  let studio: Machine;
  let laptop: Machine;
  const both = () => [[studio, laptop], [laptop, studio]] as const;

  beforeAll(async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-side-notes-")));
    undo.push(() => rmSync(root, { recursive: true, force: true }));
    for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
      const before = process.env[key];
      process.env[key] = value;
      undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
    }
    const machines: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const folder = join(root, name, "ledger");
      mkdirSync(folder, { recursive: true });
      const server = await startInboxServer({ dataDir: join(root, name, "data"), binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
      undo.push(() => server.stop());
      const client = new Client({ name: "side-notes-test", version: "1.0.0" });
      const m: Machine = { name, folder, server, client, id: "", thread: "" };
      m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
      await poll(m);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
      undo.push(() => client.close());
      m.thread = await say(m, "Starting on the import.");
      machines.push(m);
    }
    [studio, laptop] = machines as [Machine, Machine];
    const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
    expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    for (const [here, there] of both()) {
      await waitFor(`${here.name} is linked to ${there.name}`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state === "online");
    }
  }, 120_000);
  afterAll(async () => {
    for (const one of undo.splice(0).reverse()) await one();
  });

  test("a note told on one computer shows once in both windows, new in the list, and no agent reads it", async () => {
    for (const [here, there] of both()) {
      expect(parseInboxSideNotesWanted(await poll(there))).toBe(true);
      const id = `sess-${there.name}:1`;
      await tell(there, id);
      // Its answer was lost, so the connection tells it again.
      await tell(there, id);
      for (const from of [there, here]) {
        await waitFor(`the note in ${from.name}'s window`, async () => ((await rootOf(from, there, there.thread)).side_notes ?? []).length > 0);
        expect((await rootOf(from, there, there.thread)).side_notes).toMatchObject([{ id, ...NOTE, session: `sess-${there.name}`, host: "claude-code" }]);
        await waitFor(`the row in ${from.name}'s list`, async () => (await rowOf(from, there, there.thread))?.latest_preview === "Heads up · The import now skips rows without a date.");
        expect(await rowOf(from, there, there.thread)).toMatchObject({ section: "new", unread: true });
      }
      const read = await there.client.callTool({ name: "read_thread", arguments: { thread_id: there.thread, project_path: there.folder, agent_session: `sess-${there.name}` } });
      expect(JSON.stringify(read)).toContain("Starting on the import.");
      expect(JSON.stringify(read)).not.toContain("skips rows");
    }
  }, 60_000);

  test("a reply from the other computer's window that quotes the note reaches the agent with the whole note", async () => {
    for (const [here, there] of both()) {
      const id = `sess-${there.name}:1`;
      const window = { Origin: at(here), "Sec-Fetch-Site": "same-origin" };
      const sent = await post(here, `/api/inbox/m/${there.id}/messages/${there.thread}/reply`, { words: "Add the count.", quote: { of: there.thread, note: id }, seen_through_seq: 1_000_000, idempotency_key: `quote-${here.name}` }, window);
      expect(sent.status).toBeLessThan(300);
      let command: Json | undefined;
      await waitFor("the reply on the session's poll", async () => !!(command = (JSON.parse(await poll(there)).commands as Json[])[0]));
      for (const said of [NOTE.label, NOTE.line, "how many were skipped", "Add the count."]) expect(command!.body).toContain(said);
    }
  }, 60_000);

  test("a note told again once the session works in another thread stays where it is", async () => {
    const other = await say(studio, "A second piece of work.");
    await tell(studio, "sess-Studio:1");
    await tell(studio, "sess-Studio:2");
    expect((await rootOf(studio, studio, other)).side_notes).toMatchObject([{ id: "sess-Studio:2" }]);
    expect((await rootOf(studio, studio, studio.thread)).side_notes).toMatchObject([{ id: "sess-Studio:1" }]);
  });
});
