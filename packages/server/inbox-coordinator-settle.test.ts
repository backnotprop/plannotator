/**
 * Stop coordinator on a running Inbox (inbox-coordinator-settle.ts). Its threads were out of the main list while it
 * lived. What regresses if this fails: the ones it had finished come back to the Inbox as it stops, to be archived one
 * by one; or, worse, one that still has work, asks the person something or holds their unsent words is archived with
 * them; or a thread that cannot be archived keeps the coordinator from stopping.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import type { CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { startInboxServer, type InboxServer } from "./inbox";
import { createCoordinatorSettle } from "./inbox-coordinator-settle";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

async function inbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-settle-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "ledger");
  mkdirSync(folder);
  const server: InboxServer = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, readProjectRepo: async () => null, launchHosts: () => [] });
  cleanup.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: Record<string, unknown>, window = false) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: base, "Sec-Fetch-Site": "same-origin" } : {}) }, body: JSON.stringify({ ...(window ? { serverSession: server.serverSession } : {}), ...body }) });
    const json = (await res.json()) as Record<string, any>;
    expect(res.status, JSON.stringify(json)).toBe(200);
    return json;
  };
  const { store } = server;
  const project = store.ensureProject({ name: "ledger", root: folder });
  const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });
  const thread = (session: string, body: string) => store.sendMessage({ project_id: project.id, author: agent(session), body }).message.id;
  const make = async (session: string, name: string) => {
    const chat = thread(session, "I keep an eye on the release.");
    const { coordinator } = await post("/api/inbox/coordinators", { thread_id: chat, name }, true);
    return { chat, id: coordinator.id as string, says: (body: Record<string, unknown>) => post("/api/inbox/coordinator", { by: { host: "claude-code", session }, ...body }) };
  };
  const archived = (id: string) => store.message(id)!.resolved_at !== null;
  return { store, post, thread, make, archived, agent };
}

const ASK = "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::";

test("Stop archives the threads it had finished, and only those: work left, a question, unsent words, unread words in one it took over or the person's own Snooze and Priority come back as they were", async () => {
  const { store, post, thread, make, archived, agent } = await inbox();
  const desk = await make("ses-desk", "Release desk");
  const other = await make("ses-other", "Docs desk");
  const ids = {
    finished: thread("ses-a", "The totals match."),
    working: thread("ses-b", "Halving the index now."),
    asks: thread("ses-c", ASK),
    drafted: thread("ses-d", "The notes are out."),
    snoozed: thread("ses-e", "Looks fine."),
    priority: thread("ses-f", "Signed."),
    wroteAgain: thread("ses-g", "Swept."),
    theirs: thread("ses-h", "The docs are up."),
    released: thread("ses-i", "Yours again."),
    unread: thread("ses-j", "The audit found two gaps."),
  };
  for (const id of Object.values(ids)) await desk.says({ verb: "adopt", thread: id });
  for (const id of Object.values(ids)) if (id !== ids.working && id !== ids.released) await desk.says({ verb: "done", thread: id });
  await desk.says({ verb: "release", thread: ids.released });
  // Read by the person, all but `unread`: a thread it only took over comes back with what they have not read.
  for (const id of Object.values(ids)) if (id !== ids.unread) store.markSeen(id);
  await other.says({ verb: "adopt", thread: ids.theirs });
  store.saveReplyDraft(ids.drafted, { body: "And could you", idempotency_key: "draft" } as never);
  await post(`/api/inbox/threads/${ids.snoozed}/snooze`, { until: new Date(Date.now() + 3_600_000).toISOString() }, true);
  store.setPriority(ids.priority, true);
  store.resolveThread(ids.wroteAgain, true, "person");
  store.sendMessage({ project_id: store.message(ids.wroteAgain)!.project_id, author: agent("ses-g"), body: "One more thing broke.", reply_to: ids.wroteAgain });

  const { coordinator } = await post(`/api/inbox/coordinators/${desk.id}/end`, {}, true);
  expect(coordinator.ended_at).toEqual(expect.any(String));

  const left = Object.entries(ids).filter(([name, id]) => name !== "wroteAgain" && archived(id)).map(([name]) => name);
  expect(left).toEqual(["finished"]);
  const row = store.listRows().find((r) => r.thread_id === ids.wroteAgain)!;
  expect([row.back_from_archive, row.unseen > 0]).toEqual([true, true]);
  // Its chat is an ordinary thread again; what the archive took comes back with its agent's next words.
  expect(archived(desk.chat)).toBe(false);
  store.sendMessage({ project_id: store.message(ids.finished)!.project_id, author: agent("ses-a"), body: "They stopped matching.", reply_to: ids.finished });
  expect(store.listRows().find((r) => r.thread_id === ids.finished)!.back_from_archive).toBe(true);
});

test("one it started is archived though unread, one with an unsent comment is not; a thread that cannot be archived, or a linked computer that does not answer, never holds Stop back", async () => {
  const entry = (thread_id: string, machine?: string) => ({ thread_id, ...(machine ? { machine } : {}), how: "started" as const, from_message_id: null, added_at: "2026-12-24T09:00:00Z", done_at: "2026-12-24T09:30:00Z" });
  const c = { id: "coo_x", thread_id: "msg_chat", name: "Desk", created_at: "2026-12-24T09:00:00Z", managed: [entry("msg_bad"), entry("msg_good"), entry("msg_comment"), entry("msg_far", "ibx_mini")] } as InboxCoordinator;
  const took: string[] = [];
  const logged: string[] = [];
  const settle = createCoordinatorSettle({
    threads: (entries) => entries.map((e) => ({ entry: e, thread: null, row: { thread_id: e.thread_id, resolved_at: null, section: "quiet", unseen: 1, unsent: e.thread_id === "msg_comment" ? { reply_at: null, picks: 0, comments: 1 } : null, questions: { open: 0, actions: 0, prompt: null }, created_at: "2026-12-24T09:00:00Z" }, owner: null, agent: null, agentHere: false, steps: null }) as unknown as CoordinatorThreadIn),
    drafted: () => false,
    heldByAnother: () => false,
    archiveHere: (id) => {
      if (id === "msg_bad") throw new Error("disk full");
      took.push(id);
    },
    archiveThere: () => new Promise(() => {}),
    log: (line) => logged.push(line),
    waitMs: 20,
  });
  await settle(c);
  expect(took).toEqual(["msg_good"]);
  expect(logged.join("\n")).toContain("msg_bad");
});
