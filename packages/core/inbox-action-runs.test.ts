/**
 * Which blocks of an action item get Run, and the key each has. What regresses: a `json` or `diff` block offered as a
 * command, a session with `$ ` prompts run as one (the prompt would run), a command the window draws keyed apart from
 * the one the server runs (Run does nothing), a `:::run` and an action command sharing a key, the item's `Run:` line
 * left without Run, and a report that does not say which action item the command came from.
 */
import { describe, expect, test } from "bun:test";
import { parseInboxActionBlocks } from "./inbox-actions";
import { inboxActionCommandRunnable, inboxActionCommands, parseInboxActionRuns, parseInboxMessageRuns } from "./inbox-action-runs";
import { INBOX_RUN_KEY_RE, parseInboxRunBlocks } from "./inbox-run-blocks";
import { INBOX_RUN_REPORT_HEADING, inboxRunReportText } from "./inbox-run-guide";

const fence = (lang: string, ...lines: string[]) => ["```" + lang, ...lines, "```"];

const BODY = [
  ":::action",
  "Publish the harbor packages",
  "The build passed. Run these:",
  "",
  ...fence("bash", "./scripts/publish.sh"),
  "",
  ...fence("", "npm view harbor version"),
  "",
  ...fence("json", '{ "version": "0.9.0" }'),
  "",
  ...fence("console", "$ npm whoami", "charlie"),
  "",
  ...fence("diff", "-a", "+b"),
  ":::",
].join("\n");

describe("which blocks of an action item are commands", () => {
  test("bash, sh, shell, zsh, console and untagged fences are; other languages and prompt sessions are not", () => {
    for (const lang of ["bash", "sh", "shell", "zsh", "console", "", "BASH"]) expect(inboxActionCommandRunnable(lang, "ls")).toBe(true);
    for (const lang of ["json", "ts", "diff", "fish", "powershell", "text", "html"]) expect(inboxActionCommandRunnable(lang, "ls")).toBe(false);
    expect(inboxActionCommandRunnable("console", "$ npm whoami\ncharlie")).toBe(false);
    expect(inboxActionCommandRunnable("bash", "% ls")).toBe(false);
    expect(inboxActionCommandRunnable("bash", "  \n")).toBe(false);
  });

  test("a message's action item gives its two shell commands, in order, as run blocks titled by the item", () => {
    const runs = parseInboxActionRuns(BODY);
    expect(runs.map((r) => r.command)).toEqual(["./scripts/publish.sh", "npm view harbor version"]);
    for (const run of runs) {
      expect(run.key).toMatch(INBOX_RUN_KEY_RE);
      expect(run).toMatchObject({ title: "Publish the harbor packages", folder: null, uses: [], action: { position: 0, prompt: "Publish the harbor packages" } });
    }
  });

  test("the window's keys (from the record's why) are the server's (from the body)", () => {
    const [item] = parseInboxActionBlocks(BODY);
    const fromRecord = inboxActionCommands({ key: item!.key, why: item!.why, run: null }).map((c) => c.key);
    expect(fromRecord).toEqual(parseInboxActionRuns(BODY).map((r) => r.key));
  });

  test("the same command twice in one item has two keys; a `:::run` of the same command keeps its own", () => {
    const body = [":::action", "Do it", ...fence("sh", "make"), "", ...fence("sh", "make"), ":::", "", ":::run", "Make", ...fence("sh", "make"), ":::"].join("\n");
    const keys = parseInboxMessageRuns(body).map((r) => r.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys[0]).toBe(parseInboxRunBlocks(body)[0]!.key);
  });

  test("the item's one `Run:` line is a command too", () => {
    const body = [":::action", "Log in to npm", "Run: `npm login`", ":::"].join("\n");
    expect(parseInboxActionRuns(body).map((r) => r.command)).toEqual(["npm login"]);
  });
});

describe("what the agent hears", () => {
  test("the report names the command and the action item it came from", () => {
    const text = inboxRunReportText({
      title: "Publish the harbor packages",
      command: "npm view harbor version",
      action: { position: 1, prompt: "Publish the harbor packages" },
      folder: "~/harbor",
      outcome: "exited",
      exit_code: 0,
      signal: null,
      duration_ms: 400,
      tail: ["0.9.0"],
      total_lines: 1,
      waited_for_input: false,
    });
    expect(text.split("\n")[0]).toBe(`${INBOX_RUN_REPORT_HEADING}: "npm view harbor version" (from your action item A2, "Publish the harbor packages"), in ~/harbor.`);
    expect(text).toContain("It exited with code 0 after 0.4 s.");
  });
});
