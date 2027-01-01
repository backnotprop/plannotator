/**
 * The window's list read sends only what changed (#2593): `GET
 * /api/inbox/threads?since=<list_version>` and the window's own reader
 * (packages/inbox/listRead.ts, core's applyInboxListDelta), against a real
 * Inbox in a temp data dir.
 *
 * What this catches: a list put together from changes that differs in any
 * way from a full read (a row's state, sort order, counts, unread, questions,
 * snooze, archive, pins, projects, drafts, a linked machine's rows), for a
 * window that reads after every change and for one that fell several changes
 * behind; a version the server cannot answer as a change (another run's, a
 * forged one) answered as one; and a read without `since` (the phone, a
 * linked machine, an older window) answered any differently than before.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { createInboxCoordinators } from "./inbox-coordinators";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createListReader, type ListReadAnswer } from "../inbox/listRead";
import { inboxAgentsApart, inboxAgentsTogether } from "@plannotator/core/inbox-list-delta";
import type { InboxAgent, InboxAgentsGroup } from "@plannotator/core/inbox-types";
import { random } from "../../tests/helpers/inbox-random-changes";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxListVersions } from "./inbox-list-delta";

type Json = Record<string, any>;
type Model = Json & { sections: Json[]; snoozed?: Json[]; pins?: Json[]; list_version?: string };

/** The window's query (packages/inbox/api.ts `list`). */
const WINDOW_LIST = "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1";

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-list-delta-")));
  roots.push(root);
  return join(root, "data");
}

/** No tailnet: every `tailscale` call fails. */
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "not here" });

async function start(dataDir: string): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale });
  servers.push(server);
  return server;
}

async function getJson(server: InboxServer, path: string): Promise<Model> {
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Model;
}

/** The window's reader against this Inbox; `answers` records what each read was answered with. */
function windowReader(server: () => InboxServer) {
  const answers: ("delta" | "whole")[] = [];
  const reader = createListReader<Model>(async (since) => {
    // `same=1` and `apart=1` as the window asks: what is left out comes from the list the reader holds.
    const answer = (await getJson(server(), `${WINDOW_LIST}&same=1&apart=2&order=2&since=${encodeURIComponent(since)}`)) as ListReadAnswer<Model>;
    answers.push("delta" in answer && answer.delta ? "delta" : "whole");
    return answer;
  });
  return { reader, answers };
}

const withoutVersion = ({ list_version: _version, order_at: _order, agents_more: _more, boats: _boats, places: _places, ...model }: Model) => ({ ...model, agents: inboxAgentsTogether({ agents: model.agents, agents_more: _more, boats: _boats, places: _places }) });

/** The reader's list equals a full read of the same store, field for field. */
async function expectSameAsFull(server: InboxServer, merged: Model, step: string) {
  const full = await getJson(server, WINDOW_LIST);
  expect({ step, model: withoutVersion(merged) }).toEqual({ step, model: full });
}

const agent = (session: string, name = "Claude Code") => ({ kind: "agent" as const, host: "claude-code", session, name });
const QUESTION = ":::question\nShip the retry worker now?\n- Yes\n- No\n:::";

function seed(store: InboxStore) {
  const api = store.ensureProject({ name: "api", root: "/work/api" });
  const web = store.ensureProject({ name: "web", root: "/work/web" });
  const ids: Record<string, string> = {};
  ids.asks = store.sendMessage({ project_id: api.id, author: agent("ses_a"), body: `Before I ship it.\n\n${QUESTION}` }).message.id;
  ids.news = store.sendMessage({ project_id: api.id, author: agent("ses_b"), body: "The build is green." }).message.id;
  ids.quiet = store.sendMessage({ project_id: web.id, author: agent("ses_c"), body: "Docs updated." }).message.id;
  ids.later = store.sendMessage({ project_id: web.id, author: agent("ses_d"), body: "Second opinion on the layout." }).message.id;
  ids.gone = store.sendMessage({ project_id: web.id, author: agent("ses_e"), body: "A thread to delete." }).message.id;
  store.markSeen(ids.quiet);
  return { api: api.id, web: web.id, ids };
}

