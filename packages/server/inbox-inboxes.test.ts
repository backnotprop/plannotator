/**
 * Multiple Inboxes' routes and list rules (inbox-inboxes.ts) over a real store in a temp folder, called directly:
 * New Inbox, rename, recolour, reorder, delete (its threads fall back to the first, none deleted), Move to Inbox…,
 * the guards, the list scoped to one Inbox with what waits in each, every thread in exactly one Inbox, the tab's
 * count over every Inbox, and where a new thread starts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { inboxListSections } from "@plannotator/shared/inbox/list";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxInboxes } from "./inbox-inboxes";
import { createInboxWindows } from "./inbox-windows";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string): InboxAuthor => ({ kind: "agent", host: "claude-code", session, name: null });
const SESSION = "srv-session";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-inbox-inboxes-"));
  roots.push(root);
  const store = InboxStore.open(root);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  let lastUsed: string | null = null;
  let changes = 0;
  let crossSite = false;
  const inboxes = createInboxInboxes({
    store,
    inboxDir: inboxDir(root),
    serverSession: SESSION,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    lastUsedInbox: () => lastUsed,
    onChange: () => void (changes += 1),
    refuseCrossSite: () => (crossSite ? Response.json({ code: "cross_site" }, { status: 403 }) : null),
  });
  const call = async (method: string, path: string, body?: Record<string, unknown>) => {
    const req = new Request(`http://127.0.0.1${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
    const res = await inboxes.route(req, new URL(req.url));
    return { status: res?.status ?? 0, body: (res ? await res.json() : null) as any };
  };
  const send = (session: string, body: string, thread: string) => store.sendMessage({ project_id: project.id, author: agent(session), body, thread }).message;
  return { root, store, project, inboxes, call, send, useWindow: (id: string | null) => void (lastUsed = id), changes: () => changes, setCrossSite: (on: boolean) => void (crossSite = on) };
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
    await expect(t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: "box_01KZZZZZZZZZZZZZZZZZZZZZZZ" })).rejects.toBeInstanceOf(InboxError);
    await t.call("POST", `/api/inbox/inboxes/${lab.id}`, { deleted: true });
    expect(t.inboxes.inboxOfThread(a.id)).toBe(INBOX_FIRST_ID);
    expect(t.store.listRows().map((row) => row.thread_id).sort()).toEqual([a.id, b.id].sort());
    // Moving it to the first writes the root back to no field.
    await t.call("POST", `/api/inbox/threads/${a.id}/inbox`, { inbox: INBOX_FIRST_ID });
    expect(t.store.threadInboxField(a.id)).toBeNull();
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
    const rows = t.store.listRows();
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

describe("the window the person used last (inbox-windows.ts)", () => {
  test("its reported Inbox; a window that is gone or never said one does not count", () => {
    let clock = 1_000;
    const windows = createInboxWindows({ graceMs: 50, now: () => clock });
    const lab = "box_01KAAAAAAAAAAAAAAAAAAAAAAA";
    expect(windows.lastUsedInbox()).toBeNull();
    windows.connect("window-aaaa", { permission: "granted", origin: null, via: "local" });
    windows.connect("window-bbbb", { permission: "granted", origin: null, via: "tailnet" });
    windows.report("window-aaaa", { permission: "granted", origin: null, via: "local", used: true, inbox: INBOX_FIRST_ID });
    expect(windows.lastUsedInbox()).toBe(INBOX_FIRST_ID);
    clock += 10;
    windows.report("window-bbbb", { permission: "granted", origin: null, via: "tailnet", used: true, inbox: lab });
    expect(windows.lastUsedInbox()).toBe(lab);
    windows.leave("window-bbbb");
    expect(windows.lastUsedInbox()).toBe(INBOX_FIRST_ID);
    windows.stop();
  });
});

describe("where a new thread starts", () => {
  test("the open window's Inbox; a session keeps its Inbox after the window switches; no window: the first", async () => {
    const t = setup();
    const lab = (await t.call("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).body.inbox;
    const none = t.send("ses_none", "Before any window", "Before");
    expect(t.inboxes.inboxOfThread(none.id)).toBe(INBOX_FIRST_ID);
    t.useWindow(lab.id);
    const first = t.send("ses_lab", "Starts here", "Quill glossary pass");
    expect(t.inboxes.inboxOfThread(first.id)).toBe(lab.id);
    t.useWindow(INBOX_FIRST_ID);
    const later = t.send("ses_lab", "Its next thread", "Second");
    expect(t.inboxes.inboxOfThread(later.id)).toBe(lab.id);
    // The session that started before any window keeps the first.
    t.useWindow(lab.id);
    expect(t.inboxes.inboxOfThread(t.send("ses_none", "Again", "Again").id)).toBe(INBOX_FIRST_ID);
    // A thread the person starts goes to the window's Inbox.
    const mine = t.store.sendMessage({ project_id: t.project.id, author: { kind: "person" } as InboxAuthor, body: "From New message", subject: "Mine" } as never).message;
    expect(t.inboxes.inboxOfThread(mine.id)).toBe(lab.id);
  });
});
