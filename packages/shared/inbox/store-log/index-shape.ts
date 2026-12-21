/**
 * The saved index's shape (`saved-index.ts`): a hash of every source file the store imports, from `store.ts` down
 * (its `INDEX_SKIP` list among them), so the code that works out the state is the code that reads it. Imported as a
 * Bun macro: it runs when the Inbox is built (and when Bun loads it from source), and the binary carries the hash. A
 * release that changes none of these files keeps the index; one that changes any of them rebuilds it.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;

export function inboxIndexShapeOf(): string {
  const root = realpathSync(join(import.meta.dir, "..", "..", "..", ".."));
  const seen = new Set<string>();
  const stack = [realpathSync(join(import.meta.dir, "..", "store.ts"))];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(IMPORT)) {
      if (!spec!.startsWith(".") && !spec!.startsWith("@plannotator/")) continue;
      let path: string;
      try {
        path = realpathSync(Bun.resolveSync(spec!, dirname(file)));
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
