/**
 * The setup script a cloud environment runs. What regresses if one fails: a script the shell refuses, or sessions not
 * told about the Inbox.
 */
import { describe, expect, test } from "bun:test";
import { CLAUDE_SETUP_SCRIPT, INSTALL_HOSTS, inboxCloudSetup } from "./inbox-cloud";

const parses = (script: string) => Bun.spawnSync(["/bin/sh", "-n"], { stdin: new TextEncoder().encode(script) }).exitCode;

describe("the cloud setup script", () => {
  test("it installs the release, tells sessions about the Inbox, and allows only the hosts that needs", () => {
    const setup = inboxCloudSetup("claude-environment", "pair_x", "relay.example", "Cloud");
    if (setup.kind !== "steps") throw new Error("no steps");
    const step = (id: string) => setup.steps.find((one) => one.id === id)!.text;
    const install = step("script");
    // The routine's own script, whose last line fails the setup when nothing was installed.
    expect(install.startsWith(`${CLAUDE_SETUP_SCRIPT} || exit 1\n`)).toBe(true);
    expect(install).toContain("~/.claude/CLAUDE.md");
    expect(step("domains").split("\n")).toEqual([...INSTALL_HOSTS, "relay.example"]);
    expect(parses(install)).toBe(0);
  });
});
