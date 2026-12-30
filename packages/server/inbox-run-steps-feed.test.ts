/**
 * Each agent's raw events as the rolling lines' steps (inbox-run-steps-feed.ts): shaped as each agent sends them
 * (Codex's app-server, Pi's RPC, OpenCode 2's /api/event, ACP's session/update).
 */
import { expect, test } from "bun:test";
import { createRunSteps } from "./inbox-run-steps";
import type { InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { codexChangePatch, codexCommand, createRunStepFeeds, lastOutputLine, textChangeDetail } from "./inbox-run-steps-feed";
import { createWaitingJobs } from "./inbox-waiting-jobs";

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

function jobsSetup() {
  let t = Date.parse("2026-12-15T10:00:00.000Z");
  const jobs = createWaitingJobs({ now: () => t });
  const feeds = createRunStepFeeds(createRunSteps({ frameMs: 0 }), jobs);
  return { jobs, feeds, later: (ms: number) => (t += ms) };
}

test("background work, from each agent's own record: Codex's command with a process of its own lasts until its item completes; one without a process is never a job", () => {
  const { jobs, feeds, later } = jobsSetup();
  feeds.codex(L, "turn/started", { turn: { id: "t1" } });
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "c1", command: "bun test" } });
  // As the real Codex says it: inside the shell it starts.
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "bg", command: "/bin/bash -lc 'offload run  --why  tests'", processId: "77" } });
  feeds.codex(L, "item/completed", { item: { type: "commandExecution", id: "c1", exitCode: 0 } });
  feeds.codex(L, "turn/completed", { turn: { id: "t1", status: "completed" } });
  expect(jobs.of(L)).toEqual({ what: "offload run --why tests", since: "2026-12-15T10:00:00.000Z", more: 0 });
  later(60_000);
  feeds.codex(L, "item/completed", { item: { type: "commandExecution", id: "bg", exitCode: 0 } });
  expect(jobs.of(L)).toBeNull();
  // A process that ends takes its jobs with it.
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "bg2", command: "sleep 600", processId: 78 } });
  feeds.jobsGone(L);
  expect(jobs.of(L)).toBeNull();
});

test("background work: OpenCode's shell of this session from shell.created to shell.exited; another session's shell is not this one's", () => {
  const { jobs, feeds } = jobsSetup();
  const info = (id: string, sessionID: string) => ({ id, status: "running", command: "bun run build", cwd: "/w", metadata: { sessionID }, time: { started: Date.parse("2026-12-15T09:58:00.000Z") } });
  feeds.opencodeShell(L, "ses_a", { type: "shell.created", data: { info: info("sh_other", "ses_b") } });
  expect(jobs.of(L)).toBeNull();
  feeds.opencodeShell(L, "ses_a", { type: "shell.created", data: { info: info("sh_1", "ses_a") } });
  expect(jobs.of(L)).toEqual({ what: "bun run build", since: "2026-12-15T09:58:00.000Z", more: 0 });
  feeds.opencodeShell(L, "ses_a", { type: "shell.exited", data: { id: "sh_other", status: "exited" } });
  expect(jobs.of(L)?.what).toBe("bun run build");
  feeds.opencodeShell(L, "ses_a", { type: "shell.exited", data: { id: "sh_1", exit: 0, status: "exited" } });
  expect(jobs.of(L)).toBeNull();
});

test("background work: Claude Code's list at each turn's end replaces the last; a job seen again keeps its first time; the oldest is shown, with how many more", () => {
  const { jobs, later } = jobsSetup();
  jobs.replace(L, [{ id: "b1", what: "Run the boat tests" }]);
  later(5 * 60_000);
  jobs.replace(L, [{ id: "b2", what: "Watch the deploy" }, { id: "b1", what: "Run the boat tests" }]);
  expect(jobs.of(L)).toEqual({ what: "Run the boat tests", since: "2026-12-15T10:00:00.000Z", more: 1 });
  jobs.replace(L, []);
  expect(jobs.of(L)).toBeNull();
});

