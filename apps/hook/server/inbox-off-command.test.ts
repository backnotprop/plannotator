import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_OFF_TOOL_TEXT, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE } from "@plannotator/shared/inbox/connection";
import { readInboxSessionsOff } from "@plannotator/shared/inbox/session-off-file";
import { runInboxCallCommand } from "./inbox-call-command";
import { inboxOffOwnSwitchLine, runInboxOffCommand } from "./inbox-off-command";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CODEX = "019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b";

function harness(env: Record<string, string | undefined>, answer: unknown = {}) {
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
        return new Response(JSON.stringify(answer));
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

  test("in a session whose own plugin keeps the switch, it writes nothing and says to type the command there", async () => {
    const mod = harness({ PLANNOTATOR_SESSION_TAG: "claude-code:ses_own" });
    expect(await mod.run("off")).toBe(1);
    expect(mod.err()).toBe(`${inboxOffOwnSwitchLine("off")}\n`);
    expect(mod.out()).toBe("");
    expect(readInboxSessionsOff(mod.dataDir)).toEqual({});
    expect(mod.asked).toEqual([]);

    for (const named of ["pi:ses_pi1", "opencode:ses_oc1", "dsh:ses_dsh1"]) {
      const flagged = harness({});
      expect(await flagged.run("off", ["--session", named])).toBe(1);
      expect(flagged.err()).toBe(`${inboxOffOwnSwitchLine("off")}\n`);
      expect(readInboxSessionsOff(flagged.dataDir)).toEqual({});
    }

    const polled = harness({ CODEX_THREAD_ID: CODEX }, { off: false, polls: true });
    expect(await polled.run("off")).toBe(1);
    expect(polled.err()).toBe(`${inboxOffOwnSwitchLine("off")}\n`);
    expect(readInboxSessionsOff(polled.dataDir)).toEqual({});
  });

  test("while off, `inbox call` refuses every write (a snooze, a plain resolve) before reaching the Inbox, and reads go on", async () => {
    const h = harness({ CODEX_THREAD_ID: CODEX });
    await h.run("off");
    const call = async (action: string, json: string) => {
      let err = "";
      const code = await runInboxCallCommand([action, json], {
        cwd: h.dataDir,
        env: { CODEX_THREAD_ID: CODEX },
        dataDir: h.dataDir,
        ensureRunning: async () => {
          throw new Error("not running");
        },
        out: () => {},
        err: (text) => void (err += text),
      });
      return { code, err };
    };
    for (const [action, json] of [["snooze_thread", '{"thread_id":"msg_a","until":"tomorrow"}'], ["resolve_message", '{"message_id":"msg_a"}']] as const) {
      expect(await call(action, json)).toEqual({ code: 1, err: `inbox_off: ${INBOX_OFF_TOOL_TEXT}\n` });
    }
    expect((await call("read_thread", '{"thread_id":"msg_a"}')).err).toStartWith("inbox_not_running:");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder it cannot write fails at once with one line, never hangs", async () => {
    const h = harness({ CODEX_THREAD_ID: CODEX });
    mkdirSync(join(h.dataDir, "inbox"), { recursive: true });
    chmodSync(join(h.dataDir, "inbox"), 0o500);
    try {
      const started = Date.now();
      expect(await h.run("off")).toBe(1);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(h.err()).toStartWith("inbox_off_not_saved: ");
      expect(h.err().trim().split("\n")).toHaveLength(1);
    } finally {
      chmodSync(join(h.dataDir, "inbox"), 0o700);
    }
  });
});
