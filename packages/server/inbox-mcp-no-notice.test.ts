/**
 * A sender nothing wakes (a chat app, a raw MCP client) is told to tell the person in its chat, and, when nothing
 * tells the person either (no Inbox window open, no push to a paired phone for this message), to ask them to open
 * the link. A woken sender keeps its line. The tools' own handlers on a temp store; no server.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { GUIDE_BRIEF_EXAMPLE } from "./inbox-guides";
import { createInboxMcpServer, inboxNoticeReaches, INBOX_NO_NOTICE_TEXT, INBOX_REPLY_ARRIVES_TEXT, INBOX_REPLY_READ_LATER_TEXT, type InboxMcpContext } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<{ content: { text: string }[] }> };

/** The tools for a sender that `wakes`, with the person `reached` by a window or phone; `asked`: the messages it was asked about. */
function world(wakes: boolean, reached: boolean) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-no-notice-"));
  roots.push(root);
  const store = InboxStore.open(join(root, "inbox"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked: (string | null)[] = [];
  const context = {
    store,
    searchIndex: new InboxSearchIndex(store),
    baseUrl: () => "http://localhost:1/",
    resolveProject: async () => project,
    sessionWakes: async () => wakes,
    noticeReaches: (messageId: string | null) => {
      asked.push(messageId);
      return reached;
    },
    // A reply into a thread on another computer, held for it: the answer is this computer's next step.
    farReply: async (_input: unknown, nextStep: () => Promise<string>) => ({ text: `Held for the other computer. ${await nextStep()}`, structured: { held: true } }),
  } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  const call = async (tool: string, input: Record<string, unknown>) =>
    (await tools[tool]!.handler({ agent_session: "ses_chat", project_path: "/work/ledger", ...input }, {})).content[0]!.text;
  return { store, asked, call };
}

const sent = (wakes: boolean, reached: boolean) => world(wakes, reached).call("send_message", { body: "Which colour scheme?" });

test("a sender nothing wakes is told to tell the person in its chat; with no window and no phone push, to ask them to open the link", async () => {
  const unreached = await sent(false, false);
  expect(unreached).toContain(INBOX_REPLY_READ_LATER_TEXT);
  expect(unreached.endsWith(`${INBOX_REPLY_READ_LATER_TEXT}\n${INBOX_NO_NOTICE_TEXT}`)).toBe(true);
  const reached = await sent(false, true);
  expect(reached.endsWith(INBOX_REPLY_READ_LATER_TEXT)).toBe(true);
  expect(reached).not.toContain(INBOX_NO_NOTICE_TEXT);
});

test("a woken sender keeps its line: the reply arrives by itself, never the chat or no-window words", async () => {
  for (const reached of [false, true]) {
    const text = await sent(true, reached);
    expect(text.endsWith(INBOX_REPLY_ARRIVES_TEXT)).toBe(true);
    expect(text).not.toContain("If the person is in this chat");
    expect(text).not.toContain(INBOX_NO_NOTICE_TEXT);
  }
});

test("submit_guide asks about its own message; a reply held for another computer asks with no message here", async () => {
  const guide = world(false, false);
  const { body, guide: brief, patch } = GUIDE_BRIEF_EXAMPLE;
  const text = await guide.call("submit_guide", { body, guide: brief, patch, idempotency_key: "g-1" });
  expect(text.endsWith(`${INBOX_REPLY_READ_LATER_TEXT}\n${INBOX_NO_NOTICE_TEXT}`)).toBe(true);
  expect(guide.asked).toHaveLength(1);
  expect(guide.store.message(guide.asked[0]!)?.guide).toBeTruthy();

  const far = world(false, false);
  const held = await far.call("send_message", { body: "Still on it.", reply_to: "msg_01JZZZZZZZZZZZZZZZZZZZZZZZ" });
  expect(held.endsWith(`${INBOX_REPLY_READ_LATER_TEXT}\n${INBOX_NO_NOTICE_TEXT}`)).toBe(true);
  expect(far.asked).toEqual([null]);
});

test("the Inbox's wiring: an open window reaches the person; with none, only a message that pushes to a phone does", () => {
  const pushes = { pushes: (id: string) => id === "msg_question" };
  expect(inboxNoticeReaches({ windows: 1 }, "msg_note", null)).toBe(true);
  expect(inboxNoticeReaches({ windows: 0 }, "msg_note", null)).toBe(false);
  expect(inboxNoticeReaches({ windows: 0 }, "msg_question", pushes)).toBe(true);
  expect(inboxNoticeReaches({ windows: 0 }, "msg_note", pushes)).toBe(false);
  // A reply held for another computer: that computer pushes it, not this one.
  expect(inboxNoticeReaches({ windows: 0 }, null, pushes)).toBe(false);
});
