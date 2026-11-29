/**
 * U+2028 (line separator) and U+2029 (paragraph separator) inside a line of a
 * `:::question` block. `.` does not match them, so a choice line holding one
 * failed CHOICE_RE's `(.*)$` and fell into the context: the choice was lost
 * (the whole question, when every choice had one). The parser now reads them
 * as a space before it matches any line; real `\n` lines are unchanged.
 */
import { describe, expect, test } from "bun:test";
import { parseQuestionBlock } from "./question-block";

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

describe("a question line holding U+2028 or U+2029", () => {
  test("a choice whose label holds U+2028 is still a choice, with a space there", () => {
    const q = parseQuestionBlock("question", `Which store?\n\n- [ ] Local${LS}disk — fast\n- [ ] Cloud\n`);
    expect(q?.choices.map((c) => c.label)).toEqual(["Local disk", "Cloud"]);
    expect(q?.context).toBe("");
  });

  test("a question whose every choice holds one keeps its choices", () => {
    const q = parseQuestionBlock("question", `Which store?\n\n- [ ] Local${PS}disk\n- [ ] Cloud${LS}bucket\n`);
    expect(q?.choices.map((c) => c.label)).toEqual(["Local disk", "Cloud bucket"]);
  });

  test("a prompt line holding U+2029 reads with a space there", () => {
    const q = parseQuestionBlock("question", `Which${PS}store?\n\n- [ ] Local\n- [ ] Cloud\n`);
    expect(q?.prompt).toBe("Which store?");
    expect(q?.choices.map((c) => c.label)).toEqual(["Local", "Cloud"]);
  });

  test("a recommendation line holding U+2028 is still the recommendation", () => {
    const q = parseQuestionBlock("question", `Which store?\n\n- [ ] Local\n- [ ] Cloud\n\nRecommended: Local${LS}— it is fast\n`);
    expect(q?.recommendation).toBeDefined();
    expect(q?.context).toBe("");
  });

  test("the same block without the separators parses identically", () => {
    const plain = parseQuestionBlock("question", "Which store?\n\n- [ ] Local disk — fast\n- [ ] Cloud\n");
    const separated = parseQuestionBlock("question", `Which store?\n\n- [ ] Local${LS}disk — fast\n- [ ] Cloud\n`);
    expect(separated).toEqual(plain);
  });
});
