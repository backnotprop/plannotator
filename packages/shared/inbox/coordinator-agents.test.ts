import { expect, test } from "bun:test";
import { INBOX_COORDINATOR_HELP } from "../../../apps/hook/server/inbox-coordinator-help";
import { COORDINATOR_START_AGENTS, COORDINATOR_WHEN_OFFERED, coordinatorStartAgents, isCoordinatorStartAgent } from "./coordinator-agents";

// Antigravity (behind a testing switch) and Muse Code (offered wherever `muse` is found) are started by a coordinator
// only while New message offers them, never by a routine, and the fixed kinds never depend on them.
test("a coordinator starts the kinds it always did, and Antigravity and Muse Code only while each is offered", () => {
  expect([...COORDINATOR_START_AGENTS]).toEqual(["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"]);
  expect([...COORDINATOR_WHEN_OFFERED]).toEqual(["antigravity", "muse"]);
  expect(isCoordinatorStartAgent("antigravity")).toBe(false);
  expect(isCoordinatorStartAgent("muse")).toBe(false);
  expect(isCoordinatorStartAgent("mistral-vibe")).toBe(true);
  // None offered: exactly the fixed six.
  expect(coordinatorStartAgents(() => false)).toEqual([...COORDINATOR_START_AGENTS]);
  // One offered: that kind last, nothing else added.
  expect(coordinatorStartAgents((agent) => agent === "antigravity")).toEqual([...COORDINATOR_START_AGENTS, "antigravity"]);
  expect(coordinatorStartAgents((agent) => agent === "muse")).toEqual([...COORDINATOR_START_AGENTS, "muse"]);
  expect(coordinatorStartAgents(() => true)).toEqual([...COORDINATOR_START_AGENTS, "antigravity", "muse"]);
});

test("`coordinator start --help` names the fixed kinds and neither offered-only kind", () => {
  expect(INBOX_COORDINATOR_HELP).toContain("start --agent <claude-code|codex|opencode|pi|oh-my-pi|mistral-vibe> (--project");
  expect(INBOX_COORDINATOR_HELP).not.toContain("antigravity");
  expect(INBOX_COORDINATOR_HELP).not.toMatch(/\bmuse\b/i);
});
