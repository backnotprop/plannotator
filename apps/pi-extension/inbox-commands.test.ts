import { describe, expect, test } from "bun:test";
import { BUNDLED_SKILL_PATH } from "./bundled-skill.ts";
import { piAgentCommands } from "./inbox-commands.ts";

describe("Pi commands offered to the Inbox", () => {
	test("offers skills by the name the model knows, as skill kind, and nothing else", () => {
		const listed = [
			{ name: "skill:review", description: "Review a diff", source: "skill" },
			{ name: "skill:plannotator", description: "Bundled", source: "skill", sourceInfo: { path: BUNDLED_SKILL_PATH } },
			{ name: "plannotator-inbox", description: "Open the Inbox", source: "extension" },
			{ name: "fix-tests", description: "A prompt template", source: "prompt" },
		];
		expect(piAgentCommands(listed)).toEqual([{ name: "review", description: "Review a diff", kind: "skill" }]);
	});

	test("a Pi without a command list offers none", () => {
		expect(piAgentCommands(undefined)).toEqual([]);
	});
});
