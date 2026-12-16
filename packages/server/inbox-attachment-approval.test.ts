/**
 * A file the agent asks the person to approve (send_message's `approval`): the field, the thread waiting on the
 * person as for an open question, the verdict reply's checks, the changed-file refusal and a newer version.
 *
 * What regresses if this fails: an agent's spec lands without the gate (or the send takes a bad path), the thread
 * sinks to Quiet while the agent waits for a yes, a verdict lands on bytes the person never read, or a newer
 * version leaves the old one waiting.
 *
 * A real store in a temp data dir, driven through sendAgentMessage (the send path send_message runs) and the store's
 * reply; no Inbox server, no network.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxSectionOf } from "@plannotator/core/inbox-list";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { sendAgentMessage, type InboxMcpContext } from "./inbox-mcp";
import { approvalReadLines, checkedAttachmentVerdict, withApprovalStates } from "./inbox-attachment-approval";
import { inboxAttachmentState } from "@plannotator/shared/inbox/attachments";

const roots: string[] = [];
let savedDataDir: string | undefined;
beforeEach(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-approval-")));
  roots.push(root);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  const app = join(root, "harbor");
  mkdirSync(join(app, "docs"), { recursive: true });
  writeFileSync(join(app, "docs/billing-retry-spec.md"), "# Billing retry spec\n");
  writeFileSync(join(app, "retry_worker.ts"), "export const tries = 4;\n");
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: app });
  const context = {
    store,
    baseUrl: () => "http://localhost:1/",
    recordAttachments: (paths: readonly string[], _project: unknown, base: string) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
  } as unknown as InboxMcpContext;
  const send = (input: { attachments?: string[]; approval?: string; reply_to?: string }) =>
    sendAgentMessage(context, project, { body: "The billing retry spec is ready.", project_path: app, agent_session: "ses-cc", agent_host: "claude-code", agent_name: "Claude Code", ...input } as never);
  const row = (threadId: string) => store.listRows().find((r) => r.thread_id === threadId)!;
  const verdict = (messageId: string, attachmentId: string, digest: string, which: "approved" | "changes_requested" = "approved", key = `k-${Math.random()}`) =>
    store.sendReply(messageId, { words: "I approved billing-retry-spec.md.", questions: [], idempotency_key: key, attachment_verdict: { attachment_id: attachmentId, sha256: digest, verdict: which } });
  return { app, store, send, row, verdict };
}

const gated = (store: InboxStore, messageId: string) => store.message(messageId)!.attachments!.find((a) => a.needs_approval)!;

test("approval names one file: it is marked, added to attachments when missing, and a bad path is refused by the field's name", async () => {
  const w = world();
  const named = await w.send({ attachments: ["docs/billing-retry-spec.md", "retry_worker.ts"], approval: "docs/billing-retry-spec.md" });
  const files = w.store.message(String(named.structured.message_id))!.attachments!;
  expect(files).toHaveLength(2);
  expect(files.filter((a) => a.needs_approval).map((a) => a.name)).toEqual(["billing-retry-spec.md"]);

  const added = await w.send({ attachments: ["retry_worker.ts"], approval: "docs/billing-retry-spec.md" });
  const both = w.store.message(String(added.structured.message_id))!.attachments!;
  expect(both.map((a) => [a.name, a.needs_approval === true])).toEqual([["retry_worker.ts", false], ["billing-retry-spec.md", true]]);

  const alone = await w.send({ approval: "docs/billing-retry-spec.md" });
  expect(w.store.message(String(alone.structured.message_id))!.attachments!.map((a) => a.needs_approval)).toEqual([true]);

  const missing = await w.send({ approval: "docs/nope.md" }).catch((error) => error);
  expect(missing).toBeInstanceOf(InboxError);
  expect((missing as InboxError).message).toStartWith("approval: ");
  const empty = await w.send({ approval: "  " }).catch((error) => error);
  expect((empty as InboxError).message).toStartWith("approval: ");
  // Without the field nothing is gated.
  const plain = await w.send({ attachments: ["docs/billing-retry-spec.md"] });
  expect(w.store.message(String(plain.structured.message_id))!.attachments![0]!.needs_approval).toBeUndefined();
});

test("the thread waits on the person as for an open question until a verdict: replying in words alone keeps it waiting", async () => {
  const w = world();
  const sent = await w.send({ attachments: ["docs/billing-retry-spec.md"], approval: "docs/billing-retry-spec.md" });
  const id = String(sent.structured.message_id), threadId = String(sent.structured.thread_id);
  expect(w.row(threadId).questions).toMatchObject({ open: 1, approvals: 1 });
  expect(w.row(threadId).section).toBe("waiting");
  // The person looked and replied in words, pressing neither button: still waiting.
  w.store.sendReply(id, { words: "Looking now.", questions: [], idempotency_key: "words" });
  expect(w.row(threadId).questions.approvals).toBe(1);
  expect(w.row(threadId).section).toBe("waiting");

  w.verdict(id, gated(w.store, id).id, sha("# Billing retry spec\n"));
  expect(w.row(threadId).questions.open).toBe(0);
  expect(w.row(threadId).questions.approvals).toBeUndefined();
  expect(w.store.message(w.store.thread(threadId)!.messages.at(-1)!.id)!.attachment_verdict).toMatchObject({ verdict: "approved", comments: 0 });
});

test("Mark read and the archive end the wait, as they do an open question's; Send Feedback ends it too", async () => {
  const w = world();
  const a = await w.send({ approval: "docs/billing-retry-spec.md" });
  const threadA = String(a.structured.thread_id);
  w.store.markRead(threadA, true);
  expect(inboxSectionOf(w.row(threadA))).toBe("quiet");

  const b = await w.send({ approval: "retry_worker.ts" });
  const idB = String(b.structured.message_id), threadB = String(b.structured.thread_id);
  w.store.resolveThread(idB, true, "person");
  expect(w.row(threadB).questions.open).toBe(0);
  // An archived thread takes no verdict (the store's own rule for a resolved thread's replies).
  expect(() => w.verdict(idB, gated(w.store, idB).id, sha("export const tries = 4;\n"))).toThrow();

  const c = await w.send({ approval: "docs/billing-retry-spec.md" });
  const idC = String(c.structured.message_id);
  w.verdict(idC, gated(w.store, idC).id, sha("# Billing retry spec\n"), "changes_requested");
  expect(w.row(String(c.structured.thread_id)).questions.open).toBe(0);
});

test("a verdict is refused on a message that asks none, for a file it does not gate, and with a malformed digest or verdict", async () => {
  const w = world();
  const sent = await w.send({ attachments: ["retry_worker.ts"], approval: "docs/billing-retry-spec.md" });
  const id = String(sent.structured.message_id);
  const other = w.store.message(id)!.attachments!.find((a) => !a.needs_approval)!;
  const digest = sha("# Billing retry spec\n");
  expect(() => w.verdict(id, other.id, digest)).toThrow(/asks no approval/);
  expect(() => w.verdict(id, gated(w.store, id).id, "abc")).toThrow(/sha256/);
  expect(() => w.store.sendReply(id, { words: "x", questions: [], idempotency_key: "bad", attachment_verdict: { attachment_id: gated(w.store, id).id, sha256: digest, verdict: "maybe" } })).toThrow(/verdict/);
  const plain = await w.send({ attachments: ["retry_worker.ts"] });
  const plainId = String(plain.structured.message_id);
  expect(() => w.verdict(plainId, w.store.message(plainId)!.attachments![0]!.id, digest)).toThrow(/asks no approval/);
});

test("Approve is refused when the file changed since the person opened it; the sent version or the file now are taken", async () => {
  const w = world();
  const sent = await w.send({ approval: "docs/billing-retry-spec.md" });
  const id = String(sent.structured.message_id);
  const file = gated(w.store, id);
  const read = sha("# Billing retry spec\n");
  writeFileSync(join(w.app, "docs/billing-retry-spec.md"), "# Billing retry spec\n\nFive tries.\n");
  // What the person read is the sent version: taken, though the file changed since.
  await expect(checkedAttachmentVerdict(w.store, id, { attachment_id: file.id, sha256: read, verdict: "approved" })).resolves.toBeUndefined();
  // Bytes that are neither the sent version nor the file now: refused, with the person's words.
  const stale = await checkedAttachmentVerdict(w.store, id, { attachment_id: file.id, sha256: sha("# Something else\n"), verdict: "approved" }).catch((error) => error);
  expect(stale).toBeInstanceOf(InboxError);
  expect((stale as InboxError).code).toBe("attachment_version_changed");
  expect((stale as InboxError).message).toBe("The file changed since you opened it. Read this version, then approve.");
  await expect(checkedAttachmentVerdict(w.store, id, { attachment_id: file.id, sha256: sha("# Billing retry spec\n\nFive tries.\n"), verdict: "approved" })).resolves.toBeUndefined();
  // A file the message does not gate is refused before any read.
  await expect(checkedAttachmentVerdict(w.store, id, { attachment_id: "att_nope", sha256: read, verdict: "approved" })).rejects.toThrow(/asks no approval/);
});

test("a newer version: the earlier approval is named in the send result, the old one stops waiting, and read_thread says where each stands", async () => {
  const w = world();
  const first = await w.send({ approval: "docs/billing-retry-spec.md" });
  const id1 = String(first.structured.message_id), threadId = String(first.structured.thread_id);
  expect(approvalReadLines(w.store, threadId)).toEqual([`billing-retry-spec.md waits for approval (${id1})`]);
  w.verdict(id1, gated(w.store, id1).id, sha("# Billing retry spec\n"));
  expect(approvalReadLines(w.store, threadId)).toEqual([]);
  // The file changed on disk after Approve, and the agent has not sent it again: an earlier version was approved.
  writeFileSync(join(w.app, "docs/billing-retry-spec.md"), "# Billing retry spec\n\nFive tries.\n");
  expect(approvalReadLines(w.store, threadId)).toEqual(["billing-retry-spec.md: approved an earlier version"]);
  const states = withApprovalStates(w.store, threadId, await Promise.all(w.store.threadAttachments(threadId).map(({ attachment, message }) => inboxAttachmentState(attachment, message.id))));
  expect(states.map((s) => s.approval)).toEqual(["approved_earlier"]);

  // A message that names an earlier approval goes on the send path the agent reads.
  const { approvalSendLine } = await import("./inbox-attachment-approval");
  const second = await w.send({ approval: "docs/billing-retry-spec.md", reply_to: id1 });
  const id2 = String(second.structured.message_id);
  expect(approvalSendLine(w.store, id2)).toBe("\nThe person approved an earlier version of billing-retry-spec.md; this one waits for their yes.");
  expect(w.row(threadId).questions.approvals).toBe(1);
  expect(approvalReadLines(w.store, threadId)).toEqual([`billing-retry-spec.md waits for approval (${id2})`]);
  const now = withApprovalStates(w.store, threadId, await Promise.all(w.store.threadAttachments(threadId).map(({ attachment, message }) => inboxAttachmentState(attachment, message.id))));
  expect(now.map((s) => [s.message_id, s.approval])).toEqual([[id1, "approved_earlier"], [id2, "waiting"]]);

  // A third version before any yes on the second: the second stops waiting and reads as any file.
  const third = await w.send({ approval: "docs/billing-retry-spec.md", reply_to: id2 });
  expect(w.row(threadId).questions.approvals).toBe(1);
  expect(approvalSendLine(w.store, String(third.structured.message_id))).toContain("approved an earlier version");
  const last = withApprovalStates(w.store, threadId, await Promise.all(w.store.threadAttachments(threadId).map(({ attachment, message }) => inboxAttachmentState(attachment, message.id))));
  expect(last.map((s) => s.approval)).toEqual(["approved_earlier", undefined, "waiting"]);
});
