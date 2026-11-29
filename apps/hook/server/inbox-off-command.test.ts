import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE } from "@plannotator/shared/inbox/connection";
import { readInboxSessionsOff } from "@plannotator/shared/inbox/session-off-file";
import { runInboxOffCommand } from "./inbox-off-command";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CODEX = "019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b";

function harness(env: Record<string, string | undefined>) {
  const dataDir = join(mkdtempSync(join(tmpdir(), "plannotator-inbox-off-cli-")), "data");
  roots.push(join(dataDir, ".."));
  const asked: unknown[] = [];
  let out = "";
  let err = "";
  const run = (word: "off" | "on", argv: string[] = []) =>
    runInboxOffCommand(word, argv, {
      dataDir,
      env,
      running: async () => ({ port: 61234, token: "t" }),
      fetch: (async (_url: string, init: RequestInit) => {
        asked.push(JSON.parse(String(init.body)));
        return new Response("{}");
      }) as unknown as typeof fetch,
      out: (text) => void (out += text),
      err: (text) => void (err += text),
    });
  return { dataDir, asked, run, out: () => out, err: () => err };
}

describe("plannotator inbox off | on", () => {
  test("in a Codex shell: turns that thread off for the running Inbox and tells the agent, then back on", async () => {
    const h = harness({ CODEX_THREAD_ID: CODEX });
    expect(await h.run("off")).toBe(0);
    expect(Object.keys(readInboxSessionsOff(h.dataDir))).toEqual([CODEX]);
    expect(h.asked).toEqual([{ session: CODEX }]);
    expect(await h.run("on")).toBe(0);
    expect(readInboxSessionsOff(h.dataDir)).toEqual({});
    expect(h.out()).toBe(`${INBOX_OFF_NOTICE}\n${INBOX_OFF_AGENT_TEXT}\n${INBOX_ON_NOTICE}\n${INBOX_ON_AGENT_TEXT}\n`);
  });

  test("a shell that names no session is told and nothing is written; a shell inside another agent is refused", async () => {
    const sessionless = harness({ GEMINI_CLI: "1" });
    expect(await sessionless.run("off")).toBe(0);
    expect(sessionless.out()).toBe(`${INBOX_OFF_NOTICE}\n${INBOX_OFF_AGENT_TEXT}\n`);
    expect(readInboxSessionsOff(sessionless.dataDir)).toEqual({});
    expect(sessionless.asked).toEqual([]);

    const nested = harness({ CODEX_THREAD_ID: CODEX, GEMINI_CLI: "1" });
    expect(await nested.run("off")).toBe(1);
    expect(nested.err()).toStartWith("session_ambiguous: ");
    expect(readInboxSessionsOff(nested.dataDir)).toEqual({});
  });
});