describe("the window's list read, only what changed", () => {
  test("a coordinator's window keeps its own archived rows across list changes without adding them to the main sections", async () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    const previous = process.env.PLANNOTATOR_EXPERIMENTAL;
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
    try {
      const initial = InboxStore.open(dir);
      const { ids, api } = seed(initial);
      const records = createInboxCoordinators(dir);
      const c = records.make({ thread_id: ids.asks, name: "Release" });
      records.add(c.id, { thread_id: ids.news, how: "adopted", from_message_id: null });
      const worker = initial.sendMessage({ project_id: api, author: agent("ses_q"), body: QUESTION, thread: "Check build" }).message.id;
      records.add(c.id, { thread_id: worker, how: "adopted", from_message_id: null });
      const inbox = await start(dir);
      inbox.store.setSnooze(worker, new Date(Date.now() + 3600000).toISOString());
      const decisions = async (query: string) => {
        const response = await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/decisions${query}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
        return ((await response.json()) as Json).decisions.map((d: Json) => d.thread.id);
      };
      expect(await decisions("")).not.toContain(worker);
      expect(await decisions("?worker=" + ids.asks)).not.toContain(worker);
      expect(await decisions("?worker=" + worker)).toContain(worker);
      expect(inbox.store.snoozedThreads().has(worker)).toBe(true);
      const path = WINDOW_LIST + "&grid=1";
      const reader = createListReader<Model>(async (since) => {
        const response = await fetch(`http://127.0.0.1:${inbox.port}${path}&same=1&since=${encodeURIComponent(since)}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
        return await response.json() as ListReadAnswer<Model>;
      });
      const rows = (list: Model) => list.sections.flatMap((s) => s.threads.map((row: Json) => row.thread_id));
      expect(rows(await reader.read())).toContain(ids.news);
      inbox.store.resolveThread(ids.news, true);
      inbox.store.resolveThread(ids.quiet, true);
      const archived = await reader.read();
      expect(rows(archived)).not.toContain(ids.news);
      expect(archived.coordinator_rows.map((r: Json) => r.thread_id)).toEqual([ids.news]);
      expect((await getJson(inbox, path)).coordinator_rows).toBeUndefined();
      inbox.store.resolveThread(ids.news, false);
      inbox.store.setSnooze(ids.news, new Date(Date.now() + 3600000).toISOString());
      const snoozed = await reader.read();
      expect(snoozed.coordinator_rows).toEqual([]);
      expect(snoozed.snoozed?.map((r) => r.thread_id)).toContain(ids.news);
      inbox.store.clearSnooze(ids.news);
      expect(rows(await reader.read())).toContain(ids.news);
    } finally {
      if (previous === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
      else process.env.PLANNOTATOR_EXPERIMENTAL = previous;
    }
  });

  test("after every step of a mix of events, the list put together from changes is the full list, for a window that reads each time and one that falls behind", async () => {
    const inbox = await start(scratch());
    const store = inbox.store;
    const { api, web, ids } = seed(store);
    const eager = windowReader(() => inbox);
    const behind = windowReader(() => inbox);
    await expectSameAsFull(inbox, await eager.reader.read(), "first read");
    await expectSameAsFull(inbox, await behind.reader.read(), "first read, the window that falls behind");

    const steps: [string, () => void | Promise<void>][] = [
      ["a new message in a thread", () => void store.sendMessage({ project_id: api, author: agent("ses_b"), body: "And the tests pass.", reply_to: ids.news })],
      ["a new thread", () => void (ids.fresh = store.sendMessage({ project_id: api, author: agent("ses_f"), body: "Started on the export." }).message.id)],
      [
        "an answer picked, not sent (unsent work)",
        () => {
          const question = store.questionsOf(ids.asks)[0]!;
          store.savePicks(ids.asks, [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: question.kind, prompt: question.prompt, selected: ["Yes"] } }]);
        },
      ],
      [
        "the answer sent",
        () => {
          const question = store.questionsOf(ids.asks)[0]!;
          store.sendReply(ids.asks, { words: "Go.", questions: [{ key: question.key, revision: question.revision }], idempotency_key: "send-1" });
        },
      ],
      ["a reply draft typed", () => void store.saveReplyDraft(ids.later, { body: "Half a thought" })],
      ["a thread looked at", () => void store.markSeen(ids.news)],
      ["Mark read", () => void store.markRead(ids.later, true)],
      ["Mark unread", () => void store.markUnread(ids.quiet)],
      ["archived", () => void store.resolveThread(ids.news, true, "person")],
      ["pinned (an archived thread stays pinned)", () => void store.setPinned(ids.news, true)],
      ["another pinned", () => void store.setPinned(ids.quiet, true)],
      ["snoozed", () => void store.setSnooze(ids.fresh, new Date(Date.now() + 2 * 86_400_000).toISOString())],
      ["an agent writes in a snoozed thread", () => void store.sendMessage({ project_id: api, author: agent("ses_f"), body: "Export half done.", reply_to: ids.fresh })],
      ["unsnoozed", () => store.clearSnooze(ids.fresh)],
      ["deleted", () => store.deleteThread(ids.gone)],
      ["a new project", () => void (ids.other = store.sendMessage({ project_id: store.ensureProject({ name: "ops", root: "/work/ops" }).id, author: agent("ses_g"), body: "Disk at 80%." }).message.id)],
      ["a project of the same folder name (labels change)", () => void store.sendMessage({ project_id: store.ensureProject({ name: "api", root: "/other/api" }).id, author: agent("ses_h"), body: "Same name, other folder." })],
      ["a project renamed", () => void store.renameProject(web, "website")],
      ["a project's threads moved into another (combine)", () => void store.combineProject(web, api)],
      ["the person starts a thread to a session", () => void (ids.mine = store.startPersonThread({ project_id: api, body: "Can you look at the flaky test?", to: { host: "claude-code", session: "ses_y" }, idempotency_key: "start-1" }).message.id)],
      ["the person's thread moved to another session", () => void store.readdressMessage(ids.mine, { host: "claude-code", session: "ses_z" })],
      ["unarchived", () => void store.resolveThread(ids.news, false, "person")],
      ["unpinned", () => void store.setPinned(ids.quiet, false)],
      ["an agent writes after the archive (comes back)", () => {
        store.resolveThread(ids.other, true, "person");
        store.sendMessage({ project_id: store.message(ids.other)!.project_id, author: agent("ses_g"), body: `Disk at 95%.\n\n${QUESTION}`, reply_to: ids.other });
      }],
      ["the reply draft discarded", () => void store.saveReplyDraft(ids.later, { body: "", base: store.replyDraft(ids.later)?.updated_at ?? null })],
      ["nothing changed", () => {}],
    ];
    let index = 0;
    for (const [step, act] of steps) {
      await act();
      await expectSameAsFull(inbox, await eager.reader.read(), step);
      // The other window reads every third step: several changes at once, rows that came and went meanwhile.
      if (++index % 3 === 0) await expectSameAsFull(inbox, await behind.reader.read(), `${step} (several steps behind)`);
    }
    await expectSameAsFull(inbox, await behind.reader.read(), "the window behind catches up");
    // Every read after the first was answered with the changes only: the point of it.
    expect(eager.answers[0]).toBe("whole");
    expect(eager.answers.slice(1).every((answer) => answer === "delta")).toBe(true);
    expect(behind.answers.slice(1).every((answer) => answer === "delta")).toBe(true);
  }, 60_000);

  test("a change is small: one agent message among many threads sends that one row, not the list", async () => {
    const inbox = await start(scratch());
    const store = inbox.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const threads = Array.from({ length: 60 }, (_, i) => store.sendMessage({ project_id: project.id, author: agent(`ses_${i}`), body: `Update ${i}: ${"words ".repeat(40)}` }).message.id);
    const first = await getJson(inbox, `${WINDOW_LIST}&since=`);
    store.sendMessage({ project_id: project.id, author: agent("ses_7"), body: "One more.", reply_to: threads[7] });
    const response = await fetch(`http://127.0.0.1:${inbox.port}${WINDOW_LIST}&since=${first.list_version}`);
    const text = await response.text();
    const answer = JSON.parse(text) as Json;
    expect(answer.delta.rows.map((row: Json) => row.thread_id)).toEqual([threads[7]]);
    const full = await (await fetch(`http://127.0.0.1:${inbox.port}${WINDOW_LIST}`)).text();
    expect(text.length * 4).toBeLessThan(full.length);
  }, 30_000);

  test("a delta leaves out the fields that did not change since (projects, labels) only for a window that asks", async () => {
    const inbox = await start(scratch());
    const store = inbox.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const threads = Array.from({ length: 5 }, (_, i) => store.sendMessage({ project_id: project.id, author: agent(`ses_${i}`), body: `Update ${i}` }).message.id);
    const first = await getJson(inbox, `${WINDOW_LIST}&same=1&since=`);
    store.sendMessage({ project_id: project.id, author: agent("ses_1"), body: "One more.", reply_to: threads[1] });
    const asked = await getJson(inbox, `${WINDOW_LIST}&same=1&since=${first.list_version}`);
    expect(asked.delta.same).toContain("projects");
    expect(asked.projects).toBeUndefined();
    // Another read from the same list without `same`: every field as before.
    const older = await getJson(inbox, `${WINDOW_LIST}&since=${first.list_version}`);
    expect(older.delta.same).toBeUndefined();
    expect(older.projects).toBeDefined();
    // A field that changed since (a new project) is sent.
    store.ensureProject({ name: "web", root: "/work/web" });
    const moved = await getJson(inbox, `${WINDOW_LIST}&same=1&since=${first.list_version}`);
    expect(moved.delta.same ?? []).not.toContain("projects");
    expect(moved.projects.map((p: Json) => p.name).sort()).toEqual(["api", "web"]);
  }, 30_000);

  test("a read without since is answered exactly as before (the phone, a linked machine, an older window); with since it carries a version", async () => {
    const inbox = await start(scratch());
    seed(inbox.store);
    for (const query of ["/api/inbox/threads", "/api/inbox/threads?archived=exclude", WINDOW_LIST]) {
      const plain = await getJson(inbox, query);
      expect("list_version" in plain).toBe(false);
      expect("delta" in plain).toBe(false);
      const asked = await getJson(inbox, `${query}${query.includes("?") ? "&" : "?"}since=`);
      expect(typeof asked.list_version).toBe("string");
      expect(withoutVersion(asked)).toEqual(plain);
    }
  }, 30_000);

  test("a version the server cannot answer as a change gets the whole list: another run's, a forged one, another query's", async () => {
    const dataDir = scratch();
    let inbox = await start(dataDir);
    const { api } = seed(inbox.store);
    const window = windowReader(() => inbox);
    await window.reader.read();
    const held = (await getJson(inbox, `${WINDOW_LIST}&since=`)).list_version!;
    // A forged version (this run, a number past any it gave) and another query's version.
    const [run, kind] = held.split(".");
    expect("delta" in (await getJson(inbox, `${WINDOW_LIST}&since=${run}.${kind}.99999`))).toBe(false);
    expect("delta" in (await getJson(inbox, `${WINDOW_LIST}&since=garbage`))).toBe(false);
    const other = (await getJson(inbox, `/api/inbox/threads?since=`)).list_version!;
    expect("delta" in (await getJson(inbox, `${WINDOW_LIST}&since=${other}`))).toBe(false);
    // The Inbox restarts (an update): the window's version is from the run before.
    inbox.stop();
    servers.splice(servers.indexOf(inbox), 1);
    inbox = await start(dataDir);
    inbox.store.sendMessage({ project_id: api, author: agent("ses_after"), body: "After the restart." });
    await expectSameAsFull(inbox, await window.reader.read(), "after a restart");
    expect(window.answers).toEqual(["whole", "whole"]);
    // And changes again from there.
    inbox.store.sendMessage({ project_id: api, author: agent("ses_after"), body: "Again." });
    await expectSameAsFull(inbox, await window.reader.read(), "the next read");
    expect(window.answers.at(-1)).toBe("delta");
  }, 60_000);

  test("most rows changed at once (a long sleep, a big batch): the whole list, not a change as big as it", async () => {
    const inbox = await start(scratch());
    const store = inbox.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const threads = Array.from({ length: 40 }, (_, i) => store.sendMessage({ project_id: project.id, author: agent(`ses_${i}`), body: `Update ${i}` }).message.id);
    const window = windowReader(() => inbox);
    await window.reader.read();
    for (const id of threads.slice(0, 30)) store.markSeen(id);
    await expectSameAsFull(inbox, await window.reader.read(), "after most rows changed");
    expect(window.answers).toEqual(["whole", "whole"]);
  }, 30_000);
});

describe("a linked machine's rows in the window's list", () => {
  const OTHER = "ibx_01K00000000000000000000000";
  const SELF = "ibx_01K00000000000000000000001";

  test("rows another machine adds, changes and drops are put together exactly as a full read has them", async () => {
    const dataDir = scratch();
    // The other machine: its list is what this test says, and its stream sends a record whenever the test changes it.
    const row = (id: string, fields: Json = {}) => ({
      thread_id: id,
      subject: `Far ${id.slice(-2)}`,
      section: "waiting",
      unread: true,
      unseen: 1,
      created_at: "2026-11-01T09:00:00.000Z",
      last_at: "2026-11-01T10:00:00.000Z",
      resolved_at: null,
      // Every field a real row carries: the window's reader fills in one that is missing (listReadable.ts).
      author: agent("ses_far"),
      questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
      sent: null,
      project: { id: "prj_01KFAR0000000000000000000A", name: "far-api" },
      ...fields,
    });
    let farCursor = 1;
    let farRows: Json[] = [row("msg_01KFAR00000000000000000001"), row("msg_01KFAR00000000000000000002", { section: "new", last_at: "2026-11-01T09:00:00.000Z" })];
    const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
    const encoder = new TextEncoder();
    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        if (route === "health") return Response.json({ ok: true, inbox_id: OTHER, machine_links: 1, version: "peer" });
        if (route === "events") {
          return new Response(
            new ReadableStream({
              start: (c) => {
                streams.add(c);
                c.enqueue(encoder.encode(`event: hello\ndata: {"cursor":${farCursor}}\n\n`));
              },
              cancel: () => {},
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          );
        }
        if (route === "threads") {
          const sections = ["stopped", "holding", "waiting", "new", "sent", "quiet"].map((id) => ({ id, label: id, threads: farRows.filter((r) => r.section === id) }));
          return Response.json({ cursor: farCursor, sections, projects: [{ id: "prj_01KFAR0000000000000000000A", name: "far-api", threads: farRows.length, unread: 1 }] });
        }
        return Response.json({ ok: true });
      },
    });
    /** The other machine changes: a record on its stream, so this Inbox reads its list again. */
    const farChange = (rows: Json[]) => {
      farRows = rows;
      farCursor += 1;
      for (const c of streams) c.enqueue(encoder.encode(`id: ${farCursor}\nevent: record\ndata: {"seq":${farCursor},"kind":"project","id":"x"}\n\n`));
    };
    const link = { id: OTHER, name: "Mini", token: "tok_x", transport: { kind: "tailnet", url: `http://127.0.0.1:${peer.port}` }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: SELF }, links: [link] }), { mode: 0o600 });
    const inbox = await start(dataDir);
    try {
      seed(inbox.store);
      /** This Inbox holds the far list at this cursor. */
      const farListed = async (cursor: number) => {
        for (let waited = 0; waited < 10_000; waited += 50) {
          const machines = (await getJson(inbox, "/api/inbox/machines")).machines as Json[];
          if (machines.some((m) => m.id === OTHER && m.list_cursor === cursor && m.state === "online")) return;
          await Bun.sleep(50);
        }
        throw new Error(`the far list at ${cursor} never arrived`);
      };
      await farListed(farCursor);
      const window = windowReader(() => inbox);
      const first = await window.reader.read();
      expect(first.sections.flatMap((s: Json) => s.threads).filter((r: Json) => r.machine === OTHER)).toHaveLength(2);
      await expectSameAsFull(inbox, first, "the far rows merged");

      // Each step makes the far rows from the rows before it.
      const steps: [string, (rows: Json[]) => Json[]][] = [
        ["a far row changes (a look, it sinks to quiet)", (rows) => [rows[0]!, { ...rows[1]!, section: "quiet", unread: false, unseen: 0 }]],
        ["a far row is added", (rows) => [...rows, row("msg_01KFAR00000000000000000003", { section: "stopped", last_at: "2026-11-01T11:00:00.000Z" })]],
        ["a far row is dropped (archived or deleted there)", (rows) => rows.filter((r) => !r.thread_id.endsWith("01"))],
        ["a far row moves to the top", (rows) => rows.map((r) => (r.thread_id.endsWith("02") ? { ...r, last_at: "2026-11-02T00:00:00.000Z", section: "new", unread: true } : r))],
        ["the dropped row comes back as it was", (rows) => [...rows, row("msg_01KFAR00000000000000000001")]],
      ];
      for (const [step, next] of steps) {
        farChange(next(farRows));
        await farListed(farCursor);
        await expectSameAsFull(inbox, await window.reader.read(), step);
      }
      // And this Inbox's own rows still change beside them.
      inbox.store.sendMessage({ project_id: inbox.store.listProjects()[0]!.id, author: agent("ses_local"), body: "Local news." });
      await expectSameAsFull(inbox, await window.reader.read(), "a local message beside the far rows");
      expect(window.answers.slice(1).every((answer) => answer === "delta")).toBe(true);
    } finally {
      for (const c of streams) {
        try {
          c.close();
        } catch {}
      }
      peer.stop(true);
    }
  }, 60_000);
});

