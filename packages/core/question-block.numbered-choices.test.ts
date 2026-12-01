/**
 * Numbered choices (issue #4132): a pick block with no `- [ ]` choices whose
 * `Recommended:` line names, by its label, an item of one numbered list
 * (`1. **Jobs queue**: …`) takes that list's items as its choices. The plain
 * bullets around it stay context, also when one has the same label, as long
 * as every bullet's label is one of the list's (a glossary of the choices).
 *
 * What regresses if this fails: the card offers a glossary's bullets as the
 * choices, or no choices at all (a free-text question), and the
 * recommendation shows as an extra free-text answer that matches nothing; or,
 * the other way, a block that parsed correctly before gets other choices
 * (and a stored answer no longer matches its card).
 */
import { describe, expect, test } from "bun:test";
import { inboxQuestionsToCheck } from "./inbox-questions";
import { parseQuestionBlock, type ParsedQuestion } from "./question-block";

const NUMBERED = ["1. **Jobs queue**: no new infrastructure.", "2. **Retry queue**: isolates slow retries."];
const GLOSSARY = ["Background:", "", "- *Jobs queue*: the queue every background job uses today.", "- *Retry queue*: a second queue used only for retries."];

const body = (...parts: string[][]) => ["Which queue should failed webhook deliveries retry on?", "", ...parts.flatMap((p) => [...p, ""])].join("\n").trimEnd();
const choicesOf = (q: ParsedQuestion | null) => q?.choices.map(({ label, description, recommended }) => ({ label, description, recommended }));

describe("numbered choices named by the recommendation", () => {
  test("the numbered list is the choices, the glossary bullets stay context (the reported block)", () => {
    const q = parseQuestionBlock("question", body(GLOSSARY, NUMBERED, ["Recommended: Retry queue"]))!;
    expect(q.kind).toBe("single");
    expect(choicesOf(q)).toEqual([
      { label: "Jobs queue", description: "no new infrastructure.", recommended: false },
      { label: "Retry queue", description: "isolates slow retries.", recommended: true },
    ]);
    expect(q.suggestedText).toBeUndefined();
    expect(q.context).toContain("the queue every background job uses today");
    expect(q.context).not.toContain("isolates slow retries");
  });

  test("with no bullets the block is a pick question, not free text, and the Inbox's send check has nothing to flag", () => {
    const markdown = `:::question\n${body(NUMBERED, ["Recommended: Retry queue — isolates retries"])}\n:::`;
    const q = parseQuestionBlock("question", body(NUMBERED, ["Recommended: Retry queue — isolates retries"]))!;
    expect(q.kind).toBe("single");
    expect(q.choices.filter((c) => c.recommended).map((c) => c.label)).toEqual(["Retry queue"]);
    expect(q.context).toBe("");
    expect(inboxQuestionsToCheck(markdown)).toEqual([]);
  });

  test("a loose list with wrapped lines: each item keeps its lines, none is left in the context", () => {
    const q = parseQuestionBlock("question", body(
      ["1. **Jobs queue**: no new", "   infrastructure at all.", "", "2) **Not this**: other list.", "", "1. **Retry queue**: isolates", "   slow retries.", "", "2. **Jobs queue**: again."],
      ["Recommended: Retry queue"],
    ))!;
    expect(choicesOf(q)).toEqual([
      { label: "Retry queue", description: "isolates slow retries.", recommended: true },
      { label: "Jobs queue", description: "again.", recommended: false },
    ]);
    expect(q.context).toContain("infrastructure at all.");
    expect(q.context).not.toContain("slow retries");
  });

  test("pick any: the parts of the line name items of the list", () => {
    const q = parseQuestionBlock("question-multi", body(["1. **Search**: one.", "2. **Replace**: two.", "3. **Undo**: three."], ["Recommended: Search and Undo"]))!;
    expect(q.kind).toBe("multi");
    expect(q.choices.filter((c) => c.recommended).map((c) => c.label)).toEqual(["Search", "Undo"]);
  });
});

