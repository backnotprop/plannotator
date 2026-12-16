/**
 * A press that also answers what is open in its page's thread (inbox-artifact-answers.ts), over a real store in a temp
 * folder through the action route, no Inbox started. What regresses: an answer written anywhere but the person's own
 * Send (the card stays open, the agent is not handed it, Take back does not bring it back); a target taken from
 * outside the page's own thread, from another agent session, or written after the page; words that match two open
 * questions answering one; a closed target answered again; one press answering twice; a press that answers folded
 * into a burst (or a later click folded into it); a stamp the page wrote kept; a refused answer losing the press; a
 * file approved from a page; a note beside a pick lost; the row saying the page's words, or "answered" after a Take back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_PRESSED_IN_PAGE_LINE, artifactActionsShownLines, artifactPageWords, readArtifactAction } from "@plannotator/core/artifact-action";
import { inboxBodyForAgent } from "@plannotator/shared/inbox/uploads";
import { answerForPress } from "./inbox-artifact-answers";
import { agentMessage, agentMessageLine, inboxFullReadLines } from "./inbox-mcp-read";
import { INBOX_PERMISSION_SESSION_PREFIX } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxArtifactActions } from "./inbox-artifact-actions";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) => Response.json(body, { status });
const agent = (session = "ses_a") => ({ kind: "agent" as const, host: "claude-code" as const, session, name: null });
const ASK = ":::question\nWhich batch should harbor ship with?\n- [ ] Wait for the batch\n- [ ] Ship now\n- [ ] Hold until Monday\n:::";
const MULTI = ":::question-multi\nWhich checks should run again?\n- [ ] e2e-webkit\n- [ ] e2e-firefox\n- [ ] lint\n:::";
const PAGE = "Here are the options.\n\n```html\n<button data-pn-action=\"pick\">Wait</button>\n```";

type Entry = { id: string; answers?: unknown; answered?: { message?: string; type?: string; missed?: string; asked?: string; chosen?: string[]; text?: string; taken_back_at?: string } };
type Row = { message: { id: string; thread_id: string; page_actions: { actions: Entry[]; settled_at?: string } }; replayed: boolean };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-artifact-answers-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const send = (body: string, thread = "Release", session = "ses_a", extra: Record<string, unknown> = {}) =>
    store.sendMessage({ project_id: project.id, author: agent(session), body, thread, ...extra } as never).message;
  const actions = createInboxArtifactActions({ on: () => true, store, serverSession: "s1", json, readBody: async (req) => (await req.json()) as Record<string, unknown>, personsPress: () => true });
  stops.push(actions.stop);
  const press = (pageId: string, body: Record<string, unknown>) =>
    actions.route(new Request(`http://127.0.0.1/api/inbox/messages/${pageId}/action`, { method: "POST", body: JSON.stringify(body) }), `/api/inbox/messages/${pageId}/action`);
  const row = async (pageId: string, body: Record<string, unknown>) => (await (await press(pageId, body))!.json()) as Row;
  const question = (messageId: string, kind: "question" | "action" = "question") => store.questionsOf(messageId).find((q) => (kind === "action" ? q.kind === "action" : q.kind !== "action"))!;
  return { root, store, project, send, press, row, question };
}

let n = 0;
const act = (answers?: unknown, extra: Record<string, unknown> = {}) => ({ v: 1, id: `act_${String(++n).padStart(32, "0")}`, action: "pick", label: "Wait for the batch", gesture: "click", ...(answers === undefined ? {} : { answers }), ...extra });
const stamp = (r: Row) => r.message.page_actions.actions.at(-1)!.answered;

describe("a press that answers", () => {
  test("writes the person's own Send: the card closes, the agent is handed it with the press at once, the row says it, Take back reopens it", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const q = w.question(page.id);
    const r = await w.row(page.id, act({ question: q.key, pick: "Wait for the batch" }));
    expect(stamp(r)).toEqual({ message: expect.stringMatching(/^msg_/), type: "question.answered", asked: "Which batch should harbor ship with?", chosen: ["Wait for the batch"] });
    expect(r.message.page_actions.settled_at).toBeString();
    const reply = w.store.message(stamp(r)!.message!)!;
    expect(reply.author.kind).toBe("person");
    expect(reply.reply_to).toBe(page.id);
    expect(w.question(page.id).state).toBe("sent");
    expect(w.question(page.id).answer?.selected).toEqual(["Wait for the batch"]);
    // No wait for a quiet burst: the press and the answer go to the agent together.
    expect(w.store.pendingReplies("ses_a").map((m) => m.id)).toEqual([r.message.id, reply.id]);
    expect(artifactActionsShownLines(r.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered “Which batch should harbor ship with?”: Wait for the batch");
    w.store.takeBack(reply.id);
    expect(w.question(page.id).state).not.toBe("sent");
    // The row follows the answer: taken back, it no longer says it answered.
    const after = w.store.message(r.message.id)!.page_actions!.actions;
    expect(after[0]!.answered).toMatchObject({ taken_back_at: expect.any(String) });
    expect(artifactActionsShownLines(after as never)[0]).toBe("Wait for the batch · answer to “Which batch should harbor ship with?” taken back");
    // Its only answer taken back, the press goes with it: nothing left to take back, nothing handed to the agent.
    expect(w.store.message(r.message.id)!.taken_back_at).toBeString();
    expect(w.store.takeBackable(r.message.id)).toBe(false);
    expect(w.store.thread(page.thread_id)!.messages.filter((m) => m.author.kind === "person")).toEqual([]);
    expect(w.store.pendingReplies("ses_a")).toEqual([]);
  });

  test("a note beside the pick reaches the agent as the card's note, and the row says it", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const r = await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: "Ship now", note: "Only if the docs are in." }));
    expect(stamp(r)).toMatchObject({ type: "question.answered", chosen: ["Ship now"], note: "Only if the docs are in." });
    expect(w.question(page.id).answer).toMatchObject({ selected: ["Ship now"], note: "Only if the docs are in." });
    const reply = w.store.message(stamp(r)!.message!)!;
    expect(inboxBodyForAgent(reply)).toContain("Only if the docs are in.");
    expect(artifactActionsShownLines(r.message.page_actions.actions as never, true)[0]).toBe("Wait for the batch · answered “Which batch should harbor ship with?”: Ship now · note: Only if the docs are in.");
    // A note that is not words answers nothing and says why.
    expect(stamp(await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: "Ship now", note: 4 })))).toEqual({ missed: "unreadable" });
  });

  test("names the question by its words too; a pick-any question takes several picks; a pick-one refuses two", async () => {
    const w = world();
    const page = w.send(`${MULTI}\n\n${ASK}\n\n${PAGE}`);
    const multi = await w.row(page.id, act({ question: "Which checks should run again?", pick: ["e2e-webkit", "lint"] }));
    expect(stamp(multi)).toMatchObject({ type: "question.answered" });
    expect(w.store.questionsOf(page.id).find((q) => q.kind === "multi")!.answer?.selected).toEqual(["e2e-webkit", "lint"]);
    const two = await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: ["Ship now", "Wait for the batch"] }));
    expect(stamp(two)).toEqual({ missed: "one_choice_only" });
    expect(w.store.questionsOf(page.id).find((q) => q.kind === "single")!.state).toBe("open");
    const none = await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: "Ship tomorrow" }));
    expect(stamp(none)).toEqual({ missed: "unknown_choice" });
    expect(artifactActionsShownLines(none.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered nothing: no such choice");
  });

  test("the same action id replays its first result and never answers twice", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const press = act({ question: w.question(page.id).key, pick: "Ship now" });
    const first = await w.row(page.id, press);
    const again = await w.row(page.id, press);
    expect(again.replayed).toBe(true);
    expect(stamp(again)).toEqual(stamp(first));
    expect(w.store.thread(page.thread_id)!.messages.filter((m) => m.author.kind === "person")).toHaveLength(2);
  });

  test("a press that answers is never folded into a burst, nor a later click into it", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const plain = await w.row(page.id, act());
    const answering = await w.row(page.id, act({ question: w.question(page.id).key, pick: "Ship now" }));
    const after = await w.row(page.id, act());
    expect(new Set([plain.message.id, answering.message.id, after.message.id]).size).toBe(3);
    expect(answering.message.page_actions.actions).toHaveLength(1);
  });

  test("an action item takes the card's Done, or Can't do it with its note shown whole on the row; a text answer is shown whole", async () => {
    const w = world();
    const items = w.send(`:::action\nRotate the harbor deploy key.\n:::\n\n:::action\nRename the fern-api bucket.\n:::\n\n${PAGE}`);
    const [rotate, rename] = w.store.questionsOf(items.id);
    const marked = await w.row(items.id, act({ item: rotate!.key, result: "done" }));
    expect(stamp(marked)).toMatchObject({ type: "item.marked", asked: rotate!.prompt, result: "done" });
    expect(w.store.questionsOf(items.id)[0]!.state).toBe("sent");
    const note = "The bucket is shared with quill-docs; ".repeat(12).trim();
    const cant = await w.row(items.id, act({ item: rename!.key, result: "cant", note }));
    expect(stamp(cant)).toMatchObject({ type: "item.marked", result: "cant", note });
    expect(artifactActionsShownLines(cant.message.page_actions.actions as never, true)[0]).toContain(note);
    const text = w.send(`:::question-text\nWhat should the harbor post say?\n:::\n\n${PAGE}`, "Post");
    const words = "Charlie Dunn and Bob Tully shipped harbor. ".repeat(40).trim();
    const typed = await w.row(text.id, act({ question: "What should the harbor post say?", pick: words }));
    expect(stamp(typed)).toMatchObject({ type: "question.answered", text: words });
    expect(w.question(text.id).answer?.text).toBe(words);
    expect(artifactActionsShownLines(typed.message.page_actions.actions as never, true)[0]).toContain(words);
  });

  test("the guard's word that the control changed under the press: the press lands, answers nothing, and says why", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const r = await w.row(page.id, act(undefined, { unanswered: "changed" }));
    expect(stamp(r)).toEqual({ missed: "changed" });
    expect(w.question(page.id).state).toBe("open");
    expect(artifactActionsShownLines(r.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered nothing: the button changed while it was pressed");
    // Enter or Space on a button the page's own script focused: the same, with its own reason.
    const moved = await w.row(page.id, act(undefined, { unanswered: "moved" }));
    expect(stamp(moved)).toEqual({ missed: "moved" });
    expect(w.question(page.id).state).toBe("open");
  });

  test("the agent is told the answer came from the page: the press names what it answered in the control's words, and the answer carries one line wherever it is read", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const r = await w.row(page.id, act({ question: w.question(page.id).key, pick: "Wait for the batch" }));
    const replyId = stamp(r)!.message!;
    const pressLine = r.message.page_actions && (w.store.message(r.message.id)!.body.split("\n")[1] ?? "");
    expect(pressLine).toContain(`answered your question "Which batch should harbor ship with?" with "Wait for the batch": the words your page's control carried, not words they typed; sent to you as reply ${replyId}`);
    const reply = w.store.message(replyId)!;
    expect(reply.pressed_in_page).toEqual({ label: "Wait for the batch", row: r.message.id });
    const delivered = inboxBodyForAgent(reply);
    expect(delivered).toContain(ARTIFACT_PRESSED_IN_PAGE_LINE);
    expect(agentMessage(reply as never).pressed_in_page).toBe(ARTIFACT_PRESSED_IN_PAGE_LINE);
    expect(agentMessageLine(reply as never).pressed_in_page).toBe(ARTIFACT_PRESSED_IN_PAGE_LINE);
    // A full read (here, or served to a linked computer): the line, never the mark's parts.
    expect(inboxFullReadLines(reply).pressed_in_page).toBe(ARTIFACT_PRESSED_IN_PAGE_LINE);
    // A typed reply has none.
    const typed = w.store.sendReply(page.id, { words: "Thanks", questions: [], idempotency_key: "typed-1" }).reply;
    expect(inboxBodyForAgent(typed)).not.toContain(ARTIFACT_PRESSED_IN_PAGE_LINE);
    expect(agentMessage(typed as never).pressed_in_page).toBeUndefined();
  });

  test("a page's own Send that carried the answer: the person's line names what it answered, never the button", async () => {
    const w = world();
    const line = async (pageId: string, answers: unknown) => artifactPageWords(w.store.message(stamp(await w.row(pageId, act(answers, { action: "send", label: "Send" })))!.message!)!);
    const page = w.send(`${ASK}\n\n${MULTI}\n\n${PAGE}`);
    expect(await line(page.id, { question: w.question(page.id).key, pick: "Ship now", note: "Crop it" })).toBe("Sent from the page: Ship now");
    expect(await line(page.id, { question: "Which checks should run again?", pick: ["lint", "e2e-webkit"] })).toBe("Sent from the page: e2e-webkit, lint");
    const items = w.send(`:::action\n- [ ] Rotate the key\n:::\n\n${PAGE}`, "Keys");
    expect(await line(items.id, { item: w.question(items.id, "action").key, result: "cant", note: "No access" })).toBe("Sent from the page: Can't do it");
  });

  test("a retry after the Inbox stopped between the press and its answer writes the answer then, once", async () => {
    const w = world();
    // Stopped after recording the press, before answering: the retry answers it.
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const press = act({ question: w.question(page.id).key, pick: "Hold until Monday" });
    const { row } = w.store.recordPageAction(page.id, readArtifactAction(press)!, undefined, { alone: true });
    expect(row.page_actions!.actions[0]!.answered).toBeUndefined();
    const retried = await w.row(page.id, press);
    expect(retried.replayed).toBe(true);
    expect(stamp(retried)).toMatchObject({ type: "question.answered", chosen: ["Hold until Monday"] });
    expect(w.question(page.id).state).toBe("sent");
    // Stopped after writing the answer, before stamping the row: the retry stamps that same answer, never a second.
    const page2 = w.send(`${MULTI}\n\n${PAGE}`, "Checks");
    const press2 = act({ question: w.question(page2.id).key, pick: ["lint"] });
    const action2 = readArtifactAction(press2)!;
    const recorded = w.store.recordPageAction(page2.id, action2, undefined, { alone: true });
    const written = answerForPress(w.store, page2, action2, recorded.row.id);
    const again = await w.row(page2.id, press2);
    expect(stamp(again)).toEqual(written);
    expect(stamp(await w.row(page2.id, press2))).toEqual(written);
    expect(w.store.thread(page2.thread_id)!.messages.filter((m) => m.author.kind === "person").map((m) => m.id)).toEqual([recorded.row.id, (written as { message: string }).message]);
  });

  test("a retry after the answer was written and then taken back, before the row was stamped: the row says taken back and nothing is answered again", async () => {
    const w = world();
    for (const [body, answers, thread] of [
      [ASK, (q: string) => ({ question: q, pick: "Ship now" }), "Release"],
      [":::action\n- [ ] Rotate the key\n:::", (q: string) => ({ item: q, result: "done" }), "Keys"],
    ] as const) {
      const page = w.send(`${body}\n\n${PAGE}`, thread);
      const kind = "item" in answers("k") ? "action" : "question";
      const press = act(answers(w.question(page.id, kind).key));
      const action = readArtifactAction(press)!;
      const recorded = w.store.recordPageAction(page.id, action, undefined, { alone: true });
      const written = answerForPress(w.store, page, action, recorded.row.id) as { message: string };
      w.store.takeBack(written.message);
      expect(w.question(page.id, kind).state).not.toBe("sent");
      const retried = await w.row(page.id, press);
      expect(stamp(retried)).toMatchObject({ message: written.message, taken_back_at: expect.any(String) });
      expect(artifactActionsShownLines(retried.message.page_actions.actions as never)[0]).toContain("taken back");
      expect(w.question(page.id, kind).state).not.toBe("sent");
      // The row's only answer was taken back: the row goes too.
      expect(w.store.thread(page.thread_id)!.messages.filter((m) => m.author.kind === "person")).toEqual([]);
    }
  });
});

describe("a hostile page", () => {
  test("another thread's question, an answered one, an action item as a question, a permission prompt, prototype keys: each answers nothing, says why, and the press lands", async () => {
    const w = world();
    const other = w.send(ASK, "Other thread");
    const page = w.send(`:::action\nRotate the harbor deploy key.\n:::\n\n${PAGE}`);
    const cases: [unknown, string][] = [
      [{ question: w.question(other.id).key, pick: "Ship now" }, "unknown_question"],
      [{ question: w.question(page.id, "action").key, pick: "Ship now" }, "unknown_question"],
      [{ item: w.question(other.id).key, result: "done" }, "unknown_item"],
      [{ question: "__proto__", pick: "constructor" }, "unknown_question"],
    ];
    for (const [answers, missed] of cases) expect(stamp(await w.row(page.id, act(answers)))).toEqual({ missed: missed as never });
    expect(w.question(other.id).state).toBe("open");
    // Answered once from a page in its own thread; a second press finds it answered.
    const own = w.send(PAGE, "Other thread");
    expect(stamp(await w.row(own.id, act({ question: w.question(other.id).key, pick: "Ship now" })))).toMatchObject({ type: "question.answered" });
    expect(stamp(await w.row(own.id, act({ question: w.question(other.id).key, pick: "Hold until Monday" })))).toEqual({ missed: "already_answered" });
    // A launched session's permission prompt is answered on its card only.
    const prompt = w.send(ASK, "Prompt", `${INBOX_PERMISSION_SESSION_PREFIX}ses_a`, { permission: true });
    const pageInPrompt = w.send(PAGE, null as never, "ses_a", { reply_to: prompt.id });
    expect(pageInPrompt.thread_id).toBe(prompt.thread_id);
    expect(stamp(await w.row(pageInPrompt.id, act({ question: w.question(prompt.id).key, pick: "Ship now" })))).toEqual({ missed: "unknown_question" });
    expect(w.question(prompt.id).state).toBe("open");
  });

  test("another agent session's question in the same thread answers nothing and stays open", async () => {
    const w = world();
    const theirs = w.send(ASK, "Release", "ses_b");
    const page = w.send(PAGE, "Release", "ses_a");
    expect(page.thread_id).toBe(theirs.thread_id);
    for (const question of [w.question(theirs.id).key, "Which batch should harbor ship with?"]) {
      expect(stamp(await w.row(page.id, act({ question, pick: "Ship now" })))).toEqual({ missed: "unknown_question" });
    }
    expect(w.question(theirs.id).state).toBe("open");
  });

  test("a question written after the page was sent answers nothing, even with the same words", async () => {
    const w = world();
    const page = w.send(PAGE, "Release");
    const later = w.send(ASK, "Release");
    expect(stamp(await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: "Ship now" })))).toEqual({ missed: "unknown_question" });
    expect(stamp(await w.row(page.id, act({ question: w.question(later.id).key, pick: "Ship now" })))).toEqual({ missed: "unknown_question" });
    expect(w.question(later.id).state).toBe("open");
  });

  test("words that match two open questions answer neither, and the row says so", async () => {
    const w = world();
    const first = w.send(ASK, "Release");
    const second = w.send(ASK, "Release");
    const page = w.send(PAGE, "Release");
    const r = await w.row(page.id, act({ question: "Which batch should harbor ship with?", pick: "Ship now" }));
    expect(stamp(r)).toEqual({ missed: "ambiguous" });
    expect([w.question(first.id).state, w.question(second.id).state]).toEqual(["open", "open"]);
    expect(artifactActionsShownLines(r.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered nothing: those words match more than one open question");
  });

  test("a stamp the page wrote is dropped; two answers in one press, or keys of another shape, answer nothing, and the press still lands and says why", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const forged = { message: "msg_forged", type: "question.answered" };
    const plain = await w.row(page.id, act(undefined, { answered: forged }));
    expect(plain.message.page_actions.actions[0]!.answered).toBeUndefined();
    const key = w.question(page.id).key;
    const bad = [
      { question: key, pick: "Ship now", approve: "spec.md" },
      // A file's approval is its card's alone; an action item takes a note only with Can't do it.
      { approve: "spec.md" },
      { item: "Rotate the harbor deploy key.", result: "done", note: "done by Bob Tully" },
      { question: key, answer: "Ship now" },
      { question: key, pick: "Ship now", answered: forged },
      JSON.parse('{"__proto__":{"question":"x"},"approve":"spec.md"}'),
      [],
      // What a page's attribute holds when an apostrophe ended it early.
      '{"question":"What',
    ];
    for (const answers of bad) {
      const r = await w.row(page.id, act(answers));
      expect(stamp(r)).toEqual({ missed: "unreadable" });
      expect(artifactActionsShownLines(r.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered nothing: its answer could not be read");
    }
    expect(w.question(page.id).state).toBe("open");
    // One row per press, and no answer written.
    expect(w.store.thread(page.thread_id)!.messages.filter((m) => m.author.kind === "person")).toHaveLength(bad.length + 1);
    const real = await w.row(page.id, act({ question: key, pick: "Ship now" }, { answered: forged }));
    expect(stamp(real)!.message).not.toBe("msg_forged");
    expect(w.question(page.id).state).toBe("sent");
  });

  test("a key the agent's own id: label gave two questions of different words answers neither, whatever state they are in", async () => {
    const w = world();
    const first = w.send(":::question\nid: deploy\nShip harbor today?\n- [ ] Yes\n- [ ] No\n:::", "Release");
    const second = w.send(":::question\nid: deploy\nShip fern-api today?\n- [ ] Yes\n- [ ] No\n:::", "Release");
    expect(w.question(first.id).key).toBe(w.question(second.id).key);
    const page = w.send(PAGE, "Release");
    // The first one answered already: only the second still waits, and the key still names both.
    expect(stamp(await w.row(page.id, act({ question: "Ship harbor today?", pick: "Yes" })))).toMatchObject({ type: "question.answered" });
    expect(stamp(await w.row(page.id, act({ question: w.question(second.id).key, pick: "Yes" })))).toEqual({ missed: "ambiguous" });
    expect(w.question(second.id).state).toBe("open");
  });
});
