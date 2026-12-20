/**
 * Which lines of a message are something its agent decided. What regresses: a line an agent wrote as a list item or in
 * bold is missed; an example in a code block, a quote of somebody else or a question's own text is listed as a decision.
 */
import { expect, test } from "bun:test";
import { inboxDecidedLines } from "./decided";

test("the lines are found however an agent writes them", () => {
  expect(inboxDecidedLines("Done.\n\nDecided: A day-before cut-off; one setting.\n- Decided: Moved 74 customers; they can come back.\n2. **Decided:** Dates read 20 December.\n**Decided: Kept the log in data/.**")).toEqual([
    "A day-before cut-off; one setting.",
    "Moved 74 customers; they can come back.",
    "Dates read 20 December.",
    "Kept the log in data/.",
  ]);
});

test("a code block, a quote, a question's block and a word inside a sentence are none", () => {
  const body = ["```md", "Decided: an example", "```", "> Decided: what they said", ":::question", "Decided: which one?", "- [ ] A", ":::", "We have Decided: nothing.", "Decided:", "Decided: after the block"].join("\n");
  expect(inboxDecidedLines(body)).toEqual(["after the block"]);
});
