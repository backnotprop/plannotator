/**
 * Numbered choices (issue #4132): a pick block with no `- [ ]` choices whose
 * `Recommended:` line names, by its label, an item of one numbered list
 * (`1. **Jobs queue**: …`) and none of the plain bullets takes that list's
 * items as its choices. The plain bullets around it stay context.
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

describe("blocks that parsed correctly before parse the same", () => {
  test("a recommendation that names a plain bullet by its label keeps the bullets as the choices", () => {
    const q = parseQuestionBlock("question", body(NUMBERED, ["- Jobs queue", "- Retry queue"], ["Recommended: Retry queue"]))!;
    expect(choicesOf(q)).toEqual([
      { label: "Jobs queue", description: undefined, recommended: false },
      { label: "Retry queue", description: undefined, recommended: true },
    ]);
    expect(q.context).toContain("isolates slow retries");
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
