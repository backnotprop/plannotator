import { describe, expect, test } from "bun:test";
import { parseChecklist, parseHtmlChecklist, renderCompletedChecklist } from "./checklist";

describe("renderCompletedChecklist", () => {
  test("marks completed items without changing other Markdown", () => {
    const content = [
      "# Plan",
      "",
      "- [ ] First step",
      "  Supporting detail",
      "* [x] Second step",
      "- [ ] Third step",
      "",
    ].join("\r\n");
    const items = parseChecklist(content);
    items[0]!.completed = true;
    items[2]!.completed = true;

    expect(renderCompletedChecklist(content, items)).toBe([
      "# Plan",
      "",
      "- [x] First step",
      "  Supporting detail",
      "* [x] Second step",
      "- [x] Third step",
      "",
    ].join("\r\n"));
  });

  test("a whitespace-only checkbox line never receives another step's marker", () => {
    // Degenerate plan: blank checkbox placeholders sit between the real
    // steps. Before hardening, the shared pattern's \s+ crossed the newline,
    // pairing the blank line's marker with the next real line, and the
    // first-occurrence `replace("[ ]", ...)` then wrote the [x] into the
    // blank placeholder instead of the real step's box.
    const content = [
      "# Plan",
      "",
      "- [ ]",
      "- [ ] Step one",
      "- [ ]   ",
      "- [ ] Step two",
      "",
    ].join("\n");
    const items = parseChecklist(content);
    expect(items.map((item) => item.text)).toEqual(["Step one", "Step two"]);

    items[0]!.completed = true;
    expect(renderCompletedChecklist(content, items)).toBe([
      "# Plan",
      "",
      "- [ ]",
      "- [x] Step one",
      "- [ ]   ",
      "- [ ] Step two",
      "",
    ].join("\n"));

    items[1]!.completed = true;
    expect(renderCompletedChecklist(content, items)).toBe([
      "# Plan",
      "",
      "- [ ]",
      "- [x] Step one",
      "- [ ]   ",
      "- [x] Step two",
      "",
    ].join("\n"));
  });

  test("does not clear existing completed items", () => {
    const content = "- [x] Completed step\n- [ ] Unfinished step\n";
    const items = parseChecklist(content);
    items[0]!.completed = false;

    expect(renderCompletedChecklist(content, items)).toBe(content);
  });
});

describe("parseHtmlChecklist", () => {
  test("reads checkbox list items in order, with checked as done", () => {
    const html = `<!doctype html><html><head><style>li::before{content:"<input type=checkbox> no"}</style></head><body>
      <h1>Plan</h1>
      <ul>
        <li><input type="checkbox"> Add the <code>planFormat</code> key, then <code>save()</code>.</li>
        <li><input type="checkbox" checked> Ship &amp; verify</li>
      </ul>
      <ol><li><label><input type='checkbox'> Inside a label</label></li></ol>
      <script>const s = '<input type="checkbox"> not a step';</script>
      <p><input type="text"> not a checkbox</p>
    </body></html>`;
    expect(parseHtmlChecklist(html)).toEqual([
      { step: 1, text: "Add the planFormat key, then save().", completed: false },
      { step: 2, text: "Ship & verify", completed: true },
      { step: 3, text: "Inside a label", completed: false },
    ]);
  });

  test("a nested list splits parent and child steps; empty checkboxes are skipped", () => {
    const html = `<ul><li><input type="checkbox"> Parent<ul><li><input type="checkbox"> Child</li></ul></li><li><input type="checkbox"> </li></ul>`;
    expect(parseHtmlChecklist(html).map((item) => item.text)).toEqual(["Parent", "Child"]);
  });
});
