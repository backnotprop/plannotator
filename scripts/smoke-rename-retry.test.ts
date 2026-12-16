import { describe, expect, test } from "bun:test";
import { RENAME_RETRY_DELAYS_MS, renameWithRetry } from "./smoke-rename-retry.mjs";

const locked = (code: string) => Object.assign(new Error(`${code}: resource busy or locked, rename 'a' -> 'b'`), { code });

/** A rename that fails with `codes` in turn, then succeeds; records each call and each wait. */
function flaky(codes: string[]) {
	const calls: [string, string][] = [];
	const waits: number[] = [];
	const rename = (from: string, to: string) => {
		calls.push([from, to]);
		const code = codes[calls.length - 1];
		if (code) throw locked(code);
	};
	const wait = async (ms: number) => {
		waits.push(ms);
	};
	return { calls, waits, rename, wait };
}

describe("renameWithRetry", () => {
	test("rides out a lock that clears: EBUSY, EPERM and EACCES are retried until the rename lands", async () => {
		const f = flaky(["EBUSY", "EPERM", "EACCES"]);
		expect(await renameWithRetry("a", "b", f)).toBe(4);
		expect(f.calls).toEqual([["a", "b"], ["a", "b"], ["a", "b"], ["a", "b"]]);
		expect(f.waits).toEqual(RENAME_RETRY_DELAYS_MS.slice(0, 3));
	});

	test("a lock that never clears fails after 10 tries over about 5 s, saying so", async () => {
		const f = flaky(Array(50).fill("EBUSY"));
		const err = await renameWithRetry("a", "b", f).then(
			() => null,
			(e: Error & { code?: string }) => e,
		);
		expect(err?.code).toBe("EBUSY");
		expect(err?.message).toContain("resource busy or locked");
		expect(err?.message).toContain("after 10 tries");
		expect(f.calls.length).toBe(10);
		const total = f.waits.reduce((a, b) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(4000);
		expect(total).toBeLessThanOrEqual(6000);
	});

	test("any other error is thrown at once, not retried", async () => {
		const f = flaky(["ENOENT"]);
		await expect(renameWithRetry("a", "b", f)).rejects.toMatchObject({ code: "ENOENT" });
		expect(f.calls.length).toBe(1);
		expect(f.waits).toEqual([]);
	});
});
