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
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_SIDE_NOTE_EVENT, INBOX_SUBAGENT_META_KEY, parseInboxSideNotesWanted } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxSideNotes, type SideNoteEvidence, sideNotePlace, type SideNotePlace, type SideNotesDeps } from "./inbox-side-notes";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const NOTE = { label: "Heads up", line: "The import now skips rows without a date.", explanation: "* Nothing in the summary says how many were skipped." };

describe("which thread a note goes to", () => {
  const SINCE = 1_000;
  const here = (thread: string): SideNotePlace => ({ thread, machine: null });
  const far = (thread: string): SideNotePlace => ({ thread, machine: "ibx_laptop" });
  const cases: [string, SideNoteEvidence, SideNotePlace | null][] = [
    ["the turn's own writing beats the message that began it", { turn: { since: SINCE, thread: here("a") }, wrote: { ...here("b"), at: SINCE + 5 }, open: [here("a"), here("b")] }, here("b")],
    ["an earlier turn's writing does not", { turn: { since: SINCE, thread: here("a") }, wrote: { ...here("b"), at: SINCE - 5 }, open: [here("a"), here("b")] }, here("a")],
    ["a turn begun in the terminal that wrote nothing, with two open threads: nowhere", { turn: { since: SINCE, thread: null }, wrote: { ...here("b"), at: SINCE - 5 }, open: [here("a"), here("b")] }, null],
    ["the same with one of the two on another computer", { turn: { since: SINCE, thread: null }, wrote: null, open: [here("a"), far("b")] }, null],
    ["the only open thread", { turn: { since: SINCE, thread: null }, wrote: { ...here("a"), at: SINCE - 5 }, open: [here("a")] }, here("a")],
    ["no thread at all", { turn: { since: SINCE, thread: null }, wrote: null, open: [] }, null],
    ["nothing known of its turn: its writing counts for nothing", { turn: null, wrote: { ...here("b"), at: SINCE }, open: [here("a")] }, here("a")],
  ];
  for (const [name, evidence, expected] of cases) {
    test(name, () => {
      const place = sideNotePlace(evidence);
      expect(place && { thread: place.thread, machine: place.machine }).toEqual(expected);
    });
  }
});

