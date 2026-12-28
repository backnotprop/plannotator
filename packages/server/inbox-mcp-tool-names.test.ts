import { expect, test } from "bun:test";
import { inboxMcpReadForm } from "./inbox-mcp-tool-names";

const read = (args: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_thread", arguments: args } });

// The debug log may be pasted in public. What regresses: a path, a session or typed words of a call in its `mcp_start` line.
test("a read_thread's log line says which form it was, and none of the words it carries", () => {
  const thread = "msg_01K0000000000000000000000A";
  expect(inboxMcpReadForm(read({ thread_id: thread, agent_session: "secret-session", after: 236000, limit: 100, format: "full" }))).toEqual({
    options: ["thread_id", "limit", "after", "format", "agent_session"],
    format: "full",
    limit: 100,
    thread,
  });
  const typed = JSON.stringify(inboxMcpReadForm(read({ thread_id: "secret title", project_path: "/secret/folder", "secret option": 1, limit: "secret", format: "secret", expand: ["secret"] })));
  expect(typed).not.toContain("secret");
  expect(inboxMcpReadForm({ method: "tools/call", params: { name: "search", arguments: { query: "secret" } } })).toEqual({});
});
