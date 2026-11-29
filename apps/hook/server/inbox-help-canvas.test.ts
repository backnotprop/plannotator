/**
 * `plannotator inbox --help` and `plannotator inbox call` say nothing of the canvas. The canvas is a command,
 * `plannotator inbox canvas`, never an action of the agent tool (the owner, 2026-11-24), and an agent hears of it only
 * when the person uses it: a reply sent from the canvas ends with a line naming the command's --help (the owner,
 * 2026-11-29). What can regress: a canvas line, a `canvas` action or a tool section coming back to the general guide.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAgentEnvironmentFor } from "@plannotator/server/inbox-agents";
import { INBOX_CALL_ACTIONS, INBOX_CALL_USAGE } from "./cli";
import { parseCallCommand } from "./inbox-call-command";
import { formatInboxHelp } from "./inbox-help";

const home = join(tmpdir(), "plannotator-canvas-help-no-home");
const guide = (extra: Partial<Parameters<typeof formatInboxHelp>[0]> = {}) =>
  formatInboxHelp({ command: ["plannotator"], dataDir: "/home/someone/.plannotator", platform: "linux", agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "" } }), ...extra });
const actionsLine = (text: string) => text.split("\n").find((line) => line.startsWith("- Actions: "))!;

describe("the canvas in the agent's guide", () => {
  test("the general guide names no canvas, whatever else is on", () => {
    for (const text of [guide(), guide({ board: true, steps: true, scheduled: true, codeReview: true, branchReviews: true })]) {
      // (`canvas` stays a name in the list of capabilities a person can switch: no word of what it is or how to use it.)
      expect(text).not.toContain("inbox canvas");
      expect(text).not.toMatch(/a thread's canvas|the person sketches/i);
      expect(text.split("\n")).not.toContain("### canvas");
      expect(actionsLine(text)).not.toContain("`canvas`");
    }
  });

  test("inbox call has no canvas action to name or to take", () => {
    expect(INBOX_CALL_ACTIONS).not.toContain("canvas");
    expect(String(INBOX_CALL_USAGE)).not.toMatch(/\bcanvas\b/);
    const refused = parseCallCommand(["canvas", "{}"], INBOX_CALL_ACTIONS);
    expect(refused).toMatchObject({ ok: false, code: "unknown_action" });
  });
});
