/**
 * Which blocks of an action item get Run, and the key each has. What regresses: a `json` or `diff` block offered as a
 * command, a session with `$ ` prompts run as one (the prompt would run), a command the window draws keyed apart from
 * the one the server runs (Run does nothing), a `:::run` and an action command sharing a key, the item's `Run:` line
 * left without Run, and a report that does not say which action item the command came from.
 */
import { describe, expect, test } from "bun:test";
import { parseInboxActionBlocks } from "./inbox-actions";
import { inboxActionCommandRunnable, inboxActionCommands, inboxActionRunOpen, inboxCommandHasPlaceholder, parseInboxActionRuns, parseInboxMessageRuns } from "./inbox-action-runs";
import { INBOX_RUN_KEY_RE, parseInboxRunBlocks } from "./inbox-run-blocks";
import { INBOX_RUN_REPORT_HEADING, inboxRunLostStoppedText, inboxRunReportText } from "./inbox-run-guide";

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
  test("bash, sh, shell, zsh and untagged fences are; console, other languages and prompt sessions are not", () => {
    for (const lang of ["bash", "sh", "shell", "zsh", "", "BASH"]) expect(inboxActionCommandRunnable(lang, "ls")).toBe(true);
    for (const lang of ["console", "json", "ts", "diff", "fish", "powershell", "text", "html"]) expect(inboxActionCommandRunnable(lang, "ls")).toBe(false);
    expect(inboxActionCommandRunnable("bash", "$ npm whoami\ncharlie")).toBe(false);
    expect(inboxActionCommandRunnable("bash", "% ls")).toBe(false);
    expect(inboxActionCommandRunnable("bash", "  \n")).toBe(false);
  });

  test("a command with a placeholder to fill in is copy-only; real commands that look close still run", () => {
    const placeholders = [
      "gcloud config set project <project-id>",
      "curl -H 'Authorization: Bearer <your token>' https://api.harbor.dev",
      "export HARBOR_TOKEN=YOUR_TOKEN",
      "npm install …",
      "git add ...",
      "gh auth login --with-token ghp_xxxxxxxx",
      "export API_KEY=XXXX",
      "git config user.email you@example.com",
      "npm adduser --email=charlie@EXAMPLE.org",
    ];
    for (const command of placeholders) expect([command, inboxCommandHasPlaceholder(command), inboxActionCommandRunnable("sh", command)]).toEqual([command, true, false]);
    const real = ["git diff main...HEAD", "sort < names.txt > sorted.txt", "cat <in.txt", "tmp=$(mktemp /tmp/harbor.XXXXXX)", "cat <<EOF\nhi\nEOF", "npm view harbor version", "echo 0xxx1"];
    for (const command of real) expect([command, inboxCommandHasPlaceholder(command), inboxActionCommandRunnable("sh", command)]).toEqual([command, false, true]);
    // The server reads the same rule: a placeholder fence and a placeholder `Run:` line are no run blocks.
    const body = [":::action", "Set the project", ...fence("sh", "gcloud config set project <project-id>"), "Run: `export HARBOR_TOKEN=YOUR_TOKEN`", ":::"].join("\n");
    expect(parseInboxActionRuns(body)).toEqual([]);
  });

  test("Run is for an open item only: done, can't-do, skipped, seen, archived or replaced are not", () => {
    expect(inboxActionRunOpen({ state: "open", action_result: null })).toBe(true);
    const result = { outcome: "done", note: null, at: "2026-12-08T10:00:00.000Z", by: "person" };
    for (const item of [
      { state: "picked", action_result: result },
      { state: "sent", action_result: { ...result, outcome: "cant" } },
      { state: "sent", action_result: { ...result, outcome: "skip" } },
      { state: "open", action_result: { ...result, by: "agent" } },
      { state: "closed", action_result: null },
      { state: "superseded", action_result: null },
    ]) expect([item, inboxActionRunOpen(item)]).toEqual([item, false]);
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

  test("a `Run:` line that repeats a fence of the why has the server's key in the window too", () => {
    const body = [":::action", "Log in to npm", "Run: `npm whoami`", "", "Check it first:", "", ...fence("sh", "npm whoami"), ":::"].join("\n");
    const [item] = parseInboxActionBlocks(body);
    const server = parseInboxActionRuns(body).map((r) => r.key);
    expect(server).toHaveLength(2);
    expect(new Set(server).size).toBe(2);
    // As the window asks for the `Run:` line (ActionCommandRun's actionRunLineCommand): with the why.
    const runLine = inboxActionCommands({ key: item!.key, why: item!.why, run: item!.action.run }).find((c) => c.whyLine === null)!;
    expect(runLine.key).toBe(server[1]!);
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

  test("a lost run's words name the command and the item; a `:::run`'s keep its title", () => {
    const action = { command: "./scripts/publish.sh", action: { position: 0, prompt: "Publish the harbor packages" } };
    const lost = { title: "Publish the harbor packages", command: action.command, action: action.action, folder: "~/harbor", outcome: "inbox_lost", exit_code: null, signal: null, duration_ms: 0, tail: [], total_lines: 0, waited_for_input: false, left_running: false } as const;
    const head = `${INBOX_RUN_REPORT_HEADING}: "./scripts/publish.sh" (from your action item A1, "Publish the harbor packages"), in ~/harbor.`;
    expect(inboxRunReportText(lost).split("\n")[0]).toBe(head);
    expect(inboxRunLostStoppedText("Publish the harbor packages", "~/harbor", action).split("\n")[0]).toBe(head);
    expect(inboxRunLostStoppedText("Check the deploy", "~/harbor").split("\n")[0]).toBe(`${INBOX_RUN_REPORT_HEADING}: "Check the deploy", in ~/harbor.`);
  });
});