test("background work: a list from before the last one, a newer turn or the process's end is dropped, and a turn that starts hides the list until Claude Code says again", () => {
  const { jobs, feeds, later } = jobsSetup();
  const first = Date.parse("2026-12-15T10:00:00.000Z");
  const build = [{ id: "b1", what: "Build" }];
  later(10_000);
  // The second turn's hook posted before the first's: its empty list stands.
  jobs.replace(L, [], first + 9_000);
  jobs.replace(L, build, first + 5_000);
  expect(jobs.of(L)).toBeNull();
  jobs.replace(L, build, first + 10_000);
  expect(jobs.of(L)?.what).toBe("Build");
  later(60_000);
  feeds.claude(L, [{ kind: "turn_start" }]);
  expect(jobs.of(L)).toBeNull();
  later(1_000);
  jobs.replace(L, build);
  expect(jobs.of(L)).toEqual({ what: "Build", since: "2026-12-15T10:00:10.000Z", more: 0 });
  // The process ended; the hook it had started posts after that.
  later(1_000);
  jobs.forget(L);
  jobs.replace(L, build, first + 71_500);
  expect(jobs.of(L)).toBeNull();
  // The same before any list was ever said.
  jobs.forget("lch_new");
  jobs.replace("lch_new", build, first + 71_500);
  expect(jobs.of("lch_new")).toBeNull();
});

test("Codex's command without the shell it runs in, in a step and a job alike; a script quoted any way; anything else untouched", () => {
  for (const [said, command] of [
    ["/bin/bash -lc 'sleep 25; echo done'", "sleep 25; echo done"],
    ["/bin/zsh -lc ls", "ls"],
    [`bash -c "echo 'a' \\"\\$HOME\\""`, `echo 'a' "$HOME"`],
    [`/bin/zsh -lc 'echo '"'"'hi'"'"''`, "echo 'hi'"],
    ["/bin/bash -lc 'ls' extra", "/bin/bash -lc 'ls' extra"],
    ["/bin/bash -lc 'unclosed", "/bin/bash -lc 'unclosed"],
    ["bun test", "bun test"],
    ["./push -c now", "./push -c now"],
  ]) expect(codexCommand(said)).toBe(command!);
  const steps = createRunSteps({ frameMs: 0 });
  const feeds = createRunStepFeeds(steps);
  feeds.codex(L, "turn/started", { turn: { id: "t1" } });
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "c1", command: "/bin/zsh -lc 'bun test'" } });
  expect(steps.read(L)!.steps.at(-1)!.label).toBe("Ran bun test");
});

test("open actions keep multiline writing and commands through tool updates and completion", () => {
  const { steps, feeds } = setup();
  const script = 'cd "/w/our app"; C(){ plannotator inbox coordinator "$@"; }; X=1 C merge\n' + "echo x\n".repeat(110) + 'echo done';
  const intro = "First paragraph.\n".repeat(300);
  feeds.codex(L, "turn/started", {});
  feeds.codex(L, "item/agentMessage/delta", { delta: intro });
  feeds.codex(L, "item/agentMessage/delta", { delta: "I’ll check the link." });
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "c1", command: script } });
  const [writing, command] = steps.read(L)!.steps;
  expect(writing!.body).toBe(intro + "I’ll check the link.");
  expect(command).toMatchObject({ body: script });
  expect(command!.description).toBeUndefined();
  feeds.claude(L, [
    { kind: "turn_start" },
    { kind: "tool", id: "a", name: "Bash" },
    { kind: "tool", id: "a", name: "Bash", input: { command: script, description: "Merge the linked reply fix" } },
    { kind: "tool_end", id: "a", detail: "Done" },
    { kind: "tool", id: "b", name: "Bash", input: { command: script } },
  ]);
  expect(steps.read(L)!.steps).toMatchObject([
    { description: "Merge the linked reply fix", body: script, detail: "Done" },
    { body: script },
  ]);
  expect(steps.read(L)!.steps[1]!.description).toBeUndefined();
});

