/**
 * A sender nothing wakes (a chat app, a raw MCP client) is told to tell the person in its chat, and, when nothing
 * tells the person either (no Inbox window open, no paired phone), to ask them to open the link. A woken sender keeps
 * its line. The tools' own handlers on a temp store; no server.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, INBOX_NO_NOTICE_TEXT, INBOX_REPLY_ARRIVES_TEXT, INBOX_REPLY_READ_LATER_TEXT, type InboxMcpContext } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<{ content: { text: string }[] }> };

/** send_message's result text from a sender that `wakes`, with the person `reached` by a window or phone. */
async function sent(wakes: boolean, reached: boolean): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "plannotator-no-notice-"));
  roots.push(root);
  const store = InboxStore.open(join(root, "inbox"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const context = {
    store,
    searchIndex: new InboxSearchIndex(store),
    baseUrl: () => "http://localhost:1/",
    resolveProject: async () => project,
    sessionWakes: async () => wakes,
    noticeReaches: () => reached,
  } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  return (await tools.send_message!.handler({ body: "Which colour scheme?", agent_session: "ses_chat", project_path: "/work/ledger" }, {})).content[0]!.text;
}

test("a sender nothing wakes is told to tell the person in its chat; with no window and no phone, to ask them to open the link", async () => {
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
