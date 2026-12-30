/**
 * `plannotator inbox --help` and Swarm, a capability off by default. What regresses: the guide carrying Swarm's section
 * to every agent while the switch is off, or not naming `swarm` among the capabilities an agent turns, on or off.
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
  codeReview: true,
};

const capabilityLine = (help: string) => help.split("\n").find((line) => line.startsWith("- `<capability>`:"));

test("off (the default), the guide has no Swarm section and names `swarm` only as a capability", () => {
  const unset = formatInboxHelp(base);
  expect(formatInboxHelp({ ...base, swarm: false })).toBe(unset);
  expect(capabilityLine(unset)).toContain("`swarm`");
  expect(unset.toLowerCase().split("swarm").length).toBe(2);
});

test("on, the guide has its section once, and the capability line still names it", () => {
  const on = formatInboxHelp({ ...base, swarm: true });
  expect(on.split(INBOX_SWARM_HELP_SECTION[0]!).length).toBe(2);
  expect(capabilityLine(on)).toContain("`swarm`");
});
