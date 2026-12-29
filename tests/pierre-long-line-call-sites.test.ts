/**
 * Every Pierre viewer and server prerender we ship must pass
 * PIERRE_LONG_LINE_OPTIONS (packages/core/pierre-long-lines.ts), or Pierre
 * 1.7.2 cuts a line over 1,000 characters behind "Show full line". The
 * behavior itself is checked in packages/review-editor/utils/longLineDrawnWhole.test.ts
 * and packages/ui/components/CodeFilePopout.cutPrerender.test.tsx; this guards
 * the wiring, which those tests cannot see: a call site that stops spreading
 * the options. Each file is named explicitly, and every viewer element or
 * `preloadFile` call in it is checked.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

const SPREAD = "...PIERRE_LONG_LINE_OPTIONS";

/**
 * The source of each element or call that starts with `opener`: from the
 * opener to the first line that closes it (`/>` or `>` alone on its line for a
 * JSX element, `})` for a call), as the files are formatted.
 */
function extents(source: string, opener: RegExp, close: RegExp): string[] {
  const lines = source.split("\n");
  const found: string[] = [];
  lines.forEach((line, start) => {
    if (!opener.test(line)) return;
    const end = lines.findIndex((candidate, index) => index > start && close.test(candidate));
    expect(end, `the end of "${line.trim()}"`).toBeGreaterThan(start);
    found.push(lines.slice(start, end + 1).join("\n"));
  });
  return found;
}

const JSX_CLOSE = /^\s*\/?>\s*$/;
const CALL_CLOSE = /^\s*\}\);?\s*$/;
const PRELOAD = /\bpreloadFile\(\{/;

const SITES: { file: string; opener: RegExp; close: RegExp; spread: string }[] = [
  { file: "packages/review-editor/components/DiffViewer.tsx", opener: /<FileDiff\b/, close: JSX_CLOSE, spread: SPREAD },
  { file: "packages/review-editor/components/DiffHunkPreview.tsx", opener: /<FileDiff\b/, close: JSX_CLOSE, spread: SPREAD },
  { file: "packages/ui/components/CodeFilePopout.tsx", opener: /<File\b(?!Diff)/, close: JSX_CLOSE, spread: SPREAD },
  { file: "packages/server/code-highlighter-in-process.ts", opener: PRELOAD, close: CALL_CLOSE, spread: SPREAD },
  { file: "apps/pi-extension/server/reference.ts", opener: PRELOAD, close: CALL_CLOSE, spread: SPREAD },
  { file: "apps/hook/dev-mock-api.ts", opener: PRELOAD, close: CALL_CLOSE, spread: SPREAD },
];

describe("every shipped Pierre viewer and prerender passes PIERRE_LONG_LINE_OPTIONS", () => {
  for (const { file, opener, close, spread } of SITES) {
    test(file, () => {
      const sites = extents(read(file), opener, close);
      expect(sites.length, `${file} still has a viewer or preloadFile call`).toBeGreaterThan(0);
      for (const site of sites) expect(site, `${file}: ${site.split("\n")[0]!.trim()}`).toContain(spread);
    });
  }

  test("packages/review-editor/components/AllFilesCodeView.tsx (CodeView, through codeViewLineOptions)", () => {
    const file = "packages/review-editor/components/AllFilesCodeView.tsx";
    const source = read(file);
    const views = extents(source, /<CodeView\b/, JSX_CLOSE);
    expect(views.length, "AllFilesCodeView still draws a CodeView").toBeGreaterThan(0);
    for (const view of views) expect(view).toContain("options={options}");
    const options = extents(source, /const options = useMemo<CodeViewOptions/, /^\s*\],?\s*$/);
    expect(options).toHaveLength(1);
    expect(options[0]).toContain("...codeViewLineOptions(");
    expect(read("packages/review-editor/utils/codeViewLineOptions.ts")).toContain(SPREAD);
  });
});
