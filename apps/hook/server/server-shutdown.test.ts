import { describe, expect, test } from "bun:test";
import { createSignalExit, exitCodeForSignal } from "./server-shutdown";

describe("createSignalExit", () => {
  test("exits at once when no presentation is open (no presenter configured)", async () => {
    const events: string[] = [];
    const onSignal = createSignalExit({
      exit: (code) => events.push(`exit:${code}`),
      hasPresentations: () => false,
      dismissAll: async () => {
        events.push("dismiss");
      },
    });
    await onSignal("SIGINT");
    expect(events).toEqual(["exit:130"]);
  });

  test("dismisses an open presentation before exiting", async () => {
    const events: string[] = [];
    const onSignal = createSignalExit({
      exit: (code) => events.push(`exit:${code}`),
      hasPresentations: () => true,
      dismissAll: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push("dismiss");
      },
    });
    await onSignal("SIGTERM");
    expect(events).toEqual(["dismiss", "exit:143"]);
  });

  test("a hung dismissal is bounded, and a second signal force-exits", async () => {
    const events: string[] = [];
    const onSignal = createSignalExit({
      exit: (code) => events.push(`exit:${code}`),
      hasPresentations: () => true,
      dismissAll: () => new Promise<void>(() => {}),
      timeoutMs: 30,
    });
    const first = onSignal("SIGINT");
    await onSignal("SIGINT");
    expect(events).toEqual(["exit:130"]);
    await first;
    expect(events).toEqual(["exit:130", "exit:130"]);
  });

  test("a failed dismissal still exits", async () => {
    const events: string[] = [];
    const onSignal = createSignalExit({
      exit: (code) => events.push(`exit:${code}`),
      hasPresentations: () => true,
      dismissAll: async () => {
        throw new Error("pane gone");
      },
    });
    await onSignal("SIGINT");
    expect(events).toEqual(["exit:130"]);
  });

  test("signal exit codes follow the shell convention", () => {
    expect(exitCodeForSignal("SIGINT")).toBe(130);
    expect(exitCodeForSignal("SIGTERM")).toBe(143);
  });
});
