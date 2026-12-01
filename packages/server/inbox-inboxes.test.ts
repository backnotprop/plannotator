/**
 * Multiple Inboxes' routes and rules (inbox-inboxes.ts) over a real store in a temp folder, called directly: New Inbox,
 * rename, recolour, reorder, delete (its threads go to the first, none deleted), Move to Inbox… (an id checked by form
 * only), the guards, the list scoped to one Inbox with what waits in each, every thread in exactly one Inbox, the tab's
 * count over every Inbox; where a new thread starts, rung by rung; thread names staying per project; an agent's reads
 * over every Inbox; the project menu's batch actions on the Inbox shown only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { inboxListSections } from "@plannotator/shared/inbox/list";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { readMoveLines } from "@plannotator/shared/inbox/move";
import { INBOX_SESSION_INBOXES_FILE, INBOX_THREAD_INBOXES_FILE } from "@plannotator/shared/inbox/inboxes";
import { archiveProject, markProjectRead } from "@plannotator/shared/inbox/project-batch";
import { createInboxInboxes } from "./inbox-inboxes";
import { listScopedRows } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string): InboxAuthor => ({ kind: "agent", host: "claude-code", session, name: null });
const SESSION = "srv-session";

function setup(dir?: string, routed = false) {
  const root = dir ?? mkdtempSync(join(tmpdir(), "plannotator-inbox-inboxes-"));
  if (!dir) roots.push(root);
  // `routed`: the server's own wiring, every Inbox's store behind the router (Move to Inbox… moves the records).
  const stores = routed ? openInboxStores(root) : null;
  const store = stores?.first ?? InboxStore.open(root);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  let changes = 0;
  store.inboxes.onChange(() => void (changes += 1));
  let crossSite = false;
  const continues = new Map<string, string[]>();
  const inboxes = createInboxInboxes({
    // The feature's switch on (config.json `inboxMultipleInboxes`); off is inbox-inboxes-off.test.ts.
    on: () => true,
    store,
    ...(stores
      ? {
          moveThread: (threadId: string, to: string, placed?: boolean) => stores.moveThread(threadId, to, placed ? { placed: true } : {}),
          placeThreads: (threadIds: readonly string[], to: string) => stores.moveThreads(threadIds, to, { placed: true }).refused,
          holderOf: (threadId: string) => stores.forThread(threadId),
          heldIn: (threadId: string) => {
            const held = stores.ofThread(threadId);
            return held ? stores.boxOf(held) : null;
          },
        }
      : {}),
    serverSession: SESSION,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    continuesOf: (session) => continues.get(session) ?? [],
    refuseCrossSite: () => (crossSite ? Response.json({ code: "cross_site" }, { status: 403 }) : null),
  });
  const call = async (method: string, path: string, body?: Record<string, unknown>) => {
    const req = new Request(`http://127.0.0.1${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
    const res = await inboxes.route(req, new URL(req.url));
    return { status: res?.status ?? 0, body: (res ? await res.json() : null) as any };
  };
  const send = (session: string, body: string, thread: string) => store.sendMessage({ project_id: project.id, author: agent(session), body, thread }).message;
  // The window had focus showing this Inbox (POST /api/inbox/window's `used` with `inbox`).
  const shown = (id: string) => store.inboxes.setLastShown(id);
  return { root, stores, store, project, inboxes, call, send, shown, continues, changes: () => changes, setCrossSite: (on: boolean) => void (crossSite = on) };
}

const sectionsOf = (rows: InboxListRow[]) => inboxListSections(rows);

describe("the Inboxes' routes", () => {
  test("New Inbox, rename, recolour, reorder; the first is listed and can be renamed; each change tells the windows", async () => {
    const t = setup();
    const empty = await t.call("GET", "/api/inbox/inboxes");
    expect(empty.body.inboxes.map((i: any) => [i.id, i.name])).toEqual([[INBOX_FIRST_ID, "Inbox"]]);
    const made = await t.call("POST", "/api/inbox/inboxes", { name: "  Home   lab ", colour: "teal" });
    expect(made.status).toBe(201);
    expect(made.body.inbox).toMatchObject({ name: "Home lab", colour: "teal" });
    expect(made.body.inbox.id).toMatch(/^box_[0-9A-HJKMNP-TV-Z]{26}$/);
    const other = (await t.call("POST", "/api/inbox/inboxes", { name: "Open source", colour: "green" })).body.inbox;
    await t.call("POST", `/api/inbox/inboxes/${INBOX_FIRST_ID}`, { name: "Client work", colour: "amber" });
    await t.call("POST", `/api/inbox/inboxes/${other.id}`, { colour: "blue" });
    const reordered = await t.call("POST", "/api/inbox/inboxes", { order: [other.id, INBOX_FIRST_ID, made.body.inbox.id] });
    expect(reordered.body.inboxes.map((i: any) => [i.name, i.colour])).toEqual([
      ["Open source", "blue"],
      ["Client work", "amber"],
      ["Home lab", "teal"],
    ]);
    expect(t.changes()).toBe(5);
    expect(existsSync(join(inboxDir(t.root), "inboxes.json"))).toBe(true);
  });

  test("refusals: a bad name or colour, an unknown Inbox, deleting the first, another site, another server session", async () => {
    const t = setup();
    await expect(t.call("POST", "/api/inbox/inboxes", { name: "   ", colour: "teal" })).rejects.toBeInstanceOf(InboxError);
    await expect(t.call("POST", "/api/inbox/inboxes", { name: "Writing", colour: "plaid" })).rejects.toBeInstanceOf(InboxError);
    await expect(t.call("POST", "/api/inbox/inboxes/box_01KZZZZZZZZZZZZZZZZZZZZZZZ", { name: "X" })).rejects.toMatchObject({ code: "inbox_not_found" });
    await expect(t.call("POST", `/api/inbox/inboxes/${INBOX_FIRST_ID}`, { deleted: true })).rejects.toBeInstanceOf(InboxError);
    // Deleting one already gone changes nothing and is no error (another window deleted it first).
    expect((await t.call("POST", "/api/inbox/inboxes/box_01KZZZZZZZZZZZZZZZZZZZZZZZ", { deleted: true })).status).toBe(200);
    expect((await t.call("POST", "/api/inbox/inboxes", { name: "Writing", colour: "teal", serverSession: "old" })).status).toBe(409);
    t.setCrossSite(true);
    expect((await t.call("POST", "/api/inbox/inboxes", { name: "Writing", colour: "teal" })).status).toBe(403);
    expect((await t.call("GET", "/api/inbox/inboxes")).body.inboxes).toHaveLength(1);
    expect(await t.inboxes.route(new Request("http://127.0.0.1/api/inbox/pins", { method: "POST" }), new URL("http://127.0.0.1/api/inbox/pins"))).toBeNull();
  });

  test("Move to Inbox…, and deleting an Inbox moves its threads back to the first: nothing is deleted", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    const b = t.send("ses_b", "Invoice rounding", "Invoices");
    const moved = await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    expect(moved.body).toEqual({ thread_id: a.id, inbox: lab.id });
    expect((await t.call("GET", `/api/inbox/inboxes?thread=${a.id}`)).body.thread_inbox).toBe(lab.id);
    expect((await t.call("GET", `/api/inbox/inboxes?thread=${b.id}`)).body.thread_inbox).toBe(INBOX_FIRST_ID);
    await t.call("POST", `/api/inbox/inboxes/${lab.id}`, { deleted: true });
    expect(t.inboxes.inboxOfThread(a.id)).toBe(INBOX_FIRST_ID);
    expect(t.store.rowsIn({ inbox: "all" }).map((row) => row.thread_id).sort()).toEqual([a.id, b.id].sort());
    expect(t.store.rowsIn({ inbox: INBOX_FIRST_ID }).map((row) => row.thread_id).sort()).toEqual([a.id, b.id].sort());
  });

  test("Move to Inbox… moves the thread's records into that Inbox's store, and a restart finds it there", async () => {
    const t = setup(undefined, true);
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    const b = t.send("ses_b", "Invoice rounding", "Invoices");
    const moved = await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    expect(moved.body).toEqual({ thread_id: a.id, inbox: lab.id });
    expect(t.stores!.opened(lab.id)!.isThreadRoot(a.id)).toBe(true);
    expect(t.store.isThreadRoot(a.id)).toBe(false);
    expect(t.store.isThreadRoot(b.id)).toBe(true);
    expect((await t.call("GET", `/api/inbox/inboxes?thread=${a.id}`)).body.thread_inbox).toBe(lab.id);
    // Moved back: the first Inbox's store holds it again.
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: INBOX_FIRST_ID });
    expect(t.store.isThreadRoot(a.id)).toBe(true);
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    const again = openInboxStores(t.root);
    expect(again.opened(lab.id)!.isThreadRoot(a.id)).toBe(true);
    expect(again.first.isThreadRoot(a.id)).toBe(false);
    await expect(t.call("POST", "/api/inbox/threads/msg_01KZZZZZZZZZZZZZZZZZZZZZZZ/inbox", { inbox: lab.id })).rejects.toMatchObject({ code: "thread_not_found" });
  });

  test("a moved thread's Inbox is read from its store alone: no side-file entry, a re-read of the first keeps it, the windows told once per move", async () => {
    const t = setup(undefined, true);
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    const b = t.send("ses_b", "Invoice rounding", "Invoices");
    const told: unknown[] = [];
    t.store.inboxes.onChange((change) => void told.push(change));
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    expect(told).toEqual([{ kind: "move", thread_id: a.id, from: INBOX_FIRST_ID, to: lab.id }]);
    const side = join(t.store.dir, INBOX_THREAD_INBOXES_FILE);
    expect(existsSync(side) ? JSON.parse(readFileSync(side, "utf8")).threads[a.id] : undefined).toBeUndefined();
    // A delete in the first Inbox re-reads its store (which prunes side entries of threads it does not hold).
    t.store.deleteThread(b.id);
    expect(t.inboxes.inboxOfThread(a.id)).toBe(lab.id);
    expect((await t.call("GET", `/api/inbox/inboxes?thread=${a.id}`)).body.thread_inbox).toBe(lab.id);
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: INBOX_FIRST_ID });
    expect(told.at(-1)).toEqual({ kind: "move", thread_id: a.id, from: lab.id, to: INBOX_FIRST_ID });
    expect(t.inboxes.inboxOfThread(a.id)).toBe(INBOX_FIRST_ID);
  });

  test("at start, a thread the old side file put in another Inbox moves into that Inbox's store, once", async () => {
    const t = setup(undefined, true);
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    // A tester's data from before the move: the side file alone said where the thread was.
    t.store.inboxes.setThread(a.id, lab.id);
    const again = setup(t.root, true);
    expect(again.stores!.opened(lab.id)?.isThreadRoot(a.id)).toBe(true);
    expect(again.store.isThreadRoot(a.id)).toBe(false);
    expect(again.inboxes.inboxOfThread(a.id)).toBe(lab.id);
    expect(again.store.inboxes.placedThreads()).toEqual([]);
    // The person did not move it now: the move is marked so no agent is told it moved.
    expect(readMoveLines(again.store.dir).filter((entry) => entry.thread === a.id).every((entry) => entry.placed === true)).toBe(true);
    // Another start moves nothing again.
    const third = setup(t.root, true);
    expect(third.stores!.opened(lab.id)?.isThreadRoot(a.id)).toBe(true);
    expect(third.inboxes.inboxOfThread(a.id)).toBe(lab.id);
  });

  test("at start, the fold re-reads each store as often for eight placed threads as for one (S15), and every one lands", async () => {
    /** A start with `count` threads the side file placed in another Inbox: the re-reads of each store while it runs. */
    const start = async (count: number) => {
      const t = setup(undefined, true);
      const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
      const placed = Array.from({ length: count }, (_, i) => t.send(`ses_${i}`, `Note ${i}`, `Thread ${i}`).id);
      for (const id of placed) t.store.inboxes.setThread(id, lab.id);
      const proto = InboxStore.prototype as unknown as { reload: (...args: unknown[]) => unknown };
      const real = proto.reload;
      const reads = new Map<string, number>();
      proto.reload = function (this: InboxStore, ...args: unknown[]) {
        reads.set(this.dir, (reads.get(this.dir) ?? 0) + 1);
        return real.apply(this, args);
      };
      let again: ReturnType<typeof setup>;
      try {
        again = setup(t.root, true);
      } finally {
        proto.reload = real;
      }
      const box = again.stores!.opened(lab.id)!;
      expect(placed.every((id) => box.isThreadRoot(id) && !again.store.isThreadRoot(id))).toBe(true);
      expect(again.store.inboxes.placedThreads()).toEqual([]);
      return { first: reads.get(again.store.dir) ?? 0, box: reads.get(box.dir) ?? 0 };
    };
    const one = await start(1);
    expect(one.first).toBeGreaterThan(0);
    expect(await start(8)).toEqual(one);
  });

  test("with the stores wired, Move to Inbox… into an Inbox this computer does not have (unknown or deleted) is refused and makes no store", async () => {
    const t = setup(undefined, true);
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    const unknown = "box_01KZZZZZZZZZZZZZZZZZZZZZZZ";
    await expect(t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: unknown })).rejects.toMatchObject({ code: "inbox_not_found" });
    expect(existsSync(join(t.root, "inboxes", unknown))).toBe(false);
    const gone = (await t.call("POST", "/api/inbox/inboxes", { name: "Old", colour: "teal" })).body.inbox;
    await t.call("POST", `/api/inbox/inboxes/${gone.id}`, { deleted: true });
    await expect(t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: gone.id })).rejects.toMatchObject({ code: "inbox_not_found" });
    expect(t.store.isThreadRoot(a.id)).toBe(true);
  });

  test("Move to Inbox… checks the id's form only: a well-formed id not known here is kept (a forwarded write must not get a 4xx)", async () => {
    const t = setup();
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    const later = "box_01KZZZZZZZZZZZZZZZZZZZZZZZ";
    const moved = await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: later });
    expect(moved.status).toBe(200);
    // It reads as the first Inbox until that Inbox exists here.
    expect(moved.body.inbox).toBe(INBOX_FIRST_ID);
    await expect(t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: "home" })).rejects.toMatchObject({ code: "validation_error" });
    await expect(t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: "ibx_01KZZZZZZZZZZZZZZZZZZZZZZZ" })).rejects.toMatchObject({ code: "validation_error" });
    await expect(t.call("POST", "/api/inbox/threads/msg_01KZZZZZZZZZZZZZZZZZZZZZZZ/inbox", { inbox: later })).rejects.toMatchObject({ code: "thread_not_found" });
  });
});

