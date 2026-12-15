/**
 * When `coordinator usage` may read plan usage itself. What regresses if one fails: an agent's program is run, and its
 * login maybe renewed, more often than the person allowed; or a slow one holds the command past its time.
 */
import { expect, test } from "bun:test";
import { createUsageRefresh } from "./inbox-usage-refresh";

const MIN = 60_000;

test("reads what is 15 minutes old, and no reader twice in that time, a failing one neither", async () => {
  let t = 1_000 * MIN;
  const at: Record<string, number | null> = { claude: t - 5 * MIN, codex: t - 15 * MIN, opencode: null };
  const runs: string[] = [];
  const refresh = createUsageRefresh(
    () => ({
      claude: { readAt: () => at.claude!, read: async () => void (runs.push("claude"), (at.claude = t)) },
      codex: { readAt: () => at.codex!, read: async () => void (runs.push("codex"), (at.codex = t)) },
      // Its reads fail and leave no reading.
      opencode: { readAt: () => null, read: async () => (runs.push("opencode"), Promise.reject(new Error("down"))) },
    }),
    { now: () => t },
  );
  await refresh();
  expect(runs.splice(0)).toEqual(["codex", "opencode"]);
  t += 14 * MIN;
  // The page read Codex meanwhile; Claude's reading is 19 minutes old now.
  at.codex = t - MIN;
  await refresh();
  expect(runs.splice(0)).toEqual(["claude"]);
  t += MIN;
  await refresh();
  expect(runs.splice(0)).toEqual(["opencode"]);
});

test("a slow read: each asker waits its limit, and a later one joins it instead of starting another", async () => {
  let runs = 0;
  let end = () => {};
  let t = 0;
  const refresh = createUsageRefresh(() => ({ claude: { readAt: () => null, read: () => ((runs += 1), new Promise<void>((done) => (end = done))) } }), { now: () => t, waitMs: 20 });
  await refresh();
  t = 16 * MIN;
  const second = refresh();
  expect(runs).toBe(1);
  await second;
  end();
  await Bun.sleep(0);
  void refresh();
  expect(runs).toBe(2);
});