test("ACP (Antigravity as a coordinator): its reply is kept whole, update_steps and plan are the checklist, a run_command reads as its toolSummary, titles name tools", () => {
  const { steps, feeds } = setup();
  steps.turnStart(L);
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "u1", title: "Running update_steps", kind: "other", status: "completed", rawInput: { steps: [{ title: "Check the workers", status: "done" }, { title: "Report", status: "in_progress" }, { title: "Drop it", status: "cancelled" }] } });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "u1", status: "completed" });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "k1", title: "plannotator inbox coordinator list", kind: "execute", name: "run_command", status: "in_progress", rawInput: { CommandLine: "plannotator inbox coordinator list", toolSummary: "List my workers" } });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "k1", status: "completed", content: [{ type: "content", content: { type: "text", text: "working  Uploads\nstuck    Docs" } }] });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "m1", title: "Run mcp_plannotator-inbox_read_thread", kind: "other", name: "mcp_plannotator-inbox_read_thread", rawInput: { toolSummary: "Read inbox threads" } });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "w1", title: "Running search_web", kind: "search", rawInput: { query: "acp plan" } });
  for (const part of ["Three workers: uploads is on track. ", "I started one ", "for the flaky test."]) feeds.acp(L, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: part } });
  const turn = steps.read(L, true)!;
  expect(turn.plan).toEqual([{ content: "Check the workers", status: "completed" }, { content: "Report", status: "in_progress" }]);
  expect(turn.steps.map((s) => [s.label, s.description ?? null])).toEqual([
    ["Ran plannotator inbox coordinator list", "List my workers"],
    ["Used read_thread", "Read inbox threads"],
    ["Searched the web for “acp plan”", null],
    ["Writing", null],
  ]);
  expect(turn.steps[0]!.output).toBe("working  Uploads\nstuck    Docs");
  expect(turn.steps[3]!.body).toBe("Three workers: uploads is on track. I started one for the flaky test.");
  // ACP's own plan replaces it whole.
  feeds.acp(L, { sessionUpdate: "plan", entries: [{ content: "Cap the backoff", priority: "high", status: "pending" }] });
  expect(steps.read(L)!.plan).toEqual([{ content: "Cap the backoff", status: "pending" }]);
});

test("each agent's detail: command output, the change as a patch, a thought's text under its own heading; none of it in a frame or a plain read", () => {
  const { steps, feeds } = setup();
  const frames: unknown[] = [];
  steps.subscribe((frame) => frames.push(frame));
  steps.turnStart(L);
  feeds.acp(L, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "**Tracing the retry**\nThe delay doubles. It has no cap." } });
  feeds.acp(L, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "**Capping the delay**\nI'll cap it at **30 s**." } });
  feeds.acp(L, { sessionUpdate: "tool_call", toolCallId: "e1", title: "Edit retry.ts", kind: "edit", locations: [{ path: "/w/retry.ts" }], content: [{ type: "diff", path: "/w/retry.ts", oldText: "a\nb\nc", newText: "a\nB\nc" }] });
  feeds.acp(L, { sessionUpdate: "tool_call_update", toolCallId: "e1", status: "completed" });
  let full = steps.read(L, true)!;
  expect(full.steps[0]).toMatchObject({ label: "Thinking", title: "Capping the delay", detail: "I'll cap it at 30 s." });
  expect(full.steps[0]!.text).toContain("**Tracing the retry**");
  expect(full.steps[1]!.diff).toBe("--- a/w/retry.ts\n+++ b/w/retry.ts\n@@ -2,1 +2,1 @@\n-b\n+B");
  for (const step of [...steps.read(L)!.steps, ...frames.flatMap((frame) => (frame as { steps: object[] }).steps)]) {
    expect(step).not.toHaveProperty("output");
    expect(step).not.toHaveProperty("diff");
    expect(step).not.toHaveProperty("text");
  }
  feeds.turnEnd(L);

  feeds.codex(L, "turn/started", {});
  feeds.codex(L, "turn/plan/updated", { plan: [{ step: "Run the tests", status: "inProgress" }] });
  feeds.codex(L, "item/started", { item: { type: "commandExecution", id: "c1", command: "bun test" } });
  feeds.codex(L, "item/completed", { item: { type: "commandExecution", id: "c1", exitCode: 0, aggregatedOutput: "3 pass\n" } });
  feeds.codex(L, "item/started", { item: { type: "fileChange", id: "f1", changes: [{ path: "/w/a.ts", diff: "@@\n-a\n+b" }] } });
  full = steps.read(L, true)!;
  expect(full.plan).toEqual([{ content: "Run the tests", status: "in_progress" }]);
  expect(full.steps.map((s) => [s.output ?? null, s.diff ?? null])).toEqual([["3 pass\n", null], [null, "--- a/w/a.ts\n+++ b/w/a.ts\n@@\n-a\n+b"]]);
  feeds.codex(L, "turn/completed", {});

  feeds.pi(L, { type: "agent_start" });
  feeds.pi(L, { type: "tool_execution_start", toolCallId: "p1", toolName: "bash", args: { command: "ls" } });
  feeds.pi(L, { type: "tool_execution_end", toolCallId: "p1", result: { content: [{ type: "text", text: "a.ts" }] } });
  expect(steps.read(L, true)!.steps[0]!.output).toBe("a.ts");
  feeds.pi(L, { type: "agent_end" });

  feeds.opencode(L, { type: "session.execution.started", data: {} });
  feeds.opencode(L, { type: "session.tool.called", data: { id: "o1", name: "todowrite", input: { todos: [{ content: "Ship", status: "completed" }] } } });
  feeds.opencode(L, { type: "session.tool.called", data: { id: "o2", name: "bash", input: { command: "ls" } } });
  feeds.opencode(L, { type: "session.tool.success", data: { id: "o2", content: [{ type: "text", text: "b.ts" }] } });
  full = steps.read(L, true)!;
  expect(full.plan).toEqual([{ content: "Ship", status: "completed" }]);
  expect(full.steps.at(-1)!.output).toBe("b.ts");
  feeds.opencode(L, { type: "session.execution.succeeded", data: {} });

  feeds.claude(L, [{ kind: "turn_start" }, { kind: "plan", entries: [{ content: "Fix", status: "pending" }] }, { kind: "tool", id: "t1", name: "Bash", input: { command: "ls" } }, { kind: "tool_end", id: "t1", output: "c.ts", diff: "" }]);
  full = steps.read(L, true)!;
  expect(full.plan).toEqual([{ content: "Fix", status: "pending" }]);
  expect(full.steps[0]!.output).toBe("c.ts");
});