// A thread there counts as one here does (inbox-shared-session.ts), or a note stays in the terminal for a thread nobody works in.
test("a linked computer's thread stands beside the one here only while it is open there: not archived, something in it lately, still linked", () => {
  const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const placed = (rows: Json[] | null, linked = true) => {
    const kept: string[] = [];
    const notes = createInboxSideNotes({
      store: { message: () => ({ resolved_at: null }), lastWroteOf: () => null, sessionThreads: () => [], addSideNote: (thread: string) => kept.push(thread) },
      turnOf: () => ({ turnAt: 1 }),
      sameAs: (session: string) => [session],
      open: () => ["here"],
      farWakes: { find: () => [], wokeFrom: () => [{ machine: "ibx_laptop", thread_id: "there" }] },
      machines: () => ({ heldWrite: () => null, holdWrite: () => null, listedRows: () => rows, machinesView: () => (linked ? [{ id: "ibx_laptop" }] : []) }),
    } as unknown as SideNotesDeps);
    notes.take({ host: "claude-code", session: "ses" }, { id: "ses:1", ...NOTE });
    return kept;
  };
  const row = { thread_id: "there", resolved_at: null, last_at: days(1) };
  for (const beside of [placed([row]), placed(null)]) expect(beside).toEqual([]);
  for (const alone of [placed([{ ...row, resolved_at: days(0) }]), placed([{ ...row, last_at: days(5) }]), placed([]), placed(null, false)]) expect(alone).toEqual(["here"]);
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
  const poll = (m: Machine, more: object = {}) => bridge(m, INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: m.folder, started_at: 1, busy: true, tags: true, ...more });
  const say = async (m: Machine, body: string, replyTo?: string, subagent?: string): Promise<string> => {
    const sent = (await m.client.callTool({ name: "send_message", arguments: { project_path: m.folder, body, agent_session: `sess-${m.name}`, agent_host: "claude-code", ...(replyTo ? { reply_to: replyTo } : {}) }, ...(subagent ? { _meta: { [INBOX_SUBAGENT_META_KEY]: { id: subagent, name: "Header row" } } } : {}) })) as { structuredContent: Json };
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
      // Asked for on an answer at once, and on one that was held first.
      for (const waitMs of [0, 50]) expect(parseInboxSideNotesWanted(await poll(there, { waitMs }))).toBe(true);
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

  test("a note of a session that works for a thread on the other computer goes into that thread, on both windows", async () => {
    for (const [here, there] of both()) {
      const session = `sess-${there.name}`;
      const own = async () => ((await rootOf(there, there, there.thread)).side_notes ?? []).map((note: Json) => note.id);
      const before = await own();
      const inThread = (id: string) => async () => {
        for (const from of [here, there]) {
          await waitFor(`${id} in ${from.name}'s window`, async () => ((await rootOf(from, here, here.thread)).side_notes ?? []).some((note: Json) => note.id === id && note.session === session && note.explanation === NOTE.explanation));
        }
      };
      // The person tags it there: that message begins its turn, and it writes nothing yet.
      await poll(there, { busy: false });
      const window = { Origin: at(here), "Sec-Fetch-Site": "same-origin" };
      const words = `Check the count, ${there.name}.`;
      const tagged = await post(here, `/api/inbox/messages/${here.thread}/reply`, { words, tags: [{ host: "claude-code", session, machine: there.id }], idempotency_key: `tag-${there.name}` }, window);
      expect(tagged.status).toBeLessThan(300);
      let command: Json | undefined;
      await waitFor("the tag on its poll", async () => !!(command = (JSON.parse(await poll(there, { busy: false })).commands as Json[]).find((one) => one.body === words)));
      await bridge(there, INBOX_BRIDGE_EVENT_PATH, { type: "delivered", id: command!.id });
      await poll(there);
      await tell(there, `${session}:far-1`);
      await tell(there, `${session}:far-1`);
      await inThread(`${session}:far-1`)();
      // A turn begun in its terminal that wrote nothing yet: its own thread, or the one it is tagged in. Nothing says which.
      await poll(there, { busy: false });
      await poll(there);
      expect(JSON.parse(await tell(there, `${session}:either`))).toEqual({ ok: true, thread: null });
      // One that writes there.
      await poll(there, { busy: false });
      await poll(there);
      await say(there, "Counted: 12 rows.", here.thread);
      await tell(there, `${session}:far-2`);
      await inThread(`${session}:far-2`)();
      expect(((await rootOf(here, here, here.thread)).side_notes as Json[]).filter((note) => note.id === `${session}:far-1`)).toHaveLength(1);
      expect(await own()).toEqual(before);
    }
  }, 60_000);

  test("a subagent's message in a thread on the other computer is not where its session works", async () => {
    for (const [here, there] of both()) {
      const id = `sess-${there.name}:after-subagent`;
      await poll(there, { busy: false });
      await poll(there);
      await say(there, "The dates are next.", there.thread);
      await say(there, "Looked at the header row.", here.thread, "a1");
      expect(JSON.parse(await tell(there, id))).toEqual({ ok: true, thread: there.thread });
      expect((await rootOf(there, there, there.thread)).side_notes).toContainEqual(expect.objectContaining({ id }));
    }
  }, 60_000);

  test("a note waits until this Inbox has heard from its session, and an archived thread takes none", async () => {
    const note = (session: string, id: string) => post(studio, INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", type: INBOX_BRIDGE_SIDE_NOTE_EVENT, note: { id, ...NOTE } }, { Authorization: `Bearer ${studio.server.token}` });
    // An Inbox that just started: "taken" would lose the note, so its connection keeps it and tells it again.
    expect((await note("sess-new", "sess-new:1")).status).toBe(503);
    const thread = await say(studio, "A third piece of work.");
    expect((await post(studio, `/api/inbox/messages/${thread}/resolve`, { resolved: true }, { Origin: at(studio), "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    expect(await (await note("sess-Studio", "sess-Studio:3")).json()).toEqual({ ok: true, thread: null });
    expect((await rootOf(studio, studio, thread)).side_notes).toBeUndefined();
  });
});
