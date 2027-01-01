/**
 * Threads the person starts (compose): a root person message addressed to one
 * live session. What can regress: the thread becoming some session's default
 * thread, the agent's answer landing elsewhere, the wrong session being handed
 * it, the list placing it wrong, a replay writing twice, and re-addressing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxThreadMentionWords } from "@plannotator/core/inbox-thread-mention";
import { inboxClaimDirs } from "./claims";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-person-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "repo", root: "/work/repo" });
  return { dir, store, project };
}

const claude = { host: "claude-code", session: "ses_live" };
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  return "ok";
}

describe("a thread the person starts", () => {
  test("is a person root addressed to the session, with a derived subject, in Sent", () => {
    const { store, project } = world();
    const body = "Idea: let the list show which session wrote each thread.\n\n:::question\nNot a question?\n\n- [ ] A\n- [ ] B\n:::";
    const { message, replayed } = store.startPersonThread({ project_id: project.id, body, to: claude, idempotency_key: "k1" });
    expect(replayed).toBe(false);
    expect(message).toMatchObject({ thread_id: message.id, reply_to: null, author: { kind: "person" }, started_by_person: true, to: claude });
    // The short name a thread the person starts gets (derivePersonThreadSubject): its first sentence, final "." dropped.
    expect(message.subject).toBe("Idea: let the list show which session wrote each thread");
    // The person's text never becomes question records.
    expect(store.questionsOf(message.id)).toEqual([]);
    const row = store.listRow(message.id)!;
    expect(row).toMatchObject({ section: "sent", unread: false, unseen: 0, waiting_on_person: false, addressee: claude });
  });

  test("a dictated paragraph is stored under a short name; the body is kept whole", () => {
    const { store, project } = world();
    const body =
      "I want to explore what adding a board would look like. Kanban specifically. And the kanban needs to be well thought out, with a column for every state a thread can be in.";
    const { message } = store.startPersonThread({ project_id: project.id, body, to: claude, idempotency_key: "dictated" });
    expect(message.subject).toBe("I want to explore what adding a board would look like");
    expect(message.body).toBe(body);
    expect(store.listRow(message.id)!.subject).toBe("I want to explore what adding a board would look like");
    // An image-only body is named by its file.
    const image = store.startPersonThread({ project_id: project.id, body: "![](./design/board-mock.png)", to: claude, idempotency_key: "image" });
    expect(image.message.subject).toBe("board-mock.png");
  });

  test("is handed only to the addressed session, and its delivery moves it to Quiet", () => {
    const { store, project } = world();
    const { message } = store.startPersonThread({ project_id: project.id, body: "Add a retry budget.", to: claude, idempotency_key: "k" });
    expect(store.pendingReplies("ses_other")).toEqual([]);
    expect(store.pendingReplies("ses_live").map((m) => m.id)).toEqual([message.id]);
    expect(code(() => store.recordDelivery(message.id, { host: "pi", session: "ses_other" }))).toBe("validation_error");
    store.recordDelivery(message.id, claude);
    expect(store.pendingReplies("ses_live")).toEqual([]);
    expect(store.listRow(message.id)!.section).toBe("quiet");
  });

  test("the agent's reply_to answer lands in it; a send without reply_to never joins it", () => {
    const { store, project } = world();
    // The session already had a thread of its own.
    const own = store.sendMessage({ project_id: project.id, author: agent("ses_live"), body: "Working on the relay." });
    const { message } = store.startPersonThread({ project_id: project.id, body: "Add a retry budget.", to: claude, idempotency_key: "k" });
    const answer = store.sendMessage({ project_id: project.id, author: agent("ses_live"), body: "I'll do it after the relay.", reply_to: message.id });
    expect(answer.message.thread_id).toBe(message.id);
    expect(store.listRow(message.id)!.section).toBe("new");
    // The session's next message without reply_to starts a new thread: neither its own nor the person's.
    const next = store.sendMessage({ project_id: project.id, author: agent("ses_live"), body: "Relay done." });
    expect(next.message.thread_id).toBe(next.message.id);
    expect(next.message.thread_id).not.toBe(own.message.thread_id);
    // A session with no thread yet starts a new one rather than joining the person's.
    const fresh = store.sendMessage({ project_id: project.id, author: agent("ses_new"), body: "Hello." });
    expect(fresh.message.thread_id).toBe(fresh.message.id);
  });

  test("a replayed key writes nothing; another body under it is refused; a session not live writes nothing", () => {
    const { store, project } = world();
    const first = store.startPersonThread({ project_id: project.id, body: "One", to: claude, idempotency_key: "k" });
    const cursor = store.cursor();
    expect(store.startPersonThread({ project_id: project.id, body: "One", to: null, idempotency_key: "k" })).toMatchObject({ replayed: true, message: { id: first.message.id } });
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "Two", to: claude, idempotency_key: "k" }))).toBe("idempotency_key_reused");
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "Three", to: null, idempotency_key: "k2" }))).toBe("session_not_live");
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "  ", to: claude, idempotency_key: "k3" }))).toBe("validation_error");
    expect(store.cursor()).toBe(cursor);
  });

  test("a session id is not a path: a move never removes a folder outside the session's own", () => {
    const { dir, store, project } = world();
    const { message } = store.startPersonThread({ project_id: project.id, body: "Rename Quiet?", to: claude, idempotency_key: "k" });
    const outside = join(dir, "keep", "inbox", "claims", message.id);
    mkdirSync(outside, { recursive: true });
    store.readdressMessage(message.id, { host: "pi", session: "../keep" });
    expect(existsSync(outside)).toBe(true);
  });

  test("Send to another session re-addresses the same message until it is delivered, and replays from disk", () => {
    const { dir, store, project } = world();
    const { message } = store.startPersonThread({ project_id: project.id, body: "Rename Quiet?", to: claude, idempotency_key: "k" });
    const pi = { host: "pi", session: "ses_pi" };
    const moved = store.readdressMessage(message.id, pi);
    expect(moved.to).toEqual(pi);
    expect(store.pendingReplies("ses_live")).toEqual([]);
    expect(store.pendingReplies("ses_pi").map((m) => m.id)).toEqual([message.id]);
    expect(store.listRow(message.id)!.addressee).toEqual(pi);
    // The same session again writes nothing.
    const cursor = store.cursor();
    store.readdressMessage(message.id, pi);
    expect(store.cursor()).toBe(cursor);
    expect(code(() => store.readdressMessage(message.id, null))).toBe("session_not_live");
    store.recordDelivery(message.id, pi);
    expect(code(() => store.readdressMessage(message.id, claude))).toBe("already_delivered");
    // An agent's message, or a person reply addressed to nobody, is not re-addressable.
    const asked = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Ship it?" });
    const reply = store.sendReply(asked.message.id, { words: "yes", idempotency_key: "r" });
    expect(code(() => store.readdressMessage(asked.message.id, pi))).toBe("not_addressed");
    expect(code(() => store.readdressMessage(reply.reply.id, pi))).toBe("not_addressed");
    const reopened = InboxStore.open(dir);
    expect(reopened.message(message.id)).toEqual(store.message(message.id));
    expect(reopened.listRows()).toEqual(store.listRows());
  });

  test("a reply in it before the agent answered goes to the session it is addressed to (and follows a re-address)", () => {
    const { store, project } = world();
    const { message } = store.startPersonThread({ project_id: project.id, body: "Add a retry budget.", to: claude, idempotency_key: "k" });
    const more = store.sendReply(message.id, { words: "And log each retry.", idempotency_key: "r1" });
    // Stamped with where it goes, on the line itself.
    expect(more.reply.to).toEqual(claude);
    expect(store.pendingReplies("ses_live").map((m) => m.id)).toEqual([message.id, more.reply.id]);
    expect(store.pendingReplies("ses_other")).toEqual([]);
    // Another agent reading the thread settles nothing addressed to this session.
    store.markAgentChecked(message.thread_id);
    expect(store.pendingReplies("ses_live").map((m) => m.id)).toEqual([message.id, more.reply.id]);
    store.recordDelivery(message.id, claude);
    store.readdressMessage(more.reply.id, { host: "pi", session: "ses_pi" });
    expect(store.pendingReplies("ses_live")).toEqual([]);
    expect(store.pendingReplies("ses_pi").map((m) => m.id)).toEqual([more.reply.id]);
    // An archived thread is not re-addressed.
    store.resolveThread(message.thread_id, true);
    expect(code(() => store.readdressMessage(more.reply.id, claude))).toBe("thread_resolved");
  });

  test("moving a later reply leaves an earlier one its session claimed and may still deliver (never twice)", () => {
    const { store, project } = world();
    const pi = { host: "pi", session: "ses_pi" };
    const { message } = store.startPersonThread({ project_id: project.id, body: "Add a retry budget.", to: claude, idempotency_key: "k" });
    const more = store.sendReply(message.id, { words: "And log each retry.", idempotency_key: "r1" });
    // The first is handed to ses_live and its prompt is still pending there (the Claude Code mod's live claim); the
    // later one is stuck.
    const [claimed] = inboxClaimDirs(store.dir, message.id, "ses_live");
    mkdirSync(claimed!, { recursive: true });
    const stuck = new Set([more.reply.id]);
    store.readdressMessage(more.reply.id, pi, { askerEnded: true, claimAbandoned: (_session, id) => stuck.has(id) });
    expect(store.pendingReplies("ses_pi").map((m) => m.id)).toEqual([more.reply.id]);
    expect(store.pendingReplies("ses_live").map((m) => m.id)).toEqual([message.id]);
    expect(existsSync(claimed!)).toBe(true);
    // Once its claim is abandoned too (that session can no longer deliver it), it goes along with a move.
    const next = store.sendReply(message.id, { words: "And cap it at three.", idempotency_key: "r2" });
    stuck.add(message.id);
    store.readdressMessage(next.reply.id, pi, { askerEnded: true, claimAbandoned: (_session, id) => stuck.has(id) });
    expect(store.pendingReplies("ses_pi").map((m) => m.id)).toEqual([message.id, more.reply.id, next.reply.id]);
  });

  test("lastThreadsBySession names the thread each session last wrote in", () => {
    const { store, project } = world();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "First thread", subject: "First" });
    const b = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Second", thread: "named" });
    const last = store.lastThreadsBySession();
    expect(last.get("ses_a")).toMatchObject({ id: b.message.thread_id, project_id: project.id });
    expect(a.message.thread_id).not.toBe(b.message.thread_id);
  });
});

test("a shortened subject's whole line is on the row, never over a chosen name, and the subject stays as stored", () => {
  const { store, project, dir } = world();
  const send = (body: string, key: string, thread_name?: string) => store.startPersonThread({ project_id: project.id, body, to: claude, idempotency_key: key, ...(thread_name ? { thread_name } : {}) }).message;
  const row = (id: string, from = store) => from.listRows().find((r) => r.thread_id === id)!;
  const LINE = "Find out, with measurements, why the list opens slower on the second start";
  const cut = send(`Hey Claude, ${LINE.charAt(0).toLowerCase()}${LINE.slice(1)}.\n\nMore below.`, "k1");
  expect(row(cut.id).subject).toBe("Find out, with measurements…");
  expect(row(cut.id).subject_line).toBe(LINE);
  expect(store.threadSubject(cut.id)).toBe("Find out, with measurements…");
  expect("subject_line" in store.threadsOf(project.id).find((t) => t.thread_id === cut.id)!).toBe(false);
  const long = row(send(`${LINE}, ${LINE}, ${LINE}`, "k2").id).subject_line!;
  expect(long.length).toBeLessThanOrEqual(121);
  expect(long.endsWith("…")).toBe(true);
  expect("subject_line" in row(send("Fix the login page", "k3").id)).toBe(false);
  expect("subject_line" in row(send(LINE, "k4", "Slow list").id)).toBe(false);
  // A name given later, and a store read again from its files.
  store.renameThread(cut.id, "Slow start");
  expect("subject_line" in row(cut.id)).toBe(false);
  expect(row(cut.id, InboxStore.open(dir)).subject_line).toBeUndefined();
});

test("a row's whole line names a mentioned thread by its title, never by the agent's reference", () => {
  const { store, project } = world();
  const LINE = "Look at how the billing exporter retries its uploads today, like Retry worker does it now";
  const mention = { thread_id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "Retry worker", label: "Retry worker", at: LINE.indexOf("Retry worker") };
  // Long enough that the list of the threads stands past the start a row reads.
  for (const [key, more] of [["m1", ""], ["m2", `\n\n${"More words. ".repeat(800)}`]] as const) {
    const id = store.startPersonThread({ project_id: project.id, body: inboxThreadMentionWords(`${LINE}${more}`, [mention]), to: claude, idempotency_key: key }).message.id;
    expect(store.listRows().find((r) => r.thread_id === id)!.subject_line).toBe(LINE);
  }
});
