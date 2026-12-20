/**
 * Every tool call asks `pendingTidyWake` whether a Tidy wake waits for its session. It reads a short index, so it
 * must name the same note the whole history does (`pendingReplies`), after anything that can settle, withdraw or
 * delete one, and after a restart. A miss is a Tidy the agent never hears; a leftover is one it hears twice.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The same run for the same seed. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SESSIONS = ["ses_a", "ses_b", "ses_c"];
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });

for (const seed of [1, 2, 3, 4]) {
  test(`the waiting Tidy wake is the one the whole history gives (seed ${seed})`, () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-tidy-wake-"));
    roots.push(dir);
    const next = random(seed);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    let store = InboxStore.open(dir);
    const project = store.ensureProject({ name: "shop", root: join(dir, "shop") });
    const write = (n: number) => store.sendMessage({ project_id: project.id, author: agent(pick(SESSIONS)), body: `Note ${n}`, thread: `t${Math.floor(next() * 12)}` });
    for (let n = 0; n < 8; n++) write(n);
    const seen = { waiting: 0, none: 0 };
    for (let n = 0; n < 250; n++) {
      const session = pick(SESSIONS);
      const threads = store.threadIds();
      const roll = next();
      if (roll < 0.3 || threads.length < 3) write(n);
      else if (roll < 0.5) store.sendTidy({ run: `run-${n}`, to: { host: "claude-code", session }, threadIds: [pick(threads), pick(threads)], body: "Tidy up", idempotency_key: `tidy-${n}` });
      else if (roll < 0.7) {
        const note = store.pendingReplies(session)[0];
        if (note) store.recordDelivery(note.id, { host: "claude-code", session });
      } else if (roll < 0.78) {
        const wakes = store.tidyNotes().filter((m) => m.tidy?.wake);
        if (wakes.length) store.recordTidyWithdrawn(pick(wakes).id, "claude-code");
      } else if (roll < 0.86) {
        try {
          store.removeFromThread(pick(threads), session);
        } catch (error) {
          // Refused: not in that thread, or the last agent there.
          if (!(error instanceof InboxError)) throw error;
        }
      }
      else if (roll < 0.92) store.resolveThread(pick(threads), true, "person");
      else if (roll < 0.97) store.deleteThread(pick(threads));
      else store = InboxStore.open(dir);
      for (const one of SESSIONS) {
        const whole = store.pendingReplies(one).find((m) => m.tidy?.wake);
        expect({ n, one, id: store.pendingTidyWake(one)?.id }).toEqual({ n, one, id: whole?.id });
        seen[whole ? "waiting" : "none"]++;
      }
    }
    // The run met both answers often, or it proves nothing.
    expect(Math.min(seen.waiting, seen.none)).toBeGreaterThan(50);
  });
}
