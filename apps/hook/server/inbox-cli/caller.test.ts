/**
 * Who a change by command is recorded as. What can regress: the person typing in their own terminal recorded as an
 * agent ("shell · Studio added …"), or an agent's shell passing as the person.
 */
import { describe, expect, test } from "bun:test";
import { commandCallerOf } from "./caller";

const CODEX = "019a7d2e-4b1c-7f3a-9e2d-5c8b1a0f6e4d";

describe("who runs a command", () => {
  test("a terminal no agent marks is the person: by names no one", () => {
    expect(commandCallerOf(null, {}, true)).toEqual({ ok: true, by: { person: true } });
  });

  test("no agent's mark and no terminal is not named as the person: from the command line", () => {
    expect(commandCallerOf(null, {}, false)).toEqual({ ok: true, by: { terminal: true } });
  });

  test("an agent's shell is that agent, with a terminal or without", () => {
    for (const interactive of [true, false]) {
      expect(commandCallerOf(null, { CLAUDECODE: "1" }, interactive)).toEqual({ ok: true, by: { host: "claude-code", name: "Claude Code" } });
      expect(commandCallerOf(null, { GEMINI_CLI: "1" }, interactive)).toEqual({ ok: true, by: { name: "Gemini CLI" } });
      expect(commandCallerOf(null, { CODEX_THREAD_ID: CODEX }, interactive)).toMatchObject({ ok: true, by: { host: "codex", session: CODEX } });
    }
  });
});
