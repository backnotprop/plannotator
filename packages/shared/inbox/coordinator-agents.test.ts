import { expect, test } from "bun:test";
import { INBOX_COORDINATOR_HELP } from "../../../apps/hook/server/inbox-coordinator-help";
import { COORDINATOR_NOT_STARTABLE, COORDINATOR_START_AGENTS, isCoordinatorStartAgent } from "./coordinator-agents";

// Antigravity can be started from New message only behind a testing switch: a coordinator never starts it, and
// nothing an agent or the person reads about the coordinator's kinds names it, until it is verified on a real install.
test("a coordinator starts the kinds it always did, and not Antigravity", () => {
  expect([...COORDINATOR_START_AGENTS]).toEqual(["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"]);
  expect([...COORDINATOR_NOT_STARTABLE]).toEqual(["antigravity"]);
  expect(isCoordinatorStartAgent("antigravity")).toBe(false);
  expect(isCoordinatorStartAgent("mistral-vibe")).toBe(true);
});

test("`coordinator start --help` names the same kinds and not Antigravity", () => {
  expect(INBOX_COORDINATOR_HELP).toContain("start --agent <claude-code|codex|opencode|pi|oh-my-pi|mistral-vibe> (--project");
  expect(INBOX_COORDINATOR_HELP).not.toContain("antigravity");
});