describe("the list of one Inbox", () => {
  test("every thread is in exactly one Inbox; counts per Inbox; the tab counts every Inbox", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const gone = (await t.call("POST", "/api/inbox/inboxes", { name: "Errands", colour: "red" })).body.inbox;
    const ids = ["Deploy window", "Ledger close", "Quill glossary", "Fern API keys"].map((title, at) => t.send(`ses_${at}`, `${title}?`, title).id);
    await t.call("POST", `/api/inbox/threads/${ids[1]}/inbox`, { inbox: lab.id });
    await t.call("POST", `/api/inbox/threads/${ids[2]}/inbox`, { inbox: lab.id });
    await t.call("POST", `/api/inbox/threads/${ids[3]}/inbox`, { inbox: gone.id });
    await t.call("POST", `/api/inbox/inboxes/${gone.id}`, { deleted: true });
    const rows = t.store.rowsIn({ inbox: "all" });
    const known = [...t.inboxes.known()];
    const per = known.map((id) => t.inboxes.scope(rows, id).map((row) => row.thread_id));
    // Exactly one each: the union is every row, and no row is in two.
    expect(per.flat().sort()).toEqual(rows.map((row) => row.thread_id).sort());
    expect(new Set(per.flat()).size).toBe(rows.length);
    expect(t.inboxes.scope(rows, lab.id).map((row) => row.thread_id).sort()).toEqual([ids[1], ids[2]].sort());
    const wire = t.inboxes.wire(rows, lab.id, sectionsOf);
    expect(wire.current).toBe(lab.id);
    const first = wire.list.find((i) => i.id === INBOX_FIRST_ID)!;
    const home = wire.list.find((i) => i.id === lab.id)!;
    expect(first.new + first.waiting).toBe(2);
    expect(home.new + home.waiting).toBe(2);
    // The tab's count over every Inbox is the count over every row, as with one Inbox.
    const allTab = sectionsOf(rows).flatMap((s) => s.threads).filter((row) => row.unseen > 0 && row.resolved_at === null).length;
    expect(wire.list.reduce((sum, i) => sum + i.tab, 0)).toBe(allTab);
    expect(allTab).toBe(4);
  });
});

