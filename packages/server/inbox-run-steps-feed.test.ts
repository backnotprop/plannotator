/**
 * Each agent's raw events as the rolling lines' steps (inbox-run-steps-feed.ts): shaped as each agent sends them
 * (Codex's app-server, Pi's RPC, OpenCode 2's /api/event, ACP's session/update).
 */
import { expect, test } from "bun:test";
import { createRunSteps } from "./inbox-run-steps";
import { createRunStepFeeds, lastOutputLine, textChangeDetail } from "./inbox-run-steps-feed";

const L = "lch_feed";
function setup() {
  let t = 1_000;
  const steps = createRunSteps({ now: () => (t += 1000), frameMs: 0 });
  const feeds = createRunStepFeeds(steps);
  const shown = () => steps.read(L)!.steps.map((s) => [s.label, s.detail ?? null, s.end === undefined ? "open" : s.failed ? "failed" : "done"]);
  return { steps, feeds, shown };
}

test("Codex: a command and a file change are steps with their outcome; its thinking and its reply are words", () => {
  const { steps, feeds, shown } = setup();
  feeds.codex(L, "turn/started", { turn: { id: "t1" } });
  feeds.codex(L, "item/started", { item: { type: "reasoning", id: "r1" } });
  feeds.codex(L, "item/reasoning/summaryTextDelta", { delta: "Find the tick. " });
  feeds.codex(L, "item/reasoning/summaryTextDelta", { delta: "Then the menu." });
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "c1", command: "cd /w && bun test" } });
  feeds.codex(L, "item/completed", { item: { type: "commandExecution", id: "c1", exitCode: 1, aggregatedOutput: "x\n 3 fail\n" } });
  feeds.codex(L, "item/started", { item: { type: "fileChange", id: "f1", changes: [{ path: "/w/a.ts", diff: "@@\n-a\n+b\n+c" }] } });
  feeds.codex(L, "item/completed", { item: { type: "fileChange", id: "f1", status: "completed" } });
  feeds.codex(L, "item/agentMessage/delta", { delta: "Done." });
  expect(shown()).toEqual([
    ["Thinking", "Then the menu.", "done"],
    ["Ran bun test", "Exit 1 · 3 fail", "failed"],
    ["Edited a.ts", "+2 −1", "done"],
    ["Writing", "Done.", "open"],
  ]);
  feeds.codex(L, "turn/completed", { turn: { id: "t1", status: "completed" } });
  expect(steps.read(L)!.ended_at).toBeDefined();
});

test("Pi: a tool runs from its start to its end, an error ends it failed; a retry continues the same turn", () => {
  const { steps, feeds, shown } = setup();
  feeds.pi(L, { type: "agent_start" });
  feeds.pi(L, { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "Read it first." } });
  feeds.pi(L, { type: "tool_execution_start", toolCallId: "a", toolName: "read", args: { path: "src/projectTicks.ts" } });
  expect(shown().at(-1)).toEqual(["Read projectTicks.ts", null, "open"]);
  feeds.pi(L, { type: "tool_execution_end", toolCallId: "a", result: { content: [] }, isError: false });
  feeds.pi(L, { type: "tool_execution_start", toolCallId: "b", toolName: "edit", args: { path: "src/menu.tsx" } });
  feeds.pi(L, { type: "tool_execution_end", toolCallId: "b", result: { details: { diff: "-x\n+y" } }, isError: true });
  feeds.pi(L, { type: "agent_end", willRetry: true });
  expect(steps.read(L)!.ended_at).toBeUndefined();
  expect(shown()).toEqual([
    ["Thinking", "Read it first.", "done"],
    ["Read projectTicks.ts", null, "done"],
    ["Edited menu.tsx", "+1 −1", "failed"],
  ]);
  // The retry's own start continues the same turn: its steps add to these.
  feeds.pi(L, { type: "auto_retry_start" });
  feeds.pi(L, { type: "agent_start" });
  feeds.pi(L, { type: "tool_execution_start", toolCallId: "c", toolName: "read", args: { path: "src/menu.tsx" } });
  expect(steps.read(L)!.count).toBe(4);
  feeds.pi(L, { type: "agent_settled" });
  expect(steps.read(L)!.ended_at).toBeDefined();
});

