/**
 * A press that also answers what is open in its page's thread (inbox-artifact-answers.ts), over a real store in a temp
 * folder through the action route, no Inbox started. What regresses: an answer written anywhere but the person's own
 * Send (the card stays open, the agent is not handed it, Take back does not bring it back); a target taken from
 * outside the page's own thread; a closed target answered again; one press answering twice; a press that answers
 * folded into a burst (or a later click folded into it); a stamp the page wrote kept; a refused answer losing the press.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactActionsShownLines } from "@plannotator/core/artifact-action";
import { INBOX_PERMISSION_SESSION_PREFIX } from "@plannotator/core/inbox-permission";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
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

type Entry = { id: string; answers?: unknown; answered?: { message?: string; type?: string; missed?: string } };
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
    expect(stamp(r)).toEqual({ message: expect.stringMatching(/^msg_/), type: "question.answered" });
    expect(r.message.page_actions.settled_at).toBeString();
    const reply = w.store.message(stamp(r)!.message!)!;
    expect(reply.author.kind).toBe("person");
    expect(reply.reply_to).toBe(page.id);
    expect(w.question(page.id).state).toBe("sent");
    expect(w.question(page.id).answer?.selected).toEqual(["Wait for the batch"]);
    // No wait for a quiet burst: the press and the answer go to the agent together.
    expect(w.store.pendingReplies("ses_a").map((m) => m.id)).toEqual([r.message.id, reply.id]);
    expect(artifactActionsShownLines(r.message.page_actions.actions as never)[0]).toBe("Wait for the batch · answered: Wait for the batch");
    w.store.takeBack(reply.id);
    expect(w.question(page.id).state).not.toBe("sent");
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

  test("an action item takes the card's Done; a file the agent asked to approve takes its Approve", async () => {
    const w = world();
    const items = w.send(`:::action\nRotate the harbor deploy key.\n:::\n\n${PAGE}`);
    const marked = await w.row(items.id, act({ item: w.question(items.id, "action").key, result: "done" }));
    expect(stamp(marked)).toMatchObject({ type: "item.marked" });
    expect(w.question(items.id, "action").state).toBe("sent");
    mkdirSync(join(w.root, "harbor"), { recursive: true });
    writeFileSync(join(w.root, "harbor", "spec.md"), "# harbor spec\n");
    const [file] = await recordInboxAttachments(w.store.dir, ["spec.md"], { base: join(w.root, "harbor"), at: new Date().toISOString() });
    const gated = w.send(`The spec.\n\n${PAGE}`, "Spec", "ses_a", { attachments: [{ ...file!, needs_approval: true }] });
    const approved = await w.row(gated.id, act({ approve: "spec.md" }));
    expect(stamp(approved)).toMatchObject({ type: "file.approved" });
    expect(w.store.message(stamp(approved)!.message!)!.attachment_verdict).toMatchObject({ verdict: "approved" });
    expect(stamp(await w.row(gated.id, act({ approve: "spec.md" })))).toEqual({ missed: "already_approved" });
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
      [{ approve: "__proto__" }, "unknown_file"],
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
    expect(stamp(await w.row(pageInPrompt.id, act({ question: w.question(prompt.id).key, pick: "Ship now" })))).toEqual({ missed: "not_allowed" });
    expect(w.question(prompt.id).state).toBe("open");
  });

  test("a stamp the page wrote is dropped; two answers in one press, or keys of another shape, are refused whole", async () => {
    const w = world();
    const page = w.send(`${ASK}\n\n${PAGE}`);
    const forged = { message: "msg_forged", type: "question.answered" };
    const plain = await w.row(page.id, act(undefined, { answered: forged }));
    expect(plain.message.page_actions.actions[0]!.answered).toBeUndefined();
    const real = await w.row(page.id, act({ question: w.question(page.id).key, pick: "Ship now" }, { answered: forged }));
    expect(stamp(real)!.message).not.toBe("msg_forged");
    const before = w.store.thread(page.thread_id)!.messages.length;
    for (const answers of [
      { question: w.question(page.id).key, pick: "Ship now", approve: "spec.md" },
      { question: w.question(page.id).key, pick: "Ship now", answered: forged },
      JSON.parse('{"__proto__":{"question":"x"},"approve":"spec.md"}'),
      [],
      "Ship now",
    ]) {
      // The route's validation_error: a 422 at the server's one error handler.
      await expect(w.press(page.id, act(answers))).rejects.toMatchObject({ code: "validation_error" });
    }
    expect(w.store.thread(page.thread_id)!.messages).toHaveLength(before);
  });
});
