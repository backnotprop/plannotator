/**
 * The command ⋯ Details copies: only for a session that is not open, in the folder its own file names, never for an id
 * no agent knows. A wrong one opens a second copy beside a running agent, or an empty session.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId, type InboxMessage } from "@plannotator/core/inbox-types";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxSessionReopen, type InboxSessionReopenDeps } from "./inbox-session-reopen";

const home = realpathSync(mkdtempSync(join(tmpdir(), "pn-reopen-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const CLAUDE = "11111111-2222-4333-8444-555555555555";
const CODEX = "019b0000-0000-7000-8000-000000000001";
const project = join(home, "src", "harbor");
const started = join(project, "tide tables");
mkdirSync(started, { recursive: true });
const transcripts = join(home, ".claude", "projects", started.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(transcripts, { recursive: true });
writeFileSync(join(transcripts, `${CLAUDE}.jsonl`), `{"type":"summary"}\n${JSON.stringify({ type: "user", cwd: started })}\n`);
const day = join(home, ".codex", "sessions", "2026", "12", "20");
mkdirSync(day, { recursive: true });
writeFileSync(join(day, `rollout-2026-12-20T09-00-00-${CODEX}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: CODEX, cwd: project } })}\n`);

const from = (host: string | null, session: string | null) => ({ author: { kind: "agent", host, session } }) as unknown as InboxMessage;
const reopen = (over: Partial<InboxSessionReopenDeps> = {}) =>
  createInboxSessionReopen({
    environment: createAgentEnvironmentFor({ platform: "darwin", homeDir: home, env: { HOME: home, PATH: "" } }),
    dataDir: () => null,
    displayFolder: (path) => path.replace(home, "~"),
    polls: (session) => ({ session, open: false, settling: false }),
    runs: () => false,
    runtimeOf: () => undefined,
    folderOf: () => null,
    runsIn: () => null,
    elsewhere: () => false,
    launched: () => null,
    claudeDirs: () => [join(home, ".claude")],
    ...over,
  });

describe("how a person gets back to a thread's session", () => {
  test("an ended one: its agent's resume command, in the folder it started in rather than the project's", async () => {
    const found = await reopen()([from("claude-code", CLAUDE), from("codex", CODEX)], project, [CLAUDE, CODEX]);
    expect(found[CLAUDE]).toEqual({ session: CLAUDE, command: `cd ~/'src/harbor/tide tables' && claude --resume ${CLAUDE}`, open: false });
    expect(found[CODEX]!.command).toBe(`cd '${project}' && codex resume '${CODEX}'`);
  });

  test("one that is open, by its poll or by Claude Code's own record of its process, has no command", async () => {
    const polled = await reopen({ polls: (session) => ({ session, open: true, settling: false }), runsIn: () => ({ in: "terminal", app: "ghostty" }) })([from("claude-code", CLAUDE)], project, [CLAUDE]);
    expect(polled[CLAUDE]).toEqual({ session: CLAUDE, command: null, open: true, runs_in: { in: "terminal", app: "ghostty" } });
    const record = join(home, ".claude", "sessions");
    mkdirSync(record, { recursive: true });
    writeFileSync(join(record, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: CLAUDE }));
    const silent = await reopen()([from("claude-code", CLAUDE)], project, [CLAUDE]);
    rmSync(record, { recursive: true });
    expect(silent[CLAUDE]).toEqual({ session: CLAUDE, command: null, open: true });
  });

  test("no command where it would not open that session: no file of it here, another computer's, one the Inbox started", async () => {
    const lost = "99999999-2222-4333-8444-555555555555";
    expect((await reopen()([from("claude-code", lost), from("pi", "pi-nowhere"), from("cursor", "chat-1")], project, [lost, "pi-nowhere", "chat-1"]))).toEqual({
      [lost]: { session: lost, command: null, open: false },
      "pi-nowhere": { session: "pi-nowhere", command: null, open: false },
      "chat-1": { session: "chat-1", command: null, open: false },
    });
    expect((await reopen({ elsewhere: () => true })([from("codex", CODEX)], project, [CODEX]))[CODEX]!.command).toBeNull();
    expect((await reopen({ launched: () => ({ in: "background", block: null, ref: null }) })([from("codex", CODEX)], project, [CODEX]))[CODEX]!.command).toBeNull();
  });

  test("a script, the shim's made-up id and a session of another thread are not answered", async () => {
    const shim = inboxId("ses");
    expect(await reopen()([from(null, null), from("claude-code", shim)], project, [shim, CLAUDE])).toEqual({});
  });
});
