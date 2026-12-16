import { describe, expect, test } from "bun:test";
import { presentUrl } from "@plannotator/shared/presenter";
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

  // Ctrl-C while the presenter is still opening its pane: the present is let
  // finish, and the pane it made (never tracked by its session) is closed
  // before the exit. Real presenter bookkeeping, a stand-in presenter process.
  test("a signal during a present waits for it, then dismisses the pane it opened", async () => {
    const events: string[] = [];
    let finishPresent!: () => void;
    const presentGate = new Promise<void>((resolve) => {
      finishPresent = resolve;
    });
    const presenting = presentUrl("http://localhost:4500", "plan", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      invoke: async (_command, request) => {
        if (request.action === "present") {
          await presentGate;
          events.push("presented");
          return { ok: true, response: { protocol: 1, ok: true, handle: "pane-1" } };
        }
        events.push("dismissed");
        return { ok: true, response: { protocol: 1, ok: true } };
      },
    });
    const onSignal = createSignalExit({ exit: (code) => events.push(`exit:${code}`) });
    const exiting = onSignal("SIGINT");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual([]);
    finishPresent();
    await exiting;
    await presenting;
    expect(events).toEqual(["presented", "dismissed", "exit:130"]);
  });

  // The present and the dismiss each get the whole bound: a present that
  // settles late still leaves the dismiss its full window.
  test("a slow present does not eat the dismiss's time", async () => {
    const events: string[] = [];
    const onSignal = createSignalExit({
      exit: (code) => events.push(`exit:${code}`),
      hasPresentations: () => true,
      settlePending: async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        events.push("settled");
      },
      dismissAll: async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        events.push("dismiss");
      },
      timeoutMs: 250,
    });
    await onSignal("SIGTERM");
    expect(events).toEqual(["settled", "dismiss", "exit:143"]);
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
