/**
 * The health answer's readout (inbox-perf.ts): a request counted under its route with no ids, including the work it
 * does after an await; nested sections claimed once against the process's CPU time.
 */
import { expect, test } from "bun:test";
import { inboxLoopStat, inboxTimerStats, perfPhase, syncSection, withRequestCounts } from "./inbox-perf";

const busy = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
};
const stat = (name: string) => inboxTimerStats().find((one) => one.name === name);

test("a request counts once under its route, its work after an await included, never its ids", async () => {
  const handle = withRequestCounts(
    async (_req: Request, _via: "local") => {
      await Promise.resolve();
      return new Response(perfPhase("json", () => (busy(8), "{}")));
    },
    (req) => new URL(req.url).pathname.replace(/msg_[0-9A-Z]+/g, "id"),
  );
  await handle(new Request("http://127.0.0.1/api/inbox/thread/msg_01JABCDEF"), "local");
  const route = stat("route:GET /api/inbox/thread/id");
  expect(route?.runs).toBe(1);
  expect(route!.ms).toBeGreaterThanOrEqual(7);
  expect(inboxTimerStats().some((one) => one.name.includes("msg_"))).toBe(false);
});

test("a section inside another is claimed once, and the rest of the CPU time is unclaimed", () => {
  syncSection("test:warm", () => {});
  const before = inboxLoopStat()!;
  syncSection("test:outer", () => {
    busy(10);
    syncSection("test:inner", () => busy(10));
  });
  const after = inboxLoopStat()!;
  const outer = stat("test:outer")!.ms;
  expect(stat("test:inner")!.ms).toBeGreaterThanOrEqual(9);
  expect(after.claimed_ms - before.claimed_ms).toBeGreaterThanOrEqual(outer - 1);
  expect(after.claimed_ms - before.claimed_ms).toBeLessThanOrEqual(outer + 1);
  expect(after.unclaimed_ms).toBe(after.cpu_ms - after.claimed_ms);
});
