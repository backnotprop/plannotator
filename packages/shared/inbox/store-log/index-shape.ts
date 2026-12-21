/**
 * The saved index's shape (`saved-index.ts`): a hash of every source file the store and `saved-index-bun.ts` import
 * (the store's `INDEX_SKIP` list among them), so the code that works out the state is the code that reads it. Run from the
 * source at a start from a checkout, and as a macro when the Inbox is built (`index-shape-built.ts`), so the binary
 * carries the hash. A release that changes none of these files keeps the index; one that changes any rebuilds it.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;
const SCAN = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

export function inboxIndexShapeOf(): string {
  const root = realpathSync(join(import.meta.dir, "..", "..", "..", ".."));
  const seen = new Set<string>();
  const stack = [realpathSync(join(import.meta.dir, "..", "store.ts")), realpathSync(join(import.meta.dir, "saved-index-bun.ts"))];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    // The pattern also finds type-only imports; the transpiler finds the runtime ones the pattern can lose to quotes in prose.
    const specs = new Set([...[...text.matchAll(IMPORT)].map((m) => m[1]!), ...SCAN[file.endsWith(".tsx") ? "tsx" : "ts"].scanImports(text).map((i) => i.path)]);
    for (const spec of specs) {
      if (!spec.startsWith(".") && !spec.startsWith("@plannotator/")) continue;
      let path: string;
      try {
        path = realpathSync(Bun.resolveSync(spec, dirname(file)));
      } catch {
        continue;
      }
      if (!path.includes(`${sep}node_modules${sep}`) && /\.tsx?$/.test(path)) stack.push(path);
    }
  }
  const hash = createHash("sha256");
  for (const file of [...seen].sort()) hash.update(`${relative(root, file)}\0${readFileSync(file, "utf8")}\0`);
  return hash.digest("hex").slice(0, 32);
}
