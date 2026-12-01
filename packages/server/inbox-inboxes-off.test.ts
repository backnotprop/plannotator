/**
 * Multiple Inboxes switched off (config.json `inboxMultipleInboxes` absent or not `true`; `createInboxInboxes` without
 * `on`): the store is the one it was before the feature. Called directly over real stores in temp folders.
 *
 * The same day of work (agents' new threads and replies, New message naming an Inbox, a launch that settles, a focused
 * window naming an Inbox, a project's Mark all as read and Archive all naming one, a list read asking for one) is done
 * twice: once through the feature's module switched off, once on a store the module never touched (the code path
 * before the feature). Both folders must hold the same files, and every stored line the same fields, with no file or
 * folder of the feature. A folder written either way is read by the other without a write, and one written with the
 * feature on loses no thread when it is turned off.
 *
 * The failures this catches: a feature file (inboxes.json, thread-inboxes.json, session-inboxes.json, an `inboxes/`
 * folder) or a new field written while off; a route of the feature answering while off; a list or batch limited to one
 * Inbox while off; a thread hidden after the switch goes off.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_INBOXES_FILE, INBOX_SESSION_INBOXES_FILE, INBOX_THREAD_INBOXES_FILE } from "@plannotator/shared/inbox/inboxes";
import { archiveProject, markProjectRead } from "@plannotator/shared/inbox/project-batch";
import { createInboxInboxes } from "./inbox-inboxes";
import { listScopedRows } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });
const FEATURE_NAMES = [INBOX_INBOXES_FILE, INBOX_THREAD_INBOXES_FILE, INBOX_SESSION_INBOXES_FILE, "inboxes"];

/** The server's calls into the feature, as inbox.ts makes them; `before`: the code path before the feature. */
type Calls = Pick<ReturnType<typeof createInboxInboxes>, "startIn" | "noteShown" | "batchOf" | "shownOf">;
const BEFORE: Calls = { startIn: (_inbox, start) => start(), noteShown: () => {}, batchOf: () => "all", shownOf: () => null };

function folder() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-inbox-inboxes-off-"));
  roots.push(root);
  return root;
}

function open(root: string, mode: "off" | "on" | "before") {
  const store = InboxStore.open(root);
  const module = mode === "before" ? null : createInboxInboxes({ store, serverSession: "srv", readBody: async (req) => (await req.json()) as Record<string, unknown>, json: (body, status = 200) => Response.json(body, { status }), ...(mode === "on" ? { on: () => true } : {}) });
  return { store, module, calls: (module ?? BEFORE) as Calls };
}

/** A day of work touching every place the feature changed. */
function day(root: string, mode: "off" | "on" | "before") {
  const { store, module, calls } = open(root, mode);
  const harbor = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const ledger = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const send = (project: string, session: string, body: string, thread: string) => store.sendMessage({ project_id: project, author: agent(session), body, thread }).message;
  calls.noteShown({ used: true, inbox: BOX });
  const tls = send(harbor.id, "ses_charlie", "Charlie Dunn: the TLS renewal is due.", "Harbor TLS renewal");
  send(harbor.id, "ses_charlie", "Renewed; Bob Tully to check the deploy.", "Harbor TLS renewal");
  send(ledger.id, "ses_bob", "Ledger CSV export is ready.", "Ledger CSV export");
  calls.startIn(BOX, () => store.startPersonThread({ project_id: harbor.id, body: "Tidy the harbor glossary.", to: { host: "claude-code", session: "ses_live" }, idempotency_key: "k1" }));
  const launch = { id: "lch_01KAAAAAAAAAAAAAAAAAAAAAAA", agent: "claude-code", session_ref: null, folder: "/work/ledger", scratch: false, started_at: "2026-11-30T09:00:00.000Z" };
  const launched = calls.startIn(BOX, () => store.startPersonThread({ project_id: ledger.id, body: "Start on the ledger rounding.", to: { host: "claude-code", session: `launch:${launch.id}` }, idempotency_key: "k2", launch } as never));
  store.settleLaunch(launched.message.id, { to: { host: "claude-code", session: "ses_launched" }, session_ref: "chat-1" });
  send(ledger.id, "ses_launched", "Split out the rounding fix.", "Ledger rounding");
  markProjectRead(store, harbor.id, calls.batchOf({ inbox: BOX }));
  archiveProject(store, ledger.id, calls.batchOf({ inbox: BOX }));
  return { store, module, calls, tls, harbor };
}

/** Every file and folder under `root`, as paths from it, sorted. */
function listing(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).map((p) => p.split("\\").join("/")).sort();
}

/** Every key path of a JSON value (`a`, `a.b`, `a[]`), sorted: a record's shape without its values. */
function shape(value: unknown, at = ""): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => shape(item, `${at}[]`)))].sort();
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, inner]) => [`${at}${at ? "." : ""}${key}`, ...shape(inner, `${at}${at ? "." : ""}${key}`)])
    .sort();
}

