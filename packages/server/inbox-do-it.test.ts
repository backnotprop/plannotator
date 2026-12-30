/**
 * send_message's note after a question its agent could settle itself (shared/inbox/do-it.ts). The send_message tool
 * runs in process over a temp store (no Inbox, no browser).
 *
 * What regresses if this fails: the question is held back or changed instead of sent; the note names an id the agent
 * cannot take back; it nags about a question that is the person's by its own lines (a look shown in pictures,
 * `Reversible: no`, no recommendation, free text), or on a retry.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_DO_IT_TEXT } from "@plannotator/shared/inbox/do-it";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
let savedDataDir: string | undefined;
let dataDir = "";
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-do-it-data-")));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-do-it-")));
  roots.push(root);
  const projectRoot = join(root, "shop");
  mkdirSync(projectRoot, { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "shop", root: projectRoot });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const send = async (args: Record<string, unknown>) => {
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const result = await tools.send_message!.handler({ project_path: projectRoot, agent_session: "ses_do", agent_host: "codex", agent_name: "Builder", ...args }, {});
    if (result.isError) throw new Error(result.content[0]!.text);
    return { text: result.content.map((part) => part.text).join("\n"), id: String(result.structuredContent!.message_id) };
  };
  return { store, send };
}

const ARCHIVE = ":::question\nWhat should happen to the old customers?\n\n- [ ] Keep them\n- [ ] Archive them\n\nRecommended: Archive them\n:::";

test("the question goes out open as written, and the note names it and the recommendation by an id the agent can take back", async () => {
  const { store, send } = world();
  const { text, id } = await send({ body: ARCHIVE });
  expect(store.message(id)!.body).toBe(ARCHIVE);
  const question = store.questionsOf(id)[0]!;
  expect(question.state).toBe("open");
  expect(text).toContain(`"What should happen to the old customers?" (${id}/${question.key}): you recommend "Archive them".`);
  expect(text.split("\n")).toContain(INBOX_DO_IT_TEXT);
  const named = text.match(/\((msg_\w+\/q-[\w-]+)\): you recommend/)![1]!;
  const done = await send({ body: "I moved them to an archive file.", reply_to: id, supersedes: [named] });
  expect(store.questionsOf(id)[0]!.state).not.toBe("open");
  expect(done.text).not.toContain(INBOX_DO_IT_TEXT);
});

const theirs: [string, string][] = [
  ["a look, shown in pictures", ":::question\nWhich look?\n\n- [ ] Paper — ![paper](https://example.com/a.png) warm\n- [ ] Dark — ![dark](https://example.com/b.png) modern\n\nRecommended: Paper\n:::"],
  // Asked in words the screen hint does not read: still the person's to pick (ops' trial, 2026-12-16).
  ["a look, asked in words", ":::question\nHow should delayed voyages look on the Voyages page?\n\n- [ ] A red badge\n- [ ] A grey line\n\nRecommended: A red badge\n:::"],
  ["one that cannot be undone", ":::question\nDelete the old customers?\n\n- [ ] Keep them\n- [ ] Delete them\n\nRecommended: Delete them\nReversible: no — there is no backup\n:::"],
  ["one with no recommendation", ":::question\nWhat should the fee be?\n\n- [ ] 10\n- [ ] 20\n:::"],
  ["free text", ":::question-text\nWhat should we call it?\n:::"],
];
for (const [name, body] of theirs) {
  test(`${name} gets no note, even beside a question that does`, async () => {
    const { send } = world();
    expect((await send({ body })).text).not.toContain(INBOX_DO_IT_TEXT);
    const both = (await send({ body: `${body}\n\n${ARCHIVE}` })).text;
    expect(both.match(/: you recommend "/g)).toHaveLength(1);
    expect(both).toContain('you recommend "Archive them"');
  });
}

test("a retry of the same send gets no note", async () => {
  const { send } = world();
  await send({ body: ARCHIVE, idempotency_key: "once" });
  expect((await send({ body: ARCHIVE, idempotency_key: "once" })).text).not.toContain(INBOX_DO_IT_TEXT);
});
