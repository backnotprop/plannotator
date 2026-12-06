import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeRejection, strayRejectionListener } from "./inbox-stray-rejection";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "inbox-stray-rejection-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function listener(o: { sameMessageMs?: number; perHour?: number } = {}) {
  const lines: string[] = [];
  let clock = Date.UTC(2026, 11, 6, 3, 0, 0);
  const listen = strayRejectionListener({ write: (text) => lines.push(text), now: () => clock, ...o });
  return { lines, listen, advance: (ms: number) => (clock += ms) };
}

describe("strayRejectionListener", () => {
  test("writes what was rejected, that the Inbox kept running, and the stack", () => {
    const { lines, listen } = listener();
    listen(new TypeError("boom"));
    expect(lines).toHaveLength(1);
    const [head, ...stack] = lines[0]!.split("\n");
    expect(head).toBe("[2026-12-06T03:00:00.000Z] Unhandled promise rejection; the Inbox kept running: TypeError: boom");
    expect(stack.length).toBeGreaterThan(0);
    expect(stack.every((line) => line.startsWith("    at "))).toBe(true);
  });

  test("never throws, whatever it is given", () => {
    const { lines, listen } = listener({ sameMessageMs: 0 });
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    const hostile = new Proxy({}, { get: () => { throw new Error("no reading"); }, getPrototypeOf: () => { throw new Error("no proto"); } });
    const badError = new Error("x");
    Object.defineProperty(badError, "message", { get: () => { throw new Error("no message"); } });
    for (const reason of [undefined, null, 0, "", "plain words", circular, hostile, badError, Symbol("s"), 10n, Object.create(null)]) {
      expect(() => listen(reason)).not.toThrow();
    }
    expect(lines.length).toBe(11);
    expect(lines[0]).toEndWith(": undefined");
    expect(lines[4]).toEndWith(": plain words");
    expect(lines[5]).toContain("[Circular");
    for (const line of lines) expect(line.split("\n")[0]!.length).toBeLessThan(700);
  });

  test("a writer that throws does not escape", () => {
    const listen = strayRejectionListener({ write: () => { throw new Error("disk full"); } });
    expect(() => listen(new Error("x"))).not.toThrow();
  });

  test("one line per distinct message a minute, then a count of the ones left out", () => {
    const { lines, listen, advance } = listener();
    for (let i = 0; i < 5; i++) listen(new Error("same"));
    expect(lines).toHaveLength(1);
    listen(new Error("other"));
    expect(lines).toHaveLength(2);
    expect(lines[1]!.split("\n")[0]).toBe("… suppressed 4 more unhandled promise rejections before this one.");
    expect(lines[1]!.split("\n")[1]).toEndWith(": Error: other");
    advance(59_999);
    listen(new Error("same"));
    expect(lines).toHaveLength(2);
    advance(1);
    listen(new Error("same"));
    expect(lines).toHaveLength(3);
    expect(lines[2]!.split("\n")[0]).toBe("… suppressed 1 more unhandled promise rejection before this one.");
    expect(lines[2]!.split("\n")[1]).toEndWith(": Error: same");
  });

  test("at most perHour lines an hour, across messages", () => {
    const { lines, listen, advance } = listener({ perHour: 3 });
    for (let i = 0; i < 10; i++) listen(new Error(`n${i}`));
    expect(lines).toHaveLength(3);
    advance(59 * 60_000);
    listen(new Error("later"));
    expect(lines).toHaveLength(3);
    advance(60_000);
    listen(new Error("next hour"));
    expect(lines).toHaveLength(4);
    expect(lines[3]!.split("\n")[0]).toBe("… suppressed 8 more unhandled promise rejections before this one.");
  });

  test("a long or multi-line message stays one bounded line", () => {
    const one = describeRejection(new Error(`first\nsecond ${"x".repeat(2000)}`));
    expect(one.message).not.toContain("\n");
    expect(one.message.length).toBeLessThanOrEqual(501);
    expect(one.message.startsWith("Error: first second")).toBe(true);
  });

  test("a reason of megabytes is cut to one bounded line", () => {
    const { lines, listen } = listener();
    // A long whitespace run with no newline is the slow input for the newline-folding regex (its time grows with
    // the square of the run): run over the whole reason, these two calls take tens of seconds and time out.
    const huge = `start${" ".repeat(200_000)}x${"y".repeat(4_000_000)}`;
    listen(huge);
    // The same message again within the minute: left out, and cut first all the same.
    listen(huge);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(lines[0]!.length).toBeLessThan(700);
    expect(lines[0]).toEndWith(": start");
  });
});

describe("the Inbox process with the listener", () => {
  const child = join(import.meta.dir, "inbox-stray-rejection.child.ts");

  function run(args: string[], env: Record<string, string> = {}) {
    const result = Bun.spawnSync([process.execPath, child, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", ...env } });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  }

  test("without it, a stray rejection ends the process with exit code 1", () => {
    const out = run(["without"]);
    expect(out.code).toBe(1);
    expect(out.stdout).not.toContain("alive");
  });

  test("with it, the process keeps running, exits 0, and the log has the line", () => {
    const logFile = join(tempDir(), "inbox", "inbox.log");
    const out = run(["with", logFile]);
    expect(out.code).toBe(0);
    expect(out.stdout.trim()).toBe("alive listeners=1");
    expect(out.stderr).toContain("Unhandled promise rejection; the Inbox kept running: Error: stray from a background job");
    const log = readFileSync(logFile, "utf8");
    expect(log).toContain("Unhandled promise rejection; the Inbox kept running: Error: stray from a background job");
    expect(log.split("\n").filter((line) => line.includes("kept running"))).toHaveLength(1);
  });

  // What the serving Inbox calls (inbox-command.ts `serveInbox`). That a running Inbox calls it is
  // inbox-stray-rejection-cli.test.ts's proof; this one runs without an Inbox.
  test("what the serving Inbox calls: the sandbox's stray rejection is logged once and the process keeps running", () => {
    const logFile = join(tempDir(), "inbox", "inbox.log");
    const out = run(["serving", logFile], { PLANNOTATOR_TEST_STRAY_REJECTION: "1" });
    expect(out.code).toBe(0);
    expect(out.stdout.trim()).toBe("alive listeners=1");
    const log = readFileSync(logFile, "utf8");
    expect(log.split("\n").filter((line) => line.includes("the Inbox kept running: Error: stray rejection asked for by the test sandbox"))).toHaveLength(1);
  });

  test("outside the test sandbox the knob leaves no rejection", () => {
    const logFile = join(tempDir(), "inbox", "inbox.log");
    const out = run(["serving", logFile], { PLANNOTATOR_TEST_SANDBOX: "", PLANNOTATOR_TEST_STRAY_REJECTION: "1" });
    expect(out.code).toBe(0);
    expect(out.stdout.trim()).toBe("alive listeners=1");
    expect(out.stderr).not.toContain("kept running");
    expect(existsSync(logFile)).toBe(false);
  });

  test("a detached Inbox, whose stderr is inbox.log already, writes the line there once", () => {
    const logFile = join(tempDir(), "inbox.log");
    const fd = openSync(logFile, "a", 0o600);
    try {
      const result = Bun.spawnSync([process.execPath, child, "with", logFile], { stdout: "pipe", stderr: fd, env: { ...process.env, NO_COLOR: "1" } });
      expect(result.exitCode).toBe(0);
    } finally {
      closeSync(fd);
    }
    const log = readFileSync(logFile, "utf8");
    expect(log.split("\n").filter((line) => line.includes("kept running"))).toHaveLength(1);
  });
});
