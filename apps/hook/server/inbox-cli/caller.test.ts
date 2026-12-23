/**
 * Who a change by command is recorded as. What can regress: the person typing in their own terminal recorded as an
 * agent ("shell · Studio added …"), or an agent's shell passing as the person.
 */
import { describe, expect, test } from "bun:test";
import { commandCallerOf } from "./caller";

const CODEX = "019a7d2e-4b1c-7f3a-9e2d-5c8b1a0f6e4d";

describe("who runs a command", () => {
  test("no agent's mark, with a terminal or without, is never the person: from the command line", () => {
    expect(commandCallerOf(null, {})).toEqual({ ok: true, by: { terminal: true } });
  });

  test("an agent's shell is that agent", () => {
    expect(commandCallerOf(null, { CLAUDECODE: "1" })).toEqual({ ok: true, by: { host: "claude-code", name: "Claude Code" } });
    expect(commandCallerOf(null, { GEMINI_CLI: "1" })).toEqual({ ok: true, by: { name: "Gemini CLI" } });
    expect(commandCallerOf(null, { CODEX_THREAD_ID: CODEX })).toMatchObject({ ok: true, by: { host: "codex", session: CODEX } });
  });
});
