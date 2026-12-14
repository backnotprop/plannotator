import { expect, test } from "bun:test";
import { INBOX_COORDINATOR_HELP } from "../../../apps/hook/server/inbox-coordinator-help";
import { COORDINATOR_START_AGENTS, COORDINATOR_WHEN_OFFERED, coordinatorStartAgents, isCoordinatorStartAgent } from "./coordinator-agents";

// Antigravity (started from New message unless its off switch is set) and Muse Code (offered wherever `muse` is found)
// are started by a coordinator only while New message offers them, never by a routine, and the fixed kinds never
// depend on them; with them not offered nothing an agent or the person reads about the coordinator's kinds names them.
test("a coordinator starts the kinds it always did, and Antigravity and Muse Code only while each is offered", () => {
  expect([...COORDINATOR_START_AGENTS]).toEqual(["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"]);
  expect([...COORDINATOR_WHEN_OFFERED]).toEqual(["antigravity", "muse"]);
  expect(isCoordinatorStartAgent("antigravity")).toBe(false);
  expect(isCoordinatorStartAgent("muse")).toBe(false);
  expect(isCoordinatorStartAgent("mistral-vibe")).toBe(true);
  // None offered (Antigravity's off switch set, no `muse`): exactly the fixed six, which never depend on what is offered.
  expect(coordinatorStartAgents(() => false)).toEqual([...COORDINATOR_START_AGENTS]);
  // One offered: that kind last, nothing else added.
  expect(coordinatorStartAgents((agent) => agent === "antigravity")).toEqual([...COORDINATOR_START_AGENTS, "antigravity"]);
  expect(coordinatorStartAgents((agent) => agent === "muse")).toEqual([...COORDINATOR_START_AGENTS, "muse"]);
  expect(coordinatorStartAgents(() => true)).toEqual([...COORDINATOR_START_AGENTS, "antigravity", "muse"]);
});

test("`coordinator start --help` names the fixed kinds and neither offered-only kind", () => {
  expect(INBOX_COORDINATOR_HELP).toContain("start [--agent <claude-code|codex|opencode|pi|oh-my-pi|mistral-vibe>] (--project");
  expect(INBOX_COORDINATOR_HELP).not.toContain("antigravity");
  expect(INBOX_COORDINATOR_HELP).not.toMatch(/\bmuse\b/i);
});
