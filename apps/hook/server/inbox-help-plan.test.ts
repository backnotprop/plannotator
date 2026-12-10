/**
 * When agents send a plan (the Inbox's plan card): the owner-approved sentence on send_message's `body` and the
 * `:::plan` syntax in `plannotator inbox --help` (words approved 2026-12-10).
 *
 * What regresses if this fails: a host's `body` (the MCP server's, the agent tool's that the Claude Code mod, Pi and
 * OpenCode carry, the mod's own copy, or the bundled list a fresh Claude Code session registers) loses the sentence,
 * carries it twice, or runs it into another paragraph; the sentence names a help topic the CLI does not answer; the
 * main help or the topic stops printing the syntax, or prints it twice.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { INBOX_PLAN_HELP } from "@plannotator/core/inbox-actions";
import { INBOX_AGENT_FIELD_DESCRIPTIONS, INBOX_PLAN_GUIDE } from "@plannotator/shared/inbox/connection";
import { SEND_BODY_DESCRIPTION } from "@plannotator/server/inbox-mcp";
import { INBOX_AGENT_FIELD_DESCRIPTIONS as MOD_FIELDS, INBOX_PLAN_GUIDE as MOD_PLAN_GUIDE } from "../hooks/mod/inbox-contract";
import { INBOX_DEFAULT_TOOLS } from "../hooks/mod/inbox-default-tools";
import { createAgentEnvironmentFor } from "../../../packages/server/inbox-agents";
import { formatInboxHelp } from "./inbox-help";
import { INBOX_HELP_PLAN_TOPIC, inboxHelpTopic } from "./inbox-help-before-after";

const count = (text: string, part: string) => text.split(part).length - 1;
/** The text's paragraphs (blank-line separated). */
const paragraphs = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim());

const bundledBody = () => {
  const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
  return (send.inputSchema.properties as Record<string, { description: string }>).body!.description;
};

describe("the plan sentence on every body", () => {
  test("each body carries it once, as its own paragraph, after the action item's", () => {
    const bodies: [string, string][] = [
      ["MCP send_message", SEND_BODY_DESCRIPTION],
      ["agent tool (Pi, OpenCode)", INBOX_AGENT_FIELD_DESCRIPTIONS.send_message!.body!],
      ["Claude Code mod", MOD_FIELDS.send_message!.body!],
      ["bundled list", bundledBody()],
    ];
    expect(MOD_PLAN_GUIDE).toBe(INBOX_PLAN_GUIDE);
    for (const [where, body] of bodies) {
      expect([where, count(body, INBOX_PLAN_GUIDE)]).toEqual([where, 1]);
      expect([where, paragraphs(body).includes(INBOX_PLAN_GUIDE)]).toEqual([where, true]);
      expect([where, body.indexOf(":::action") < body.indexOf(INBOX_PLAN_GUIDE)]).toEqual([where, true]);
    }
    // The bundled list is what a real Inbox serves (run scripts/sync-mod-inbox-tools.ts when it is not).
    expect(bundledBody()).toBe(SEND_BODY_DESCRIPTION);
  });

  test("its typography is as approved: an en dash in 3–7, straight apostrophes", () => {
    expect(INBOX_PLAN_GUIDE).toContain("3–7 short steps");
    expect(INBOX_PLAN_GUIDE).not.toMatch(/[‘’“”]/);
  });

  test("it ends by naming the help topic that prints the plan's syntax", () => {
    const named = INBOX_PLAN_GUIDE.match(/`plannotator inbox --help ([a-z-]+)`\.$/)?.[1];
    expect(named).toBe(INBOX_HELP_PLAN_TOPIC);
    for (const argv of [["--help", named!], [named!, "--help"], ["help", named!]]) {
      const topic = inboxHelpTopic(argv);
      expect([argv, topic !== null && count(topic, INBOX_PLAN_HELP) === 1]).toEqual([argv, true]);
    }
  });
});

describe("the plan syntax in --help", () => {
  test("the main help prints it once, with the block syntaxes, and lists the plan topic", () => {
    // A made-up home that is never created: the help only names paths in it.
    const home = join(tmpdir(), "plannotator-help-plan-test-home");
    const help = formatInboxHelp({ command: ["plannotator"], dataDir: join(home, ".plannotator"), platform: "linux", agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "" } }) });
    expect(count(help, INBOX_PLAN_HELP)).toBe(1);
    // Beside the other blocks the person answers: after the action items, before the run and secret blocks.
    expect(help.indexOf("### Action items only the person can do")).toBeLessThan(help.indexOf(INBOX_PLAN_HELP));
    expect(help.indexOf(INBOX_PLAN_HELP)).toBeLessThan(help.indexOf("### Commands the person runs, and secrets"));
    expect(help.slice(help.indexOf("## Help topics"))).toContain(`\`plannotator inbox --help ${INBOX_HELP_PLAN_TOPIC}\``);
  });
});