describe("a bullet with the same label as the numbered choice the recommendation names", () => {
  const BOLD_GLOSSARY = ["Background:", "", "- **Jobs queue**: the queue every background job uses today.", "- **Retry queue**: a second queue used only for retries."];

  test("a glossary that defines each choice stays context, the numbered list is the choices", () => {
    const q = parseQuestionBlock("question", body(BOLD_GLOSSARY, NUMBERED, ["Recommended: Retry queue"]))!;
    expect(q.kind).toBe("single");
    expect(choicesOf(q)).toEqual([
      { label: "Jobs queue", description: "no new infrastructure.", recommended: false },
      { label: "Retry queue", description: "isolates slow retries.", recommended: true },
    ]);
    expect(q.context).toContain("a second queue used only for retries.");
    expect(q.context).not.toContain("isolates slow retries");
  });

  test("the glossary after the list, or bare bullets, change nothing: the numbered list is the choices", () => {
    const after = parseQuestionBlock("question", body(NUMBERED, BOLD_GLOSSARY, ["Recommended: Retry queue"]))!;
    expect(choicesOf(after)?.map((c) => c.description)).toEqual(["no new infrastructure.", "isolates slow retries."]);
    const bare = parseQuestionBlock("question", body(NUMBERED, ["- Jobs queue", "- Retry queue"], ["Recommended: Retry queue"]))!;
    expect(choicesOf(bare)).toEqual([
      { label: "Jobs queue", description: "no new infrastructure.", recommended: false },
      { label: "Retry queue", description: "isolates slow retries.", recommended: true },
    ]);
  });

  test("pick any: the numbered list is the choices when the bullets share its labels", () => {
    const q = parseQuestionBlock("question-multi", body(
      ["- **Search**: find text.", "- **Undo**: take it back."],
      ["1. **Search**: one.", "2. **Replace**: two.", "3. **Undo**: three."],
      ["Recommended: Search and Undo"],
    ))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Search", "Replace", "Undo"]);
    expect(q.choices.filter((c) => c.recommended).map((c) => c.description)).toEqual(["one.", "three."]);
  });

  test("of two numbered lists, the one holding the label is the choices", () => {
    const q = parseQuestionBlock("question", body(
      BOLD_GLOSSARY,
      ["Steps:"],
      ["1. **Build**: runs first.", "2. **Push**: needs a review."],
      ["Options:"],
      NUMBERED,
      ["Recommended: Retry queue"],
    ))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Jobs queue", "Retry queue"]);
    expect(q.choices.find((c) => c.recommended)?.description).toBe("isolates slow retries.");
    expect(q.context).toContain("runs first.");
  });

  test("a glossary of some of the choices: the numbered list is the choices", () => {
    const q = parseQuestionBlock("question", body(
      ["- **Retry queue**: a second queue used only for retries."],
      ["1. **Jobs queue**: no new infrastructure.", "2. **Retry queue**: isolates slow retries.", "3. **Dead letters**: park them."],
      ["Recommended: Retry queue"],
    ))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Jobs queue", "Retry queue", "Dead letters"]);
    expect(q.choices.find((c) => c.recommended)?.description).toBe("isolates slow retries.");
    expect(q.context).toContain("a second queue used only for retries.");
  });

  test("a bullet term the numbered list does not hold: the bullets stay the choices, the list is context", () => {
    const q = parseQuestionBlock("question", body(
      [...BOLD_GLOSSARY, "- **Dead letters**: park them."],
      NUMBERED,
      ["Recommended: Retry queue"],
    ))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Jobs queue", "Retry queue", "Dead letters"]);
    expect(q.choices.find((c) => c.recommended)?.description).toBe("a second queue used only for retries.");
    expect(q.context).toContain("isolates slow retries.");
  });

  test("two numbered lists both holding the label: the bullets stay the choices", () => {
    const q = parseQuestionBlock("question", body(
      ["- Jobs queue", "- Retry queue"],
      NUMBERED,
      ["Then:"],
      ["1. **Retry queue**: again.", "2. **Other**: no."],
      ["Recommended: Retry queue"],
    ))!;
    expect(choicesOf(q)).toEqual([
      { label: "Jobs queue", description: undefined, recommended: false },
      { label: "Retry queue", description: undefined, recommended: true },
    ]);
  });
});

describe("blocks that parsed correctly before parse the same", () => {
  test("a label only the bullets hold keeps the bullets as the choices, the numbered list as context", () => {
    const q = parseQuestionBlock("question", body(NUMBERED, ["- Ship", "- Retry queue later"], ["Recommended: Retry queue later"]))!;
    expect(choicesOf(q)).toEqual([
      { label: "Ship", description: undefined, recommended: false },
      { label: "Retry queue later", description: undefined, recommended: true },
    ]);
    expect(q.context).toContain("isolates slow retries");
  });

  test("bullet choices and numbered steps that repeat one of them: the bullets stay the three choices", () => {
    const q = parseQuestionBlock("question", [
      "How should this branch land?",
      "",
      "- **Merge**: keep every commit.",
      "- **Rebase**: a straight line.",
      "- **Squash**: one commit.",
      "",
      "If merge:",
      "",
      "1. **Merge**: open the pull request and merge it.",
      "2. **Test**: run the suite on main.",
      "",
      "Recommended: Merge",
    ].join("\n"))!;
    expect(choicesOf(q)).toEqual([
      { label: "Merge", description: "keep every commit.", recommended: true },
      { label: "Rebase", description: "a straight line.", recommended: false },
      { label: "Squash", description: "one commit.", recommended: false },
    ]);
    expect(q.context).toContain("run the suite on main.");
  });

  test("a numbered example the recommendation does not name stays context", () => {
    const q = parseQuestionBlock("question", body(["1. **Build**: runs first.", "2. **Push**: needs a review."], ["- Ship", "- Wait"], ["Recommended: Wait"]))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Ship", "Wait"]);
    expect(q.context).toContain("runs first.");
  });

  test("task-list choices are the choices whatever the recommendation names", () => {
    const q = parseQuestionBlock("question", body(NUMBERED, ["- [ ] Ship", "- [ ] Wait"], ["Recommended: Retry queue"]))!;
    expect(q.choices.map((c) => c.label)).toEqual(["Ship", "Wait"]);
    expect(q.suggestedText).toBe("Retry queue");
  });

  test("a free-text block, a block without a recommendation, and two lists the line names keep their parse", () => {
    expect(parseQuestionBlock("question-text", body(NUMBERED, ["Recommended: Retry queue"]))!.kind).toBe("text");
    expect(parseQuestionBlock("question", body(NUMBERED))!.kind).toBe("text");
    const twice = parseQuestionBlock("question", body(NUMBERED, ["Then:"], ["1. **Retry queue**: again.", "2. **Other**: no."], ["Recommended: Retry queue"]))!;
    expect(twice.kind).toBe("text");
    expect(twice.suggestedText).toBe("Retry queue");
  });
});
