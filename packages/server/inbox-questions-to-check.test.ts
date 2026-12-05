/**
 * send_message on questions an agent wrote in a shape that may not ask what
 * it meant. An `id:` label before the question line (an agent whose history
 * was compacted put `id: sd-approach` first) is no mistake: the parser reads
 * the next line as the question and shows the label as context under it, so
 * the person sees the real question and the agent gets no advice. A
 * pick-one block with no choices gets a line saying how to send it again in
 * place of this one. Advice only: the message is sent.
 *
 * What regresses if this fails: the person gets a question titled
 * "id: sd-approach" again; or the agent never hears that its pick-one
 * question has no choices; or the line names ids the resend is refused with.
 *
 * A real store in a temp data dir, driven through sendAgentMessage (the
 * send path send_message runs); no Inbox server, no network.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxQuestionsToCheck } from "@plannotator/core/inbox-questions";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { questionsToCheckText } from "@plannotator/shared/inbox/questions-to-check";
import { createInboxMcpServer, sendAgentMessage, type InboxMcpContext } from "./inbox-mcp";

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

const CHOICES = ["", "- [ ] Rewrite the sync layer", "- [ ] Patch the conflict path", "", "Recommended: Patch the conflict path"];
const block = (kind: string, ...lines: string[]) => [`:::${kind}`, ...lines, ":::"].join("\n");

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-questions-to-check-")));
  roots.push(root);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "app", root: join(root, "app") });
  const context = { store, baseUrl: () => "http://localhost:1/" } as unknown as InboxMcpContext;
  return { store, project, context };
}

test("a pick-one or pick-several block with no choices is named; free text, plain-bullet choices and an id label are not", () => {
  expect(inboxQuestionsToCheck(block("question", "Which approach do we take?", "", "Rewrite or patch, your call."))).toEqual([
    { key: expect.stringMatching(/^q-/), position: 1, no_choices: ":::question" },
  ]);
  expect(inboxQuestionsToCheck(block("question-multi", "Which platforms?"))).toEqual([{ key: expect.stringMatching(/^q-/), position: 1, no_choices: ":::question-multi" }]);
  expect(inboxQuestionsToCheck(block("question-text", "What should the empty state say?"))).toEqual([]);
  expect(inboxQuestionsToCheck(block("question", "Which approach?", "", "- Rewrite", "- Patch"))).toEqual([]);
  expect(inboxQuestionsToCheck(block("question", "id: sd-approach", "Which approach do we take?", ...CHOICES))).toEqual([]);
  // The position counts the questions as written.
  const two = [block("question", "Which approach do we take?", ...CHOICES), "", block("question", "Which database?")].join("\n");
  expect(inboxQuestionsToCheck(two).map((q) => q.position)).toEqual([2]);
});

test("sent with an id label first: the stored question is the real one, keyed as before, and no advice", async () => {
  const { context, project } = world();
  const labelled = await sendAgentMessage(context, project, { body: block("question", "id: sd-approach", "Which approach do we take?", ...CHOICES), agent_host: "claude-code", agent_session: "ses_a" });
  const [question] = labelled.structured.questions as { key: string; prompt: string }[];
  expect(question!.prompt).toBe("Which approach do we take?");
  // The key builds before this stored for the same block (the label line was the prompt then).
  expect(question!.key).toBe("q-41d641f8");
  expect(labelled.structured.questions_to_check).toBeUndefined();
  expect(questionsToCheckText(String(labelled.structured.message_id), labelled.questionsToCheck)).toBe("");
});

test("no choices: the sent result names the question and this message, and the resend it asks for is taken with no advice", async () => {
  const { context, project } = world();
  const first = await sendAgentMessage(context, project, { body: block("question", "Which approach do we take?", "", "Rewrite or patch, your call."), agent_host: "claude-code", agent_session: "ses_a" });
  const messageId = String(first.structured.message_id);
  const key = (first.structured.questions as { key: string }[])[0]!.key;
  expect(first.structured.questions_to_check).toEqual([{ key, position: 1, no_choices: ":::question" }]);
  expect(questionsToCheckText(messageId, first.questionsToCheck)).toContain(`reply_to "${messageId}" and supersedes "${messageId}/${key}"`);

  const again = await sendAgentMessage(context, project, {
    body: block("question", "Which approach do we take?", ...CHOICES),
    reply_to: messageId,
    supersedes: [`${messageId}/${key}`],
    agent_host: "claude-code",
    agent_session: "ses_a",
  });
  expect(again.structured.thread_id).toBe(first.structured.thread_id);
  expect(again.structured.superseded).toEqual([`${messageId}/${key}`]);
  expect(again.structured.questions_to_check).toBeUndefined();
});

// ── A `Recommended:` line that names none of the choices (issue #4132) ──
// What regresses if this fails: the agent never hears that its recommendation
// reached the person as an extra answer of its own beside the choices it
// meant; or it is told so when the line did name a choice.

const UNMATCHED = block("question", "Which queue should failed webhook deliveries retry on?", "", "- [ ] Jobs queue", "- [ ] Retry queue", "", "Recommended: The second queue");

test("a Recommended line naming none of the choices is named; a match, a numbered list the parser adopts, free text and no line are not", () => {
  expect(inboxQuestionsToCheck(UNMATCHED)).toEqual([{ key: expect.stringMatching(/^q-/), position: 1, recommended_unmatched: "The second queue" }]);
  // Named by its label, or by its label and a reason.
  expect(inboxQuestionsToCheck(block("question", "Which queue?", "", "- [ ] Jobs queue", "- [ ] Retry queue", "", "Recommended: Retry queue — isolates retries"))).toEqual([]);
  // The numbered-choices rule took the list: the line names one of them.
  expect(inboxQuestionsToCheck(block("question", "Which queue?", "", "- *Jobs queue*: used today.", "", "1. **Jobs queue**: no new infrastructure.", "2. **Retry queue**: isolates slow retries.", "", "Recommended: Retry queue"))).toEqual([]);
  expect(inboxQuestionsToCheck(block("question-text", "Which queue?", "", "Recommended: The second queue"))).toEqual([]);
  expect(inboxQuestionsToCheck(block("question", "Which queue?", "", "- [ ] Jobs queue", "- [ ] Retry queue"))).toEqual([]);
});

test("the send result carries the owner's sentence once, filled in; the resend that replaces the question gets none", async () => {
  const { context, project } = world();
  const first = await sendAgentMessage(context, project, { body: UNMATCHED, agent_host: "claude-code", agent_session: "ses_a" });
  const messageId = String(first.structured.message_id);
  const key = (first.structured.questions as { key: string }[])[0]!.key;
  // Its own list: `questions_to_check` keeps the no-choices shape an older `plannotator inbox call` reads.
  expect(first.structured.questions_to_check).toBeUndefined();
  expect(first.structured.recommended_unmatched).toEqual([{ key, position: 1, recommended_unmatched: "The second queue" }]);
  // The owner's approved wording (2026-12-01), exactly.
  expect(questionsToCheckText(messageId, first.questionsToCheck)).toBe(
    ` Question 1's Recommended line ("The second queue") names none of its choices, so the card shows it as an extra answer of your own. If you meant one of the choices, send it again with reply_to "${messageId}" and supersedes "${messageId}/${key}", writing that choice's label after \`Recommended:\`.`,
  );

  const again = await sendAgentMessage(context, project, {
    body: block("question", "Which queue should failed webhook deliveries retry on?", "", "- [ ] Jobs queue", "- [ ] Retry queue", "", "Recommended: Retry queue"),
    reply_to: messageId,
    supersedes: [`${messageId}/${key}`],
    agent_host: "claude-code",
    agent_session: "ses_a",
  });
  expect(again.structured.superseded).toEqual([`${messageId}/${key}`]);
  expect(again.structured.recommended_unmatched).toBeUndefined();
  expect(questionsToCheckText(String(again.structured.message_id), again.questionsToCheck)).toBe("");
});

test("send_message's result text shows the advice in the place the no-choices advice has; a long line is quoted cut", async () => {
  const { context, project, store } = world();
  const tools = (createInboxMcpServer({ ...context, searchIndex: new InboxSearchIndex(store), resolveProject: async () => project } as unknown as InboxMcpContext) as unknown as {
    _registeredTools: Record<string, { handler: (input: unknown, extra: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }> }>;
  })._registeredTools;
  const long = "x".repeat(400);
  const body = [block("question", "Which approach do we take?", "", "Rewrite or patch, your call."), "", UNMATCHED.replace("The second queue", long)].join("\n");
  const done = await tools.send_message!.handler({ project_path: project.root, body, agent_host: "claude-code", agent_session: "ses_a" }, { mcpReq: { _meta: {} } });
  const text = done.content.map((part) => part.text).join("\n");
  expect(done.isError).toBeFalsy();
  const noChoices = text.indexOf("Question 1 is a `:::question` with no choices");
  const unmatched = text.indexOf(`Question 2's Recommended line ("${"x".repeat(159)}…") names none of its choices`);
  expect(noChoices).toBeGreaterThan(text.indexOf("Sent"));
  expect(unmatched).toBeGreaterThan(noChoices);
  expect(text.split("names none of its choices").length).toBe(2);
});