test.each([false, true])("1,000 agents past the first 40: a read carries the ones that changed, and the groups are put together as they are (the first 40 apart too: %p)", async (first) => {
  const one = (i: number, state: InboxAgent["state"] = "idle", machine = `bx_${i}`) =>
    ({ id: `lch_${i}`, session: `ses_${i}`, host: "codex", project: { id: "prj_1", name: "ledger" }, state, waiting: 0, live: true, started_at: null, last_seen_at: null, ...(i % 2 === 0 ? { boat: { machine } } : { runs_in: { in: "conductor" } }) }) as InboxAgent;
  let mine = Array.from({ length: 1000 }, (_, i) => one(i));
  let top = first ? Array.from({ length: 40 }, (_, i) => one(5000 + i)) : [one(5000)];
  const theirs = [one(0, "working", "bx_far")];
  const groups = (): InboxAgentsGroup[] => [
    {
      machine: "ibx_a", agents: top, total: mine.length + top.length, ended_today: 0,
      ...(mine.length ? {
        past_cap: mine,
        boats: mine.filter((a) => a.boat).map((a) => a.session),
        places: { "conductor-app": mine.filter((a) => a.runs_in).map((a) => a.session).sort() },
      } : {}),
    },
    { machine: "ibx_b", agents: [], total: 1, ended_today: 0, past_cap: theirs },
  ];
  const versions = createInboxListVersions();
  let bytes = 0;
  let fields: string[] = [];
  const reader = createListReader<Model>(async (since) => {
    const text = JSON.stringify(versions.answer("window", { sections: [], ...inboxAgentsApart(groups(), first) }, since || null, { same: true, maps: ["agents_more"] }));
    bytes = text.length;
    fields = Object.keys(JSON.parse(text));
    return JSON.parse(text);
  });
  const read = async () => {
    const list = (all: InboxAgentsGroup[]) => all.map((g) => ({ ...g, boats: undefined, past_cap: [...(g.past_cap ?? [])].sort((a, b) => a.id.localeCompare(b.id)) }));
    const model = await reader.read();
    expect(list(inboxAgentsTogether(model as any)!)).toEqual(list(groups()));
    expect(model.boats).toEqual(mine.filter((a) => a.boat).map((a) => a.session).sort());
    return bytes;
  };
  expect(await read()).toBeGreaterThan(100_000);
  expect(await read()).toBeLessThan(1_000);
  mine = mine.map((a, i) => (i === 7 ? one(7, "working") : a));
  expect(await read()).toBeLessThan(1_500);
  expect(fields).not.toContain("boats");
  expect(fields).not.toContain("places");
  if (first) {
    top = top.map((a, i) => (i === 3 ? one(5003, "working") : a));
    expect(await read()).toBeLessThan(1_500);
    // Another order, and one trades places with an agent past the first 40.
    top = [mine[0]!, ...top.slice(1).reverse()];
    mine = [one(5000), ...mine.slice(1)];
    await read();
  }
  const left = mine[7]!;
  mine = mine.filter((a) => a !== left);
  await read();
  mine = [...mine, left];
  await read();
  mine = [];
  await read();
});

