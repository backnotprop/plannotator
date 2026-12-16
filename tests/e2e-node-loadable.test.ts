/**
 * Playwright loads tests/e2e under Node, which refuses to strip types from a `.ts` file under node_modules
 * (e.g. @plannotator/contract, which ships its source). A spec whose static import graph reaches one fails to load and
 * its lane goes red without running a test. Type-only imports, `require` and dynamic `import()` are not followed:
 * they are erased or load only when called (the space tools load only while the `spaces` switch is on).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { repoRoot, stripComments } from "../scripts/ci-affected";

const STATIC = /(?:^|[;\n}])\s*(import|export)\s+(type\s+)?(?:([^;'"]*?)\s*from\s*)?['"]([^'"]+)['"]/g;
const typeOnly = (kw: string | undefined, clause: string) =>
  !!kw || (/^\{[^}]*\}$/.test(clause) && clause.slice(1, -1).split(",").every((s) => !s.trim() || /^type\s/.test(s.trim())));

function nodeModulesTs(root: string): string[] | null {
  const seen = new Set<string>();
  const walk = (file: string, chain: string[]): string[] | null => {
    if (seen.has(file)) return null;
    seen.add(file);
    for (const [, , kw, clause, spec] of stripComments(readFileSync(file, "utf8")).matchAll(STATIC)) {
      if (typeOnly(kw, (clause ?? "").trim()) || spec.startsWith("node:") || spec.startsWith("bun")) continue;
      let to: string;
      try { to = Bun.resolveSync(spec, dirname(file)); } catch { continue; }
      const next = [...chain, relative(repoRoot, to)];
      if (to.includes("/node_modules/")) { if (/\.(ts|tsx|mts)$/.test(to) && !to.endsWith(".d.ts")) return next; continue; }
      if (/\.(ts|tsx|mts)$/.test(to)) { const hit = walk(to, next); if (hit) return hit; }
    }
    return null;
  };
  return walk(root, [relative(repoRoot, root)]);
}

describe("Playwright specs load under Node", () => {
  const specs = [...new Bun.Glob("tests/e2e/*.spec.ts").scanSync(repoRoot)].sort();
  test("finds the specs", () => expect(specs.length).toBeGreaterThan(50));
  for (const spec of specs) {
    test(spec, () => expect(nodeModulesTs(join(repoRoot, spec))).toBeNull());
  }
});