/** Each stored JSON file's shape, and each JSONL file's line shapes (sorted: ids made in one millisecond may order lines either way). */
function shapes(root: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const file of listing(root)) {
    const full = join(root, file);
    if (!statSync(full).isFile()) continue;
    if (file.endsWith(".jsonl")) out[file] = readFileSync(full, "utf8").split("\n").filter(Boolean).map((line) => shape(JSON.parse(line)).join(" ")).sort();
    else if (file.endsWith(".json")) out[file] = [shape(JSON.parse(readFileSync(full, "utf8"))).join(" ")];
  }
  return out;
}

/** Every file's bytes, by path. */
function contents(root: string): Record<string, string> {
  return Object.fromEntries(listing(root).filter((file) => statSync(join(root, file)).isFile()).map((file) => [file, readFileSync(join(root, file), "utf8")]));
}

describe("Multiple Inboxes off", () => {
  test("the routes are not there: each answers null, the server's unknown route; without `on` the module is off", async () => {
    const { module, tls } = day(folder(), "off");
    expect(module!.on()).toBe(false);
    const ask = (method: string, path: string, body?: object) => {
      const req = new Request(`http://127.0.0.1${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
      return module!.route(req, new URL(req.url));
    };
    expect(await ask("GET", "/api/inbox/inboxes")).toBeNull();
    expect(await ask("GET", `/api/inbox/inboxes?thread=${tls.thread_id}`)).toBeNull();
    expect(await ask("POST", "/api/inbox/inboxes", { name: "Home lab", colour: "teal" })).toBeNull();
    expect(await ask("POST", `/api/inbox/inboxes/${BOX}`, { name: "Quill docs" })).toBeNull();
    expect(await ask("POST", `/api/inbox/inboxes/${BOX}`, { deleted: true })).toBeNull();
    expect(await ask("POST", `/api/inbox/threads/${tls.thread_id}/inbox`, { inbox: BOX })).toBeNull();
    expect(module!.shownOf(new URL(`http://127.0.0.1/api/inbox/threads?inbox=${BOX}`))).toBeNull();
    expect(module!.batchOf({ inbox: BOX })).toBe("all");
  });

  test("the same day of work writes the same files, each line with the same fields, as the code path before the feature, and nothing of the feature", () => {
    const off = folder();
    const before = folder();
    day(off, "off");
    day(before, "before");
    expect(listing(off)).toEqual(listing(before));
    for (const entry of listing(off)) expect(FEATURE_NAMES).not.toContain(entry.split("/").at(-1)!);
    expect(shapes(off)).toEqual(shapes(before));
  });

  test("off, the list and the batches cover every thread: the window's list, an agent's reads and a batch naming an Inbox", () => {
    const { store, calls, harbor } = day(folder(), "off");
    const all = store.listRows().map((row) => row.thread_id).sort();
    expect(store.rowsIn({ inbox: calls.batchOf({ inbox: BOX }) }).map((row) => row.thread_id).sort()).toEqual(all);
    expect(listScopedRows(store, null, null).map((row) => row.thread_id).sort()).toEqual(all);
    expect(listScopedRows(store, new Set([harbor.id]), null).length).toBe(store.listRows({ projectId: harbor.id }).length);
  });

  test("a folder written before the feature opens with it off without a write; one written off opens on the path before it alike", () => {
    const before = folder();
    day(before, "before").store.listRows();
    const saved = contents(before);
    const reopened = open(before, "off");
    reopened.store.listRows();
    reopened.calls.noteShown({ used: true, inbox: BOX });
    expect(contents(before)).toEqual(saved);
    const off = folder();
    day(off, "off");
    const kept = contents(off);
    const back = open(off, "before");
    expect(back.store.listRows().length).toBe(open(off, "off").store.listRows().length);
    expect(contents(off)).toEqual(kept);
  });

  test("written with the feature on, then turned off: every thread is listed again and nothing more is written for it", () => {
    const root = folder();
    const { module, tls } = day(root, "on");
    expect(module!.on()).toBe(true);
    // The on day placed New message and the launch in BOX (kept for the next run with it on).
    const side = contents(root)[`inbox/${INBOX_THREAD_INBOXES_FILE}`];
    expect(side).toContain(BOX);
    const off = open(root, "off");
    const shown = off.store.rowsIn({ inbox: "all" });
    expect(shown.length).toBe(off.store.listRows().length);
    expect(shown.map((row) => row.thread_id)).toContain(tls.thread_id);
    // A new agent thread and a window naming an Inbox while off: the side files stay as they were.
    const sessions = contents(root)[`inbox/${INBOX_SESSION_INBOXES_FILE}`];
    off.calls.noteShown({ used: true, inbox: INBOX_FIRST_ID });
    off.store.sendMessage({ project_id: off.store.listProjects()[0]!.id, author: agent("ses_new"), body: "After the switch went off.", thread: "Quill docs pass" });
    expect(contents(root)[`inbox/${INBOX_THREAD_INBOXES_FILE}`]).toBe(side);
    expect(contents(root)[`inbox/${INBOX_SESSION_INBOXES_FILE}`]).toBe(sessions);
  });
});