describe("where a new thread starts", () => {
  test("rung 1: a reply stays in its thread's Inbox, wherever the person is looking", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    t.shown(INBOX_FIRST_ID);
    const reply = t.store.sendMessage({ project_id: t.project.id, author: agent("ses_a"), body: "More.", reply_to: a.id }).message;
    expect(reply.thread_id).toBe(a.id);
    expect(t.inboxes.inboxOfThread(a.id)).toBe(lab.id);
  });

  test("rung 2: New message carries the window's Inbox, and the live session it goes to takes it; a launch's session takes it when its real id arrives", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    t.shown(INBOX_FIRST_ID);
    // New message from a window showing Home lab, while another window (in front last) shows the first.
    const mine = t.inboxes.startIn(lab.id, () => t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the glossary.", to: { host: "claude-code", session: "ses_live" }, idempotency_key: "k1" }));
    expect(t.inboxes.inboxOfThread(mine.message.thread_id)).toBe(lab.id);
    expect(t.inboxes.inboxOfThread(t.send("ses_live", "A thread of its own", "Glossary follow-up").id)).toBe(lab.id);
    // Without a named Inbox (an older window): the Inbox last in front.
    const older = t.inboxes.startIn(undefined, () => t.store.startPersonThread({ project_id: t.project.id, body: "Older window.", to: { host: "claude-code", session: "ses_other" }, idempotency_key: "k2" }));
    expect(t.inboxes.inboxOfThread(older.message.thread_id)).toBe(INBOX_FIRST_ID);
    // A launch: the root goes to a placeholder; the real session id arrives at settle and takes the thread's Inbox.
    const launch = { id: "lch_01KAAAAAAAAAAAAAAAAAAAAAAA", agent: "claude-code", session_ref: null, folder: "/work/harbor", scratch: false, started_at: new Date().toISOString() };
    const launched = t.inboxes.startIn(lab.id, () => t.store.startPersonThread({ project_id: t.project.id, body: "Start on the ledger.", to: { host: "claude-code", session: `launch:${launch.id}` }, idempotency_key: "k3", launch } as never));
    expect(t.inboxes.inboxOfThread(launched.message.thread_id)).toBe(lab.id);
    expect(t.store.inboxes.sessionInbox(`launch:${launch.id}`)).toBeUndefined();
    t.store.settleLaunch(launched.message.id, { to: { host: "claude-code", session: "ses_launched" }, session_ref: "chat-1" });
    expect(t.inboxes.inboxOfThread(t.send("ses_launched", "Split out", "Ledger rounding").id)).toBe(lab.id);
  });

  test("live review: a new review thread goes in the Inbox of the agent it is sent to; a session in none, the Inbox last in front", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    // The agent's work is in Home lab; the person was last in front of the first Inbox.
    t.shown(lab.id);
    t.send("ses_a", "Rounding fixed.", "Ledger rounding");
    t.shown(INBOX_FIRST_ID);
    const review = (session: string, key: string) => t.inboxes.startWithSession(session, () => t.store.startPersonThread({ project_id: t.project.id, body: "1 comment on the code.", to: { host: "claude-code", session }, idempotency_key: key }));
    expect(t.inboxes.inboxOfThread(review("ses_a", "r1").message.thread_id)).toBe(lab.id);
    expect(t.inboxes.inboxOfThread(review("ses_new", "r2").message.thread_id)).toBe(INBOX_FIRST_ID);
  });

  test("pull-risk's own start: the project's only Inbox; else the one last in front when the project is in it; else the first in order that has it", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const work = (await t.call("POST", "/api/inbox/inboxes", { name: "Work", colour: "amber" })).body.inbox;
    let n = 0;
    const auto = (holds: (inbox: string) => boolean) =>
      t.inboxes.inboxOfThread(t.inboxes.startForProject(holds, () => t.store.startPersonThread({ project_id: t.project.id, body: "Review this PR.", to: { host: "claude-code", session: `launch:lch_${++n}` }, idempotency_key: `auto-${n}` })).message.thread_id);
    t.shown(INBOX_FIRST_ID);
    // The project only in Work.
    expect(auto((inbox) => inbox === work.id)).toBe(work.id);
    // In Home lab and Work: the one in front, else the first of them in order.
    t.shown(work.id);
    expect(auto((inbox) => inbox === lab.id || inbox === work.id)).toBe(work.id);
    t.shown(INBOX_FIRST_ID);
    expect(auto((inbox) => inbox === lab.id || inbox === work.id)).toBe(lab.id);
    // In none yet: the Inbox last in front.
    t.shown(work.id);
    expect(auto(() => false)).toBe(work.id);
  });

  test("rung 3: a session that continues another takes its ancestor's Inbox", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    t.shown(lab.id);
    t.send("ses_old", "Before the hand-over", "Fern keys");
    t.shown(INBOX_FIRST_ID);
    t.continues.set("ses_new", ["ses_old"]);
    expect(t.inboxes.inboxOfThread(t.send("ses_new", "After the hand-over", "Fern rotation").id)).toBe(lab.id);
  });

  test("rung 4: fixed at the session's first new thread from the Inbox last in front, kept across a restart; none: the first", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const none = t.send("ses_none", "Before any window", "Before");
    expect(t.inboxes.inboxOfThread(none.id)).toBe(INBOX_FIRST_ID);
    t.shown(lab.id);
    const first = t.send("ses_lab", "Starts here", "Quill glossary pass");
    expect(t.inboxes.inboxOfThread(first.id)).toBe(lab.id);
    t.shown(INBOX_FIRST_ID);
    expect(t.inboxes.inboxOfThread(t.send("ses_lab", "Its next thread", "Second").id)).toBe(lab.id);
    // The session that started before any window keeps the first.
    t.shown(lab.id);
    expect(t.inboxes.inboxOfThread(t.send("ses_none", "Again", "Again").id)).toBe(INBOX_FIRST_ID);
    // A restart: the session keeps its Inbox, and the Inbox last in front is still known for a new session.
    const again = setup(t.root);
    expect(again.inboxes.inboxOfThread(again.send("ses_lab", "After a restart", "Third").id)).toBe(lab.id);
    expect(again.inboxes.inboxOfThread(again.send("ses_fresh", "A new session", "Fresh").id)).toBe(lab.id);
  });

  test("a session whose Inbox was deleted places its next thread by the ladder again; nothing writes the deleted Inbox", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const personal = (await t.call("POST", "/api/inbox/inboxes", { name: "Personal", colour: "blue" })).body.inbox;
    t.shown(lab.id);
    t.send("ses_lab", "Starts in Home lab", "Harbor TLS renewal");
    expect((await t.call("POST", `/api/inbox/inboxes/${lab.id}`, { deleted: true })).status).toBe(200);
    // The Inbox last in front was the one deleted: a new session starts in the first, until a window shows another.
    expect(t.inboxes.inboxOfThread(t.send("ses_new", "A new session", "Ledger CSV export").id)).toBe(INBOX_FIRST_ID);
    t.shown(personal.id);
    // A continuation of the session bound to the deleted Inbox does not inherit it.
    t.continues.set("ses_after", ["ses_lab"]);
    expect(t.inboxes.inboxOfThread(t.send("ses_after", "After the hand-over", "Harbor rollback").id)).toBe(personal.id);
    // The session itself: placed by the ladder again.
    expect(t.inboxes.inboxOfThread(t.send("ses_lab", "Its next thread", "Harbor deploy window").id)).toBe(personal.id);
    const files = [INBOX_THREAD_INBOXES_FILE, INBOX_SESSION_INBOXES_FILE].map((name) => join(t.store.dir, name)).filter((file) => existsSync(file));
    for (const file of files) expect(readFileSync(file, "utf8")).not.toContain(lab.id);
  });

  test("with the stores wired, a new thread placed in another Inbox is in that Inbox's store right after its write; a routine's run is never placed", async () => {
    const t = setup(undefined, true);
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    t.shown(lab.id);
    const placed = t.send("ses_lab", "Starts here", "Quill glossary pass");
    const mine = t.inboxes.startIn(lab.id, () => t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the glossary.", to: { host: "claude-code", session: "ses_live" }, idempotency_key: "k1" }));
    const run = t.store.writeScheduledLine({
      project_id: t.project.id,
      thread_id: null,
      name: "Nightly ledger check",
      body: "Check the ledger exports.",
      key: "sch_1:run:1",
      scheduled_run: { scheduled_id: "sch_1", name: "Nightly ledger check", run: 1, due_at: "2026-11-20T09:00:00.000Z", by: "schedule" },
    }).message;
    // The tick after the writes: the placed threads moved, as the person's Move does, with no side-file entry left.
    await new Promise((resolve) => setImmediate(resolve));
    const box = t.stores!.opened(lab.id)!;
    for (const id of [placed.thread_id, mine.message.thread_id]) {
      expect([box.isThreadRoot(id), t.store.isThreadRoot(id), t.inboxes.inboxOfThread(id)]).toEqual([true, false, lab.id]);
    }
    expect(t.store.inboxes.placedThreads()).toEqual([]);
    expect([t.store.isThreadRoot(run.thread_id), t.inboxes.inboxOfThread(run.thread_id)]).toEqual([true, INBOX_FIRST_ID]);
  });

  test("thread names stay per project: an agent's named follow-up reaches the same thread after it was moved", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Auth plan", "auth");
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    expect(t.send("ses_a", "Auth, part two", "auth").thread_id).toBe(a.id);
  });
});

