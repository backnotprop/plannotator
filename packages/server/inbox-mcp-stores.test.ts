/**
 * Multiple Inboxes: an agent's call about one thread runs on that thread's own Inbox.
 *
 * The failures this guards: a reply_to, a read_thread or a resolve_message naming a thread in a second Inbox
 * answered "not found" (or went to another computer), or wrote into the first Inbox's store; and a new thread
 * leaving the first Inbox before placement exists.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { GUIDE_BRIEF_EXAMPLE } from "./inbox-guides";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { runCardCall } from "./inbox-mcp-cards";
import { createInboxSearchStores } from "./inbox-search-stores";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRK${"0".repeat(20)}`;

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-mcp-stores-")));
  roots.push(root);
  const projectRoot = join(root, "harbor");
  mkdirSync(projectRoot, { recursive: true });
  // A clock a second apart per read, so "newest first" never rests on two writes in one millisecond.
  let at = Date.now();
  const stores = openInboxStores(join(root, "data"), { now: () => new Date((at += 1000)) });
  const project = stores.first.ensureProject({ name: "harbor", root: projectRoot });
  const work = stores.of(WORK);
  const workProject = work.ensureProject({ name: "harbor", root: projectRoot });
  const context = { store: stores.first, stores, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const tools = () => (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  // A thread the agent started that the person moved into Work (written there directly: there is no move yet).
  const asked = work.sendMessage({ project_id: workProject.id, author: { kind: "agent", host: "claude-code", session: "ses_harbor", name: "Builder" }, subject: "Retry order", body: "Backoff or fixed?" }).message;
  work.sendReply(asked.id, { words: "Backoff, capped at a minute.", idempotency_key: "r1" });
  return { stores, work, project, projectRoot, tools, asked, context };
}

test("read_thread, a reply_to and resolve_message reach a thread in a second Inbox and write only there", async () => {
  const w = world();
  const firstBefore = w.stores.first.changesSince(0).length;

  const read = await w.tools().read_thread!.handler({ thread_id: w.asked.id, agent_session: "ses_harbor" }, {});
  expect(read.isError).toBeUndefined();
  expect(read.content[0]!.text).toContain("Backoff, capped at a minute.");

  const sent = await w.tools().send_message!.handler({ reply_to: w.asked.id, body: "Going with backoff.", project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code" }, {});
  expect(sent.isError).toBeUndefined();
  expect(sent.structuredContent!.thread_id).toBe(w.asked.id);
  expect(w.work.message(String(sent.structuredContent!.message_id))?.body).toBe("Going with backoff.");

  const resolved = await w.tools().resolve_message!.handler({ message_id: String(sent.structuredContent!.message_id) }, {});
  expect(resolved.isError).toBeUndefined();
  expect(w.work.message(w.asked.id)?.resolved_at).not.toBeNull();
  // Nothing of it was written in the first Inbox.
  expect(w.stores.first.changesSince(0).length).toBe(firstBefore);
});

/** `act` on the world, then: nothing of it in the first Inbox. */
async function onlyInWork(act: (w: ReturnType<typeof world>) => Promise<void>) {
  const w = world();
  const firstBefore = w.stores.first.changesSince(0).length;
  await act(w);
  expect(w.stores.first.changesSince(0).length).toBe(firstBefore);
}

test("snooze_thread snoozes a thread in a second Inbox there", () =>
  onlyInWork(async (w) => {
    const snoozed = await w.tools().snooze_thread!.handler({ thread_id: w.asked.id, until: new Date(Date.now() + 86_400_000).toISOString() }, {});
    expect(snoozed.isError).toBeUndefined();
    expect(w.work.snoozedThreads().has(w.asked.id)).toBe(true);
  }));

test("steps keeps a session's list in a second Inbox's thread there", () =>
  onlyInWork(async (w) => {
    (w.context as { stepsOn?: () => boolean }).stepsOn = () => true;
    const steps = await w.tools().steps!.handler({ thread_id: w.asked.id, steps: [{ step: "Write the backoff", status: "doing" }], agent_session: "ses_harbor", agent_host: "claude-code" }, {});
    expect(steps.isError).toBeUndefined();
    expect(w.work.stepsOf(w.asked.id, "ses_harbor")?.steps.length).toBe(1);
  }));

test("thread_pulls adds a PR to a second Inbox's thread there", () =>
  onlyInWork(async (w) => {
    const pulls = await w.tools().thread_pulls!.handler({ thread_id: w.asked.id, add: ["https://github.com/harbor/harbor/pull/7"], agent_session: "ses_harbor", agent_host: "claude-code" }, {});
    expect(pulls.isError).toBeUndefined();
    expect(w.work.threadPulls(w.asked.id).map((pull) => pull.url)).toEqual(["https://github.com/harbor/harbor/pull/7"]);
  }));

