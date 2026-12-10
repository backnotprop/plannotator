/**
 * The Bun review server's command runner hands a command its input on stdin (`gh api --input -` posts a review or a
 * comment). A gh that stops before reading it (signed out, a bad flag) closes its stdin, and the write hits a closed
 * pipe. What regresses: that EPIPE thrown out of the runner, so the caller gets "broken pipe" instead of gh's own exit
 * code and message, or left as an unhandled rejection (which ends a server that does not catch it). Bun reports
 * the EPIPE by a throw, by the promise write() and end() share, or (when the command is already gone, as on Linux CI)
 * by write()'s own already rejected promise; which one depends on timing, so each shape is driven on purpose here.
 * Real processes (`sh`), no network.
 */
import { expect, test } from "bun:test";
import { writeInputAndClose } from "./child-input";
import { prCommandRuntime } from "./pr";

const REPEATS = 200;

/** Runs `body` and answers how many promise rejections nobody handled meanwhile. */
async function unhandledRejectionsDuring(body: () => Promise<void>): Promise<unknown[]> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await body();
    // Unhandled rejections are reported after the microtasks drain: give them a turn of the event loop.
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return unhandled;
}

const epipe = () => Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" });

test.skipIf(process.platform === "win32")("a command that exits while its input is being written still answers with its exit code and stderr", async () => {
  // Far more than a pipe holds, so the write cannot finish before the command has exited.
  const input = "x".repeat(4 * 1024 * 1024);
  const unhandled = await unhandledRejectionsDuring(async () => {
    for (let i = 0; i < REPEATS; i++) {
      const result = await prCommandRuntime.runCommandWithInput!("sh", ["-c", "echo 'not signed in' >&2; exit 4"], input);
      expect(result).toMatchObject({ stderr: "not signed in\n", exitCode: 4 });
    }
  });
  expect(unhandled).toEqual([]);
});

test.skipIf(process.platform === "win32")("input handed to a command that has already exited is dropped without a throw or a stray rejection", async () => {
  const input = "x".repeat(4 * 1024 * 1024);
  const unhandled = await unhandledRejectionsDuring(async () => {
    for (let i = 0; i < REPEATS; i++) {
      const proc = Bun.spawn(["sh", "-c", "exit 4"], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
      expect(await proc.exited).toBe(4);
      expect(() => writeInputAndClose(proc.stdin, input)).not.toThrow();
    }
  });
  expect(unhandled).toEqual([]);
});

test("every way the pipe can report a gone command is caught", async () => {
  // The shapes Bun's FileSink can take. Linux CI hit the first: write() hands back its own rejected promise, and
  // end() answers with a number, so a catch on end() alone leaves write()'s rejection unhandled.
  const shapes: Record<string, { write(chunk: string): unknown; end(): unknown }> = {
    "write rejects on its own, end answers a number": { write: () => Promise.reject(epipe()), end: () => 0 },
    "write and end share one rejected promise": (() => {
      let shared: Promise<number> | undefined;
      const pending = () => (shared ??= Promise.reject(epipe()));
      return { write: pending, end: pending };
    })(),
    "write throws, end throws": {
      write: () => {
        throw epipe();
      },
      end: () => {
        throw epipe();
      },
    },
    "write throws, end rejects": {
      write: () => {
        throw epipe();
      },
      end: () => Promise.reject(epipe()),
    },
    "write answers, end rejects": { write: () => false, end: () => Promise.reject(epipe()) },
  };
  for (const [shape, sink] of Object.entries(shapes)) {
    let ended = false;
    const tracked = {
      write: (chunk: string) => sink.write(chunk),
      end: () => ((ended = true), sink.end()),
    };
    const unhandled = await unhandledRejectionsDuring(async () => {
      for (let i = 0; i < REPEATS; i++) writeInputAndClose(tracked, "{}");
    });
    expect({ shape, unhandled: unhandled.length, ended }).toEqual({ shape, unhandled: 0, ended: true });
  }
});

test("a command that reads its input gets all of it", async () => {
  const input = "y".repeat(200_000);
  const result = await prCommandRuntime.runCommandWithInput!("sh", ["-c", "wc -c"], input);
  expect(result.exitCode).toBe(0);
  expect(Number(result.stdout.trim())).toBe(input.length);
});
