/**
 * The annotate approval body and the gh/glab command runner decode text only after joining the bytes: a UTF-8
 * character whose bytes arrive in two chunks stays whole. What regresses: each chunk decoded on its own, which turns the
 * split character into U+FFFD replacement marks. The runner reads a real `sh` that writes the bytes in two parts.
 */
import { expect, test } from "bun:test";
import { prCommandRuntime } from "./pr.ts";
import { parseOptionalApprovalBody } from "./serverAnnotate.ts";
import { SPLIT_BODY_TEXT, splitRequest } from "./utf8-split-request.ts";

test("the annotate approval body keeps a character split across two chunks", async () => {
	expect(await parseOptionalApprovalBody(splitRequest(SPLIT_BODY_TEXT))).toEqual(JSON.parse(SPLIT_BODY_TEXT));
});

// 日 is E6 97 A5: the first byte, a pause so the pipe hands it over alone, then the other two; on stdout and stderr.
const SPLIT_PRINT = String.raw`printf '\346'; sleep 0.2; printf '\227\245'; printf '\346' >&2; sleep 0.2; printf '\227\245' >&2`;

test.skipIf(process.platform === "win32")("the gh/glab runner keeps a character split across two chunks", async () => {
	const result = await prCommandRuntime.runCommand("sh", ["-c", SPLIT_PRINT]);
	expect(result.stdout).toBe("日");
	expect(result.stderr).toBe("日");
});

test.skipIf(process.platform === "win32")("the gh/glab runner with input keeps a character split across two chunks", async () => {
	const result = await prCommandRuntime.runCommandWithInput!("sh", ["-c", `cat >/dev/null; ${SPLIT_PRINT}`], "x");
	expect(result.stdout).toBe("日");
	expect(result.stderr).toBe("日");
});
