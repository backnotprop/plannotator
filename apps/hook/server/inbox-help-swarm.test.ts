/**
 * `plannotator inbox --help` and Swarm, which ships hidden (experimental, off by default, no announcement). What
 * regresses: the guide naming Swarm, its command or its capability to every agent while the switch is off, or the
 * guide changing at all for a person who has it off.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "@plannotator/server/inbox-agents";
import { formatInboxHelp } from "./inbox-help";
import { INBOX_SWARM_HELP_SECTION } from "./inbox-swarm-command";

const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-help-swarm-")));
const home = join(root, "home");
mkdirSync(home, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = {
  command: ["/opt/example/plannotator"],
  dataDir: "/home/someone/.plannotator",
  platform: "linux" as const,
  agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "" } }),
  board: true,
  steps: true,
  codeReview: true,
};

test("off (the default), the guide never names Swarm: no section, no command, no capability", () => {
  const unset = formatInboxHelp(base);
  expect(formatInboxHelp({ ...base, swarm: false })).toBe(unset);
  expect(unset.toLowerCase()).not.toContain("swarm");
});

test("on, the guide has its section once, and still offers no capability an agent could turn it with", () => {
  const on = formatInboxHelp({ ...base, swarm: true });
  expect(on.split(INBOX_SWARM_HELP_SECTION[0]!).length).toBe(2);
  const capabilityLine = on.split("\n").find((line) => line.startsWith("- `<capability>`:"));
  expect(capabilityLine).toBeDefined();
  expect(capabilityLine).not.toContain("swarm");
});
