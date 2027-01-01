import { expect, test } from "bun:test";
import { parseInboxQuestionBlocks } from "./inbox-questions";
import { parseQuestionBlock } from "./question-block";

// A run of punctuation in a question once cost its square: 100,000 characters took 4 to 9 s.
test("a long run of punctuation costs a question its length, not its square", () => {
  const ms = (run: () => unknown) => Math.min(...[0, 1, 2].map(() => { const at = performance.now(); run(); return performance.now() - at; }));
  for (const unit of [":::", "::", ".", "?!", ";,"]) {
    const body = (n: number) => `x${unit.repeat(n / unit.length)}x\n- [ ] A\n- [ ] B`;
    for (const parse of [(s: string) => parseQuestionBlock("question", s), (s: string) => parseInboxQuestionBlocks(`:::question\n${s}\n:::`)]) {
      const small = ms(() => parse(body(10_000)));
      const large = ms(() => parse(body(100_000)));
      expect({ unit, slow: large > 50 && large > 30 * Math.max(small, 0.5) }).toEqual({ unit, slow: false });
    }
  }
}, 120_000);

test("so does a long run of spaces, on every line a question reads", () => {
  const spaces = " ".repeat(100_000);
  for (const lead of ["Why: x", "For: x", "Decision: x", "Pros: x", "Before: x", "Recommended: A"]) {
    const body = `Which?\n${lead}${spaces}x\n- [ ] A${spaces}b\n  ${lead}${spaces}x\n- [ ] B`;
    const at = performance.now();
    parseQuestionBlock("question", body, { optionLines: true, changeLines: true });
    expect({ lead, slow: performance.now() - at > 1_000 }).toEqual({ lead, slow: false });
  }
}, 120_000);
