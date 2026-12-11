/**
 * The Pi server's request body reader decodes text only after joining the bytes: a UTF-8 character (a Japanese
 * comment, an emoji, a non-ASCII path) whose bytes arrive in two chunks stays whole. What regresses: each chunk decoded
 * on its own, which turns the split character into U+FFFD replacement marks.
 */
import { expect, test } from "bun:test";
import { readBody } from "./helpers.ts";
import { SPLIT_BODY_TEXT, splitRequest } from "./utf8-split-request.ts";

test("readBody keeps a character split across two chunks", async () => {
	expect(await readBody(splitRequest(SPLIT_BODY_TEXT))).toBe(SPLIT_BODY_TEXT);
});