test("submit_guide with reply_to lands the guide, and its blob, in the second Inbox", () =>
  onlyInWork(async (w) => {
    const guided = await w.tools().submit_guide!.handler({ ...GUIDE_BRIEF_EXAMPLE, reply_to: w.asked.id, project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code" }, {});
    expect(guided.isError).toBeUndefined();
    const guide = w.work.message(String(guided.structuredContent!.message_id))?.guide;
    expect(guide).toBeTruthy();
    expect(existsSync(inboxBlobPath(w.work.dir, guide!.sha256))).toBe(true);
  }));

test("an agent's search, read_thread and its list reach every Inbox, whichever Inbox the window shows: agents know nothing of Inboxes", async () => {
  const w = world();
  // Work defined, and the window showing the first Inbox (its search, Archived, Decide and Activity are the first's).
  w.stores.first.inboxes.create("Work", "green", WORK);
  w.stores.first.inboxes.setLastShown(INBOX_FIRST_ID);
  const here = w.stores.first.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses_other", name: "Builder" }, subject: "Backoff cache", body: "Backoff cache: 64 or 128?" }).message;
  const index = new InboxSearchIndex(w.stores.first);
  const reader = createInboxSearchStores(w.stores, index);
  (w.context as { searchIndex?: unknown }).searchIndex = reader;
  await reader.ensureBuilt();
  const found = await w.tools().search!.handler({ query: "backoff", all_projects: true }, {});
  expect(found.isError).toBeUndefined();
  expect(new Set((found.structuredContent!.results as { thread_id: string }[]).map((row) => row.thread_id))).toEqual(new Set([w.asked.id, here.id]));
  const read = await w.tools().read_thread!.handler({ thread_id: w.asked.id, agent_session: "ses_reader" }, {});
  expect(read.content[0]!.text).toContain("Backoff, capped at a minute.");
  const listed = await w.tools().read_thread!.handler({ project_path: w.projectRoot, agent_session: "ses_reader", asked_by: "anyone" }, {});
  expect((listed.structuredContent!.threads as { thread_id: string }[]).map((row) => row.thread_id).sort()).toEqual([w.asked.id, here.id].sort());
  reader.dispose();
  index.dispose();
});

test("read_thread's list names the project's threads in every Inbox, newest first, and the threads the session is owed there", async () => {
  const w = world();
  const here = w.stores.first.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses_other", name: "Builder" }, subject: "Cache size", body: "64 or 128?" }).message;
  const listed = await w.tools().read_thread!.handler({ project_path: w.projectRoot, agent_session: "ses_reader", asked_by: "anyone" }, {});
  expect(listed.isError).toBeUndefined();
  const ids = (listed.structuredContent!.threads as { thread_id: string }[]).map((row) => row.thread_id);
  // Newest first across both Inboxes: the first Inbox's thread was written last.
  expect(ids).toEqual([here.id, w.asked.id]);
  expect(listed.structuredContent!.total).toBe(2);

  // The session's own list ("me") finds its thread in the second Inbox.
  const mine = await w.tools().read_thread!.handler({ project_path: w.projectRoot, agent_session: "ses_harbor" }, {});
  expect((mine.structuredContent!.threads as { thread_id: string }[]).map((row) => row.thread_id)).toEqual([w.asked.id]);
});

test("a card for a second Inbox's thread is made and kept there; a list shows every Inbox's cards and one initiative per name", async () => {
  const w = world();
  (w.context as { findProjects?: unknown }).findProjects = async () => ({ projects: [w.project], unresolved: false });
  const agent = { project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code" };
  const made = await runCardCall(w.context, { ...agent, op: "create", title: "Retry order", thread_id: w.asked.id, initiative: "Payments" });
  const cardId = String((made.structured.card as { id: string }).id);
  expect(w.work.card(cardId)).not.toBeNull();
  expect(w.stores.first.card(cardId)).toBeNull();

  await runCardCall(w.context, { ...agent, op: "say", card_id: cardId, say: "Backoff it is." });
  expect(w.work.card(cardId)!.said).toBe("Backoff it is.");

  const here = await runCardCall(w.context, { ...agent, op: "create", title: "Cache size", initiative: "payments" });
  const listed = await runCardCall(w.context, { ...agent, op: "list", asked_by: "anyone" });
  const ids = (listed.structured.cards as { id: string }[]).map((card) => card.id);
  expect(ids.sort()).toEqual([cardId, String((here.structured.card as { id: string }).id)].sort());
  expect((listed.structured.initiatives as { name: string; cards: number }[]).map((i) => i.cards)).toEqual([2]);
});

test("a reply's attachment into a second Inbox's thread is kept in that Inbox's folder, where its sweep keeps it", async () => {
  const w = world();
  // As the server's own context records them (inbox.ts): into the folder the send names, the first's when none.
  (w.context as { recordAttachments?: unknown }).recordAttachments = (paths: readonly string[], _project: unknown, base: string, dir?: string) => recordInboxAttachments(dir ?? w.stores.first.dir, paths, { base, at: new Date().toISOString() });
  writeFileSync(join(w.projectRoot, "plan.md"), "# Plan\n\nBackoff.\n");
  const sent = await w.tools().send_message!.handler({ reply_to: w.asked.id, body: "The plan.", attachments: ["plan.md"], project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code" }, {});
  expect(sent.isError).toBeUndefined();
  const [attachment] = w.work.message(String(sent.structuredContent!.message_id))!.attachments!;
  expect(existsSync(inboxBlobPath(w.work.dir, attachment!.sent_sha256))).toBe(true);
  expect(existsSync(inboxBlobPath(w.stores.first.dir, attachment!.sent_sha256))).toBe(false);
  expect(w.work.usedBlobs().has(attachment!.sent_sha256)).toBe(true);
});

test("mid-move (a crash after the copy) a card is listed once, counted once in its initiative, and a say lands on the copy that stays", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-mcp-stores-")));
  roots.push(root);
  let at = Date.now();
  const stores = openInboxStores(join(root, "data"), { now: () => new Date((at += 1000)) });
  stores.of(WORK);
  const ledgerRoot = join(root, "ledger");
  const ledger = stores.first.ensureProject({ name: "ledger", root: ledgerRoot });
  const context = { store: stores.first, stores, baseUrl: () => "http://localhost:1/", resolveProject: async () => ledger, findProjects: async () => ({ projects: [ledger], unresolved: false }) } as unknown as InboxMcpContext;
  const agent = { project_path: ledgerRoot, agent_session: "ses_ledger", agent_host: "claude-code" };
  const thread = stores.first.sendMessage({ project_id: ledger.id, author: { kind: "agent", host: "claude-code", session: "ses_ledger", name: null }, subject: "Key rotation", body: "Rotate now?" }).message;
  const made = await runCardCall(context, { ...agent, op: "create", title: "Key rotation", thread_id: thread.id, initiative: "Security" });
  const cardId = String((made.structured.card as { id: string }).id);
  expect(() =>
    stores.moveThread(thread.thread_id, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(stores.first.card(cardId)).not.toBeNull();
  expect(stores.opened(WORK)!.card(cardId)).not.toBeNull();

  const listed = await runCardCall(context, { ...agent, op: "list", asked_by: "anyone" });
  expect((listed.structured.cards as { id: string }[]).map((card) => card.id)).toEqual([cardId]);
  expect(listed.structured.total).toBe(1);
  expect((listed.structured.initiatives as { cards: number }[]).map((i) => i.cards)).toEqual([1]);

  await runCardCall(context, { ...agent, op: "say", card_id: cardId, say: "Rotated." });
  expect(stores.forThread(thread.thread_id).card(cardId)!.said).toBe("Rotated.");
});

test("a new thread from a session whose other thread is in a second Inbox still starts in the first (placement is a later step)", async () => {
  const w = world();
  // The same session as the second Inbox's thread: a new thread never follows the session there before placement.
  const sent = await w.tools().send_message!.handler({ subject: "Deploy window", body: "Friday or Monday?", project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code", agent_name: "Builder" }, {});
  expect(sent.isError).toBeUndefined();
  expect(w.stores.first.message(String(sent.structuredContent!.message_id))).not.toBeNull();
  expect(w.work.message(String(sent.structuredContent!.message_id))).toBeNull();
});

test("resolve_message with moved_to naming a thread in another Inbox checks that thread where it is held, and archives", async () => {
  const w = world();
  const ask = (prompt: string) => [":::question", prompt, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_orch", name: null };
  // The old thread asks in the first Inbox; the brief that asks again is in Work.
  const old = w.stores.first.sendMessage({ project_id: w.project.id, author, subject: "Retry policy", body: ask("Retry failed charges?") }).message;
  const brief = w.work.sendMessage({ project_id: w.project.id, author, subject: "Morning brief", body: ask("Retry failed charges? (again)") }).message;
  const resolved = await w.tools().resolve_message!.handler({ message_id: old.id, moved_to: brief.id, agent_session: "ses_orch" }, {});
  expect(resolved.isError).toBeUndefined();
  expect(w.stores.first.message(old.id)!.moved_to?.thread_id).toBe(brief.id);
  expect(w.stores.first.listRow(old.id)!.resolved_at).not.toBeNull();
});
