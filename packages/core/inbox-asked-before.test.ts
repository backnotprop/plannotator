import { describe, expect, test } from "bun:test";
import { asksToShip, lookApproved, sameQuestion, touchesScreen } from "./inbox-asked-before";

describe("what a question was already answered by", () => {
  test("the same question is the same words and choices, whatever the case, punctuation or order", () => {
    const a = { prompt: "Which empty state should ship?", choices: ["A · Quiet", "B · Loud"] };
    expect(sameQuestion(a, { prompt: "which empty state should ship", choices: ["B · Loud", "A · Quiet"] })).toBe(true);
    expect(sameQuestion(a, { prompt: "Which empty state should ship?", choices: ["A · Quiet", "B · Loud", "C · Both"] })).toBe(false);
    expect(sameQuestion(a, { prompt: "Which header should ship?", choices: ["A · Quiet", "B · Loud"] })).toBe(false);
  });

  test("a look is approved by a yes or the recommended pick, never by a no, a skip or two picks", () => {
    const rec = new Set(["B · Cards"]);
    expect(lookApproved({ selected: ["Yes, like this"] }, new Set())).toBe(true);
    expect(lookApproved({ selected: ["B · Cards"] }, rec)).toBe(true);
    expect(lookApproved({ selected: ["A · Rows"] }, rec)).toBe(false);
    expect(lookApproved({ selected: ["Not yet, I'll say what"] }, rec)).toBe(false);
    expect(lookApproved({ selected: ["Change something"] }, new Set(["Change something"]))).toBe(false);
    expect(lookApproved({ selected: ["Yes, like this"], skipped: true }, new Set())).toBe(false);
    expect(lookApproved({ selected: ["Yes", "B · Cards"] }, rec)).toBe(false);
    // A look picked by its picture is that look approved.
    expect(lookApproved({ selected: ["A · Rows"] }, rec, new Set(["A · Rows", "B · Cards"]))).toBe(true);
    expect(lookApproved({ selected: ["Today"] }, rec, new Set(["Today", "A · Rows"]))).toBe(false);
  });

  test("only tests, docs and CI files leave the screen alone; anything else touches it", () => {
    for (const path of ["packages/inbox/thread.test.tsx", "tests/e2e/list.spec.ts", "src/__tests__/a.ts", "docs/guide.md", "README.md", ".github/workflows/ci.yml"]) expect(touchesScreen(path)).toBe(false);
    for (const path of ["packages/inbox/Thread.tsx", "src/app.css", "public/logo.png", "packages/server/routes.ts", "bun.lock", "docs/site/page.mdx"]) expect(touchesScreen(path)).toBe(true);
  });

  test("a merge or ship question is told apart from any other", () => {
    expect(asksToShip("Merge the toolbar like this?")).toBe(true);
    expect(asksToShip("Ship the new home?")).toBe(true);
    expect(asksToShip("Which toolbar do you want?")).toBe(false);
  });
});
