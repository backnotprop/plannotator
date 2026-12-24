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

	test("keeps a bare code path that starts immediately after an HTML comment", () => {
		const md = "See<!-- src/hidden.ts -->src/real.ts for details.";
		expect(extractCandidateCodePaths(md)).toEqual(["src/real.ts"]);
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

	test("a four-backtick fence ends at its own closing fence, not at a ``` line inside it", () => {
		const md = "````md\n```ts\n````\n\nSee `src/real.ts`.\n\n```sh\nls\n```\n";
		expect(extractCandidateCodePaths(md)).toEqual(["src/real.ts"]);
	});

	test("a fence nobody closes holds the rest of the document", () => {
		const md = "See `src/real.ts`.\n\n```ts\nimport x from \"src/inside.ts\";\n";
		expect(extractCandidateCodePaths(md)).toEqual(["src/real.ts"]);
	});

	test("a ~~~ line is ordinary text", () => {
		const md = "~~~\nSee `src/real.ts`.\n~~~\n";
		expect(extractCandidateCodePaths(md)).toEqual(["src/real.ts"]);
	});

	test("fences end where the document renderer ends them", () => {
		// What the renderer (parseMarkdownToBlocks with core's codeFenceCloseIndex)
		// shows outside code, comments taken out after. A line starting with ```
		// after any indent opens a fence; a line starting with at least as many
		// backticks after any indent closes it and is not shown; nothing closing
		// it means code to the end; ~~~ is text.
		const cases: Array<[string, string]> = [
			["", ""],
			["plain text\nwith lines", "plain text\nwith lines"],
			["```ts\nimport a from 'src/a.ts';\n```\nafter src/b.ts", "after src/b.ts"],
			// The tilde block is shown as text.
			["intro\n```\ncode\n```\nmiddle\n~~~py\nx = 1\n~~~\nend", "intro\nmiddle\n~~~py\nx = 1\n~~~\nend"],
			["  ```\n  indented src/a.ts\n  ```\nafter", "after"],
			["- item\n\t```sh\n\tls\n\t```\n- next", "- item\n- next"],
			// Never closed: code to the end.
			["```\nnot closed by a tilde\n~~~\nstill code src/a.ts", ""],
			["```\nnever closed src/a.ts", ""],
			// A longer closing fence closes, and the whole line goes.
			["```\nclosed by a longer fence\n``````\nafter src/b.ts", "after src/b.ts"],
			// A shorter one does not.
			["````\n```\nsrc/a.ts\n````\nafter src/b.ts", "after src/b.ts"],
			// The indent of an opener or closer does not matter.
			["  ```\nwrong indent\n```\nsrc/a.ts\n  ```\nafter", "src/a.ts"],
			// Words after a closing fence are not shown.
			["```js\na\n``` trailing src/c.ts\nmore", "more"],
			["```ts\na\n```ts\nafter src/b.ts", "after src/b.ts"],
			["\n```\nleading break\n```\n", "\n"],
			["``` a\n```` b\n```\n~~~\n~~~~\n", ""],
			// A fence inside a quote is drawn inside the quote and ends there, and
			// ``` after a list marker is the item's text: neither ends anything
			// outside, so both stay (a path left in code only costs a lookup).
			["> ```\n> src/a.ts\n> ```\nafter", "> ```\n> src/a.ts\n> ```\nafter"],
			["- ```ts\n- src/a.ts", "- ```ts\n- src/a.ts"],
			["<!-- one -->kept<!-- two\nlines -->kept", "keptkept"],
			["<!-- src/a.ts -->\n```\n<!-- inside -->\n```\n<!-- open src/b.ts", "\n<!-- open src/b.ts"],
			["<!--->text-->after<!-->x-->", "after"],
			["```\n<!--\n```\nsrc/a.ts -->\nend", "src/a.ts -->\nend"],
			// A fence line inside a comment opens nothing.
			["<!--\n```\n\nsrc/a.ts -->\nafter src/b.ts", "\nafter src/b.ts"],
			["text\r\n```\r\ncode\r\n```\r\nend", "text\r\nend"],
		];
		for (const [md, shown] of cases) {
			expect(withoutCodeBlocksAndComments(md)).toBe(shown);
		}
	});

	test("many unclosed comment openers finish quickly", () => {
		const md = "<!--".repeat(60_000) + " src/after.ts";
		const started = performance.now();
		expect(extractCandidateCodePaths(md)).toEqual(["src/after.ts"]);
		expect(performance.now() - started).toBeLessThan(1000);
	}, 20_000);

	test("many fence lines finish quickly", () => {
		// Indents of spaces and tabs, each different; every second line closes the fence the line before opened.
		const lines: string[] = [];
		for (let i = 1; lines.length < 24_000; i++) {
			lines.push(i.toString(2).replace(/0/g, " ").replace(/1/g, "\t") + "```");
		}
		// One long fence holding many shorter fence lines, none of which closes it.
		const long = "````\n" + "```\n".repeat(24_000) + "````";
		const md = lines.join("\n") + "\n" + long + "\nsee src/after.ts";
		const started = performance.now();
		expect(extractCandidateCodePaths(md)).toEqual(["src/after.ts"]);
		expect(performance.now() - started).toBeLessThan(1000);
	}, 20_000);
});