test("OpenCode: the tool is named when its input starts and described once its input is known", () => {
  const { steps, feeds, shown } = setup();
  feeds.opencode(L, { type: "session.execution.started", data: { sessionID: "s" } });
  feeds.opencode(L, { type: "session.tool.input.started", data: { sessionID: "s", id: "p1", name: "bash" } });
  feeds.opencode(L, { type: "session.tool.called", data: { sessionID: "s", id: "p1", input: { command: "git status" } } });
  expect(shown()).toEqual([["Ran git status", null, "open"]]);
  feeds.opencode(L, { type: "session.tool.failed", data: { sessionID: "s", id: "p1", error: "x" } });
  feeds.opencode(L, { type: "session.text.delta", data: { sessionID: "s", delta: "Nothing to commit." } });
  // A call with no input.started before it is a step all the same.
  feeds.opencode(L, { type: "session.tool.called", data: { sessionID: "s", id: "p9", name: "bash", input: { command: "ls" } } });
  expect(shown()).toEqual([
    ["Ran git status", null, "failed"],
    ["Writing", "Nothing to commit.", "done"],
    ["Ran ls", null, "open"],
  ]);
  feeds.opencode(L, { type: "session.execution.succeeded", data: { sessionID: "s" } });
  expect(steps.read(L)!.ended_at).toBeDefined();
});

test("ACP: a call by its kind and location, renamed by an update, ended by its status; a late update adds no step", () => {
  const { steps, feeds, shown } = setup();
  steps.turnStart(L);
  feeds.acp(L, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Look at the tests." } });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "k1", title: "Read", kind: "read", status: "pending", locations: [{ path: "/w/a.test.ts" }] });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "k2", title: "bash", kind: "execute", _meta: { tool_name: "bash" }, rawInput: { command: "npm test" } });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "k1", status: "completed" });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "k2", status: "failed" });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "k2", title: "bash again" });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "k3", kind: "edit", title: "Edit", locations: [{ path: "/w/a.ts" }], content: [{ type: "diff", path: "/w/a.ts", oldText: "a\nb\nc", newText: "a\nB\nc\nd" }], status: "completed" });
  expect(shown()).toEqual([
    ["Thinking", "Look at the tests.", "done"],
    ["Read a.test.ts", null, "done"],
    ["Ran npm test", null, "failed"],
    ["Edited a.ts", "+2 −1", "done"],
  ]);
});

test("the detail helpers: a command's last line that says something; an edit's lines from its old and new text", () => {
  expect(lastOutputLine("ok\n\n  42 pass  \n\n")).toBe("42 pass");
  expect(lastOutputLine("")).toBeUndefined();
  expect(textChangeDetail("", "a\nb")).toBe("+2 −0");
  expect(textChangeDetail("same", "same")).toBeUndefined();
});

test("Claude Code: the plugin's events, a tool named as its request streams and described as its call starts", () => {
  const { steps, feeds, shown } = setup();
  feeds.claude(L, [
    { kind: "turn_start" },
    { kind: "words", as: "thinking", text: "Check the lock first." },
    { kind: "tool", id: "toolu_1", name: "Bash" },
    { kind: "tool", id: "toolu_1", name: "Bash", input: { command: "bun test lock", description: "Run tests" } },
  ]);
  expect(shown().at(-1)).toEqual(["Ran bun test lock", null, "open"]);
  feeds.claude(L, [
    { kind: "tool_end", id: "toolu_1", failed: true, detail: "2 fail" },
    { kind: "tool", id: "toolu_2", name: "mcp__plannotator__plannotator_inbox", input: { action: "send_message" } },
    { kind: "words", as: "writing", text: "Fixed." },
    { kind: "nonsense" },
    "not an event",
  ]);
  // A call heard only as it starts (its name missed while the request streamed) is a step all the same.
  expect(shown()).toEqual([
    ["Thinking", "Check the lock first.", "done"],
    ["Ran bun test lock", "2 fail", "failed"],
    ["Used plannotator_inbox", null, "open"],
    ["Writing", "Fixed.", "open"],
  ]);
  feeds.claude(L, [{ kind: "turn_end" }]);
  expect(steps.read(L)!.ended_at).toBeDefined();
  feeds.claude(L, "not a list");
});
