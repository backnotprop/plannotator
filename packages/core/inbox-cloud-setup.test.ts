/**
 * The setup script a cloud environment runs. What regresses if one fails: a development source that installs the
 * released CLI anyway, a value that isn't a repository and branch reaching the script, or a script the shell refuses.
 */
import { describe, expect, test } from "bun:test";
import { inboxCloudCliSource, inboxCloudSetup } from "./inbox-cloud";

const scriptOf = (source: ReturnType<typeof inboxCloudCliSource>) => {
  const setup = inboxCloudSetup("claude-environment", "pair_x", "relay.example", "Cloud", source);
  if (setup.kind !== "steps") throw new Error("no steps");
  const step = (id: string) => setup.steps.find((one) => one.id === id)!.text;
  return { install: step("install"), domains: step("domains").split("\n") };
};
const parses = (script: string) => Bun.spawnSync(["/bin/sh", "-n"], { stdin: new TextEncoder().encode(script) }).exitCode;

describe("the cloud setup script", () => {
  test("without a source it installs the release, and tells sessions about the Inbox", () => {
    const { install, domains } = scriptOf(null);
    expect(install).toContain("install.sh");
    expect(install).toContain("~/.claude/CLAUDE.md");
    expect(domains).toEqual(["plannotator.ai", "relay.example"]);
    expect(parses(install)).toBe(0);
  });

  test("with a source it builds that repository's branch in place of the release, and allows the hosts the build needs", () => {
    const { install, domains } = scriptOf(inboxCloudCliSource("acme/plannotator#cloud-fix"));
    expect(install).not.toContain("install.sh");
    expect(install).toContain("git clone --depth 1 --branch cloud-fix https://github.com/acme/plannotator.git");
    expect(install).toContain("fetch -q --depth 1 origin cloud-fix");
    expect(install).toContain("~/.claude/CLAUDE.md");
    expect(domains).toContain("github.com");
    expect(parses(install)).toBe(0);
  });

  test("only owner/name#branch is a source", () => {
    expect(inboxCloudCliSource(" acme/plannotator#feat/x ")).toEqual({ repo: "acme/plannotator", ref: "feat/x" });
    for (const value of [undefined, "", "acme/plannotator", "acme#main", "acme/plannotator#main; rm -rf /", "https://github.com/acme/plannotator#main", "acme/plannotator#$(id)"]) {
      expect(inboxCloudCliSource(value)).toBeNull();
    }
  });
});