describe("who reads every Inbox, and who reads the one shown", () => {
  test("an agent's own reads list a thread moved to another Inbox", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const a = t.send("ses_a", "Rollback notes", "Rollback");
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: lab.id });
    t.shown(INBOX_FIRST_ID);
    expect(listScopedRows(t.store, null, "ses_a").map((row) => row.thread_id)).toEqual([a.id]);
    expect(listScopedRows(t.store, new Set([t.project.id]), null).map((row) => row.thread_id)).toEqual([a.id]);
  });

  test("the sidebar's projects count the Inbox shown; every project stays listed; a linked machine's only with the first", async () => {
    const t = setup();
    const ledger = t.store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    t.send("ses_a", "Harbor TLS renewal", "Harbor TLS");
    const moved = t.store.sendMessage({ project_id: ledger.id, author: agent("ses_b"), body: "Ledger CSV export", thread: "Ledger CSV" }).message;
    await t.call("POST", `/api/inbox/threads/${moved.thread_id}/inbox`, { inbox: lab.id });
    // As inbox.ts's projectFolders does: every project, counted over the rows it is given.
    const folders = (rows: readonly InboxListRow[]) => t.store.listProjects().map((project) => ({ name: project.name, listed: rows.filter((row) => row.project.id === project.id).length }));
    const far = () => [{ name: "fern-api on Laptop" }];
    const rows = t.store.listRows();
    const inLab = t.inboxes.projectsIn(rows, lab.id, folders, far);
    expect(inLab.own).toEqual([
      { name: "harbor", listed: 0 },
      { name: "ledger", listed: 1 },
    ]);
    expect(inLab.far).toEqual([]);
    const inFirst = t.inboxes.projectsIn(rows, INBOX_FIRST_ID, folders, far);
    expect(inFirst.own).toEqual([
      { name: "harbor", listed: 1 },
      { name: "ledger", listed: 0 },
    ]);
    expect(inFirst.far).toEqual(far());
    // No Inbox asked (the phone, a linked machine, an older window): every Inbox's, as before.
    expect(t.inboxes.projectsIn(rows, null, folders, far).own).toEqual([
      { name: "harbor", listed: 1 },
      { name: "ledger", listed: 1 },
    ]);
  });

  test("the project menu's Mark all as read and Archive all change only the Inbox shown", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const here = t.send("ses_a", "Deploy window?", "Deploy");
    const there = t.send("ses_b", "Ledger close?", "Ledger");
    await t.call("POST", `/api/inbox/threads/${there.id}/inbox`, { inbox: lab.id });
    const read = markProjectRead(t.store, t.project.id, INBOX_FIRST_ID);
    expect([...read.read, ...read.looked]).toEqual([here.id]);
    const archived = archiveProject(t.store, t.project.id, INBOX_FIRST_ID);
    expect(archived.resolved).toEqual([here.id]);
    expect(t.store.listRow(there.id)?.resolved_at).toBeNull();
    // Every Inbox's ("all", the phone and older windows): the other thread too.
    expect(archiveProject(t.store, t.project.id, "all").resolved).toEqual([there.id]);
  });
});
