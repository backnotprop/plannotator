import { describe, test, expect } from "bun:test";
import { extractCandidateCodePaths } from "@plannotator/core/extract-code-paths";
import { parseMarkdownToBlocks } from "./parser";

// The path scan must end each fenced code block where this renderer ends it:
// a path it drops is shown as plain text, so dropping one the renderer shows
// outside code takes the path's link away.
describe("code paths and the renderer's code blocks", () => {
	// The paths the renderer shows outside code blocks: the scan of every
	// non-code block's text.
	const shownOutsideCode = (md: string) =>
		new Set(
			extractCandidateCodePaths(
				parseMarkdownToBlocks(md)
					.filter((block) => block.type !== "code")
					.map((block) => block.content)
					.join("\n\n"),
			),
		);

	test("the path scan reads the same paths the renderer shows outside code", () => {
		const docs = [
			"````md\n```ts\n````\n\nSee `src/real.ts`.\n\n```sh\nls\n```\n",
			"See `src/real.ts`.\n\n```ts\nimport x from \"src/inside.ts\";\n",
			"~~~\nSee `src/real.ts`.\n~~~\n",
			"intro src/a.ts\n```\nsrc/b.ts\n```\nmiddle\n~~~py\nsrc/c.ts\n~~~\nend",
			"  ```\nwrong indent src/b.ts\n```\nsrc/a.ts\n  ```\nafter src/c.ts",
			"```\nclosed by a longer fence src/b.ts\n``````\nafter src/a.ts",
			"````\n```\nsrc/b.ts\n````\nafter src/a.ts",
			"```js\na\n``` trailing src/c.ts\nmore src/a.ts",
			"```ts\nsrc/b.ts\n```ts\nafter src/a.ts",
			"- item src/a.ts\n\t```sh\n\tsrc/b.ts\n\t```\n- next src/c.ts",
			"> quoted src/a.ts\n> ```\n> code\n> ```\n\nafter src/c.ts",
			"text src/a.ts\r\n```\r\nsrc/b.ts\r\n```\r\nend src/c.ts",
		];
		for (const md of docs) {
			expect(new Set(extractCandidateCodePaths(md))).toEqual(shownOutsideCode(md));
		}
	});
});
