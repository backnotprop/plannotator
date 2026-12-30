/**
 * The published Pi package ships only what package.json "files" lists. A module the extension imports that is not
 * listed is missing from the install, and Pi then fails to load the whole extension (inbox-ask.ts once was). This
 * follows every relative import, eager or dynamic, from the entry (index.ts) through the extension's own files.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const root = import.meta.dir;
const files: string[] = (JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { files: string[] }).files;
const shipped = (path: string) => files.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));

test('every module reachable from index.ts is in package.json "files"', () => {
	const missing = new Set<string>();
	const seen = new Set<string>();
	const visit = (path: string) => {
		if (seen.has(path)) return;
		seen.add(path);
		if (!shipped(path)) missing.add(path);
		// generated/ is written by vendor.sh and shipped whole.
		const full = join(root, path);
		if (path.startsWith("generated/") || !existsSync(full)) return;
		const imports = new Bun.Transpiler({ loader: "ts" }).scan(readFileSync(full, "utf-8")).imports;
		for (const { path: spec } of imports) {
			if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
			const target = normalize(relative(root, join(dirname(full), spec)));
			if (target.startsWith("..")) continue;
			visit(target);
		}
	};
	visit("index.ts");
	expect(seen.size).toBeGreaterThan(10);
	expect([...missing]).toEqual([]);
});