test("two windows on one shared model each get what changed since their own list, and a row is hashed once for both", () => {
  let hashed = 0;
  const versions = createInboxListVersions({ hash: (text) => ((hashed += text.startsWith("{") ? 1 : 0), Bun.hash(text)) });
  const model = (...at: number[]) => ({ sections: [{ id: "new", label: "New", threads: at.map((n, i) => ({ thread_id: `msg_${i}`, at: n })) }] }) as never;
  const ids = (answer: unknown) => (answer as Model).delta?.rows.map((row: Json) => row.thread_id);
  const older = (versions.answer("k", model(1, 1, 1), null) as Model).list_version!;
  const newer = (versions.answer("k", model(1, 2, 1), older) as Model).list_version!;
  const shared = model(1, 2, 2);
  hashed = 0;
  expect(ids(versions.answer("k", shared, older))).toEqual(["msg_1", "msg_2"]);
  const once = hashed;
  expect(ids(versions.answer("k", shared, newer))).toEqual(["msg_2"]);
  expect(hashed).toBe(once);
});

test("an order that moved comes as the threads that moved, and only for the order it started from: any other is read again", async () => {
  const next01 = random(7);
  const pick = (n: number) => Math.floor(next01() * n);
  const versions = createInboxListVersions();
  let next = 0;
  let sections = ["new", "waiting", "quiet"].map((id) => ({ id, label: id, threads: Array.from({ length: 300 }, () => ({ thread_id: `msg_${next++}`, at: 0 })) }));
  const answer = (since: string | null) => JSON.parse(JSON.stringify(versions.answer("window", { sections } as never, since, { same: true, order: true, moves: true }))) as Model & { list_version: string };
  const window = () => {
    let reads = 0;
    const reader = createListReader<Model>(async (since) => (reads++, answer(since || null) as ListReadAnswer<Model>));
    return { ...reader, reads: () => reads };
  };
  const plain = (all: Json[]) => all.map((section) => section.threads.map((row: Json) => `${row.thread_id}:${row.at}`));
  const shows = (model: unknown) => expect(plain((model as Model).sections)).toEqual(plain(sections));
  /** A few threads written to and moved, one gone, one new; `quietly`: moved with their rows as they were. */
  const change = (n: number, quietly = false) => {
    sections = sections.map((section) => ({ ...section, threads: [...section.threads] }));
    for (let i = 0; i < n; i++) {
      const from = sections[pick(3)]!.threads;
      const [row] = from.splice(pick(from.length), 1);
      const to = sections[pick(3)]!.threads;
      to.splice(pick(to.length), 0, quietly ? row! : { ...row!, at: row!.at + 1 });
    }
    sections[pick(3)]!.threads.splice(pick(200), 1);
    sections[pick(3)]!.threads.unshift({ thread_id: `msg_${next++}`, at: 0 });
  };
  const near = window();
  const far = window();
  let since = answer(null).list_version;
  shows(await near.read());
  shows(await far.read());
  let small = 0;
  let misses = 0;
  for (let round = 0; round < 200; round++) {
    change(1 + pick(4), round % 10 === 9);
    // Between two frames one window reads: what it holds is not what the next frame starts from.
    if (round % 3 === 0) shows(await near.read());
    if (round % 3 === 0) change(2);
    const frame = answer(since);
    since = frame.list_version;
    if (frame.delta?.order_moved) {
      small++;
      expect(JSON.stringify(frame).length).toBeLessThan(4_000);
    }
    for (const w of [near, far]) {
      const taken = w.take({ asked: "", ...frame } as never);
      if (taken === null) misses++;
      shows(taken === null || taken === "held" ? await w.read() : taken);
    }
  }
  expect(small).toBeGreaterThan(150);
  expect(misses).toBeGreaterThan(20);
  expect(far.reads()).toBe(1);
});