test("a change's patch is a real patch: Codex's added and deleted files whole, a rename's hunks without its note; Pi's own unified patch over its display diff", () => {
  expect(codexChangePatch({ path: "/w/new.ts", kind: { type: "add" }, diff: "one\ntwo\n" })).toBe("--- /dev/null\n+++ b/w/new.ts\n@@ -0,0 +1,2 @@\n+one\n+two");
  expect(codexChangePatch({ path: "/w/old.ts", kind: { type: "delete" }, diff: "gone\n" })).toBe("--- a/w/old.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone");
  expect(codexChangePatch({ path: "/w/a.ts", kind: { type: "update", movePath: "/w/b.ts" }, diff: "@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /w/b.ts" })).toBe("--- a/w/a.ts\n+++ b/w/b.ts\n@@ -1 +1 @@\n-a\n+b\n");
  const { steps, feeds } = setup();
  feeds.codex(L, "turn/started", {});
  feeds.codex(L, "item/started", { item: { type: "fileChange", id: "f1", changes: [{ path: "/w/new.ts", kind: { type: "add" }, diff: "one\ntwo\n" }] } });
  expect(steps.read(L)!.steps[0]!.detail).toBe("+2 −0");
  feeds.codex(L, "turn/completed", {});
  feeds.pi(L, { type: "agent_start" });
  feeds.pi(L, { type: "tool_execution_start", toolCallId: "p1", toolName: "edit", args: { path: "a.ts" } });
  feeds.pi(L, { type: "tool_execution_end", toolCallId: "p1", result: { details: { diff: "-1 a\n+1 b", patch: "--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-a\n+b" } } });
  expect(steps.read(L, true)!.steps[0]!.diff).toBe("--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-a\n+b");
});

test("a frame carries the checklist only when it changed", () => {
  const steps = createRunSteps({ frameMs: 0 });
  const frames: InboxRunSteps[] = [];
  steps.subscribe((frame) => frames.push(frame));
  steps.turnStart(L);
  steps.plan(L, [{ content: "Cap it", status: "pending" }]);
  steps.begin(L, { key: "k", label: "Ran ls" });
  steps.plan(L, [{ content: "Cap it", status: "pending" }]);
  steps.plan(L, [{ content: "Cap it", status: "completed" }]);
  expect(frames.map((frame) => frame.plan?.[0]?.status ?? null)).toEqual([null, "pending", null, "completed"]);
  expect(steps.read(L)!.plan).toEqual([{ content: "Cap it", status: "completed" }]);
});
