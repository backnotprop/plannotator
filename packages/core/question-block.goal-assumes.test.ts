/**
 * The optional `Goal:` and `Assumes:` contract lines.
 *
 * What regresses if this fails: a Goal or an assumption shows up twice (as
 * its own line and again in the context), an agent's long `Assumes:` floods
 * the card, a question's key changes so a stored answer stops matching, or a
 * block that has neither line parses differently from before.
 */
import { describe, expect, test } from "bun:test";
import {
  MAX_QUESTION_ASSUMPTION_CHARS,
  MAX_QUESTION_GOAL_CHARS,
  formatQuestionAnswersSection,
  indexQuestionBlocks,
  parseQuestionBlock,
  questionExportItems,
  type QuestionAnswer,
} from "./question-block";

const BASE = [
  "Which retry policy for the uploader?",
  "Stakes: every mobile upload.",
  "",
  "- [ ] A · Fixed 2 s, three tries",
  "- [ ] B · Back off up to 5 minutes",
  "",
  "Recommended: B · Back off up to 5 minutes",
  "Why: it fixes the hotel case with two days of work.",
];

const parse = (lines: string[], options?: Parameters<typeof parseQuestionBlock>[2]) => parseQuestionBlock("question", lines.join("\n"), options)!;

describe("Goal and Assumes", () => {
  test("both are read into their own fields, never the context, and the key does not change", () => {
    const plain = parse(BASE);
    const q = parse([
      BASE[0]!,
      "Goal: uploads finish on bad Wi-Fi without anyone pressing Retry.",
      ...BASE.slice(1),
      "Assumes: files are under 50 MB; the app stays open while uploading; most drops end within 3 minutes",
    ]);
    expect(q.goal).toBe("uploads finish on bad Wi-Fi without anyone pressing Retry.");
    expect(q.assumes).toEqual(["files are under 50 MB", "the app stays open while uploading", "most drops end within 3 minutes"]);
    expect(q.context).toBe(plain.context);
    expect(q.key).toBe(plain.key);
    expect(q.prompt).toBe(plain.prompt);
    expect(q.choices.map((c) => c.label)).toEqual(plain.choices.map((c) => c.label));
  });

  test("they parse anywhere a contract line does, in any order, with the same leniency", () => {
    const q = parse([
      BASE[0]!,
      "**Assumes:** one; two",
      "",
      "- [ ] A · Fixed 2 s, three tries",
      "- [ ] B · Back off up to 5 minutes",
      "goal: the release ships",
      "Recommended: A · Fixed 2 s, three tries",
    ]);
    expect(q.goal).toBe("the release ships");
    expect(q.assumes).toEqual(["one", "two"]);
    // The Goal line ends the choice above it rather than joining its text.
    expect(q.choices[1]!.label).toBe("B · Back off up to 5 minutes");
    expect(q.choices[1]!.description ?? "").not.toContain("release");
  });

  test("Assumes keeps at most three items, drops empties, and cuts a long one", () => {
    const long = "x".repeat(MAX_QUESTION_ASSUMPTION_CHARS + 40);
    const q = parse([...BASE, `Assumes: ; a ;; b ; ${long}; d; e`]);
    expect(q.assumes!.length).toBe(3);
    expect(q.assumes!.slice(0, 2)).toEqual(["a", "b"]);
    expect(q.assumes![2]!.length).toBe(MAX_QUESTION_ASSUMPTION_CHARS);
    expect(q.assumes![2]!.endsWith("…")).toBe(true);
  });

  test("a long Goal is cut to one line's worth", () => {
    const q = parse([...BASE, `Goal: ${"g".repeat(MAX_QUESTION_GOAL_CHARS * 2)}`]);
    expect(q.goal!.length).toBe(MAX_QUESTION_GOAL_CHARS);
    expect(q.goal!.endsWith("…")).toBe(true);
  });

  test("the first of each wins; a later one is prose in the context", () => {
    const q = parse([...BASE, "Goal: first goal", "Assumes: first", "Goal: second goal", "Assumes: second"]);
    expect(q.goal).toBe("first goal");
    expect(q.assumes).toEqual(["first"]);
    expect(q.context).toContain("Goal: second goal");
    expect(q.context).toContain("Assumes: second");
  });

  test("a value with nothing in it is prose, not an empty field", () => {
    const q = parse([...BASE, "Assumes: ; ;", "Goal:"]);
    expect(q.assumes).toBeUndefined();
    expect(q.goal).toBeUndefined();
    expect(q.context).toContain("Assumes: ; ;");
  });

  test("an indented Goal under a choice is that choice's text, and one inside a code fence is code", () => {
    const q = parse([
      BASE[0]!,
      "",
      "- [ ] A · Fixed 2 s",
      "    Goal: this one is A's own words",
      "- [ ] B · Back off",
      "",
      "```",
      "Assumes: fenced",
      "```",
    ]);
    expect(q.goal).toBeUndefined();
    expect(q.assumes).toBeUndefined();
  });

  test("with contractLines off (plan review, annotate) the lines stay context and set no field", () => {
    const q = parse([...BASE, "Goal: ship it", "Assumes: one; two"], { contractLines: false });
    expect(q.goal).toBeUndefined();
    expect(q.assumes).toBeUndefined();
    expect(q.context).toContain("Goal: ship it");
    expect(q.context).toContain("Assumes: one; two");
  });

  test("the person's \"Not true\" lines reach the agent inside the answer's note, word for word", () => {
    const content = [...BASE, "Assumes: files are under 50 MB; the app stays open while uploading"].join("\n");
    const indexed = indexQuestionBlocks([{ id: "b1", type: "directive", directiveKind: "question", content, startLine: 1 } as never]);
    const q = indexed[0]!.question;
    const answer: QuestionAnswer = { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["A · Fixed 2 s, three tries"], note: "It is a kiosk app.\nNot true: the app stays open while uploading" };
    const out = formatQuestionAnswersSection(questionExportItems(indexed), [answer]);
    expect(out).toContain("Note:\n> It is a kiosk app.\n> Not true: the app stays open while uploading\n");
  });

  test("a block without the lines parses exactly as it did (no new keys on the result)", () => {
    const q = parse(BASE);
    expect("goal" in q).toBe(false);
    expect("assumes" in q).toBe(false);
    // A line that only starts with the words is prose, as before.
    const prose = parse([...BASE, "Goals are good: keep them.", "Assumed values stay."]);
    expect(prose.goal).toBeUndefined();
    expect(prose.assumes).toBeUndefined();
    expect(prose.context).toContain("Goals are good: keep them.");
  });
});
