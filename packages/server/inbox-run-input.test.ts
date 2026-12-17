/**
 * Answering a run that waits for typing (inbox-run.ts `input`, the route's `op: "input"`), with real `/bin/sh`
 * processes. What regresses: an answer reaching another run (another key, another message) or none; a typed password
 * shown in the card's output, kept in the journal or sent to the agent when the command prints it back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxRuns, type InboxRunEnded, type InboxRuns } from "./inbox-run";
import { memoryRunJournal } from "./inbox-run-journal";

const TYPED = "TEST_ONLY_TYPED_PASSWORD_789";
const made: { runs: InboxRuns; dir: string }[] = [];
afterEach(() => {
  for (const { runs, dir } of made.splice(0)) {
    runs.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function until(check: () => boolean, ms = 8_000) {
  const stop = Date.now() + ms;
  while (!check()) {
    if (Date.now() > stop) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

describe.if(process.platform !== "win32")("an answer typed into a waiting run", () => {
  test("goes to that run only; a secret one is hidden in its output, its journal and its report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-run-input-"));
    const journal = memoryRunJournal();
    const runs = createInboxRuns({ messageAlive: () => true, quietMs: 150, sweepMs: 30, journal });
    made.push({ runs, dir });
    const ended: InboxRunEnded[] = [];
    const start = (message: string, key: string, command: string) =>
      runs.start({
        message_id: message, key, title: "Sign in", folder: "~/p", cwd: dir,
        prepare: async () => ({ argv: ["/bin/sh", "-c", command], env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, redact: [] }),
        onEnd: (end) => ended.push(end),
      });
    // Two runs wait on the same question; a third in another message has the same key.
    const ask = "printf 'Password: '; read answer; echo \"got $answer\"";
    start("msg_1", "r-0000000a", ask);
    start("msg_1", "r-0000000b", ask);
    start("msg_2", "r-0000000a", ask);
    const waiting = (m: string, k: string) => runs.views(m)[k]?.waiting_for_input === true;
    await until(() => waiting("msg_1", "r-0000000a") && waiting("msg_1", "r-0000000b") && waiting("msg_2", "r-0000000a"));

    expect(runs.input("msg_1", "r-0000000b", TYPED, true)).toBe(true);
    await until(() => ended.length === 1);
    const end = ended[0]!;
    expect(end.view.key).toBe("r-0000000b");
    expect(end.view.lines.join("\n")).toContain("got ••••");
    // The others still wait, untouched.
    expect(waiting("msg_1", "r-0000000a")).toBe(true);
    expect(waiting("msg_2", "r-0000000a")).toBe(true);
    // Nowhere kept: the card's view, the journal, what the agent hears.
    expect(JSON.stringify(runs.views("msg_1"))).not.toContain(TYPED);
    expect(JSON.stringify(journal.load())).not.toContain(TYPED);
    expect(JSON.stringify(ended)).not.toContain(TYPED);

    // A plain answer reaches its run as typed; a run that ended takes none.
    expect(runs.input("msg_2", "r-0000000a", "yes", false)).toBe(true);
    await until(() => ended.length === 2);
    expect(ended[1]!.view.lines.join("\n")).toContain("got yes");
    expect(runs.input("msg_1", "r-0000000b", "again", false)).toBe(false);
  });
});
