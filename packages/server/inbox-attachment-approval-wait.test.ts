/**
 * How long a file the agent asked to approve waits on the person, and the verdict's refusals they can meet.
 *
 * What regresses if this fails: a Mark read leaves the thread counting the file (the row's question mark, "Waiting on
 * you", the agent's open-question count, read_thread's "waits for approval"), or Mark unread does not bring it back; the
 * person can no longer approve after a Mark read; a gated file over 8 MB that changed can never be approved (the
 * listing named it by its stat); a verdict on a version a newer one replaced reads as a store error; a file the agent
 * named in two spellings is attached twice; a file in the trash, or one the agent took back, keeps the thread waiting;
 * a file that waits opens folded away in a long thread; an open window keeps saying a message waits, or that it does
 * not, after a record of another message changed it.
 *
 * A real store in a temp data dir, driven through sendAgentMessage and the store's reply; no Inbox server, no network.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSinceLook, planFolds } from "@plannotator/core/inbox-folding";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAttachmentState, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { applyRecord, type HeldThread } from "../inbox/data/apply/record";
import { InboxByteChunks, inboxEventPayload, inboxEventPayloadParts } from "./inbox-event-payload";
import { sendAgentMessage, type InboxMcpContext } from "./inbox-mcp";
import { approvalReadLines, approvalSendLine, checkedAttachmentVerdict, listingHash, withApprovalStates } from "./inbox-attachment-approval";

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

const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const SPEC = "# Billing retry spec\n";

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-approval-wait-")));
  roots.push(root);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  const app = join(root, "harbor");
  mkdirSync(join(app, "docs"), { recursive: true });
  writeFileSync(join(app, "docs/spec.md"), SPEC);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: app });
  const context = {
    store,
    baseUrl: () => "http://localhost:1/",
    recordAttachments: (paths: readonly string[], _project: unknown, base: string) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
  } as unknown as InboxMcpContext;
  const send = async (input: { attachments?: string[]; approval?: string; reply_to?: string; supersedes?: string[] }) => {
    const sent = await sendAgentMessage(context, project, { body: "The spec is ready.", project_path: app, agent_session: "ses-cc", agent_host: "claude-code", agent_name: "Claude Code", ...input } as never);
    const id = String(sent.structured.message_id);
    return { id, threadId: String(sent.structured.thread_id), file: store.message(id)!.attachments?.find((a) => a.needs_approval)!, text: approvalSendLine(store, id) };
  };
  const row = (threadId: string) => store.listRows().find((r) => r.thread_id === threadId)!;
  const verdict = (messageId: string, attachmentId: string, digest: string) =>
    store.sendReply(messageId, { words: "I approved spec.md.", questions: [], idempotency_key: `k-${Math.random()}`, attachment_verdict: { attachment_id: attachmentId, sha256: digest, verdict: "approved" } });
  const states = async (threadId: string) =>
    withApprovalStates(store, threadId, await Promise.all(store.threadAttachments(threadId).map(({ attachment, message }) => inboxAttachmentState(attachment, message.id, { hash: listingHash(attachment) }))));
  return { app, store, send, row, verdict, states };
}

test("Mark read ends the wait everywhere it is counted, and Mark unread brings it back", async () => {
  const w = world();
  const sent = await w.send({ approval: "docs/spec.md" });
  expect(w.row(sent.threadId).questions).toMatchObject({ open: 1, approvals: 1 });
  expect(w.store.threadSummary(sent.threadId)!.questions.open).toBe(1);

  w.store.markRead(sent.threadId, true);
  // The row's count (its question mark, "Waiting on you", the pins, the project menu) and the agent's list read it.
  expect(w.row(sent.threadId).questions.open).toBe(0);
  expect(w.row(sent.threadId).questions.approvals).toBeUndefined();
  expect(w.store.threadSummary(sent.threadId)!.questions.open).toBe(0);
  expect(approvalReadLines(w.store, sent.threadId)).toEqual([]);
  // The tile reads as any file's; the header still offers the verdict (`waiting`, set aside).
  expect((await w.states(sent.threadId)).map((s) => [s.approval, s.approval_set_aside])).toEqual([["waiting", true]]);

  w.store.markRead(sent.threadId, false);
  expect(w.row(sent.threadId).questions).toMatchObject({ open: 1, approvals: 1 });
  expect(approvalReadLines(w.store, sent.threadId)).toEqual([`spec.md waits for approval (${sent.id})`]);
  expect((await w.states(sent.threadId)).map((s) => [s.approval, s.approval_set_aside])).toEqual([["waiting", undefined]]);
});

test("after a Mark read the person can still approve, and a newer version sent after it waits again", async () => {
  const w = world();
  const first = await w.send({ approval: "docs/spec.md" });
  w.store.markRead(first.threadId, true);
  w.verdict(first.id, first.file.id, sha(SPEC));
  expect((await w.states(first.threadId)).map((s) => s.approval)).toEqual(["approved"]);

  const second = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  expect(w.row(first.threadId).questions).toMatchObject({ open: 1, approvals: 1 });
  expect(approvalReadLines(w.store, first.threadId)).toEqual([`spec.md waits for approval (${second.id})`]);
});

test("a verdict on a version a newer one replaced is refused with the changed-file words, not a store error", async () => {
  const w = world();
  const first = await w.send({ approval: "docs/spec.md" });
  await w.send({ approval: "docs/spec.md", reply_to: first.id });
  const refused = (() => {
    try {
      w.verdict(first.id, first.file.id, sha(SPEC));
    } catch (error) {
      return error;
    }
  })();
  expect(refused).toBeInstanceOf(InboxError);
  expect((refused as InboxError).code).toBe("attachment_version_changed");
  expect((refused as InboxError).message).toBe("The file changed since you opened it. Read this version, then approve.");
});

test("a gated file over 8 MB that changed is listed by its full digest, and that digest is approved", async () => {
  const w = world();
  const big = Buffer.alloc(9 * 1024 * 1024, 97);
  writeFileSync(join(w.app, "docs/model.bin"), big);
  const sent = await w.send({ approval: "docs/model.bin", attachments: ["docs/spec.md"] });
  const changed = Buffer.concat([big, Buffer.from("b")]);
  writeFileSync(join(w.app, "docs/model.bin"), changed);
  const listed = (await w.states(sent.threadId)).find((s) => s.needs_approval)!;
  expect(listed.current?.sha256).toBe(sha(changed));
  await expect(checkedAttachmentVerdict(w.store, sent.id, { attachment_id: sent.file.id, sha256: listed.current!.sha256, verdict: "approved" })).resolves.toBeUndefined();
  w.verdict(sent.id, sent.file.id, listed.current!.sha256);
  expect((await w.states(sent.threadId)).find((s) => s.needs_approval)!.approval).toBe("approved");
  // An ungated file keeps the cheap listing.
  expect(listingHash(w.store.message(sent.id)!.attachments!.find((a) => !a.needs_approval)!)).toBe("small");
});

test("a file named in attachments and in approval in two spellings is attached once, gated", async () => {
  const w = world();
  const sent = await w.send({ attachments: ["./docs/spec.md"], approval: "docs/spec.md" });
  expect(w.store.message(sent.id)!.attachments!.map((a) => [a.name, a.needs_approval === true])).toEqual([["spec.md", true]]);
});

test("the trash ends the wait and Restore brings it back, told on the event log each time and kept across a restart", async () => {
  const w = world();
  const sent = await w.send({ approval: "docs/spec.md" });
  const book = new InboxArtifactMarkBook(w.store);
  const heard: string[] = [];
  w.store.subscribe((line) => void heard.push(`${line.kind} ${line.id}`));
  book.set(sent.threadId, sent.file.id, { trashed: true }, { kind: "person" });
  expect(w.row(sent.threadId).questions.open).toBe(0);
  expect((await w.states(sent.threadId)).map((s) => s.approval)).toEqual([undefined]);
  expect(approvalReadLines(w.store, sent.threadId)).toEqual([]);
  expect(heard).toEqual([`message ${sent.threadId}`]);
  expect(InboxStore.open(join(w.app, "../data")).listRow(sent.threadId)!.questions.open).toBe(0);

  book.set(sent.threadId, sent.file.id, { trashed: false }, { kind: "person" });
  expect(w.row(sent.threadId).questions).toMatchObject({ open: 1, approvals: 1 });
  expect(heard).toHaveLength(2);
  expect(InboxStore.open(join(w.app, "../data")).listRow(sent.threadId)!.questions.open).toBe(1);
});

test("the agent takes its request back with supersedes and is told so; one already approved is left as it is", async () => {
  const w = world();
  const first = await w.send({ approval: "docs/spec.md" });
  const back = await w.send({ reply_to: first.id, supersedes: [first.id] });
  expect(back.text).toBe("\nspec.md no longer waits for approval.");
  expect(w.row(first.threadId).questions.open).toBe(0);
  expect(() => w.verdict(first.id, first.file.id, sha(SPEC))).toThrow("no longer waits for approval");

  const second = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  w.verdict(second.id, second.file.id, sha(SPEC));
  const late = await w.send({ reply_to: first.id, supersedes: [second.id] });
  expect(late.text).toBe("");
  expect((await w.states(first.threadId)).find((s) => s.id === second.file.id)!.approval).toBe("approved");
});

test("a read message whose file waits stays open in a long thread, and folds once the wait is over", async () => {
  const w = world();
  const first = await w.send({});
  const asked = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  for (let i = 0; i < 8; i++) await w.send({ reply_to: first.id });
  const folds = () => {
    const { messages } = w.store.windowThread(first.threadId)!;
    const boundary = messages.at(-1)!.seq!;
    const plan = planFolds(messages, newSinceLook(messages, boundary), boundary);
    return plan.folded.has(asked.id) || plan.hidden.flat().includes(asked.id);
  };
  expect(folds()).toBe(false);
  await w.send({ reply_to: first.id, supersedes: [asked.id] });
  expect(folds()).toBe(true);
});

test("an open window hears each change of which messages wait, also when another message's record made it", async () => {
  const w = world();
  const first = await w.send({ approval: "docs/spec.md" });
  const thread = first.threadId;
  const waitsOf = (messages: readonly { id: string; approval_waits?: true }[]) => messages.filter((m) => m.approval_waits).map((m) => m.id);
  const read = () => w.store.windowThread(thread)!;
  const now = () => ({ serverSession: "s", cursor: w.store.cursor(), thread: read() }) as HeldThread;
  // One window open from the start, and one opened just before each step.
  const windows = { open: now(), opened: now() };
  w.store.subscribe((line) => {
    for (const name of ["open", "opened"] as const) {
      const out = applyRecord(windows[name], JSON.parse(JSON.stringify(inboxEventPayload(w.store, line))));
      if (out.kind === "applied") windows[name] = out.model;
      else if (out.kind === "reread") windows[name] = now();
    }
  });
  const seen: Record<string, string[]> = {};
  const wrong: string[] = [];
  const after = (what: string) => {
    seen[what] = waitsOf(read().messages);
    for (const name of ["open", "opened"] as const) if (JSON.stringify(waitsOf(windows[name].thread.messages)) !== JSON.stringify(seen[what])) wrong.push(`${name}: ${what}`);
    windows.opened = now();
  };
  const book = new InboxArtifactMarkBook(w.store);

  book.set(thread, first.file.id, { trashed: true }, { kind: "person" });
  after("trashed");
  book.set(thread, first.file.id, { trashed: false }, { kind: "person" });
  after("restored");
  w.store.markRead(thread, true);
  after("marked read");
  w.store.markRead(thread, false);
  after("marked unread");
  const second = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  after("a newer version");
  w.verdict(second.id, second.file.id, sha(SPEC));
  after("approved");
  const third = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  after("a version after the approval");
  await w.send({ reply_to: first.id, supersedes: [third.id] });
  after("taken back by the agent");
  const fourth = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  w.store.sendReply(fourth.id, { words: "Please change it.", questions: [], idempotency_key: "back", attachment_verdict: { attachment_id: fourth.file.id, sha256: sha(SPEC), verdict: "changes_requested" } } as never);
  after("sent back");
  const fifth = await w.send({ approval: "docs/spec.md", reply_to: first.id });
  after("a version after that");

  expect(wrong).toEqual([]);
  expect(seen).toEqual({
    trashed: [],
    restored: [first.id],
    "marked read": [],
    "marked unread": [first.id],
    "a newer version": [second.id],
    approved: [],
    "a version after the approval": [third.id],
    "taken back by the agent": [],
    "sent back": [],
    "a version after that": [fifth.id],
  });
  // A catch-up sends the lines as stored: the same text.
  for (const line of w.store.eachChangeSince(0, true)) {
    const chunks = new InboxByteChunks();
    for (const piece of inboxEventPayloadParts(w.store, line)) chunks.add(piece);
    const payload = JSON.parse(new TextDecoder().decode(chunks.take()));
    if (payload.kind === "message") expect(payload.approval_waits).toEqual([fifth.id]);
  }
});
