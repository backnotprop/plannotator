/**
 * The Inbox writes JSON lines to the agents it launched (Codex, Vibe, Pi) on their stdin, and closes it to stop them.
 * An agent that is gone (crashed, stopped, closed its stdin) makes the write fail with EPIPE, which Bun reports by a
 * throw, by a promise write(), flush() and end() share, or by write()'s own already rejected promise. What regresses:
 * a rejection nobody holds, which ends the whole server (Bun exits on an unhandled rejection), and a request that no
 * longer hears "the agent is not running" when its write fails later instead of at once. Fake sinks drive each shape
 * on purpose; one real process (`sh`) shows the shape a macOS pipe gives.
 */
import { expect, test } from "bun:test";
import { closeChildInput, writeToChild, type ChildInput } from "./child-input";

/** Runs `body` and answers the promise rejections nobody handled meanwhile. */
async function unhandledRejectionsDuring(body: () => Promise<void> | void): Promise<unknown[]> {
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

/** The shapes Bun's FileSink can take for an agent that is gone. */
function goneSinks(): Record<string, ChildInput> {
  let shared: Promise<number> | undefined;
  const pending = () => (shared ??= Promise.reject(epipe()));
  return {
    "write rejects on its own, flush and end answer a number": { write: () => Promise.reject(epipe()), flush: () => 0, end: () => 0 },
    "write, flush and end share one rejected promise": { write: pending, flush: pending, end: pending },
    "write throws": {
      write: () => {
        throw epipe();
      },
      flush: () => 0,
      end: () => {
        throw epipe();
      },
    },
    "write answers, flush rejects": { write: () => 1, flush: () => Promise.reject(epipe()), end: () => 0 },
  };
}

test("a write to an agent that is gone leaves no rejection unhandled and says once that it failed", async () => {
  for (const [shape, sink] of Object.entries(goneSinks())) {
    let gone = 0;
    let answered: boolean | undefined;
    const unhandled = await unhandledRejectionsDuring(() => {
      answered = writeToChild(sink, '{"id":1}\n', () => gone++);
    });
    // Only a throw is known at once (a Codex permission answer counts on it); a rejection comes later, by `gone`.
    const atOnce = shape === "write throws" ? false : true;
    expect({ shape, unhandled: unhandled.length, gone, answered }).toEqual({ shape, unhandled: 0, gone: 1, answered: atOnce });
  }
});

test("closing the input of an agent that is gone leaves no rejection unhandled", async () => {
  const sinks: Record<string, ChildInput> = {
    "end rejects": { write: () => 0, end: () => Promise.reject(epipe()) },
    "end throws": {
      write: () => 0,
      end: () => {
        throw epipe();
      },
    },
  };
  for (const [shape, sink] of Object.entries(sinks)) {
    let threw = false;
    const unhandled = await unhandledRejectionsDuring(() => {
      try {
        closeChildInput(sink);
      } catch {
        threw = true;
      }
    });
    expect({ shape, unhandled: unhandled.length, threw }).toEqual({ shape, unhandled: 0, threw: false });
  }
});

test.skipIf(process.platform === "win32")("an agent that exits while a line is still being written: the failure reaches the caller, not the process", async () => {
  // A line larger than a pipe holds, to an agent that does not read and exits: the write is still pending when the
  // pipe closes, and Bun rejects the promise write() and flush() hand back.
  const line = `${"z".repeat(1024 * 1024)}\n`;
  let gone = 0;
  const unhandled = await unhandledRejectionsDuring(async () => {
    for (let i = 0; i < 5; i++) {
      const proc = Bun.spawn(["sh", "-c", "sleep 0.05; exit 4"], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
      writeToChild(proc.stdin as ChildInput, line, () => gone++);
      expect(await proc.exited).toBe(4);
      closeChildInput(proc.stdin as ChildInput);
    }
    // Each pending write rejects once Bun sees its pipe closed: wait for all five, however loaded the machine.
    for (const deadline = Date.now() + 10_000; gone < 5 && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(unhandled).toEqual([]);
  expect(gone).toBe(5);
});

test("a failure callback that throws leaves no rejection unhandled", async () => {
  const shapes: Record<string, ChildInput> = {
    "write rejects": { write: () => Promise.reject(epipe()), flush: () => 0, end: () => 0 },
    "write throws": {
      write: () => {
        throw epipe();
      },
      end: () => 0,
    },
  };
  for (const [shape, sink] of Object.entries(shapes)) {
    let threw = false;
    const unhandled = await unhandledRejectionsDuring(() => {
      try {
        writeToChild(sink, "{}\n", () => {
          throw new Error("the caller's own bug");
        });
      } catch {
        threw = true;
      }
    });
    expect({ shape, unhandled: unhandled.length, threw }).toEqual({ shape, unhandled: 0, threw: false });
  }
});
