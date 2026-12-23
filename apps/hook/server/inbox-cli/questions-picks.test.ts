/**
 * Questions by command on a real Inbox (starts one: CI or the offload machine runs it): the person's pick is never
 * dropped by an agent's command, when the pick lands between the command's read and its write, or when a `Replaces:`
 * line in `--body` names a picked question (the agent's own or another agent's). Each is refused, exits non-zero,
 * keeps the pick and writes nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer } from "../../../../packages/server/inbox";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";
import { inboxToolCall } from "./tool";

const ME = { host: "codex", session: "ses-cli", name: "Codex" };
const OTHER = { host: "claude-code", session: "ses-other", name: "Claude Code" };
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

describe("a pick survives every command", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };

  test("a pick that lands between read and write, or a Replaces: line naming a picked question, is refused and kept", async () => {
    const inbox = await startInboxServer({ dataDir: scratch("plannotator-cli-picks-"), binaryPath: null, phones: false, tailscale });
    const store: InboxStore = inbox.store;
    try {
      const project = store.ensureProject({ name: "api", root: "/work/api" });
      const ask = (author: typeof ME, prompt: string) => {
        const m = store.sendMessage({ project_id: project.id, author: { kind: "agent", ...author }, thread: "retries", subject: "Retries", body: `:::question\n${prompt}\n- [ ] 3\n- [ ] 5\n:::` }).message;
        const q = store.questionsOf(m.id)[0]!;
        return { message: m.id, thread: m.thread_id, key: q.key, id: `${m.id}/${q.key}`, kind: q.kind, prompt: q.prompt };
      };
      const pick = (q: ReturnType<typeof ask>) => store.savePicks(q.message, [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["5"] } as never }]);
      const state = (q: ReturnType<typeof ask>) => store.questionsOf(q.message).find((r) => r.key === q.key)!.state;
      const mine = ask(ME, "How many retries?");
      const theirs = ask(OTHER, "Which queue?");
      const count = () => store.thread(mine.thread)!.messages.length;

      const cwd = scratch("plannotator-cli-picks-cwd-");
      const call = (action: string, args: Record<string, unknown>) => inboxToolCall(inbox.port, 30_000, { cwd, env: {} }, action, args, ME);
      const run = async (argv: string[], beforeWrite?: () => void) => {
        const err: string[] = [];
        const code = await runInboxCommand("questions", argv, {
          json: false,
          self: "plannotator",
          route: async () => localRouteFetch(inbox.port, 30_000),
          caller: () => ({ ok: true, by: ME }),
          tool: (action, args) => {
            beforeWrite?.();
            return call(action, args);
          },
          out: () => {},
          err: (text) => void err.push(text),
          tidyWaitMs: 0,
        });
        return { code, stderr: err.join("") };
      };

      // The command reads the question open; the person picks before the write: the store refuses the plain id.
      const before = count();
      const raced = await run(["withdraw", mine.id, "Moot now."], () => pick(mine));
      expect(raced.code).not.toBe(0);
      expect(raced.stderr).toContain(`${mine.id}@`);
      expect([state(mine), count()]).toEqual(["picked", before]);

      // A Replaces: line in --body, naming the agent's own picked question or another agent's: refused by the command.
      pick(theirs);
      for (const named of [mine, theirs]) {
        const r = await run(["ask", mine.thread, "--body", `:::question\nHow many now?\nReplaces: ${named.id}\n- [ ] 3\n- [ ] 7\n:::`]);
        expect(r.code).not.toBe(0);
        expect(r.stderr).toStartWith("picked:");
        expect(state(named)).toBe("picked");
      }
      // And by the store itself, for a caller that skips the command (send_message with the same body).
      const direct = await call("send_message", { reply_to: mine.thread, body: `:::question\nWhich queue now?\nReplaces: ${theirs.id}\n- [ ] jobs\n- [ ] retries\n:::` });
      expect(direct.ok).toBe(false);
      expect([state(mine), state(theirs), count()]).toEqual(["picked", "picked", before]);
    } finally {
      inbox.stop();
    }
  }, 120_000);
});
