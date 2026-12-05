/**
 * The Bun review server's command runner hands a command its input on stdin (`gh api --input -` posts a review or a
 * comment). A gh that stops before reading it (signed out, a bad flag) closes its stdin, and the write hits a closed
 * pipe. What regresses: that EPIPE thrown out of the runner, so the caller gets "broken pipe" instead of gh's own exit
 * code and message. Real processes (`sh`), no network.
 */
import { expect, test } from "bun:test";
import { prCommandRuntime } from "./pr";

test.skipIf(process.platform === "win32")("a command that exits without reading its input still answers with its exit code and stderr", async () => {
  // Far more than a pipe holds, so the write cannot finish before the command has exited.
  const input = "x".repeat(4 * 1024 * 1024);
  const result = await prCommandRuntime.runCommandWithInput!("sh", ["-c", "echo 'not signed in' >&2; exit 4"], input);
  expect(result).toMatchObject({ stderr: "not signed in\n", exitCode: 4 });
});

test("a command that reads its input gets all of it", async () => {
  const input = "y".repeat(200_000);
  const result = await prCommandRuntime.runCommandWithInput!("sh", ["-c", "wc -c"], input);
  expect(result.exitCode).toBe(0);
  expect(Number(result.stdout.trim())).toBe(input.length);
});
