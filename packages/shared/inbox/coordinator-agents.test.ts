import { expect, test } from "bun:test";
import { INBOX_COORDINATOR_HELP } from "../../../apps/hook/server/inbox-coordinator-help";
import { COORDINATOR_START_AGENTS, COORDINATOR_WHEN_OFFERED, coordinatorStartAgents, isCoordinatorStartAgent } from "./coordinator-agents";

// Antigravity is started from New message unless its off switch is set: a coordinator starts it only while New
// message offers it, and with it off nothing an agent or the person reads about the coordinator's kinds names it.
test("a coordinator starts the kinds it always did, and Antigravity only while it is offered", () => {
  expect([...COORDINATOR_START_AGENTS]).toEqual(["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"]);
  expect([...COORDINATOR_WHEN_OFFERED]).toEqual(["antigravity"]);
  expect(isCoordinatorStartAgent("antigravity")).toBe(false);
  expect(isCoordinatorStartAgent("mistral-vibe")).toBe(true);
  // Not offered (the off switch set): exactly the fixed six, which never depend on what is offered.
  expect(coordinatorStartAgents(() => false)).toEqual([...COORDINATOR_START_AGENTS]);
  // Offered (the default): Antigravity last, nothing else added.
  expect(coordinatorStartAgents((agent) => agent === "antigravity")).toEqual([...COORDINATOR_START_AGENTS, "antigravity"]);
  expect(coordinatorStartAgents(() => true)).toEqual([...COORDINATOR_START_AGENTS, "antigravity"]);
});

test("`coordinator start --help` names the same kinds and not Antigravity", () => {
  expect(INBOX_COORDINATOR_HELP).toContain("start --agent <claude-code|codex|opencode|pi|oh-my-pi|mistral-vibe> (--project");
  expect(INBOX_COORDINATOR_HELP).not.toContain("antigravity");
});
