import { expect, test } from "bun:test";
import { inboxDecisionExcerpt } from "./decisions";

// A waiting question's card and row read its message's body: one long body once took 7 to 9 s.
test("one long message costs the question's excerpt its length, not its square", () => {
  const ms = (body: string) => Math.min(...[0, 1, 2].map(() => { const at = performance.now(); inboxDecisionExcerpt(body); return performance.now() - at; }));
  for (const unit of [" ", "\t", "[", "![", "[a](", "|---", "a  b"]) {
    const small = ms(`x${unit.repeat(10_000 / unit.length)}x`);
    const large = ms(`x${unit.repeat(100_000 / unit.length)}x`);
    expect({ unit, slow: large > 50 && large > 30 * Math.max(small, 0.5) }).toEqual({ unit, slow: false });
  }
});
