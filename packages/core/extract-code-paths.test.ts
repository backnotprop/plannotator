import { describe, test, expect } from "bun:test";
import { extractCandidateCodePaths, withoutCodeBlocksAndComments } from "./extract-code-paths";

describe("extractCandidateCodePaths", () => {
	test("extracts backtick code-file paths", () => {
		const md = "Open `packages/editor/App.tsx` to see the code.";
		expect(extractCandidateCodePaths(md)).toEqual(["packages/editor/App.tsx"]);
	});

	test("extracts bare-prose paths", () => {
		const md = "see editor/App.tsx and review-editor/App.tsx";
		const out = extractCandidateCodePaths(md);
		expect(out).toContain("editor/App.tsx");
		expect(out).toContain("review-editor/App.tsx");
	});

	test("dedupes repeated references", () => {
		const md = "`src/foo.ts` and src/foo.ts again";
		expect(extractCandidateCodePaths(md)).toEqual(["src/foo.ts"]);
	});

	test("strips line anchors", () => {
		const md = "see `src/foo.ts#L42`";
		expect(extractCandidateCodePaths(md)).toEqual(["src/foo.ts"]);
	});

	test("rejects shell brace expansion", () => {
		const md = "files in packages/ui/{a,b}.ts";
		expect(extractCandidateCodePaths(md)).toEqual([]);
	});

	test("ignores fenced code blocks", () => {
		const md = "```ts\nimport foo from 'src/foo.ts';\n```";
		expect(extractCandidateCodePaths(md)).toEqual([]);
	});

	test("ignores HTML comments", () => {
		const md = "<!-- src/foo.ts is a placeholder -->";
		expect(extractCandidateCodePaths(md)).toEqual([]);
	});

	test("URLs do not produce path-shaped substrings", () => {
		const md = "see https://github.com/foo/bar.ts in the docs";
		expect(extractCandidateCodePaths(md)).toEqual([]);
	});

	test("URL on same line as a real path keeps the path", () => {
		const md = "https://github.com/example.com docs and editor/App.tsx";
		const out = extractCandidateCodePaths(md);
		expect(out).toContain("editor/App.tsx");
	});

	test("URLs containing parens or brackets do not leak path-shaped substrings", () => {
		// Wikipedia-style URL ends in `).ts` — earlier extractor erroneously
		// stopped its URL match at `(`, leaving `bar).ts` as a path candidate.
		const md = "see https://en.wikipedia.org/wiki/Foo_(bar).ts in the docs";
		expect(extractCandidateCodePaths(md)).toEqual([]);
	});

	test("fences and comments are taken out exactly as the earlier patterns took them out", () => {
		// The patterns the scan replaced, kept here only as the reference for ordinary documents.
		const reference = (md: string) =>
			md.replace(/(^|\n)([ \t]*)(```|~~~)[\s\S]*?\n\2\3/g, "").replace(/<!--[\s\S]*?-->/g, "");
		const docs = [
			"",
			"plain text\nwith lines",
			"```ts\nimport a from 'src/a.ts';\n```\nafter src/b.ts",
			"intro\n```\ncode\n```\nmiddle\n~~~py\nx = 1\n~~~\nend",
			"  ```\n  indented src/a.ts\n  ```\nafter",
			"- item\n\t```sh\n\tls\n\t```\n- next",
			"```\nnot closed by a tilde\n~~~\nstill code src/a.ts",
			"```\nclosed by a longer fence\n``````\nafter src/b.ts",
			"```\nnever closed src/a.ts",
			"  ```\nwrong indent\n```\nsrc/a.ts\n  ```\nafter",
			"```js\na\n``` trailing src/c.ts\nmore",
			"\n```\nleading break\n```\n",
			"``` a\n```` b\n```\n~~~\n~~~~\n",
			"<!-- one -->kept<!-- two\nlines -->kept",
			"<!-- src/a.ts -->\n```\n<!-- inside -->\n```\n<!-- open src/b.ts",
			"<!--->text-->after<!-->x-->",
			"```\n<!--\n```\nsrc/a.ts -->\nend",
			"text\r\n```\r\ncode\r\n```\r\nend",
		];
		for (const md of docs) {
			expect(withoutCodeBlocksAndComments(md)).toBe(reference(md));
		}
	});

	test("many unclosed comment openers finish quickly", () => {
		const md = "<!--".repeat(60_000) + " src/after.ts";
		const started = performance.now();
		expect(extractCandidateCodePaths(md)).toEqual(["src/after.ts"]);
		expect(performance.now() - started).toBeLessThan(1000);
	}, 20_000);

	test("many fence lines that never close finish quickly", () => {
		// Each line's indent is different (spaces and tabs), so no line closes another.
		const lines: string[] = [];
		for (let i = 1; lines.length < 24_000; i++) {
			lines.push(i.toString(2).replace(/0/g, " ").replace(/1/g, "\t") + "```");
		}
		const md = lines.join("\n") + "\nsee src/after.ts";
		const started = performance.now();
		expect(extractCandidateCodePaths(md)).toEqual(["src/after.ts"]);
		expect(performance.now() - started).toBeLessThan(1000);
	}, 20_000);
});
