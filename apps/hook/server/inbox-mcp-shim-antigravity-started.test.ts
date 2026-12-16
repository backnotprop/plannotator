/**
 * The Inbox MCP server of an Antigravity session New message started (packages/server/inbox-launch-antigravity.ts):
 * its calls are filed under the Inbox's own id for the session whether agy's conversation id is its ACP session id or
 * not (UNKNOWN (a)), and a call from any other Antigravity conversation is filed as before, as its conversation.
 */
import { describe, expect, test } from "bun:test";
import { dropStartedAntigravityMeta, fillInboxToolArguments, inboxAntigravityStarted, inboxHostSessionFromEnv } from "./inbox-mcp-shim";

const INBOX_SESSION = "0b7c3a52-1d0e-4f6a-9b8c-2e5d4f3a1b90";
const ACP_SESSION = "5f0e2d1c-3b4a-4c5d-8e6f-7a8b9c0d1e2f";
const OTHER_CONVERSATION = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const call = (conversation: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "send_message", arguments: { body: "Done." }, _meta: { "antigravity.google/conversation_id": conversation, "antigravity.google/root_conversation_id": conversation, other: 1 } },
});

describe("a started Antigravity session's MCP server", () => {
  const started = inboxHostSessionFromEnv({ PLANNOTATOR_ANTIGRAVITY_SESSION: INBOX_SESSION })!;

  test("the variable names the Inbox's session, as Antigravity", () => {
    expect(started).toEqual({ host: "antigravity", session: INBOX_SESSION, name: "Antigravity" });
  });

  for (const [what, conversation] of [
    ["the conversation id is the ACP session id", ACP_SESSION],
    ["the conversation id is another id", OTHER_CONVERSATION],
  ] as const) {
    test(`filed under the Inbox's id when ${what}`, () => {
      const out = fillInboxToolArguments(dropStartedAntigravityMeta(call(conversation), true), "/w/harbor", "ses_own", started);
      expect(out.params!.arguments).toMatchObject({ agent_session: INBOX_SESSION, agent_host: "antigravity" });
      // The conversation keys are gone (the agentapi wake never sees it); other keys stay.
      expect(out.params!._meta).toEqual({ other: 1 });
    });
  }

  test("started only while the marker is the session the calls are filed under: another host's marker that outranks it (a Codex the agy ran) is not started", () => {
    expect(inboxAntigravityStarted(started, { PLANNOTATOR_ANTIGRAVITY_SESSION: INBOX_SESSION })).toBe(true);
    const codexEnv = { PLANNOTATOR_ANTIGRAVITY_SESSION: INBOX_SESSION, CODEX_THREAD_ID: ACP_SESSION };
    expect(inboxAntigravityStarted(inboxHostSessionFromEnv(codexEnv), codexEnv)).toBe(false);
    expect(inboxAntigravityStarted(null, { PLANNOTATOR_ANTIGRAVITY_SESSION: INBOX_SESSION })).toBe(false);
  });

  test("any other conversation is filed as its own conversation, as before", () => {
    const out = fillInboxToolArguments(dropStartedAntigravityMeta(call(OTHER_CONVERSATION), false), "/w/harbor", "ses_own", null);
    expect(out.params!.arguments).toMatchObject({ agent_session: OTHER_CONVERSATION, agent_host: "antigravity" });
    expect((out.params!._meta as Record<string, unknown>)["antigravity.google/conversation_id"]).toBe(OTHER_CONVERSATION);
  });
});
