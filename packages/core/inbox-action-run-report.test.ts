/**
 * An action item's commands ride its Done reply (core inbox-run-guide.ts `inboxActionRunsText`). What regresses: the
 * agent not told a command's exit code or last lines, or told nothing of one not run or still running; a blank line
 * in the output splitting the item, so the window's sent reply (which draws items apart) shows the person the output.
 */
import { expect, test } from "bun:test";
import { composeInboxActionsReply, withoutInboxActionsSection } from "./inbox-actions";
import { inboxActionRunsText, type InboxActionRunLine } from "./inbox-run-guide";

const ran = (run: Partial<NonNullable<InboxActionRunLine["run"]>>): InboxActionRunLine["run"] => ({
  state: "done", exit_code: 0, signal: null, duration_ms: 400, lines: [], total_lines: 0, error: null, interrupted: null, ...run,
});

test("each command's last run goes to the agent with the item, and the person's view of the reply has none of it", () => {
  const runs = inboxActionRunsText([
    { command: "./scripts/sync-harbor.sh", run: ran({ lines: ["synced 12 files", "", "done"], total_lines: 3 }) },
    { command: "./scripts/link-fern.sh", run: ran({ state: "failed", exit_code: 2, duration_ms: 1200, lines: ["fern-api: not found"], total_lines: 1 }) },
    { command: "./scripts/sign-in-quill.sh", run: ran({ state: "running", exit_code: null, duration_ms: 12_000 }) },
    { command: "./scripts/check.sh", run: null },
  ]);
  const at = "2026-12-17T10:00:00.000Z";
  const item = { key: "a-00000001", position: 0, prompt: "Set up the three projects", action_result: { outcome: "done", note: null, at, by: "person" } } as const;
  const body = composeInboxActionsReply({ reported: [item], all: [{ ...item, superseded_by: null, sent_revision: 1, revision: 1 }], runs: { [item.key]: runs } });

  expect(body).toContain("`./scripts/sync-harbor.sh`: exit code 0 after 0.4 s. Its last 2 of 3 lines:\n```text\nsynced 12 files\ndone\n```");
  expect(body).toContain("`./scripts/link-fern.sh`: exit code 2 after 1.2 s.");
  expect(body).toContain("fern-api: not found");
  expect(body).toContain("`./scripts/sign-in-quill.sh`: still running (12 s so far); not waited for.");
  expect(body).toContain("`./scripts/check.sh`: not run.");
  // The window draws the reply without the item, so without its runs.
  const drawn = withoutInboxActionsSection(body);
  for (const word of ["synced", "fern-api", "sign-in-quill", "check.sh"]) expect(drawn).not.toContain(word);
});
