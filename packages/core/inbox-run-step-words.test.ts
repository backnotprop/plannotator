import { expect, test } from "bun:test";
import { inboxDiffCounts, inboxStepCommand, inboxToolStepWords } from "./inbox-run-step-words";

const label = (call: Parameters<typeof inboxToolStepWords>[0]) => inboxToolStepWords(call).label;

test("each host's way of reading, editing and running says the same words", () => {
  // Claude Code, Pi, OpenCode.
  expect(label({ name: "Read", input: { file_path: "/w/app/src/projectTicks.ts" } })).toBe("Read projectTicks.ts");
  expect(label({ name: "read", input: { path: "src/projectTicks.ts" } })).toBe("Read projectTicks.ts");
  expect(label({ name: "read", input: { filePath: "C:\\w\\projectTicks.ts" } })).toBe("Read projectTicks.ts");
  expect(label({ name: "Edit", input: { file_path: "/w/ProjectMenu.tsx" } })).toBe("Edited ProjectMenu.tsx");
  expect(label({ name: "Write", input: { file_path: "/w/new.ts", content: "x" } })).toBe("Wrote new.ts");
  expect(label({ name: "Bash", input: { command: "cd /w/app && bun test", description: "Run tests" } })).toBe("Ran bun test");
  expect(label({ name: "bash", input: { command: "git status\ngit diff" } })).toBe("Ran git status");
  expect(label({ name: "Grep", input: { pattern: "tickedProjects" } })).toBe("Searched for “tickedProjects”");
  // Codex's items.
  expect(label({ name: "commandExecution", input: { command: ["bun", "run", "typecheck"] } })).toBe("Ran bun run typecheck");
  expect(label({ name: "fileChange", input: { changes: [{ path: "/w/a.ts" }, { path: "/w/b.ts" }] } })).toBe("Edited a.ts and 1 more");
  // ACP: a kind, a title, locations; an agent's own tool names.
  expect(label({ kind: "read", path: "/w/a.ts", title: "Read file" })).toBe("Read a.ts");
  expect(label({ kind: "execute", name: "run_command", input: { CommandLine: "npm test" } })).toBe("Ran npm test");
  expect(label({ kind: "other", title: "Looked at the plan" })).toBe("Looked at the plan");
});

test("a tool it does not know keeps its own name; an MCP tool without its server's prefix", () => {
  expect(label({ name: "mcp__plannotator__plannotator_inbox", input: { action: "send_message" } })).toBe("Used plannotator_inbox");
  expect(label({ name: "frobnicate" })).toBe("Used frobnicate");
  expect(label({})).toBe("Used a tool");
  // A known name with nothing to say about it falls back the same way, never "Read undefined".
  expect(label({ name: "Read", input: {} })).toBe("Used Read");
});

test("a subagent says what it was asked; the web, by host or query", () => {
  expect(inboxToolStepWords({ name: "Task", input: { description: "Map the launchers" } })).toEqual({ label: "Started a subagent", detail: "Map the launchers" });
  expect(label({ name: "SubagentHandback", input: { result: "Both launchers" } })).toBe("Reported back");
  expect(label({ name: "WebFetch", input: { url: "https://bun.sh/docs/test" } })).toBe("Read bun.sh");
  expect(label({ name: "WebSearch", input: { query: "acp tool_call" } })).toBe("Searched the web for “acp tool_call”");
});

test("lines added and removed in a diff; a command without its leading cd", () => {
  expect(inboxDiffCounts("--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d")).toBe("+2 −1");
  expect(inboxDiffCounts("@@ -1 +1 @@\n same")).toBeNull();
  expect(inboxStepCommand("\n  cd /tmp/x && make all\nmore")).toBe("make all");
});
